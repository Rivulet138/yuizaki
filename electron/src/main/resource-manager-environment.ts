import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { app } from "electron";
import { resolvePythonRuntime } from "./python-runtime";
import {
  isPackagedRuntime,
  resolveRuntimeProjectRoot,
  resolveWritableRuntimePaths,
} from "./runtime-paths";
import type {
  ManagedModelResourceId,
  ManagedResourceMetadata,
} from "../shared/resource-manager";

export type StoredSettings = {
  asr?: {
    provider?: string;
    sherpa_model_path?: string;
    sherpa_tokens_path?: string;
  };
  memory?: {
    embedding_model?: string;
  };
  tts?: {
    provider?: string;
    genie_character?: string;
    genie_model_dir?: string;
    lang?: string;
    ref_audio?: string;
    ref_text?: string;
  };
  svc?: {
    provider?: string;
  };
};

export const PROJECT_ROOT = resolveRuntimeProjectRoot();
const PACKAGED_RUNTIME = isPackagedRuntime(PROJECT_ROOT);
export const WRITABLE_RUNTIME = PACKAGED_RUNTIME
  ? resolveWritableRuntimePaths(app.getPath("userData"))
  : null;
export const RESOURCE_LOCK_PATH = path.join(
  PROJECT_ROOT,
  "resources.lock.json",
);

type LockedResourceSource = {
  url?: string;
  sha256?: string;
  repo?: string;
  revision?: string;
  package?: string;
  version?: string;
};

type LockedResource = {
  label: string;
  version: string;
  requiredOnFirstRun?: boolean;
  mode?: "builtin" | "external" | "local";
  kind:
    | "archive"
    | "huggingface_snapshot"
    | "huggingface_bundle"
    | "package_managed";
  license: string;
  licenseUrl: string;
  downloadBytes: number;
  sources: LockedResourceSource[];
};

type ResourceLock = {
  schemaVersion: number;
  resources: Record<ManagedModelResourceId, LockedResource>;
};

const readResourceLock = (): ResourceLock => {
  const lock = JSON.parse(
    fs.readFileSync(RESOURCE_LOCK_PATH, "utf8"),
  ) as ResourceLock;
  if (lock.schemaVersion !== 1) {
    throw new Error(`Unsupported resource lock schema: ${lock.schemaVersion}`);
  }
  return lock;
};

const RESOURCE_LOCK = readResourceLock();
export const lockedResource = (
  resourceId: ManagedModelResourceId,
): LockedResource => RESOURCE_LOCK.resources[resourceId];
export const lockedSource = (
  resourceId: ManagedModelResourceId,
  index = 0,
): LockedResourceSource => {
  const source = lockedResource(resourceId).sources[index];
  if (!source)
    throw new Error(`Missing source ${index} for resource ${resourceId}`);
  return source;
};
export const resourceMetadata = (
  resourceId: ManagedModelResourceId,
  inUseBy: string[] = [],
): ManagedResourceMetadata => {
  const resource = lockedResource(resourceId);
  const source = lockedSource(resourceId);
  return {
    label: resource.label,
    version: resource.version,
    requiredOnFirstRun: resource.requiredOnFirstRun === true,
    license: resource.license,
    licenseUrl: resource.licenseUrl,
    downloadBytes: resource.downloadBytes,
    source: source.repo ?? source.package ?? source.url ?? "",
    integrity:
      resource.kind === "archive"
        ? "sha256"
        : resource.kind === "package_managed"
          ? source.revision
            ? "package+revision"
            : "package"
          : "revision",
    inUseBy,
  };
};

export const DEFAULT_SHERPA_ASSET_URL = lockedSource("sherpa").url ?? "";
export const DEFAULT_SHERPA_SHA256 = lockedSource("sherpa").sha256 ?? "";
export const DEFAULT_SHERPA_ONLINE_ASSET_URL =
  lockedSource("sherpa_online").url ?? "";
export const DEFAULT_SHERPA_ONLINE_SHA256 =
  lockedSource("sherpa_online").sha256 ?? "";
export const PYTHON_DIR = path.join(PROJECT_ROOT, "python");
export const PYTHON_EXE = resolvePythonRuntime(PYTHON_DIR).executable;
const SETTINGS_PATH =
  WRITABLE_RUNTIME?.settingsPath ??
  path.join(PYTHON_DIR, "config", "settings.json");
export const SHERPA_DIR =
  WRITABLE_RUNTIME?.sherpaDir ??
  path.join(PYTHON_DIR, ".cache", "sherpa-onnx", "sensevoice");
export const DEFAULT_SHERPA_MODEL_PATH = path.join(
  SHERPA_DIR,
  "model.int8.onnx",
);
export const DEFAULT_SHERPA_TOKENS_PATH = path.join(SHERPA_DIR, "tokens.txt");
export const SHERPA_PARTIAL_ARCHIVE_PATH = path.join(
  SHERPA_DIR,
  ".download",
  "sherpa-sensevoice.tar.bz2.part",
);
export const SHERPA_ONLINE_DIR =
  WRITABLE_RUNTIME?.sherpaOnlineDir ??
  path.join(
    PYTHON_DIR,
    ".cache",
    "sherpa-onnx",
    "streaming-zipformer-small-ctc-zh",
  );
export const DEFAULT_SHERPA_ONLINE_MODEL_PATH = path.join(
  SHERPA_ONLINE_DIR,
  "model.int8.onnx",
);
export const DEFAULT_SHERPA_ONLINE_TOKENS_PATH = path.join(
  SHERPA_ONLINE_DIR,
  "tokens.txt",
);
export const SHERPA_ONLINE_PARTIAL_ARCHIVE_PATH = path.join(
  SHERPA_ONLINE_DIR,
  ".download",
  "sherpa-streaming.tar.bz2.part",
);
export const HF_CACHE_ROOT =
  WRITABLE_RUNTIME?.huggingfaceHome ??
  path.join(PYTHON_DIR, ".cache", "huggingface");
export const DEFAULT_EMBEDDING_MODEL = "Qwen/Qwen3-Embedding-0.6B";
export const DEFAULT_GENIE_DATA_DIR =
  WRITABLE_RUNTIME?.genieDataDir ??
  path.join(PYTHON_DIR, ".cache", "GenieData", "GenieData");
export const DEFAULT_GENIE_ROOT = path.dirname(DEFAULT_GENIE_DATA_DIR);
const resolveGenieEnvironmentPath = (value: string): string => {
  const expanded = value === "~" ? os.homedir() : value.startsWith("~/") || value.startsWith("~\\")
    ? path.join(os.homedir(), value.slice(2))
    : value;
  return path.resolve(PYTHON_DIR, expanded);
};
const genieEnvironmentValue = (name: string): string => {
  const external = ["1", "true", "yes", "external"].includes(
    process.env["DESKTOP_PET_SKIP_INTERNAL_PYTHON"]?.trim().toLowerCase() ?? "",
  );
  return WRITABLE_RUNTIME && !external ? "" : process.env[name]?.trim() ?? "";
};
export const genieDataDir = (): string => {
  const value = genieEnvironmentValue("GENIE_DATA_DIR");
  return value ? resolveGenieEnvironmentPath(value) : DEFAULT_GENIE_DATA_DIR;
};
export const genieWorkspaceRoot = (): string => {
  const value = genieEnvironmentValue("YUIZAKI_DATA_DIR");
  return value ? resolveGenieEnvironmentPath(value) : WRITABLE_RUNTIME?.genieWorkspaceRoot ?? PYTHON_DIR;
};
export const GENIE_CHARACTER_ROOT = path.join(
  WRITABLE_RUNTIME?.genieWorkspaceRoot ?? PYTHON_DIR,
  "CharacterModels",
  "v2ProPlus",
);
export const GENIE_CHARACTER_METADATA_ROOT = path.join(
  HF_CACHE_ROOT,
  "download",
  "CharacterModels",
  "v2ProPlus",
);
const DEFAULT_GENIE_CHARACTER = "普拉琪娜_e15_e8_correct_sampling_v2";
const LEGACY_BUILTIN_GENIE_MODEL_DIR =
  "CharacterModels/v2ProPlus/普拉琪娜_e15_e8_correct_sampling_v2";
export const SOULX_SERVICE_DIR =
  WRITABLE_RUNTIME?.soulxServiceDir ??
  path.join(PROJECT_ROOT, "services", "soulx-svc");
const SOULX_SOURCE_DIR = path.join(PROJECT_ROOT, "services", "soulx-svc");
export const SOULX_DOWNLOAD_SCRIPT = path.join(
  SOULX_SERVICE_DIR,
  "download_models.py",
);
export const SOULX_LAUNCHER = path.join(
  SOULX_SERVICE_DIR,
  "docker-compose.yml",
);
export const SOULX_MODEL_DIR = path.join(
  SOULX_SERVICE_DIR,
  "models",
  "SoulX-Singer",
);
export const SOULX_PREPROCESS_DIR = path.join(
  SOULX_SERVICE_DIR,
  "models",
  "SoulX-Singer-Preprocess",
);
export const SOULX_REFERENCE_DIR = path.join(SOULX_SERVICE_DIR, "references");
export const SOULX_CHECKPOINT_CANDIDATES = [
  path.join(SOULX_MODEL_DIR, "model-svc.pt"),
  path.join(SOULX_MODEL_DIR, "model.pt"),
];

export const ensureWritableSoulxService = (): void => {
  if (!PACKAGED_RUNTIME || fs.existsSync(SOULX_SERVICE_DIR)) return;
  fs.cpSync(SOULX_SOURCE_DIR, SOULX_SERVICE_DIR, {
    recursive: true,
    filter: (source) => !source.includes(`${path.sep}models${path.sep}`),
  });
};

export const readStoredSettings = (): StoredSettings => {
  const explicitPath = genieEnvironmentValue("YUIZAKI_SETTINGS_PATH");
  const dataDir = genieEnvironmentValue("YUIZAKI_DATA_DIR");
  const settingsPath = explicitPath
    ? resolveGenieEnvironmentPath(explicitPath)
    : dataDir ? path.join(resolveGenieEnvironmentPath(dataDir), "settings.json") : SETTINGS_PATH;
  if (!fs.existsSync(settingsPath)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(settingsPath, "utf8")) as StoredSettings;
  } catch {
    return {};
  }
};

export const huggingFaceRepoCachePaths = (repoId: string): string[] => {
  const repoCacheName = `models--${repoId.replace(/\//g, "--")}`;
  return [HF_CACHE_ROOT, path.join(HF_CACHE_ROOT, "hub")].map((root) =>
    path.join(root, repoCacheName),
  );
};

export const huggingFaceRepoLockPaths = (repoId: string): string[] => {
  const repoCacheName = `models--${repoId.replace(/\//g, "--")}`;
  return [HF_CACHE_ROOT, path.join(HF_CACHE_ROOT, "hub")].map((root) =>
    path.join(root, ".locks", repoCacheName),
  );
};

export const normalizeGenieCharacter = (value: string | undefined): string => {
  const character = String(value || "").trim();
  return character &&
    character !== "." &&
    character !== ".." &&
    !/[\\/\0]/.test(character)
    ? character
    : DEFAULT_GENIE_CHARACTER;
};
const genieBuiltinMode = (): boolean =>
  lockedResource("tts").mode === "builtin";
export const normalizeGenieModelDir = (value: string | undefined): string => {
  const normalized = value?.trim().replace(/\\/g, "/") ?? "";
  // The shared cache contains engine assets, not the ONNX files for a character.
  const modelDir = path.resolve(PYTHON_DIR, normalized);
  if (path.relative(DEFAULT_GENIE_DATA_DIR, modelDir) === ""
    || path.relative(genieDataDir(), modelDir) === "") {
    return "";
  }
  return genieBuiltinMode() && normalized === LEGACY_BUILTIN_GENIE_MODEL_DIR
    ? ""
    : normalized;
};
export const genieCharacterDir = (character: string): string =>
  path.join(genieWorkspaceRoot(), "CharacterModels", "v2ProPlus", normalizeGenieCharacter(character));
export const genieCharacterMetadataDir = (character: string): string =>
  path.join(GENIE_CHARACTER_METADATA_ROOT, normalizeGenieCharacter(character));
