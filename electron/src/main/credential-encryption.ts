import { safeStorage } from 'electron'

export interface CredentialDecryptionResult {
  result: string
  shouldReEncrypt: boolean
}

export interface CredentialEncryptionAdapter {
  isAvailable: () => boolean | Promise<boolean>
  encrypt: (value: string) => Buffer | Promise<Buffer>
  decrypt: (value: Buffer) => string | Promise<string>
  decryptWithMetadata?: (value: Buffer) => Promise<CredentialDecryptionResult>
}

export const electronEncryptionAdapter: CredentialEncryptionAdapter = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (value) => safeStorage.encryptStringAsync(value),
  decrypt: async (value) => (await safeStorage.decryptStringAsync(value)).result,
  decryptWithMetadata: (value) => safeStorage.decryptStringAsync(value),
}
