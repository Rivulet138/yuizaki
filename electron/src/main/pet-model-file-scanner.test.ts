import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { collectFilesBySuffix } from './pet-model-file-scanner'

const temporaryRoots: string[] = []

const createRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-pet-file-scan-'))
  temporaryRoots.push(root)
  return root
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

describe('collectFilesBySuffix', () => {
  it('recursively returns matching files with case-insensitive suffixes', () => {
    const root = createRoot()
    const nested = path.join(root, 'nested')
    fs.mkdirSync(nested)
    const model = path.join(nested, 'avatar.MODEL3.JSON')
    fs.writeFileSync(model, '{}')
    fs.writeFileSync(path.join(root, 'notes.txt'), 'ignored')

    expect(collectFilesBySuffix(root, '.model3.json')).toEqual([fs.realpathSync.native(model)])
  })

  it('returns an empty list for a missing root', () => {
    const root = path.join(createRoot(), 'missing')

    expect(collectFilesBySuffix(root, '.vrm')).toEqual([])
  })
})
