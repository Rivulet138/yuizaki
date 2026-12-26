import fs from 'node:fs'
import path from 'node:path'
import { isPathInsideRealBase } from './pet-model-archive'

export interface CubismModelReference {
  File?: string
  Name?: string
  Sound?: string
}

export interface CubismModelJson {
  FileReferences?: {
    Moc?: string
    Textures?: string[]
    Physics?: string
    Pose?: string
    DisplayInfo?: string
    UserData?: string
    Expressions?: CubismModelReference[]
    Motions?: Record<string, CubismModelReference[]>
  }
}

type CubismAssetReference = { label: string; file: string }

const hasText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

const realpathOrNull = (inputPath: string): string | null => {
  try {
    return fs.realpathSync.native(inputPath)
  } catch {
    return null
  }
}

export const parseLive2DModelConfig = (modelFilePath: string): CubismModelJson =>
  JSON.parse(fs.readFileSync(modelFilePath, 'utf8')) as CubismModelJson

const collectReferencedAssets = (config: CubismModelJson): CubismAssetReference[] => {
  const references = config.FileReferences
  if (!references) return []

  const assets: CubismAssetReference[] = []
  const addAsset = (label: string, file: unknown): void => {
    if (hasText(file)) assets.push({ label, file: file.trim() })
  }

  addAsset('Moc', references.Moc)
  references.Textures?.forEach((texture, index) => addAsset(`Texture ${index + 1}`, texture))
  addAsset('Physics', references.Physics)
  addAsset('Pose', references.Pose)
  addAsset('DisplayInfo', references.DisplayInfo)
  addAsset('UserData', references.UserData)
  references.Expressions?.forEach((expression, index) =>
    addAsset(`Expression ${expression.Name?.trim() || index + 1}`, expression.File),
  )
  Object.entries(references.Motions ?? {}).forEach(([group, motions]) => {
    motions.forEach((motion, index) => {
      addAsset(`Motion ${group}:${index}`, motion.File)
      addAsset(`Motion sound ${group}:${index}`, motion.Sound)
    })
  })
  return assets
}

const resolveReferencedAsset = (
  modelDir: string,
  realModelDir: string,
  referencePath: string,
): string | null => {
  const reference = referencePath.trim()
  if (!reference || path.isAbsolute(reference)) return null

  const candidatePath = path.resolve(modelDir, reference)
  const relativeToModelDir = path.relative(modelDir, candidatePath)
  if (relativeToModelDir.startsWith('..') || path.isAbsolute(relativeToModelDir)) return null
  if (!fs.existsSync(candidatePath)) return null

  const linkStatus = fs.lstatSync(candidatePath)
  if (linkStatus.isSymbolicLink() || !linkStatus.isFile()) return null
  const realAssetPath = realpathOrNull(candidatePath)
  if (!realAssetPath || !isPathInsideRealBase(realModelDir, realAssetPath)) return null
  return realAssetPath
}

export const validateLive2DModelFile = (
  modelFilePath: string,
  rootDir: string,
  config: CubismModelJson,
): void => {
  const references = config.FileReferences
  if (!references || !hasText(references.Moc)) {
    throw new Error('Live2D model is missing FileReferences.Moc')
  }
  if (!Array.isArray(references.Textures) || references.Textures.length === 0 || references.Textures.some((texture) => !hasText(texture))) {
    throw new Error('Live2D model is missing FileReferences.Textures')
  }

  const modelDir = path.dirname(modelFilePath)
  const realRoot = realpathOrNull(rootDir)
  const realModelDir = realpathOrNull(modelDir)
  if (!realRoot || !realModelDir || !isPathInsideRealBase(realRoot, realModelDir)) {
    throw new Error('Live2D model directory is outside the model library')
  }

  const missingAssets = collectReferencedAssets(config)
    .filter((reference) => !resolveReferencedAsset(modelDir, realModelDir, reference.file))
  if (missingAssets.length > 0) {
    const preview = missingAssets
      .slice(0, 4)
      .map((asset) => `${asset.label}: ${asset.file}`)
      .join(', ')
    const suffix = missingAssets.length > 4 ? `, and ${missingAssets.length - 4} more` : ''
    throw new Error(`Live2D model has missing or unsafe referenced assets: ${preview}${suffix}`)
  }
}
