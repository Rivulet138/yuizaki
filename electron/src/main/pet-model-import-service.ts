import fs from 'node:fs'
import path from 'node:path'
import type { PetModelDefinition } from '../shared/pet-control'
import { copyOptionalAssetSidecar } from './pet-model-license'
import { extractZipSafely, isPathInsideRealBase } from './pet-model-archive'
import { collectFilesBySuffix } from './pet-model-file-scanner'
import { parseLive2DModelConfig, validateLive2DModelFile } from './pet-model-live2d-validator'

export const USER_LIVE2D_ASSET_PREFIX = '/api/pet/assets/live2d/'
export const USER_VRM_ASSET_PREFIX = '/api/pet/assets/vrm/'

export interface LocalModelDirectory {
  rootDir: string
  removePath: string
}

export interface PetModelImportServiceOptions {
  live2dRootDir: string
  vrmRootDir: string
  getModels: () => PetModelDefinition[]
  refresh: () => void
  localModelDirs: Map<string, LocalModelDirectory>
}

const toPosixPath = (inputPath: string): string => inputPath.replace(/\\/g, '/')
const encodeAssetPath = (inputPath: string): string =>
  toPosixPath(inputPath).split('/').map((part) => encodeURIComponent(part)).join('/')
const basenameWithoutExt = (filePath: string): string =>
  path.basename(filePath, path.extname(filePath))
const isZipArchivePath = (filePath: string): boolean =>
  path.extname(filePath).toLowerCase() === '.zip'
const sanitizeImportFolderName = (value: string): string =>
  value
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'model'

const realpathOrNull = (inputPath: string): string | null => {
  try {
    return fs.realpathSync.native(inputPath)
  } catch {
    return null
  }
}

export class PetModelImportService {
  constructor(private readonly options: PetModelImportServiceOptions) {}

  async importLocalLive2dModel(sourcePath: string): Promise<PetModelDefinition> {
    const previousLocalIds = new Set(
      this.options.getModels()
        .filter((model) => model.source === 'local' && model.type === 'live2d')
        .map((model) => model.id),
    )
    const source = path.resolve(String(sourcePath || '').trim())
    if (!source || !fs.existsSync(source)) {
      throw new Error('Local model path does not exist')
    }

    const stat = fs.statSync(source)
    if (!stat.isDirectory() && !stat.isFile()) {
      throw new Error('Choose a Live2D .model3.json file, model folder, or .zip archive')
    }

    let importedModelFile: string
    let createdTargetDir: string | null = null

    if (stat.isFile() && isZipArchivePath(source)) {
      const targetDir = this.resolveUniqueImportTarget(this.options.live2dRootDir, basenameWithoutExt(source))
      createdTargetDir = targetDir
      fs.mkdirSync(targetDir, { recursive: true })
      try {
        await extractZipSafely(source, targetDir)
        importedModelFile = this.findFirstModelFile(targetDir)
      } catch (error) {
        fs.rmSync(targetDir, { recursive: true, force: true })
        const importError = new Error(
          `Failed to import Live2D archive: ${error instanceof Error ? error.message : String(error)}`,
        )
        ;(importError as Error & { cause?: unknown }).cause = error
        throw importError
      }
    } else {
      const modelFile = stat.isDirectory() ? this.findFirstModelFile(source) : source
      if (!modelFile.toLowerCase().endsWith('.model3.json')) {
        throw new Error('Choose a Live2D .model3.json file, model folder, or .zip archive')
      }

      const sourceDir = path.dirname(modelFile)
      const relativeToUserRoot = path.relative(this.options.live2dRootDir, sourceDir)
      const sourceAlreadyManaged =
        relativeToUserRoot === '' ||
        (!relativeToUserRoot.startsWith('..') && !path.isAbsolute(relativeToUserRoot))

      importedModelFile = modelFile
      if (!sourceAlreadyManaged) {
        const targetDir = this.resolveUniqueImportTarget(this.options.live2dRootDir, path.basename(sourceDir))
        createdTargetDir = targetDir
        fs.cpSync(sourceDir, targetDir, { recursive: true })
        importedModelFile = path.join(targetDir, path.basename(modelFile))
      }
    }

    try {
      const importedConfig = parseLive2DModelConfig(importedModelFile)
      validateLive2DModelFile(importedModelFile, this.options.live2dRootDir, importedConfig)
      this.options.refresh()
      return this.findImportedLocalModel('live2d', previousLocalIds)
        ?? this.requireImportedLocalModel(importedModelFile, this.options.live2dRootDir, USER_LIVE2D_ASSET_PREFIX)
    } catch (error) {
      if (createdTargetDir) {
        fs.rmSync(createdTargetDir, { recursive: true, force: true })
        this.options.refresh()
      }
      throw error
    }
  }

  importLocalVrmModel(sourcePath: string): PetModelDefinition {
    const previousLocalIds = new Set(
      this.options.getModels()
        .filter((model) => model.source === 'local' && model.type === 'vrm')
        .map((model) => model.id),
    )
    const source = path.resolve(String(sourcePath || '').trim())
    if (!source || !fs.existsSync(source)) {
      throw new Error('Local VRM path does not exist')
    }

    const stat = fs.statSync(source)
    const vrmFile = stat.isDirectory() ? this.findFirstVrmFile(source) : source
    if (!vrmFile.toLowerCase().endsWith('.vrm')) {
      throw new Error('Choose a .vrm file or a folder containing one')
    }

    const sourceDir = stat.isDirectory() ? source : path.dirname(source)
    const relativeToUserRoot = path.relative(this.options.vrmRootDir, sourceDir)
    const sourceAlreadyManaged =
      relativeToUserRoot === '' ||
      (!relativeToUserRoot.startsWith('..') && !path.isAbsolute(relativeToUserRoot))

    let importedModelFile = vrmFile
    let createdTargetDir: string | null = null
    if (!sourceAlreadyManaged) {
      const targetDir = this.resolveUniqueImportTarget(
        this.options.vrmRootDir,
        stat.isDirectory() ? path.basename(sourceDir) : basenameWithoutExt(vrmFile),
      )
      createdTargetDir = targetDir
      try {
        fs.mkdirSync(targetDir, { recursive: true })
        if (stat.isDirectory()) {
          fs.cpSync(sourceDir, targetDir, { recursive: true })
          importedModelFile = path.join(targetDir, path.relative(sourceDir, vrmFile))
        } else {
          importedModelFile = path.join(targetDir, path.basename(vrmFile))
          fs.copyFileSync(vrmFile, importedModelFile)
          copyOptionalAssetSidecar(vrmFile, targetDir)
        }
      } catch (error) {
        fs.rmSync(targetDir, { recursive: true, force: true })
        throw error
      }
    }

    try {
      this.options.refresh()
      return this.findImportedLocalModel('vrm', previousLocalIds)
        ?? this.requireImportedLocalModel(importedModelFile, this.options.vrmRootDir, USER_VRM_ASSET_PREFIX)
    } catch (error) {
      if (createdTargetDir) {
        fs.rmSync(createdTargetDir, { recursive: true, force: true })
        this.options.refresh()
      }
      throw error
    }
  }

  removeLocalModel(modelId: string): boolean {
    const localModel = this.options.localModelDirs.get(modelId)
    if (!localModel) {
      return false
    }

    const linkStatus = (() => {
      try {
        return fs.lstatSync(localModel.removePath)
      } catch {
        return null
      }
    })()
    const realRoot = realpathOrNull(localModel.rootDir)
    const realLocalDir = realpathOrNull(localModel.removePath)
    if (!linkStatus || linkStatus.isSymbolicLink() || !realRoot || !realLocalDir || !isPathInsideRealBase(realRoot, realLocalDir)) {
      return false
    }

    fs.rmSync(realLocalDir, { recursive: true, force: true })
    this.options.refresh()
    return true
  }

  getManagedRelativePath(rootDir: string, filePath: string): string {
    const resolvedRootDir = realpathOrNull(rootDir) ?? path.resolve(rootDir)
    const resolvedFilePath = realpathOrNull(filePath) ?? path.resolve(filePath)
    const relativePath = path.relative(resolvedRootDir, resolvedFilePath)
    if (!relativePath || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
      throw new Error(`Managed model path escaped root: ${resolvedFilePath}`)
    }
    return toPosixPath(relativePath)
  }

  resolveLocalRemovalPath(modelFilePath: string, rootDir: string): string {
    const modelDir = path.dirname(modelFilePath)
    const resolvedModelDir = realpathOrNull(modelDir) ?? path.resolve(modelDir)
    const resolvedRootDir = realpathOrNull(rootDir) ?? path.resolve(rootDir)
    return resolvedModelDir === resolvedRootDir ? modelFilePath : modelDir
  }

  private findFirstModelFile(rootDir: string): string {
    const [modelFile] = collectFilesBySuffix(rootDir, '.model3.json')
    if (!modelFile) {
      throw new Error('No .model3.json file found in the selected folder')
    }
    return modelFile
  }

  private findFirstVrmFile(rootDir: string): string {
    const [vrmFile] = collectFilesBySuffix(rootDir, '.vrm')
    if (!vrmFile) {
      throw new Error('No .vrm file found in the selected folder')
    }
    return vrmFile
  }

  private resolveUniqueImportTarget(rootDir: string, sourceFolderName: string): string {
    const baseName = sanitizeImportFolderName(sourceFolderName)
    let candidate = path.join(rootDir, baseName)
    let index = 1
    while (fs.existsSync(candidate)) {
      index += 1
      candidate = path.join(rootDir, `${baseName}-${index}`)
    }
    return candidate
  }

  private requireImportedLocalModel(
    modelFilePath: string,
    rootDir: string,
    assetPrefix: string,
  ): PetModelDefinition {
    const relativeModelPath = this.getManagedRelativePath(rootDir, modelFilePath)
    const assetPath = `${assetPrefix}${encodeAssetPath(relativeModelPath)}`
    const model = this.options.getModels().find((item) => item.assetPath === assetPath)
      ?? this.options.getModels().find((item) => (
        item.source === 'local' &&
        item.assetPath.startsWith(assetPrefix) &&
        toPosixPath(decodeURIComponent(item.assetPath.replace(assetPrefix, ''))) === relativeModelPath
      ))
    if (!model) {
      throw new Error('Imported model was copied, but it could not be indexed')
    }
    return model
  }

  private findImportedLocalModel(
    modelType: PetModelDefinition['type'],
    previousIds: Set<string>,
  ): PetModelDefinition | null {
    return this.options.getModels().find((item) => (
      item.source === 'local' &&
      item.type === modelType &&
      !previousIds.has(item.id)
    )) ?? null
  }


}
