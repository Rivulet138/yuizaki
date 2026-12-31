import fs from "node:fs";
import path from "node:path";
import type {
  EmbeddingResourceStatus,
  TtsResourceStatus,
  ResumableResourceDownload,
  SoulxResourceStatus,
  SherpaResourceStatus,
} from "../shared/resource-manager";
import {
  readResumableResourceDirectories,
  readResumableResourceDownload,
} from "./resource-manager-download-state";
import { hasCurrentSherpaOnlineValidation } from "./resource-manager-validation";
import {
  type StoredSettings,
  lockedResource,
  resourceMetadata,
  DEFAULT_SHERPA_ASSET_URL,
  DEFAULT_SHERPA_ONLINE_ASSET_URL,
  PYTHON_DIR,
  DEFAULT_SHERPA_MODEL_PATH,
  DEFAULT_SHERPA_TOKENS_PATH,
  SHERPA_PARTIAL_ARCHIVE_PATH,
  DEFAULT_SHERPA_ONLINE_MODEL_PATH,
  DEFAULT_SHERPA_ONLINE_TOKENS_PATH,
  SHERPA_ONLINE_PARTIAL_ARCHIVE_PATH,
  HF_CACHE_ROOT,
  DEFAULT_EMBEDDING_MODEL,
  genieDataDir,
  SOULX_SERVICE_DIR,
  SOULX_LAUNCHER,
  SOULX_PREPROCESS_DIR,
  SOULX_REFERENCE_DIR,
  SOULX_CHECKPOINT_CANDIDATES,
  huggingFaceRepoCachePaths,
  normalizeGenieCharacter,
  normalizeGenieModelDir,
  genieCharacterDir,
  genieCharacterMetadataDir,
} from "./resource-manager-environment";
import {
  resourcePreparation,
  resourceProcesses,
} from "./resource-manager-processes";

const buildSummary = (
  checks: Array<[boolean, string]>,
): {
  state: "missing" | "partial" | "ready";
  message: string;
  details: string[];
  ready: boolean;
} => {
  const details = checks.filter(([ok]) => !ok).map(([, message]) => message);
  if (details.length === 0) {
    return {
      ready: true,
      state: "ready",
      message: "Ready",
      details: [],
    };
  }
  if (details.length === checks.length) {
    return {
      ready: false,
      state: "missing",
      message: "Missing required assets",
      details,
    };
  }
  return {
    ready: false,
    state: "partial",
    message: "Partially prepared",
    details,
  };
};

export const resumableResourceDownloads = (
  embedding: EmbeddingResourceStatus,
  tts: TtsResourceStatus,
): ResumableResourceDownload[] => {
  const downloads = (
    [
      ["sherpa", SHERPA_PARTIAL_ARCHIVE_PATH],
      ["sherpa_online", SHERPA_ONLINE_PARTIAL_ARCHIVE_PATH],
    ] as const
  ).flatMap(([resourceId, partialPath]) => {
    if (
      resourcePreparation.has(resourceId) ||
      resourceProcesses.has(resourceId)
    )
      return [];
    const state = readResumableResourceDownload(
      resourceId,
      partialPath,
      lockedResource(resourceId).downloadBytes,
    );
    return state ? [state] : [];
  });

  if (
    !embedding.ready &&
    !resourcePreparation.has("embedding") &&
    !resourceProcesses.has("embedding")
  ) {
    const state = readResumableResourceDirectories(
      "embedding",
      huggingFaceRepoCachePaths(embedding.modelName),
    );
    if (state) downloads.push(state);
  }
  if (
    !tts.ready &&
    !resourcePreparation.has("tts") &&
    !resourceProcesses.has("tts")
  ) {
    const state = readResumableResourceDirectories("tts", [
      path.dirname(genieDataDir()),
      genieCharacterDir(tts.character),
      genieCharacterMetadataDir(tts.character),
      ...huggingFaceRepoCachePaths("High-Logic/Genie"),
    ]);
    if (state) downloads.push(state);
  }
  return downloads;
};

const resolveBackendRelativePath = (
  value: string | undefined,
  fallback: string,
): string => {
  const trimmed = String(value || "").trim();
  if (!trimmed) {
    return fallback;
  }
  return path.isAbsolute(trimmed) ? trimmed : path.join(PYTHON_DIR, trimmed);
};

const resolveEmbeddingSnapshot = (modelName: string): string | null => {
  const repoCacheName = `models--${modelName.replace(/\//g, "--")}`;
  for (const root of [HF_CACHE_ROOT, path.join(HF_CACHE_ROOT, "hub")]) {
    const modelRoot = path.join(root, repoCacheName);
    const snapshotsDir = path.join(modelRoot, "snapshots");
    if (!fs.existsSync(snapshotsDir)) {
      continue;
    }
    const refsMain = path.join(modelRoot, "refs", "main");
    if (fs.existsSync(refsMain)) {
      const revision = fs.readFileSync(refsMain, "utf8").trim();
      const snapshotPath = path.join(snapshotsDir, revision);
      if (fs.existsSync(snapshotPath)) {
        return snapshotPath;
      }
    }
    const snapshots = fs.readdirSync(snapshotsDir).flatMap((name) => {
      const snapshotPath = path.join(snapshotsDir, name);
      const stat = fs.statSync(snapshotPath);
      return stat.isDirectory()
        ? [{ path: snapshotPath, mtimeMs: stat.mtimeMs }]
        : [];
    });
    if (snapshots.length > 0) {
      snapshots.sort((left, right) => right.mtimeMs - left.mtimeMs);
      return snapshots[0]?.path ?? null;
    }
  }
  return null;
};

const findSoulxCheckpoint = (): string | null =>
  SOULX_CHECKPOINT_CANDIDATES.find((candidate) => fs.existsSync(candidate)) ??
  null;

const hasSoulxReferenceAudio = (): boolean => {
  const directCandidates = [
    path.join(SOULX_REFERENCE_DIR, "0.wav"),
    path.join(SOULX_REFERENCE_DIR, "0.mp3"),
    path.join(SOULX_REFERENCE_DIR, "0.flac"),
    path.join(SOULX_REFERENCE_DIR, "0.m4a"),
    path.join(SOULX_REFERENCE_DIR, "default.wav"),
    path.join(SOULX_REFERENCE_DIR, "default.mp3"),
    path.join(SOULX_REFERENCE_DIR, "default.flac"),
  ];
  if (directCandidates.some((candidate) => fs.existsSync(candidate))) {
    return true;
  }
  const nestedDir = path.join(SOULX_REFERENCE_DIR, "0");
  if (!fs.existsSync(nestedDir) || !fs.statSync(nestedDir).isDirectory()) {
    return false;
  }
  return [
    "prompt.wav",
    "reference.wav",
    "voice.wav",
    "prompt.mp3",
    "reference.mp3",
  ].some((name) => fs.existsSync(path.join(nestedDir, name)));
};

export const buildSoulxStatus = (
  settings: StoredSettings,
): SoulxResourceStatus => {
  const checkpointPath = findSoulxCheckpoint();
  const summary = buildSummary([
    [fs.existsSync(SOULX_SERVICE_DIR), "SoulX service directory is missing"],
    [Boolean(checkpointPath), "SoulX checkpoint is missing"],
    [
      fs.existsSync(SOULX_PREPROCESS_DIR),
      "SoulX preprocess assets are missing",
    ],
  ]);

  return {
    ...summary,
    metadata: resourceMetadata(
      "soulx",
      settings.svc?.provider === "soulx-service" ? ["音色转换"] : [],
    ),
    serviceDir: SOULX_SERVICE_DIR,
    launcherPath: SOULX_LAUNCHER,
    checkpointPath,
    checkpointCandidates: SOULX_CHECKPOINT_CANDIDATES,
    preprocessDir: SOULX_PREPROCESS_DIR,
    referenceDir: SOULX_REFERENCE_DIR,
    hasReferenceAudio: hasSoulxReferenceAudio(),
  };
};

export const buildSherpaStatus = (
  settings: StoredSettings,
): SherpaResourceStatus => {
  const usedForFinalAsr =
    settings.asr?.provider === "sherpa-onnx" ||
    settings.asr?.provider === "sherpa-onnx-online";
  const useConfiguredPaths = settings.asr?.provider === "sherpa-onnx";
  const modelPath = resolveBackendRelativePath(
    useConfiguredPaths ? settings.asr?.sherpa_model_path : "",
    DEFAULT_SHERPA_MODEL_PATH,
  );
  const tokensPath = resolveBackendRelativePath(
    useConfiguredPaths ? settings.asr?.sherpa_tokens_path : "",
    DEFAULT_SHERPA_TOKENS_PATH,
  );
  const summary = buildSummary([
    [fs.existsSync(modelPath), "Sherpa SenseVoice model file is missing"],
    [fs.existsSync(tokensPath), "Sherpa SenseVoice tokens file is missing"],
  ]);

  return {
    ...summary,
    metadata: resourceMetadata(
      "sherpa",
      usedForFinalAsr ? ["句末语音识别"] : [],
    ),
    assetUrl: DEFAULT_SHERPA_ASSET_URL,
    modelPath,
    tokensPath,
    format: "sensevoice-offline",
    validated: false,
    validationPath: null,
  };
};

export const buildSherpaOnlineStatus = (
  settings: StoredSettings,
): SherpaResourceStatus => {
  const useConfiguredPaths = settings.asr?.provider === "sherpa-onnx-online";
  const modelPath = resolveBackendRelativePath(
    useConfiguredPaths ? settings.asr?.sherpa_model_path : "",
    DEFAULT_SHERPA_ONLINE_MODEL_PATH,
  );
  const tokensPath = resolveBackendRelativePath(
    useConfiguredPaths ? settings.asr?.sherpa_tokens_path : "",
    DEFAULT_SHERPA_ONLINE_TOKENS_PATH,
  );
  const validationPath = path.join(
    path.dirname(modelPath),
    ".yuizaki-validation.json",
  );
  const modelExists = fs.existsSync(modelPath);
  const tokensExist = fs.existsSync(tokensPath);
  const filesExist = modelExists && tokensExist;
  const validated =
    filesExist &&
    hasCurrentSherpaOnlineValidation(modelPath, tokensPath, validationPath);
  const summary = buildSummary([
    [modelExists, "Sherpa streaming Zipformer2 CTC model file is missing"],
    [tokensExist, "Sherpa streaming tokens file is missing"],
    [
      validated,
      "Sherpa streaming model has not passed the Yuizaki load validation",
    ],
  ]);

  return {
    ...summary,
    metadata: resourceMetadata(
      "sherpa_online",
      settings.asr?.provider === "sherpa-onnx-online" ? ["流式语音识别"] : [],
    ),
    assetUrl: DEFAULT_SHERPA_ONLINE_ASSET_URL,
    modelPath,
    tokensPath,
    format: "zipformer2-ctc-online",
    validated,
    validationPath,
  };
};

export const buildEmbeddingStatus = (
  settings: StoredSettings,
): EmbeddingResourceStatus => {
  const modelName =
    settings.memory?.embedding_model?.trim() || DEFAULT_EMBEDDING_MODEL;
  const cachePath = resolveEmbeddingSnapshot(modelName);
  const metadata =
    modelName === DEFAULT_EMBEDDING_MODEL
      ? resourceMetadata("embedding")
      : {
          label: modelName,
          version: "unlocked",
          requiredOnFirstRun: false,
          license: "unverified",
          licenseUrl: "",
          downloadBytes: 0,
          source: modelName,
          integrity: "unverified" as const,
          inUseBy: ["长期记忆"],
        };
  const summary = buildSummary([
    [Boolean(cachePath), "Embedding model snapshot is missing"],
  ]);

  return {
    ...summary,
    metadata,
    modelName,
    cachePath,
    cacheRoot: HF_CACHE_ROOT,
  };
};

export const buildTtsStatus = (settings: StoredSettings): TtsResourceStatus => {
  const cacheDir = genieDataDir();
  const configuredValue = normalizeGenieModelDir(settings.tts?.genie_model_dir);
  const configuredModelDir = configuredValue
    ? resolveBackendRelativePath(configuredValue, configuredValue)
    : null;
  const character = normalizeGenieCharacter(settings.tts?.genie_character);
  const modelDir = configuredModelDir ?? genieCharacterDir(character);
  const modelFiles = [
    "t2s_encoder_fp32.bin",
    "t2s_encoder_fp32.onnx",
    "t2s_first_stage_decoder_fp32.onnx",
    "t2s_shared_fp16.bin",
    "t2s_stage_decoder_fp32.onnx",
    "vits_fp16.bin",
    "vits_fp32.onnx",
  ];
  const modelFilesReady = [
    ...modelFiles,
    ...(configuredModelDir ? [] : ["prompt_encoder_fp32.onnx", "prompt_encoder_fp16.bin"]),
  ].every((name) => fs.existsSync(path.join(configuredModelDir ?? path.join(modelDir, "tts_models"), name)));
  const checks: Array<[boolean, string]> = [
    [
      fs.existsSync(path.join(cacheDir, "speaker_encoder.onnx")),
      "Genie speaker encoder is missing",
    ],
    [
      fs.existsSync(path.join(cacheDir, "chinese-hubert-base")),
      "Genie Hubert assets are missing",
    ],
    [
      fs.existsSync(path.join(cacheDir, "G2P")),
      "Genie G2P assets are missing",
    ],
    [
      fs.existsSync(modelDir),
      configuredModelDir
        ? "Configured Genie model directory is missing"
        : "Genie character model is missing",
    ],
  ];
  if (configuredModelDir) {
    checks.push([
      modelFilesReady,
      "Genie character model files are incomplete",
    ]);
    const refAudio = resolveBackendRelativePath(settings.tts?.ref_audio, "");
    checks.push([
      Boolean(refAudio) && fs.existsSync(refAudio),
      "Genie reference audio is missing",
    ]);
    checks.push([
      Boolean(settings.tts?.ref_text?.trim()),
      "Genie reference text is missing",
    ]);
  } else {
    checks.push(
      [
        modelFilesReady,
        "Genie character model files are incomplete",
      ],
      [
        fs.existsSync(path.join(modelDir, "prompt_wav")),
        "Genie character prompt audio is missing",
      ],
      [
        fs.existsSync(path.join(modelDir, "prompt_wav.json")),
        "Genie character prompt metadata is missing",
      ],
    );
  }
  const summary = buildSummary(checks);

  return {
    ...summary,
    metadata: resourceMetadata(
      "tts",
      settings.tts?.provider === "genie-tts" ? ["语音合成"] : [],
    ),
    character,
    cacheDir,
    modelDir,
  };
};
