import { describe, expect, it } from 'vitest'
import { formatResourceDownloadBytes, formatStorageBytes, storageCategoryLabel } from './resourcePresentation'

describe('resource presentation helpers', () => {
  it('formats storage sizes across units', () => {
    expect(formatStorageBytes(512)).toBe('512 B')
    expect(formatStorageBytes(2048)).toBe('2.0 KiB')
    expect(formatStorageBytes(1024 * 1024)).toBe('1.0 MiB')
    expect(formatStorageBytes(1024 * 1024 * 1024)).toBe('1.00 GiB')
    expect(formatResourceDownloadBytes(0, 'per model')).toBe('per model')
  })

  it('delegates category labels to the active translator', () => {
    expect(storageCategoryLabel('cache', key => `translated:${key}`)).toBe('translated:settings.storage.category.cache')
  })
})
