import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { McpConfigVault } from './mcp-config-vault'
import type { CredentialEncryptionAdapter } from './provider-credential-store'

const roots: string[] = []
const makeRoot = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-mcp-vault-'))
  roots.push(root)
  return root
}

const adapter = (): CredentialEncryptionAdapter => ({
  isAvailable: async () => true,
  encrypt: async (value) => Buffer.from(value, 'utf8').reverse(),
  decrypt: async (value) => Buffer.from(value).reverse().toString('utf8'),
})

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('McpConfigVault', () => {
  it('round-trips encrypted documents and isolates namespaces', async () => {
    const root = makeRoot()
    const vault = await McpConfigVault.create(root, adapter())
    const secret = '{"token":"vault-secret"}'
    const reference = await vault.store('namespace-a', secret)
    const file = fs.readFileSync(path.join(root, 'mcp-config-vault.json'), 'utf8')

    expect(await vault.read('namespace-a', reference)).toBe(secret)
    await expect(vault.read('namespace-b', reference)).rejects.toThrow('missingref')
    expect(file).not.toContain('vault-secret')
    expect(await (await McpConfigVault.create(root, adapter())).read('namespace-a', reference)).toBe(secret)
  })

  it('fails closed when the vault file is corrupt', async () => {
    const root = makeRoot()
    fs.writeFileSync(path.join(root, 'mcp-config-vault.json'), '{not-json')
    const vault = await McpConfigVault.create(root, adapter())

    expect(await vault.isAvailable()).toBe(false)
    await expect(vault.store('namespace-a', '{}')).rejects.toThrow('unavailable')
  })

  it('fails closed when the vault index exceeds bounded namespace capacity', async () => {
    const root = makeRoot()
    const values = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`namespace-${index}`, {}]))
    fs.writeFileSync(path.join(root, 'mcp-config-vault.json'), JSON.stringify({ version: 1, values }))
    expect(await (await McpConfigVault.create(root, adapter())).isAvailable()).toBe(false)
  })

  it('does not replace the existing blob when encryption verification fails', async () => {
    const root = makeRoot()
    const good = await McpConfigVault.create(root, adapter())
    const reference = await good.store('namespace-a', '{"old":true}')
    const before = fs.readFileSync(path.join(root, 'mcp-config-vault.json'), 'utf8')
    const broken: CredentialEncryptionAdapter = {
      isAvailable: async () => true,
      encrypt: async (value) => Buffer.from(value),
      decrypt: async () => 'different',
    }

    const brokenVault = await McpConfigVault.create(root, broken)
    await expect(brokenVault.store('namespace-a', '{"new":true}')).rejects.toThrow('crypto')
    expect(fs.readFileSync(path.join(root, 'mcp-config-vault.json'), 'utf8')).toBe(before)
    expect(await good.read('namespace-a', reference)).toBe('{"old":true}')
  })
})
