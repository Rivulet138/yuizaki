import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PetModelCatalog } from './pet-model-catalog'

const { getPath } = vi.hoisted(() => ({ getPath: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath } }))

const roots: string[] = []
const createCatalog = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuizaki-pet-import-'))
  roots.push(root)
  getPath.mockReturnValue(path.join(root, 'user-data'))
  return { root, catalog: new PetModelCatalog() }
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true })
  }
  vi.clearAllMocks()
})

describe('PetModelCatalog local model operations', () => {
  it('preserves asynchronous Live2D import, indexing and removal through the catalog', async () => {
    const { root, catalog } = createCatalog()
    const source = path.join(root, 'avatar')
    fs.mkdirSync(source)
    fs.writeFileSync(path.join(source, 'avatar.model3.json'), JSON.stringify({
      FileReferences: { Moc: 'avatar.moc3', Textures: ['texture.png'] },
    }))
    fs.writeFileSync(path.join(source, 'avatar.moc3'), 'moc')
    fs.writeFileSync(path.join(source, 'texture.png'), 'texture')

    const pending = catalog.importLocalLive2dModel(source)
    expect(pending).toBeInstanceOf(Promise)
    const model = await pending
    expect(model).toMatchObject({ type: 'live2d', source: 'local' })
    expect(catalog.getModelById(model.id)).toEqual(model)
    expect(catalog.resolveLocalLive2dAsset('avatar/avatar.model3.json')).not.toBeNull()
    expect(catalog.removeLocalModel(model.id)).toBe(true)
    expect(catalog.getModelById(model.id)).toBeNull()
    expect(catalog.removeLocalModel(model.id)).toBe(false)
    expect(fs.existsSync(path.join(source, 'avatar.model3.json'))).toBe(true)
  })

  it('preserves synchronous VRM import, sidecars and root-level file removal', () => {
    const { root, catalog } = createCatalog()
    const source = path.join(root, 'avatar.vrm')
    fs.writeFileSync(source, 'vrm')
    fs.writeFileSync(path.join(root, 'yuizaki-asset.json'), JSON.stringify({
      schemaVersion: 1, license: { spdx: 'MIT', redistributable: true },
    }))

    const model = catalog.importLocalVrmModel(source)
    expect(model).toMatchObject({
      type: 'vrm', source: 'local',
      license: { status: 'declared', spdx: 'MIT', redistributable: true },
    })
    expect(catalog.getModelById(model.id)).toEqual(model)
    expect(catalog.removeLocalModel(model.id)).toBe(true)
    expect(fs.existsSync(source)).toBe(true)

    const managedFile = path.join(catalog.getUserVrmRootDir(), 'managed.vrm')
    fs.writeFileSync(managedFile, 'vrm')
    const managed = catalog.importLocalVrmModel(managedFile)
    expect(catalog.removeLocalModel(managed.id)).toBe(true)
    expect(fs.existsSync(catalog.getUserVrmRootDir())).toBe(true)
    expect(fs.existsSync(managedFile)).toBe(false)
  })
})
