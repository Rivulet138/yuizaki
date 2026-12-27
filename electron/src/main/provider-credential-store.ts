import fs from 'node:fs'
import path from 'node:path'
import { electronEncryptionAdapter, type CredentialEncryptionAdapter } from './credential-encryption'
export type { CredentialEncryptionAdapter } from './credential-encryption'

export const SETTINGS_SECRET_MASK = '********'
export const PROVIDER_CREDENTIALS_ENV = 'YUIZAKI_PROVIDER_CREDENTIALS_JSON'

const CONNECTOR_CREDENTIALS: Record<string, Record<string, string>> = {
  telegram: {
    botToken: 'YUIZAKI_TELEGRAM_BOT_TOKEN',
    webhookSecret: 'YUIZAKI_TELEGRAM_WEBHOOK_SECRET',
  },
  discord: {
    botToken: 'YUIZAKI_DISCORD_BOT_TOKEN',
    publicKey: 'YUIZAKI_DISCORD_PUBLIC_KEY',
  },
  qq: { bridgeToken: 'YUIZAKI_QQ_BRIDGE_TOKEN' },
  wechat: { bridgeToken: 'YUIZAKI_WECHAT_BRIDGE_TOKEN' },
}

const TWITCH_CREDENTIALS: Record<string, string> = {
  clientId: 'YUIZAKI_TWITCH_CLIENT_ID',
  eventsubSecret: 'YUIZAKI_TWITCH_EVENTSUB_SECRET',
  eventsubToken: 'YUIZAKI_TWITCH_EVENTSUB_TOKEN',
  chatToken: 'YUIZAKI_TWITCH_CHAT_TOKEN',
  broadcasterId: 'YUIZAKI_TWITCH_BROADCASTER_ID',
  senderId: 'YUIZAKI_TWITCH_SENDER_ID',
  moderatorId: 'YUIZAKI_TWITCH_MODERATOR_ID',
  channel: 'YUIZAKI_TWITCH_CHANNEL',
  username: 'YUIZAKI_TWITCH_USERNAME',
  eventsubCallbackUrl: 'YUIZAKI_TWITCH_EVENTSUB_CALLBACK_URL',
  subscriptionProvider: 'YUIZAKI_TWITCH_SUBSCRIPTION_PROVIDER',
}

const TWITCH_CREDENTIAL_FIELDS = new Set(Object.keys(TWITCH_CREDENTIALS))

/** Restore vault-backed fields through the same config APIs used by settings. */
export function credentialConfigUpdates(environment: Record<string, string>): Array<{ path: string; body: Record<string, unknown> }> {
  const updates: Array<{ path: string; body: Record<string, unknown> }> = []
  for (const [connector, fields] of Object.entries(CONNECTOR_CREDENTIALS)) {
    const body: Record<string, unknown> = {}
    for (const [field, env] of Object.entries(fields)) {
      if (environment[env]) body[field] = environment[env]!
      else body[`clear${field.charAt(0).toUpperCase()}${field.slice(1)}`] = true
    }
    updates.push({ path: `/api/system/connectors/${connector}/config`, body })
  }
  const twitch: Record<string, unknown> = {}
  for (const [field, env] of Object.entries(TWITCH_CREDENTIALS)) {
    if (environment[env]) twitch[field] = environment[env]!
    else twitch[`clear${field.charAt(0).toUpperCase()}${field.slice(1)}`] = true
  }
  updates.push({ path: '/api/system/stream/twitch/config', body: twitch })
  return updates
}

const CONNECTOR_SECRET_FIELDS = new Set(['botToken', 'webhookSecret', 'publicKey', 'bridgeToken'])
const CONNECTOR_PLAINTEXT_SECRET_FIELDS = new Set([
  'botToken',
  'webhookSecret',
  'publicKey',
  'bridgeToken',
  'appId',
  'appSecret',
  'apiKey',
])

const SECRET_FIELD_NAMES = new Set([
  'api_key',
  'vision_api_key',
  'qdrant_api_key',
])
const PROVIDER_CREDENTIAL_SECTIONS = new Set(['llm', 'tts', 'asr', 'svc', 'memory'])

// Each model profile owns its credential, including profiles sharing a provider.
const isNestedLlmProfileCredentialPath = (fieldPath: string): boolean =>
  /^llm\.profiles\.[A-Za-z0-9_-]{1,80}\.api_key$/.test(fieldPath)

const isProviderCredentialPath = (fieldPath: string): boolean => {
  const [section = '', field = '', ...rest] = fieldPath.split('.')
  return isNestedLlmProfileCredentialPath(fieldPath) || rest.length === 0
    && PROVIDER_CREDENTIAL_SECTIONS.has(section)
    && SECRET_FIELD_NAMES.has(field)
}

interface CredentialFile {
  version: 1
  values: Record<string, string>
}

export interface CredentialMigrationResult {
  migrated: number
  scrubbed: boolean
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const writeJsonAtomic = (filePath: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(tempPath, filePath)
  } finally {
    fs.rmSync(tempPath, { force: true })
  }
}

const visitSecretFields = (
  value: unknown,
  visitor: (path: string, value: string, owner: Record<string, unknown>, key: string) => void,
  prefix = '',
): void => {
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) {
    const fieldPath = prefix ? `${prefix}.${key}` : key
    if (SECRET_FIELD_NAMES.has(key) && typeof child === 'string') {
      visitor(fieldPath, child, value, key)
      continue
    }
    visitSecretFields(child, visitor, fieldPath)
  }
}

export class ProviderCredentialStore {
  private readonly storagePath: string
  private readonly encryption: CredentialEncryptionAdapter
  private values: Record<string, string> = {}

  private pending: Promise<unknown> = Promise.resolve()
  private unreadableValues: Record<string, string> = {}

  private constructor(storageDir: string, encryption: CredentialEncryptionAdapter = electronEncryptionAdapter) {
    this.storagePath = path.join(storageDir, 'provider-credentials.json')
    this.encryption = encryption
  }

  static async create(storageDir: string, encryption: CredentialEncryptionAdapter = electronEncryptionAdapter): Promise<ProviderCredentialStore> {
    const store = new ProviderCredentialStore(storageDir, encryption)
    store.values = await store.load()
    return store
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation)
    this.pending = result.catch(() => undefined)
    return result
  }

  private update<T>(mutate: (values: Record<string, string>, unreadable: Record<string, string>) => T): Promise<T> {
    return this.enqueue(async () => {
      const values = { ...this.values }
      const unreadable = { ...this.unreadableValues }
      const result = mutate(values, unreadable)
      if (JSON.stringify(values) !== JSON.stringify(this.values)
        || JSON.stringify(unreadable) !== JSON.stringify(this.unreadableValues)) {
        this.unreadableValues = await this.save(values, unreadable)
        this.values = values
      }
      return result
    })
  }

  getAll(): Record<string, string> {
    return { ...this.values }
  }

  async isSecureStorageAvailable(): Promise<boolean> {
    return await this.encryption.isAvailable()
  }

  getPythonEnvironment(): Record<string, string> {
    const environment: Record<string, string> = {}
    const providerValues = Object.fromEntries(
      Object.entries(this.values).filter(([fieldPath]) => isProviderCredentialPath(fieldPath)),
    )
    if (Object.keys(providerValues).length) {
      environment[PROVIDER_CREDENTIALS_ENV] = JSON.stringify(providerValues)
    }
    for (const [fieldPath, value] of Object.entries(this.values)) {
      const match = /^connector\.([a-z]+)\.([a-zA-Z]+)$/.exec(fieldPath)
      const envName = match?.[1] && match[2] ? CONNECTOR_CREDENTIALS[match[1]]?.[match[2]] : undefined
      if (envName && value) environment[envName] = value
    }
    for (const [field, envName] of Object.entries(TWITCH_CREDENTIALS)) {
      const value = this.values[`twitch.${field}`]
      if (value) environment[envName] = value
    }
    return environment
  }

  captureTwitchCredentials(payload: unknown): Promise<number> {
    return this.update((values, unreadable) => {
      if (!isRecord(payload)) return 0
      let changed = 0
      for (const field of TWITCH_CREDENTIAL_FIELDS) {
        const pathKey = `twitch.${field}`
        const clearKey = `clear${field.charAt(0).toUpperCase()}${field.slice(1)}`
        if (payload[clearKey] === true) {
          if (pathKey in values || pathKey in unreadable) {
            delete values[pathKey]
            delete unreadable[pathKey]
            changed += 1
          }
          continue
        }
        const value = payload[field]
        if (typeof value !== 'string') continue
        const clean = value.trim()
        if (!clean) continue
        if (values[pathKey] !== clean) {
          values[pathKey] = clean
          changed += 1
        }
      }
      return changed
    })
  }

  getTwitchCredentials(): Record<string, string> {
    return Object.fromEntries(
      [...TWITCH_CREDENTIAL_FIELDS]
        .map((field) => [field, this.values[`twitch.${field}`]] as const)
        .filter((entry): entry is readonly [string, string] => Boolean(entry[1])),
    )
  }

  async getTwitchCredentialStatus(): Promise<{ secureStorageAvailable: boolean; configured: Record<string, boolean>; subscriptionProvider: string }> {
    const values = this.getTwitchCredentials()
    return {
      secureStorageAvailable: await this.isSecureStorageAvailable(),
      configured: Object.fromEntries([...TWITCH_CREDENTIAL_FIELDS].map((field) => [field, Boolean(values[field])])),
      subscriptionProvider: values['subscriptionProvider'] || 'none',
    }
  }

  captureConnectorCredentials(connectorId: string, payload: unknown): Promise<number> {
    return this.update((values, unreadable) => {
      const fields = CONNECTOR_CREDENTIALS[connectorId]
      if (!fields || !isRecord(payload)) return 0
      let changed = 0
      for (const field of CONNECTOR_SECRET_FIELDS) {
        if (!(field in fields)) continue
        const pathKey = `connector.${connectorId}.${field}`
        const clearKey = `clear${field.charAt(0).toUpperCase()}${field.slice(1)}`
        if (payload[clearKey] === true) {
          if (pathKey in values || pathKey in unreadable) {
            delete values[pathKey]
            delete unreadable[pathKey]
            changed += 1
          }
          continue
        }
        const value = payload[field]
        if (typeof value !== 'string') continue
        const clean = value.trim()
        if (!clean) continue
        if (values[pathKey] !== clean) {
          values[pathKey] = clean
          changed += 1
        }
      }
      return changed
    })
  }

  captureSettingsPayload(payload: unknown): Promise<number> {
    return this.update((values) => {
      let changed = 0
      visitSecretFields(payload, (fieldPath, value) => {
        if (value === SETTINGS_SECRET_MASK) return
        const clean = value.trim()
        if (clean) {
          if (values[fieldPath] !== clean) {
            values[fieldPath] = clean
            changed += 1
          }
        }
        // Empty values are partial-form placeholders. Only the explicit DELETE
        // settings route removes a credential from the vault.
      })
      return changed
    })
  }

  captureSettingValue(fieldPath: string, value: unknown): Promise<boolean> {
    return this.update((values) => {
      const fieldParts = fieldPath.split('.')
      const fieldName = fieldParts[fieldParts.length - 1] ?? ''
      if (!SECRET_FIELD_NAMES.has(fieldName) || typeof value !== 'string' || value === SETTINGS_SECRET_MASK) {
        return false
      }
      const clean = value.trim()
      if (clean) {
        if (values[fieldPath] === clean) return false
        values[fieldPath] = clean
      } else {
        // Empty values are intentionally ignored; use DELETE to clear a key.
        return false
      }
      return true
    })
  }

  delete(fieldPath: string): Promise<boolean> {
    return this.update((values, unreadable) => {
      let changed = false
      if (fieldPath in values || fieldPath in unreadable) {
        delete values[fieldPath]
        delete unreadable[fieldPath]
        changed = true
      }
      return changed
    })
  }

  migratePlaintextSettings(settingsPath: string): Promise<CredentialMigrationResult> {
    return this.enqueue(async () => {
      const values = { ...this.values }
      const unreadable = { ...this.unreadableValues }
      if (!fs.existsSync(settingsPath)) return { migrated: 0, scrubbed: false }
      const payload = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as unknown
      let migrated = 0
      let scrubbed = false
      visitSecretFields(payload, (fieldPath, value, owner, key) => {
        const clean = value.trim()
        if (clean && clean !== SETTINGS_SECRET_MASK) {
          if (values[fieldPath] !== clean) {
            values[fieldPath] = clean
            migrated += 1
          }
          owner[key] = ''
          scrubbed = true
        } else if (value === SETTINGS_SECRET_MASK) {
          owner[key] = ''
          scrubbed = true
        }
      })
      const llm = isRecord(payload) && isRecord(payload['llm']) ? payload['llm'] : null
      const profileId = llm ? String(llm['profile_id'] || llm['provider'] || 'custom') : ''
      const profilePath = `llm.profiles.${profileId}.api_key`
      if (llm && !llm['profile_id'] && isNestedLlmProfileCredentialPath(profilePath) && !values[profilePath] && values['llm.api_key']) {
        values[profilePath] = values['llm.api_key']
        migrated += 1
      }
      if (migrated) {
        this.unreadableValues = await this.save(values, unreadable)
        this.values = values
      }
      if (scrubbed) writeJsonAtomic(settingsPath, payload)
      return { migrated, scrubbed }
    })
  }

  migratePlaintextConnectorState(statePath: string): Promise<CredentialMigrationResult> {
    return this.enqueue(async () => {
      const values = { ...this.values }
      if (!fs.existsSync(statePath)) return { migrated: 0, scrubbed: false }
      const payload = JSON.parse(fs.readFileSync(statePath, 'utf8')) as unknown
      const connectors = isRecord(payload) && isRecord(payload['connectors']) ? payload['connectors'] : null
      if (!connectors) return { migrated: 0, scrubbed: false }
      let migrated = 0
      let scrubbed = false
      for (const [connectorId, rawConnector] of Object.entries(connectors)) {
        if (!isRecord(rawConnector) || !CONNECTOR_CREDENTIALS[connectorId]) continue
        for (const [field, rawValue] of Object.entries(rawConnector)) {
          if (!CONNECTOR_PLAINTEXT_SECRET_FIELDS.has(field) || typeof rawValue !== 'string') continue
          const value = rawValue
          const pathKey = `connector.${connectorId}.${field}`
          const clean = value.trim()
          const mappedField = CONNECTOR_CREDENTIALS[connectorId][field]
          if (mappedField && clean && clean !== SETTINGS_SECRET_MASK) {
            if (values[pathKey] !== clean) {
              values[pathKey] = clean
              migrated += 1
            }
          }
          rawConnector[field] = ''
          scrubbed = true
        }
      }
      if (migrated) {
        this.unreadableValues = await this.save(values)
        this.values = values
      }
      if (scrubbed) writeJsonAtomic(statePath, payload)
      return { migrated, scrubbed }
    })
  }

  private async load(): Promise<Record<string, string>> {
    if (!fs.existsSync(this.storagePath)) return {}
    if (!await this.encryption.isAvailable()) {
      throw new Error('Operating-system credential encryption is unavailable')
    }
    const payload = JSON.parse(fs.readFileSync(this.storagePath, 'utf8')) as CredentialFile
    const result: Record<string, string> = {}
    for (const [fieldPath, encrypted] of Object.entries(payload.values || {})) {
      try {
        result[fieldPath] = await this.encryption.decrypt(Buffer.from(encrypted, 'base64'))
      } catch {
        // Preserve unreadable ciphertext when other credentials are updated.
        this.unreadableValues[fieldPath] = encrypted
      }
    }
    if (Object.keys(result).length && Object.keys(this.unreadableValues).length === 0) {
      this.unreadableValues = await this.save(result)
    }
    return result
  }

  private async save(
    plaintext: Record<string, string>,
    unreadable: Record<string, string> = this.unreadableValues,
  ): Promise<Record<string, string>> {
    if (!await this.encryption.isAvailable()) {
      throw new Error('Operating-system credential encryption is unavailable')
    }
    const values = { ...unreadable }
    for (const [fieldPath, value] of Object.entries(plaintext)) {
      values[fieldPath] = (await this.encryption.encrypt(value)).toString('base64')
    }
    writeJsonAtomic(this.storagePath, { version: 1, values } satisfies CredentialFile)
    return Object.fromEntries(Object.entries(unreadable).filter(([fieldPath]) => !(fieldPath in plaintext)))
  }
}
