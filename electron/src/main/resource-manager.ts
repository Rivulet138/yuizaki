import {
  PROJECT_ROOT,
  WRITABLE_RUNTIME,
  RESOURCE_LOCK_PATH,
  lockedSource,
  DEFAULT_SHERPA_ASSET_URL,
  DEFAULT_SHERPA_SHA256,
  DEFAULT_SHERPA_ONLINE_ASSET_URL,
  DEFAULT_SHERPA_ONLINE_SHA256,
  PYTHON_DIR,
  PYTHON_EXE,
  SHERPA_DIR,
  SHERPA_ONLINE_DIR,
  HF_CACHE_ROOT,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_GENIE_DATA_DIR,
  DEFAULT_GENIE_ROOT,
  GENIE_CHARACTER_ROOT,
  GENIE_CHARACTER_METADATA_ROOT,
  SOULX_SERVICE_DIR,
  SOULX_DOWNLOAD_SCRIPT,
  SOULX_MODEL_DIR,
  SOULX_PREPROCESS_DIR,
  SOULX_REFERENCE_DIR,
  ensureWritableSoulxService,
  readStoredSettings,
  huggingFaceRepoCachePaths,
  huggingFaceRepoLockPaths,
  normalizeGenieCharacter,
  normalizeGenieModelDir,
  genieCharacterDir,
  genieCharacterMetadataDir,
} from "./resource-manager-environment";
import {
  type CommandExecution,
  resourcePreparation,
  resourceProcesses,
  resourceCancellationRequests,
  resourceProgress,
  beginResourceProgress,
  terminateProcessTree,
  runCommand,
  ensurePythonModule,
} from "./resource-manager-processes";
import {
  resumableResourceDownloads,
  buildSoulxStatus,
  buildSherpaStatus,
  buildSherpaOnlineStatus,
  buildEmbeddingStatus,
  buildTtsStatus,
} from "./resource-manager-status";

import fs from "node:fs";
import path from "node:path";
import { dialog } from "electron";
import type { PetModelCatalog } from "./pet-model-catalog";
import type {
  ModelResourceStatusPayload,
  ManagedModelResourceId,
  ResourceCancelResult,
  ResourceCommandResult,
  ResourceProgressSnapshot,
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
import { classifyResourceFailure } from "./resource-manager-policy";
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

const RESOURCE_IDS = new Set<ManagedModelResourceId>([
  "soulx",
  "sherpa",
  "sherpa_online",
  "embedding",
  "tts",
]);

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

const buildResult = (
  execution: CommandExecution,
  status: ModelResourceStatusPayload,
  successMessage: string,
): ResourceCommandResult => {
  const detail =
    execution.stderr[execution.stderr.length - 1] || execution.message;
  const failure = execution.success
    ? null
    : classifyResourceFailure(
        `${execution.stderr.join("\n")}\n${execution.stdout.join("\n")}\n${execution.message}`,
        execution.cancelled,
      );
  return {
    success: execution.success,
    message: execution.success ? successMessage : failure?.message || detail,
    errorCode: failure?.errorCode ?? null,
    retryable: failure?.retryable ?? false,
    stdout: execution.stdout,
    stderr: execution.stderr,
    status,
  };
};

export const getModelResourceStatus = (
  petModelCatalog: PetModelCatalog,
): ModelResourceStatusPayload => {
  const settings = readStoredSettings();
  const embedding = buildEmbeddingStatus(settings);
  const tts = buildTtsStatus(settings);
  return {
    modelRoots: petModelCatalog.getLocalModelRoots(),
    localCounts: petModelCatalog.getLocalModelCounts(),
    soulx: buildSoulxStatus(settings),
    sherpa: buildSherpaStatus(settings),
    sherpaOnline: buildSherpaOnlineStatus(settings),
    embedding,
    tts,
    activeDownloads: [...resourceProgress.values()].map((progress) => ({
      ...progress,
    })),
    resumableDownloads: resumableResourceDownloads(embedding, tts),
  };
};

export const getModelResourceProgress = (): ResourceProgressSnapshot => ({
  activeDownloads: [...resourceProgress.values()].map((progress) => ({
    ...progress,
  })),
});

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

const runPrepareSoulxModels = async (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  try {
    ensureWritableSoulxService();
  } catch (error) {
    return buildResult(
      {
        success: false,
        cancelled: false,
        code: 1,
        stdout: [],
        stderr: [],
        message: error instanceof Error ? error.message : String(error),
      },
      getModelResourceStatus(petModelCatalog),
      "SoulX service directory is not writable",
    );
  }
  const install = await ensurePythonModule(
    "huggingface_hub",
    "huggingface_hub",
    "soulx",
  );
  if (install && !install.success) {
    return buildResult(
      install,
      getModelResourceStatus(petModelCatalog),
      "huggingface_hub installed",
    );
  }

  const singerSource = lockedSource("soulx", 0);
  const preprocessSource = lockedSource("soulx", 1);
  const execution = await runCommand(
    PYTHON_EXE,
    [
      SOULX_DOWNLOAD_SCRIPT,
      "--models-dir",
      path.join(SOULX_SERVICE_DIR, "models"),
      "--references-dir",
      SOULX_REFERENCE_DIR,
      "--lock-path",
      RESOURCE_LOCK_PATH,
      "--singer-revision",
      singerSource.revision ?? "",
      "--preprocess-revision",
      preprocessSource.revision ?? "",
    ],
    {
      cwd: SOULX_SERVICE_DIR,
      resourceId: "soulx",
      env: {
        PYTHONIOENCODING: "utf-8",
      },
    },
  );
  return buildResult(
    execution,
    getModelResourceStatus(petModelCatalog),
    "SoulX model assets are ready",
  );
};

const runPrepareSherpaSenseVoice = async (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const install = await ensurePythonModule(
    "sherpa_onnx",
    "sherpa-onnx>=1.13.6,<2",
    "sherpa",
  );
  if (install && !install.success) {
    return buildResult(
      install,
      getModelResourceStatus(petModelCatalog),
      "sherpa-onnx installed",
    );
  }
  const scriptPath = path.join(
    PYTHON_DIR,
    "scripts",
    "download_sherpa_sensevoice.py",
  );
  const execution = await runCommand(
    PYTHON_EXE,
    [
      scriptPath,
      "--asset-url",
      DEFAULT_SHERPA_ASSET_URL,
      "--sha256",
      DEFAULT_SHERPA_SHA256,
    ],
    {
      cwd: PYTHON_DIR,
      resourceId: "sherpa",
      env: {
        PYTHONIOENCODING: "utf-8",
      },
    },
  );
  return buildResult(
    execution,
    getModelResourceStatus(petModelCatalog),
    "Sherpa SenseVoice assets are ready",
  );
};

const runPrepareSherpaStreamingZipformer = async (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const install = await ensurePythonModule(
    "sherpa_onnx",
    "sherpa-onnx>=1.13.6,<2",
    "sherpa_online",
  );
  if (install && !install.success) {
    return buildResult(
      install,
      getModelResourceStatus(petModelCatalog),
      "sherpa-onnx installed",
    );
  }
  const scriptPath = path.join(
    PYTHON_DIR,
    "scripts",
    "download_sherpa_streaming_zipformer.py",
  );
  const execution = await runCommand(
    PYTHON_EXE,
    [
      scriptPath,
      "--asset-url",
      DEFAULT_SHERPA_ONLINE_ASSET_URL,
      "--sha256",
      DEFAULT_SHERPA_ONLINE_SHA256,
    ],
    {
      cwd: PYTHON_DIR,
      resourceId: "sherpa_online",
      env: {
        PYTHONIOENCODING: "utf-8",
      },
    },
  );
  return buildResult(
    execution,
    getModelResourceStatus(petModelCatalog),
    "Sherpa streaming Zipformer2 CTC assets are validated and ready",
  );
};

const runPrepareEmbeddingModel = async (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const settings = readStoredSettings();
  const modelName =
    settings.memory?.embedding_model?.trim() || DEFAULT_EMBEDDING_MODEL;
  const scriptPath = path.join(
    PYTHON_DIR,
    "scripts",
    "prefetch_embedding_model.py",
  );
  const args = [scriptPath, "--model", modelName];
  if (modelName === DEFAULT_EMBEDDING_MODEL) {
    args.push("--revision", lockedSource("embedding").revision ?? "");
  }
  const execution = await runCommand(PYTHON_EXE, args, {
    cwd: PYTHON_DIR,
    resourceId: "embedding",
    env: {
      PYTHONIOENCODING: "utf-8",
      HF_HOME: HF_CACHE_ROOT,
      SENTENCE_TRANSFORMERS_HOME: HF_CACHE_ROOT,
    },
  });
  return buildResult(
    execution,
    getModelResourceStatus(petModelCatalog),
    "Embedding model is ready",
  );
};

const runPrepareGenieTts = async (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const install = await ensurePythonModule(
    "genie_tts",
    "genie-tts==2.0.2",
    "tts",
  );
  if (install && !install.success) {
    return buildResult(
      install,
      getModelResourceStatus(petModelCatalog),
      "Genie TTS package installation failed",
    );
  }
  const settings = readStoredSettings();
  const character = normalizeGenieCharacter(settings.tts?.genie_character);
  const language = settings.tts?.lang?.trim() || "ja";
  const configuredModelDir = normalizeGenieModelDir(
    settings.tts?.genie_model_dir,
  );
  const scriptPath = path.join(PYTHON_DIR, "scripts", "prefetch_genie_tts.py");
  const args = [
    scriptPath,
    "--character",
    character,
    "--language",
    language,
    "--revision",
    lockedSource("tts").revision ?? "",
    "--genie-data-dir",
    DEFAULT_GENIE_DATA_DIR,
    "--workspace-root",
    WRITABLE_RUNTIME?.genieWorkspaceRoot ?? PYTHON_DIR,
  ];
  if (configuredModelDir) {
    args.push("--model-dir", configuredModelDir);
  }
  const execution = await runCommand(PYTHON_EXE, args, {
    cwd: PYTHON_DIR,
    resourceId: "tts",
    env: {
      PYTHONIOENCODING: "utf-8",
      GENIE_DATA_DIR: DEFAULT_GENIE_DATA_DIR,
      HF_HOME: HF_CACHE_ROOT,
      HF_HUB_CACHE: path.join(HF_CACHE_ROOT, "hub"),
    },
  });
  return buildResult(
    execution,
    getModelResourceStatus(petModelCatalog),
    "Genie TTS assets are ready",
  );
};

export const missingModelResources = (
  status: ModelResourceStatusPayload,
  requested: readonly ManagedModelResourceId[],
): ManagedModelResourceId[] => {
  const ready: Record<ManagedModelResourceId, boolean> = {
    soulx: status.soulx.ready,
    sherpa: status.sherpa.ready,
    sherpa_online: status.sherpaOnline.ready,
    embedding: status.embedding.ready,
    tts: status.tts.ready,
  };
  return [...new Set(requested)].filter(
    (resourceId) => RESOURCE_IDS.has(resourceId) && !ready[resourceId],
  );
};

const prepareModelResource = (
  resourceId: ManagedModelResourceId,
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const current = resourcePreparation.get(resourceId);
  if (current) return current;

  beginResourceProgress(resourceId);
  const task = (() => {
    if (resourceId === "soulx") return runPrepareSoulxModels(petModelCatalog);
    if (resourceId === "sherpa")
      return runPrepareSherpaSenseVoice(petModelCatalog);
    if (resourceId === "sherpa_online")
      return runPrepareSherpaStreamingZipformer(petModelCatalog);
    if (resourceId === "embedding")
      return runPrepareEmbeddingModel(petModelCatalog);
    return runPrepareGenieTts(petModelCatalog);
  })().finally(() => {
    resourcePreparation.delete(resourceId);
    resourceProgress.delete(resourceId);
    resourceCancellationRequests.delete(resourceId);
  });
  resourcePreparation.set(resourceId, task);
  return task;
};

export const prepareSoulxModels = (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> =>
  prepareModelResource("soulx", petModelCatalog);

export const prepareSherpaSenseVoice = (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> =>
  prepareModelResource("sherpa", petModelCatalog);

export const prepareSherpaStreamingZipformer = (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> =>
  prepareModelResource("sherpa_online", petModelCatalog);

export const prepareEmbeddingModel = (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> =>
  prepareModelResource("embedding", petModelCatalog);

export const prepareGenieTts = (
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> =>
  prepareModelResource("tts", petModelCatalog);

export const prepareModelResources = async (
  requested: readonly ManagedModelResourceId[],
  petModelCatalog: PetModelCatalog,
): Promise<ResourceCommandResult> => {
  const status = getModelResourceStatus(petModelCatalog);
  const missing = missingModelResources(status, requested);
  if (missing.length === 0) {
    return {
      success: true,
      message: "Selected model resources are ready",
      errorCode: null,
      retryable: false,
      stdout: [],
      stderr: [],
      status,
    };
  }

  const stdout: string[] = [];
  const stderr: string[] = [];
  for (const resourceId of missing) {
    const result = await prepareModelResource(resourceId, petModelCatalog);
    stdout.push(...result.stdout);
    stderr.push(...result.stderr);
    if (!result.success) {
      return { ...result, stdout, stderr };
    }
  }
  return {
    success: true,
    message: `Prepared ${missing.length} model resource${missing.length === 1 ? "" : "s"}`,
    errorCode: null,
    retryable: false,
    stdout,
    stderr,
    status: getModelResourceStatus(petModelCatalog),
  };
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
