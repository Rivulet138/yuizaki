import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyOptionalAssetSidecar, loadAssetLicense, resolveAssetSidecar } from './pet-model-license'

const roots: string[] = []

const createRoot = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-pet-license-'))
  roots.push(root)
  return root
}

afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
})

describe('pet model asset license sidecars', () => {
  it('prefers a model-specific sidecar and validates its declaration', () => {
    const root = createRoot()
    const model = path.join(root, 'Mori.model3.json')
    const sidecar = path.join(root, 'Mori.yuizaki-asset.json')
    fs.writeFileSync(model, '{}')
    fs.writeFileSync(sidecar, JSON.stringify({
      schemaVersion: 1,
      license: { spdx: 'CC-BY-4.0', redistributable: true, attribution: 'Artist' },
    }))

    expect(resolveAssetSidecar(model)).toEqual({ status: 'found', filePath: sidecar })
    expect(loadAssetLicense(model)).toEqual({
      status: 'declared', spdx: 'CC-BY-4.0', redistributable: true, attribution: 'Artist',
    })
  })

  it('rejects ambiguous generic sidecars and unsafe file types', () => {
    const root = createRoot()
    const model = path.join(root, 'Mori.vrm')
    fs.writeFileSync(model, 'model')
    fs.writeFileSync(path.join(root, 'Other.model3.json'), '{}')
    fs.writeFileSync(path.join(root, 'yuizaki-asset.json'), JSON.stringify({
      schemaVersion: 1, license: { spdx: 'MIT', redistributable: true },
    }))

    expect(resolveAssetSidecar(model)).toEqual({ status: 'ambiguous' })
    expect(loadAssetLicense(model)).toEqual({ status: 'invalid' })
  })

  it('copies a valid sidecar and writes an invalid marker for ambiguous declarations', () => {
    const source = createRoot()
    const target = path.join(createRoot(), 'imported')
    fs.mkdirSync(target)
    const model = path.join(source, 'Mori.vrm')
    fs.writeFileSync(model, 'model')
    fs.writeFileSync(path.join(source, 'yuizaki-asset.json'), JSON.stringify({
      schemaVersion: 1, license: { spdx: 'MIT', redistributable: true },
    }))
    copyOptionalAssetSidecar(model, target)
    expect(fs.existsSync(path.join(target, 'yuizaki-asset.json'))).toBe(true)

    fs.writeFileSync(path.join(source, 'Other.vrm'), 'model')
    const ambiguousTarget = path.join(createRoot(), 'ambiguous')
    fs.mkdirSync(ambiguousTarget)
    copyOptionalAssetSidecar(model, ambiguousTarget)
    expect(fs.readFileSync(path.join(ambiguousTarget, 'yuizaki-asset.json'), 'utf8'))
      .toBe('{"schemaVersion":1,"license":null}')
  })
})
