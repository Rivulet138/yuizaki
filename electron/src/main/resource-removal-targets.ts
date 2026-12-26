import path from 'node:path'
import type { ManagedModelResourceId } from '../shared/resource-manager'

type StoredSettings = {
  memory?: { embedding_model?: string }
  tts?: { genie_character?: string }
}

export type ManagedRemovalTarget = {
  targetPath: string
  managedRoot: string
}

export interface ResourceRemovalPathContext {
  pythonCacheRoot: string
  sherpaDir: string
  sherpaOnlineDir: string
  genieRoot: string
  genieCharacterRoot: string
  genieCharacterMetadataRoot: string
  soulxServiceDir: string
  soulxModelDir: string
  soulxPreprocessDir: string
  defaultEmbeddingModel: string
  normalizeGenieCharacter(value: string | undefined): string
  genieCharacterDir(character: string): string
  genieCharacterMetadataDir(character: string): string
  huggingFaceRepoCachePaths(repoId: string): string[]
  huggingFaceRepoLockPaths(repoId: string): string[]
}

const embeddingRemovalTargets = (
  modelName: string,
  context: ResourceRemovalPathContext,
): ManagedRemovalTarget[] =>
  [...context.huggingFaceRepoCachePaths(modelName), ...context.huggingFaceRepoLockPaths(modelName)]
    .map((targetPath) => ({ managedRoot: path.dirname(targetPath), targetPath }))

const genieRemovalTargets = (
  character: string,
  context: ResourceRemovalPathContext,
): ManagedRemovalTarget[] => {
  const targets: ManagedRemovalTarget[] = [
    { targetPath: context.genieRoot, managedRoot: context.pythonCacheRoot },
    { targetPath: context.genieCharacterDir(character), managedRoot: context.genieCharacterRoot },
    {
      targetPath: context.genieCharacterMetadataDir(character),
      managedRoot: context.genieCharacterMetadataRoot,
    },
  ]
  targets.push(...context.huggingFaceRepoCachePaths('High-Logic/Genie').map((targetPath) => ({
    managedRoot: path.dirname(targetPath),
    targetPath,
  })))
  targets.push(...context.huggingFaceRepoLockPaths('High-Logic/Genie').map((targetPath) => ({
    managedRoot: path.dirname(targetPath),
    targetPath,
  })))
  return targets
}

export const buildManagedRemovalTargets = (
  resourceId: ManagedModelResourceId,
  settings: StoredSettings,
  context: ResourceRemovalPathContext,
): ManagedRemovalTarget[] => {
  if (resourceId === 'sherpa') return [{ targetPath: context.sherpaDir, managedRoot: context.pythonCacheRoot }]
  if (resourceId === 'sherpa_online') {
    return [{ targetPath: context.sherpaOnlineDir, managedRoot: context.pythonCacheRoot }]
  }
  if (resourceId === 'embedding') {
    return embeddingRemovalTargets(
      settings.memory?.embedding_model?.trim() || context.defaultEmbeddingModel,
      context,
    )
  }
  if (resourceId === 'tts') {
    return genieRemovalTargets(context.normalizeGenieCharacter(settings.tts?.genie_character), context)
  }
  const soulxModelsRoot = path.join(context.soulxServiceDir, 'models')
  return [
    { targetPath: context.soulxModelDir, managedRoot: soulxModelsRoot },
    { targetPath: context.soulxPreprocessDir, managedRoot: soulxModelsRoot },
  ]
}
