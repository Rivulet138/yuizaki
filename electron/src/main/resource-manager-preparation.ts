import path from "node:path";

import {
  WRITABLE_RUNTIME,
  RESOURCE_LOCK_PATH,
  lockedSource,
  DEFAULT_SHERPA_ASSET_URL,
  DEFAULT_SHERPA_SHA256,
  DEFAULT_SHERPA_ONLINE_ASSET_URL,
  DEFAULT_SHERPA_ONLINE_SHA256,
  PYTHON_DIR,
  PYTHON_EXE,
  HF_CACHE_ROOT,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_GENIE_DATA_DIR,
  SOULX_SERVICE_DIR,
  SOULX_REFERENCE_DIR,
  SOULX_DOWNLOAD_SCRIPT,
  ensureWritableSoulxService,
  readStoredSettings,
  normalizeGenieCharacter,
  normalizeGenieModelDir,
} from "./resource-manager-environment";
import {
  type CommandExecution,
  resourcePreparation,
  resourceProgress,
  resourceCancellationRequests,
  beginResourceProgress,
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
import { classifyResourceFailure } from "./resource-manager-policy";
import type { PetModelCatalog } from "./pet-model-catalog";
import type {
  ModelResourceStatusPayload,
  ManagedModelResourceId,
  ResourceCommandResult,
  ResourceProgressSnapshot,
} from "../shared/resource-manager";

export const RESOURCE_IDS = new Set<ManagedModelResourceId>([
  "soulx",
  "sherpa",
  "sherpa_online",
  "embedding",
  "tts",
]);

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
