import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderCredentialStore, type CredentialEncryptionAdapter, credentialConfigUpdates, PROVIDER_CREDENTIALS_ENV } from './provider-credential-store'

const roots: string[] = []

const adapter: CredentialEncryptionAdapter = {
  isAvailable: async () => true,
  encrypt: async (value) => Buffer.from(value, 'utf8').reverse(),
  decrypt: async (value) => Buffer.from(value).reverse().toString('utf8'),
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('ProviderCredentialStore', () => {
  it('maps vault connector and Twitch values to existing config contracts', () => {
    const updates = credentialConfigUpdates({
      YUIZAKI_TELEGRAM_BOT_TOKEN: 'telegram-secret',
      YUIZAKI_TWITCH_CLIENT_ID: 'twitch-client',
    })
    const telegram = updates.find((item) => item.path.endsWith('/telegram/config'))!
    const twitch = updates.find((item) => item.path.endsWith('/twitch/config'))!
    expect(telegram.body).toMatchObject({ botToken: 'telegram-secret', clearWebhookSecret: true })
    expect(twitch.body).toMatchObject({ clientId: 'twitch-client', clearEventsubSecret: true })
  })

  it('persists LLM credentials outside settings and restores them for Python', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const store = await ProviderCredentialStore.create(root, adapter)

    expect(await store.captureSettingsPayload({ llm: { api_key: 'sk-persisted' } })).toBe(1)
    const persisted = fs.readFileSync(path.join(root, 'provider-credentials.json'), 'utf8')

    expect(persisted).not.toContain('sk-persisted')
    expect((await ProviderCredentialStore.create(root, adapter)).getAll()).toEqual({ 'llm.api_key': 'sk-persisted' })
    expect(JSON.parse(store.getPythonEnvironment()[PROVIDER_CREDENTIALS_ENV]!)).toEqual({ 'llm.api_key': 'sk-persisted' })
  })

  it('keeps an existing credential when the settings payload contains its mask', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const store = await ProviderCredentialStore.create(root, adapter)

    await store.captureSettingsPayload({ llm: { api_key: 'sk-persisted' } })
    expect(await store.captureSettingsPayload({ llm: { api_key: '********' } })).toBe(0)
    expect(store.getAll()['llm.api_key']).toBe('sk-persisted')
  })

  it('keeps an existing credential when a partial settings save contains an empty key', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const store = await ProviderCredentialStore.create(root, adapter)

    await store.captureSettingsPayload({ llm: { api_key: 'sk-persisted' } })
    expect(await store.captureSettingsPayload({ llm: { api_key: '' } })).toBe(0)
    expect(store.getAll()['llm.api_key']).toBe('sk-persisted')
  })

  it('does not forward arbitrary encrypted fields through the provider environment', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const store = await ProviderCredentialStore.create(root, adapter)

    expect(await store.captureSettingValue('llm.model', 'attacker-model')).toBe(false)
    expect(await store.captureSettingValue('other.api_key', 'ignored')).toBe(true)
    expect(await store.captureSettingValue('llm.api_key', 'sk-valid')).toBe(true)

    expect(JSON.parse(store.getPythonEnvironment()[PROVIDER_CREDENTIALS_ENV]!)).toEqual({ 'llm.api_key': 'sk-valid' })
  })

  it('persists independent LLM profile credentials and restores them for Python', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const store = await ProviderCredentialStore.create(root, adapter)

    expect(await store.captureSettingsPayload({
      llm: {
        api_key: 'top-level-secret',
        profiles: { openai: { api_key: 'profile-secret' } },
      },
    })).toBe(2)

    expect(store.getAll()).toEqual({
      'llm.api_key': 'top-level-secret',
      'llm.profiles.openai.api_key': 'profile-secret',
    })
    expect(await store.captureSettingValue('llm.profiles.openai.api_key', 'another-secret')).toBe(true)
    expect(JSON.parse(store.getPythonEnvironment()[PROVIDER_CREDENTIALS_ENV]!)).toEqual({
      'llm.api_key': 'top-level-secret',
      'llm.profiles.openai.api_key': 'another-secret',
    })
  })

  it('scrubs nested LLM profile credentials during plaintext migration', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const settingsPath = path.join(root, 'settings.json')
    fs.writeFileSync(settingsPath, JSON.stringify({
      llm: { profiles: { openai: { api_key: 'profile-secret' } } },
    }))
    const store = await ProviderCredentialStore.create(root, adapter)

    expect(await store.migratePlaintextSettings(settingsPath)).toEqual({ migrated: 1, scrubbed: true })
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8'))).toEqual({
      llm: { profiles: { openai: { api_key: '' } } },
    })
    expect(store.getAll()).toEqual({ 'llm.profiles.openai.api_key': 'profile-secret' })
    expect((await ProviderCredentialStore.create(root, adapter)).getAll()).toEqual(store.getAll())
  })

  it('deletes top-level and profile credentials independently', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-provider-credentials-'))
    roots.push(root)
    const encrypt = async (value: string) => Buffer.from(value, 'utf8').reverse().toString('base64')
    fs.writeFileSync(path.join(root, 'provider-credentials.json'), JSON.stringify({
      version: 1,
      values: {
        'llm.api_key': await encrypt('top-level-secret'),
        'llm.profiles.openai.api_key': await encrypt('legacy-secret'),
      },
    }))

    const store = await ProviderCredentialStore.create(root, adapter)
    expect(store.getAll()).toEqual({
      'llm.api_key': 'top-level-secret',
      'llm.profiles.openai.api_key': 'legacy-secret',
    })
    expect(await store.delete('llm.api_key')).toBe(true)
    expect(store.getAll()).toEqual({ 'llm.profiles.openai.api_key': 'legacy-secret' })
    expect((await ProviderCredentialStore.create(root, adapter)).getAll()).toEqual(store.getAll())
    expect(await store.delete('llm.profiles.openai.api_key')).toBe(true)
    expect((await ProviderCredentialStore.create(root, adapter)).getAll()).toEqual({})
  })
})
