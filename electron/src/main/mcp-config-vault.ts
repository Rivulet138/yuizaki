import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { electronEncryptionAdapter, type CredentialEncryptionAdapter } from './credential-encryption'

const MAX_NAMESPACE = 128
const MAX_DOCUMENT = 1024 * 1024
const MAX_NAMESPACES = 64
const MAX_REFERENCES_PER_NAMESPACE = 256
const MAX_VAULT_FILE_BYTES = 16 * MAX_DOCUMENT
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
type VaultValues = Record<string, Record<string, string>>
type VaultData = { version: 1; values: VaultValues }

const validUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
const validNamespace = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_NAMESPACE
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const atomicWrite = async (file: string, values: VaultValues): Promise<void> => {
  const serialized = `${JSON.stringify({ version: 1, values } satisfies VaultData)}\n`
  if (Buffer.byteLength(serialized, 'utf8') > MAX_VAULT_FILE_BYTES) throw new Error('vault_too_large')
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  await fs.mkdir(path.dirname(file), { recursive: true })
  try {
    await fs.writeFile(tmp, serialized, { encoding: 'utf8', mode: 0o600 })
    await fs.rename(tmp, file)
  } catch (error) {
    await fs.unlink(tmp).catch(() => {})
    throw error
  }
}

export class McpConfigVault {
  private readonly file: string
  private values: VaultValues = Object.create(null) as VaultValues
  private usable = true
  private pending: Promise<void> = Promise.resolve()

  private constructor(storageDir: string, private readonly encryption: CredentialEncryptionAdapter) {
    this.file = path.join(storageDir, 'mcp-config-vault.json')
  }

  static async create(storageDir: string, encryption: CredentialEncryptionAdapter = electronEncryptionAdapter): Promise<McpConfigVault> {
    const vault = new McpConfigVault(storageDir, encryption)
    await vault.load()
    return vault
  }

  async isAvailable(): Promise<boolean> {
    return this.usable && await this.encryption.isAvailable()
  }

  hasDocuments(namespace: string): Promise<boolean> {
    return this.enqueue(async () => {
      await this.ensureAvailable()
      if (!validNamespace(namespace)) throw new Error('invalid')
      return Object.keys(this.values[namespace] || {}).length > 0
    })
  }

  store(namespace: string, document: string): Promise<string> {
    return this.enqueue(async () => {
      await this.ensureAvailable()
      this.validate(namespace, document)
      const reference = randomUUID()
      const buffer = await this.encryption.encrypt(document)
      if (await this.encryption.decrypt(buffer) !== document) throw new Error('crypto')
      const next = this.clone()
      const bucket = next[namespace] ??= Object.create(null) as Record<string, string>
      bucket[reference] = buffer.toString('base64')
      await atomicWrite(this.file, next)
      this.values = next
      return reference
    })
  }

  read(namespace: string, reference: string): Promise<string> {
    return this.enqueue(async () => {
      await this.ensureAvailable()
      this.validateNamespaceRef(namespace, reference)
      const encrypted = this.values[namespace]?.[reference]
      if (!encrypted) throw new Error('missingref')
      const { result, shouldReEncrypt } = await this.decrypt(encrypted)
      if (shouldReEncrypt) {
        const next = this.clone()
        next[namespace]![reference] = (await this.encryption.encrypt(result)).toString('base64')
        await atomicWrite(this.file, next)
        this.values = next
      }
      return result
    })
  }

  prune(namespace: string, reference: string): Promise<void> {
    return this.enqueue(async () => {
      await this.ensureAvailable()
      this.validateNamespaceRef(namespace, reference)
      if (!this.values[namespace]?.[reference]) throw new Error('missingref')
      const next = this.clone()
      const bucket = next[namespace]!
      delete bucket[reference]
      if (!Object.keys(bucket).length) delete next[namespace]
      await atomicWrite(this.file, next)
      this.values = next
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation)
    this.pending = result.then(() => {}, () => {})
    return result
  }

  private clone(): VaultValues {
    const next: VaultValues = Object.create(null) as VaultValues
    for (const [namespace, refs] of Object.entries(this.values)) {
      next[namespace] = Object.assign(Object.create(null) as Record<string, string>, refs)
    }
    return next
  }

  private async ensureAvailable(): Promise<void> {
    if (!await this.isAvailable()) throw new Error('unavailable')
  }

  private validateNamespaceRef(namespace: string, reference: string): void { if (!validNamespace(namespace) || !validUuid(reference)) throw new Error('invalid') }
  private validate(namespace: string, document: string): void {
    if (!validNamespace(namespace) || typeof document !== 'string' || Buffer.byteLength(document) > MAX_DOCUMENT) throw new Error('invalid')
    if (!this.values[namespace] && Object.keys(this.values).length >= MAX_NAMESPACES) throw new Error('invalid')
    if (this.values[namespace] && Object.keys(this.values[namespace]).length >= MAX_REFERENCES_PER_NAMESPACE) throw new Error('invalid')
  }

  private async decrypt(encrypted: string): Promise<{ result: string; shouldReEncrypt: boolean }> {
    const buffer = Buffer.from(encrypted, 'base64')
    if (this.encryption.decryptWithMetadata) return this.encryption.decryptWithMetadata(buffer)
    return { result: await this.encryption.decrypt(buffer), shouldReEncrypt: false }
  }

  private async load(): Promise<void> {
    try {
      const stat = await fs.stat(this.file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (!stat) return
      await this.ensureAvailable()
      if (stat.size > MAX_VAULT_FILE_BYTES) throw new Error('corrupt')
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'))
      if (!isRecord(parsed) || parsed['version'] !== 1 || !isRecord(parsed['values'])) throw new Error('corrupt')
      if (Object.keys(parsed['values']).length > MAX_NAMESPACES) throw new Error('corrupt')
      const values: VaultValues = Object.create(null) as VaultValues
      let rotated = false
      for (const [namespace, refs] of Object.entries(parsed['values'])) {
        if (!validNamespace(namespace) || !isRecord(refs)) throw new Error('corrupt')
        if (Object.keys(refs).length > MAX_REFERENCES_PER_NAMESPACE) throw new Error('corrupt')
        const bucket: Record<string, string> = Object.create(null) as Record<string, string>
        values[namespace] = bucket
        for (const [reference, encrypted] of Object.entries(refs)) {
          if (!validUuid(reference) || typeof encrypted !== 'string' || !encrypted) throw new Error('corrupt')
          const decrypted = await this.decrypt(encrypted)
          bucket[reference] = decrypted.shouldReEncrypt
            ? (await this.encryption.encrypt(decrypted.result)).toString('base64')
            : encrypted
          rotated ||= decrypted.shouldReEncrypt
        }
      }
      if (rotated) await atomicWrite(this.file, values)
      this.values = values
    } catch { this.usable = false }
  }
}

export { MAX_DOCUMENT }
