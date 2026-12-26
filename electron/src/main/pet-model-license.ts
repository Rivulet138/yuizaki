import fs from 'node:fs'
import path from 'node:path'
import type { PetModelLicenseInfo } from '../shared/pet-control'
import { logger } from './logger'

type AssetSidecarResolution =
  | { status: 'found'; filePath: string }
  | { status: 'missing' }
  | { status: 'ambiguous' }

const ASSET_SIDECAR_FILE_NAME = 'yuizaki-asset.json'
const ASSET_SIDECAR_MAX_BYTES = 32 * 1024
const ASSET_LICENSE_SPDX_MAX_LENGTH = 128
const ASSET_LICENSE_ATTRIBUTION_MAX_LENGTH = 500
const INVALID_ASSET_SIDECAR_MARKER = '{"schemaVersion":1,"license":null}'

const modelSidecarStem = (filePath: string): string => {
  const fileName = path.basename(filePath)
  return fileName.toLowerCase().endsWith('.model3.json')
    ? fileName.slice(0, -'.model3.json'.length)
    : path.basename(fileName, path.extname(fileName))
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hasOnlyKeys = (value: Record<string, unknown>, allowedKeys: readonly string[]): boolean =>
  Object.keys(value).every((key) => allowedKeys.includes(key))

const isSafeSpdxDeclaration = (value: string): boolean =>
  value.length <= ASSET_LICENSE_SPDX_MAX_LENGTH &&
  /^[A-Za-z0-9][A-Za-z0-9.+\-(): ]*$/.test(value)

export function resolveAssetSidecar(modelFilePath: string): AssetSidecarResolution {
  const modelDir = path.dirname(modelFilePath)
  const modelSpecificPath = path.join(modelDir, `${modelSidecarStem(modelFilePath)}.yuizaki-asset.json`)
  if (fs.existsSync(modelSpecificPath)) {
    return { status: 'found', filePath: modelSpecificPath }
  }

  const genericPath = path.join(modelDir, ASSET_SIDECAR_FILE_NAME)
  if (!fs.existsSync(genericPath)) {
    return { status: 'missing' }
  }

  try {
    const siblingModels = fs.readdirSync(modelDir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .filter((entry) => {
        const lowerName = entry.name.toLowerCase()
        return lowerName.endsWith('.model3.json') || lowerName.endsWith('.vrm')
      })
    return siblingModels.length === 1
      ? { status: 'found', filePath: genericPath }
      : { status: 'ambiguous' }
  } catch {
    return { status: 'ambiguous' }
  }
}

export function writeInvalidAssetSidecarMarker(targetPath: string): void {
  try {
    fs.writeFileSync(targetPath, INVALID_ASSET_SIDECAR_MARKER, { encoding: 'utf8', flag: 'wx' })
  } catch (error) {
    logger.warn('[PetModelCatalog] Optional invalid-license marker could not be written:', error)
  }
}

export function loadAssetLicense(modelFilePath: string): PetModelLicenseInfo {
  const resolution = resolveAssetSidecar(modelFilePath)
  if (resolution.status === 'missing') {
    return { status: 'missing' }
  }
  if (resolution.status === 'ambiguous') {
    return { status: 'invalid' }
  }
  const sidecarPath = resolution.filePath

  try {
    const stat = fs.lstatSync(sidecarPath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > ASSET_SIDECAR_MAX_BYTES) {
      return { status: 'invalid' }
    }

    const parsed: unknown = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'))
    if (!isPlainObject(parsed)) {
      return { status: 'invalid' }
    }
    const license = parsed['license']
    if (
      parsed['schemaVersion'] !== 1 ||
      !hasOnlyKeys(parsed, ['schemaVersion', 'license']) ||
      !isPlainObject(license) ||
      !hasOnlyKeys(license, ['spdx', 'redistributable', 'attribution'])
    ) {
      return { status: 'invalid' }
    }

    const spdx = typeof license['spdx'] === 'string' ? license['spdx'].trim() : ''
    const redistribution = license['redistributable']
    const hasAttribution = Object.prototype.hasOwnProperty.call(license, 'attribution')
    const rawAttribution = license['attribution']
    if (hasAttribution && typeof rawAttribution !== 'string') {
      return { status: 'invalid' }
    }
    const attribution = hasAttribution
      ? (rawAttribution as string).trim()
      : undefined
    if (
      !spdx ||
      !isSafeSpdxDeclaration(spdx) ||
      typeof redistribution !== 'boolean' ||
      (attribution !== undefined && (!attribution || attribution.length > ASSET_LICENSE_ATTRIBUTION_MAX_LENGTH))
    ) {
      return { status: 'invalid' }
    }

    return {
      status: 'declared',
      spdx,
      redistributable: redistribution,
      ...(attribution ? { attribution } : {}),
    }
  } catch {
    return { status: 'invalid' }
  }
}

export function copyOptionalAssetSidecar(sourceModelFile: string, targetDir: string): void {
  const resolution = resolveAssetSidecar(sourceModelFile)
  if (resolution.status === 'missing') {
    return
  }

  const targetName = resolution.status === 'found'
    ? path.basename(resolution.filePath)
    : ASSET_SIDECAR_FILE_NAME
  const targetPath = path.join(targetDir, targetName)
  if (resolution.status === 'ambiguous') {
    writeInvalidAssetSidecarMarker(targetPath)
    return
  }

  try {
    const stat = fs.lstatSync(resolution.filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > ASSET_SIDECAR_MAX_BYTES) {
      writeInvalidAssetSidecarMarker(targetPath)
      return
    }
    fs.copyFileSync(resolution.filePath, targetPath)
  } catch (error) {
    logger.warn('[PetModelCatalog] Optional model license sidecar could not be copied:', error)
    writeInvalidAssetSidecarMarker(targetPath)
  }
}
