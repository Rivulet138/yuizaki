import {
  PROJECT_ROOT,
  WRITABLE_RUNTIME,
  RESOURCE_LOCK_PATH,
  DEFAULT_SHERPA_ASSET_URL,
  DEFAULT_SHERPA_ONLINE_ASSET_URL,
  PYTHON_DIR,
  PYTHON_EXE,
  SHERPA_DIR,
  SHERPA_ONLINE_DIR,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_GENIE_ROOT,
  GENIE_CHARACTER_ROOT,
  GENIE_CHARACTER_METADATA_ROOT,
  SOULX_SERVICE_DIR,
  SOULX_MODEL_DIR,
  SOULX_PREPROCESS_DIR,
  SOULX_REFERENCE_DIR,
  readStoredSettings,
  huggingFaceRepoCachePaths,
  huggingFaceRepoLockPaths,
  normalizeGenieCharacter,
  genieCharacterDir,
  genieCharacterMetadataDir,
} from "./resource-manager-environment";
import {
  resourcePreparation,
  resourceProcesses,
  resourceCancellationRequests,
  resourceProgress,
  terminateProcessTree,
} from "./resource-manager-processes";

import fs from "node:fs";
import path from "node:path";
import { dialog } from "electron";
import type { PetModelCatalog } from "./pet-model-catalog";
import type {
  ManagedModelResourceId,
  ResourceCancelResult,
  ResourceCommandResult,
  ResourceRemovalResult,
  PetImportableModelType,
} from "../shared/resource-manager";
import {
  removeManagedResourceDirectory,
  validateManagedResourceRemovalTarget,
} from "./resource-manager-removal";
export {
  readResumableResourceDirectories,
  readResumableResourceDownload,
} from "./resource-manager-download-state";
export {
  isManagedResourceRemovalTarget,
  removeManagedResourceDirectory,
} from "./resource-manager-removal";
export {
  buildProcessTreeTerminationPlan,
  classifyResourceFailure,
  parseResourceProgressLine,
  type ResourceFailure,
  type ProcessTreeTerminationPlan,
} from "./resource-manager-policy";
import {
  buildManagedRemovalTargets,
  type ResourceRemovalPathContext,
} from "./resource-removal-targets";
import {
  RESOURCE_IDS,
  getModelResourceStatus,
} from "./resource-manager-preparation";
export {
  getModelResourceStatus,
  getModelResourceProgress,
  missingModelResources,
  prepareSoulxModels,
  prepareSherpaSenseVoice,
  prepareSherpaStreamingZipformer,
  prepareEmbeddingModel,
  prepareGenieTts,
  prepareModelResources,
} from "./resource-manager-preparation";

const ensureParentDir = (filePath: string): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
};

const copySoulxReferenceAudio = (
  sourcePath: string,
  speakerId = "0",
): string => {
  const resolvedSource = path.resolve(sourcePath);
  if (!fs.existsSync(resolvedSource) || !fs.statSync(resolvedSource).isFile()) {
    throw new Error(`Reference audio not found: ${resolvedSource}`);
  }
  const ext = path.extname(resolvedSource).toLowerCase();
  if (![".wav", ".mp3", ".flac", ".m4a"].includes(ext)) {
    throw new Error("Reference audio must be .wav, .mp3, .flac, or .m4a");
  }
  const targetPath = path.join(SOULX_REFERENCE_DIR, `${speakerId}${ext}`);
  ensureParentDir(targetPath);
  fs.copyFileSync(resolvedSource, targetPath);
  return targetPath;
};

export const pickLocalModelPath = async (
  modelType: PetImportableModelType,
): Promise<string | null> => {
  const result = await dialog.showOpenDialog({
    title:
      modelType === "live2d" ? "Select a Live2D model" : "Select a VRM model",
    properties:
      modelType === "live2d" ? ["openFile", "openDirectory"] : ["openFile"],
    filters:
      modelType === "live2d"
        ? [
            { name: "Live2D model", extensions: ["model3.json"] },
            { name: "All files", extensions: ["*"] },
          ]
        : [
            { name: "VRM model", extensions: ["vrm"] },
            { name: "All files", extensions: ["*"] },
          ],
  });

  return result.canceled ? null : (result.filePaths[0] ?? null);
};

const normalizeResourceIds = (
  requested: readonly ManagedModelResourceId[],
): ManagedModelResourceId[] =>
  [...new Set(requested)].filter((resourceId) => RESOURCE_IDS.has(resourceId));

export const cancelModelResources = (
  requested: readonly ManagedModelResourceId[],
  petModelCatalog: PetModelCatalog,
): ResourceCancelResult => {
  const cancelled: ManagedModelResourceId[] = [];
  for (const resourceId of normalizeResourceIds(requested)) {
    if (
      !resourcePreparation.has(resourceId) &&
      !resourceProcesses.has(resourceId)
    )
      continue;
    resourceCancellationRequests.add(resourceId);
    const progress = resourceProgress.get(resourceId);
    if (progress) {
      resourceProgress.set(resourceId, {
        ...progress,
        phase: "cancelling",
        message: "Cancelling resource download",
        updatedAt: new Date().toISOString(),
      });
    }
    const child = resourceProcesses.get(resourceId);
    if (child) terminateProcessTree(child);
    cancelled.push(resourceId);
  }
  return {
    success: true,
    cancelled,
    status: getModelResourceStatus(petModelCatalog),
  };
};

export const cancelAllModelResourceTasks = (): ManagedModelResourceId[] => {
  const active = normalizeResourceIds([
    ...resourcePreparation.keys(),
    ...resourceProcesses.keys(),
  ]);
  for (const resourceId of active) {
    resourceCancellationRequests.add(resourceId);
    const child = resourceProcesses.get(resourceId);
    if (child) terminateProcessTree(child);
  }
  return active;
};

const resourceRemovalPathContext: ResourceRemovalPathContext = {
  pythonCacheRoot:
    WRITABLE_RUNTIME?.cacheDir ?? path.join(PYTHON_DIR, ".cache"),
  sherpaDir: SHERPA_DIR,
  sherpaOnlineDir: SHERPA_ONLINE_DIR,
  genieRoot: DEFAULT_GENIE_ROOT,
  genieCharacterRoot: GENIE_CHARACTER_ROOT,
  genieCharacterMetadataRoot: GENIE_CHARACTER_METADATA_ROOT,
  soulxServiceDir: SOULX_SERVICE_DIR,
  soulxModelDir: SOULX_MODEL_DIR,
  soulxPreprocessDir: SOULX_PREPROCESS_DIR,
  defaultEmbeddingModel: DEFAULT_EMBEDDING_MODEL,
  normalizeGenieCharacter,
  genieCharacterDir,
  genieCharacterMetadataDir,
  huggingFaceRepoCachePaths,
  huggingFaceRepoLockPaths,
};

export const removeModelResources = (
  requested: readonly ManagedModelResourceId[],
  petModelCatalog: PetModelCatalog,
): ResourceRemovalResult => {
  const resourceIds = normalizeResourceIds(requested);
  const activeResources = resourceIds.filter(
    (resourceId) =>
      resourcePreparation.has(resourceId) || resourceProcesses.has(resourceId),
  );
  if (activeResources.length > 0) {
    return {
      success: false,
      message: "Cancel active downloads before permanent removal",
      removed: [],
      failed: activeResources.map((resourceId) => ({
        resourceId,
        reason: "download_active",
      })),
      reclaimedBytes: 0,
      status: getModelResourceStatus(petModelCatalog),
    };
  }

  const settings = readStoredSettings();
  const targets = new Map(
    resourceIds.map((resourceId) => [
      resourceId,
      buildManagedRemovalTargets(
        resourceId,
        settings,
        resourceRemovalPathContext,
      ),
    ]),
  );
  const invalidResources = resourceIds.flatMap((resourceId) => {
    const reason = (targets.get(resourceId) ?? [])
      .map(({ targetPath, managedRoot }) =>
        validateManagedResourceRemovalTarget(targetPath, managedRoot),
      )
      .find((value): value is string => Boolean(value));
    return reason ? [{ resourceId, reason }] : [];
  });
  if (invalidResources.length > 0) {
    return {
      success: false,
      message: "Resource removal path validation failed",
      removed: [],
      failed: invalidResources,
      reclaimedBytes: 0,
      status: getModelResourceStatus(petModelCatalog),
    };
  }

  const removed: ManagedModelResourceId[] = [];
  const failed: ResourceRemovalResult["failed"] = [];
  let reclaimedBytes = 0;
  for (const resourceId of resourceIds) {
    try {
      for (const { targetPath, managedRoot } of targets.get(resourceId) ?? []) {
        reclaimedBytes += removeManagedResourceDirectory(
          targetPath,
          managedRoot,
        );
      }
      removed.push(resourceId);
    } catch (error) {
      failed.push({
        resourceId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    success: failed.length === 0,
    message:
      failed.length === 0
        ? `Permanently removed ${removed.length} model resources`
        : "Some model resources could not be removed",
    removed,
    failed,
    reclaimedBytes,
    status: getModelResourceStatus(petModelCatalog),
  };
};

export const importSoulxReferenceAudio = async (
  petModelCatalog: PetModelCatalog,
  speakerId = "0",
): Promise<ResourceCommandResult> => {
  const result = await dialog.showOpenDialog({
    title: "Select SoulX reference audio",
    filters: [
      { name: "Audio files", extensions: ["wav", "mp3", "flac", "m4a"] },
      { name: "All files", extensions: ["*"] },
    ],
    properties: ["openFile"],
  });

  if (result.canceled || result.filePaths.length === 0) {
    const status = getModelResourceStatus(petModelCatalog);
    return {
      success: false,
      message: "Reference audio selection was canceled",
      errorCode: "cancelled",
      retryable: false,
      stdout: [],
      stderr: [],
      status,
    };
  }

  const copiedPath = copySoulxReferenceAudio(
    result.filePaths[0] ?? "",
    speakerId,
  );
  return {
    success: true,
    message: `Reference audio imported: ${copiedPath}`,
    errorCode: null,
    retryable: false,
    stdout: [copiedPath],
    stderr: [],
    status: getModelResourceStatus(petModelCatalog),
  };
};

export const resourceManagerPaths = {
  projectRoot: PROJECT_ROOT,
  pythonExe: PYTHON_EXE,
  sherpaAssetUrl: DEFAULT_SHERPA_ASSET_URL,
  sherpaOnlineAssetUrl: DEFAULT_SHERPA_ONLINE_ASSET_URL,
  soulxReferenceDir: SOULX_REFERENCE_DIR,
  resourceLockPath: RESOURCE_LOCK_PATH,
};
