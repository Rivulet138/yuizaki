import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isManagedResourceRemovalTarget, removeManagedResourceDirectory } from './resource-manager-removal'

const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

describe('managed resource removal boundary', () => {
  it('accepts descendants and rejects the root or paths outside it', () => {
    const root = path.join(os.tmpdir(), 'yuizaki-resource-root')
    expect(isManagedResourceRemovalTarget(path.join(root, 'model'), root)).toBe(true)
    expect(isManagedResourceRemovalTarget(root, root)).toBe(false)
    expect(isManagedResourceRemovalTarget(path.join(root, '..', 'outside'), root)).toBe(false)
  })

  it('removes a managed directory and reports reclaimed bytes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-resource-removal-'))
    temporaryRoots.push(root)
    const target = path.join(root, 'model')
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'weights.bin'), 'resource-data')

    const reclaimedBytes = removeManagedResourceDirectory(target, root)

    expect(reclaimedBytes).toBeGreaterThan(0)
    expect(fs.existsSync(target)).toBe(false)
  })
})
