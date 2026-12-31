import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PetModelCatalog } from "./pet-model-catalog";
import type { ManagedModelResourceId } from "../shared/resource-manager";

const mocks = vi.hoisted(() => ({
  files: new Set<string>(),
  settings: {} as Record<string, unknown>,
  spawn: vi.fn(),
  validated: false,
}));
vi.mock("electron", () => ({
  app: { getPath: () => "user-data" },
  dialog: { showOpenDialog: vi.fn() },
}));
vi.mock("./runtime-paths", () => ({
  resolveRuntimeProjectRoot: () => "resource-fixture",
  isPackagedRuntime: () => false,
  resolveWritableRuntimePaths: vi.fn(),
}));
vi.mock("./python-runtime", () => ({
  resolvePythonRuntime: () => ({ executable: "fixture-python" }),
}));
vi.mock("./resource-manager-validation", () => ({
  hasCurrentSherpaOnlineValidation: () => mocks.validated,
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn }));
vi.mock("node:fs", () => ({
  default: {
    existsSync: (file: string) => mocks.files.has(file),
    readFileSync: (file: string) =>
      file.endsWith("resources.lock.json")
        ? JSON.stringify({
            schemaVersion: 1,
            resources: Object.fromEntries(
              ["soulx", "sherpa", "sherpa_online", "embedding", "tts"].map(
                (id) => [
                  id,
                  {
                    label: id,
                    version: "test",
                    mode: "builtin",
                    kind: "archive",
                    license: "MIT",
                    licenseUrl: "",
                    downloadBytes: 100,
                    sources: [
                      {
                        url: `https://fixture.invalid/${id}`,
                        revision: "fixed",
                      },
                    ],
                  },
                ],
              ),
            ),
          })
        : JSON.stringify(mocks.settings),
    readdirSync: () => [],
  },
}));
import {
  cancelModelResources,
  getModelResourceProgress,
  getModelResourceStatus,
  missingModelResources,
  prepareEmbeddingModel,
  prepareSherpaSenseVoice,
  prepareModelResources,
  removeModelResources,
} from "./resource-manager";
const catalog = {
  getLocalModelRoots: () => ["models"],
  getLocalModelCounts: () => ({ live2d: 2, vrm: 1 }),
} as unknown as PetModelCatalog;
const pythonPath = (...parts: string[]) =>
  path.join("resource-fixture", "python", ...parts);
function childProcess() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(),
    pid: undefined,
    exitCode: null,
  });
}

describe("resource manager boundaries", () => {
  afterEach(() => vi.unstubAllEnvs());
  beforeEach(() => {
    mocks.files.clear();
    mocks.settings = {};
    mocks.validated = false;
    mocks.spawn.mockReset();
  });
  it("projects missing assets and catalog information without starting processes", () => {
    const status = getModelResourceStatus(catalog);
    expect(status.modelRoots).toEqual(["models"]);
    for (const resource of [
      status.soulx,
      status.sherpa,
      status.sherpaOnline,
      status.embedding,
      status.tts,
    ]) {
      expect(resource.ready).toBe(false);
      expect(resource.state).toBe("missing");
    }
    expect(status.activeDownloads).toEqual([]);
    expect(status.resumableDownloads).toEqual([]);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
  it("retains configured offline ASR paths and usage metadata", () => {
    mocks.files.add(pythonPath("config", "settings.json"));
    mocks.settings = {
      asr: {
        provider: "sherpa-onnx",
        sherpa_model_path: "custom/model.onnx",
        sherpa_tokens_path: "custom/tokens.txt",
      },
    };
    mocks.files.add(pythonPath("custom", "model.onnx"));
    const partial = getModelResourceStatus(catalog).sherpa;
    expect(partial.modelPath).toBe(pythonPath("custom", "model.onnx"));
    expect(partial.state).toBe("partial");
    expect(partial.metadata.inUseBy).toEqual(["句末语音识别"]);
    mocks.files.add(pythonPath("custom", "tokens.txt"));
    expect(getModelResourceStatus(catalog).sherpa.ready).toBe(true);
  });
  it("requires online load validation even when model and tokens exist", () => {
    const initial = getModelResourceStatus(catalog).sherpaOnline;
    mocks.files.add(initial.modelPath);
    mocks.files.add(initial.tokensPath);
    expect(getModelResourceStatus(catalog).sherpaOnline.ready).toBe(false);
    mocks.validated = true;
    expect(getModelResourceStatus(catalog).sherpaOnline.ready).toBe(true);
  });
  it("keeps legacy builtin TTS directory normalization and character validation", () => {
    mocks.files.add(pythonPath("config", "settings.json"));
    mocks.settings = {
      tts: {
        genie_model_dir:
          "CharacterModels/v2ProPlus/普拉琪娜_e15_e8_correct_sampling_v2",
        genie_character: "../outside",
      },
    };
    const status = getModelResourceStatus(catalog).tts;
    expect(status.modelDir).toBe(
      pythonPath(
        "CharacterModels",
        "v2ProPlus",
        "普拉琪娜_e15_e8_correct_sampling_v2",
      ),
    );
    expect(status.character).toBe("普拉琪娜_e15_e8_correct_sampling_v2");
  });
  it("checks the selected Genie bundle instead of its shared cache", () => {
    mocks.files.add(pythonPath("config", "settings.json"));
    mocks.settings = {
      tts: { genie_model_dir: ".cache/GenieData/GenieData", genie_character: "local-role" },
    };
    const role = pythonPath("CharacterModels", "v2ProPlus", "local-role");
    const cache = pythonPath(".cache", "GenieData", "GenieData");
    for (const name of ["speaker_encoder.onnx", "chinese-hubert-base", "G2P"]) {
      mocks.files.add(path.join(cache, name));
    }
    for (const name of ["tts_models", "prompt_wav", "prompt_wav.json"]) {
      mocks.files.add(path.join(role, name));
    }
    mocks.files.add(role);
    expect(getModelResourceStatus(catalog).tts).toMatchObject({ modelDir: role, ready: false, state: "partial" });
    for (const name of [
      "t2s_encoder_fp32.bin", "t2s_encoder_fp32.onnx", "t2s_first_stage_decoder_fp32.onnx",
      "t2s_shared_fp16.bin", "t2s_stage_decoder_fp32.onnx", "vits_fp16.bin", "vits_fp32.onnx",
      "prompt_encoder_fp16.bin", "prompt_encoder_fp32.onnx",
    ]) {
      mocks.files.add(path.join(role, "tts_models", name));
    }
    expect(getModelResourceStatus(catalog).tts).toMatchObject({ modelDir: role, ready: true });
  });
  it("uses Python environment paths for TTS status and settings", () => {
    vi.stubEnv("GENIE_DATA_DIR", "custom/GenieData");
    vi.stubEnv("YUIZAKI_DATA_DIR", "custom/workspace");
    const workspace = path.resolve(pythonPath("custom", "workspace"));
    const cache = path.resolve(pythonPath("custom", "GenieData"));
    mocks.files.add(path.join(workspace, "settings.json"));
    mocks.settings = { tts: { genie_character: "local-role", genie_model_dir: "custom/GenieData" } };
    for (const name of ["speaker_encoder.onnx", "chinese-hubert-base", "G2P"]) {
      mocks.files.add(path.join(cache, name));
    }
    const status = getModelResourceStatus(catalog).tts;
    expect(status).toMatchObject({
      cacheDir: cache,
      modelDir: path.join(workspace, "CharacterModels", "v2ProPlus", "local-role"),
      state: "partial",
    });
    expect(status.details).not.toContain("Genie speaker encoder is missing");
  });
  it("passes resolved TTS paths to the preparation process", async () => {
    vi.stubEnv("GENIE_DATA_DIR", "custom/GenieData");
    vi.stubEnv("YUIZAKI_DATA_DIR", "custom/workspace");
    const probe = childProcess();
    const prefetch = childProcess();
    mocks.spawn.mockReturnValueOnce(probe).mockReturnValueOnce(prefetch);
    const task = prepareModelResources(["tts"], catalog);
    probe.emit("close", 0);
    await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(2));
    const cache = path.resolve(pythonPath("custom", "GenieData"));
    const workspace = path.resolve(pythonPath("custom", "workspace"));
    expect(mocks.spawn).toHaveBeenLastCalledWith(
      "fixture-python",
      expect.arrayContaining(["--genie-data-dir", cache, "--workspace-root", workspace]),
      expect.objectContaining({ env: expect.objectContaining({ GENIE_DATA_DIR: cache }) }),
    );
    prefetch.emit("close", 0);
    await task;
  });
  it("deduplicates missing resources and ignores unknown identifiers", () => {
    const status = getModelResourceStatus(catalog);
    status.sherpa.ready = true;
    expect(
      missingModelResources(status, [
        "sherpa",
        "embedding",
        "embedding",
        "unknown" as ManagedModelResourceId,
      ]),
    ).toEqual(["embedding"]);
  });
  it("assembles progress chunks and flushes trailing output on close", async () => {
    const child = childProcess();
    mocks.spawn.mockReturnValue(child);
    const task = prepareModelResources(["embedding"], catalog);
    child.stdout.emit(
      "data",
      'YUIZAKI_RESOURCE_PROGRESS {"phase":"downloading","bytesDown',
    );
    child.stdout.emit("data", 'loaded":25,"bytesTotal":100}\ntrailing output');
    expect(getModelResourceProgress().activeDownloads[0]).toMatchObject({
      resourceId: "embedding",
      percent: 25,
    });
    child.emit("close", 0);
    const result = await task;
    expect(result.success).toBe(true);
    expect(result.stdout).toEqual(["trailing output"]);
    expect(getModelResourceProgress().activeDownloads).toEqual([]);
    expect(mocks.spawn).toHaveBeenCalledWith(
      "fixture-python",
      expect.any(Array),
      expect.objectContaining({ windowsHide: true }),
    );
  });
  it("coordinates direct preparation with batches, cancellation, progress, and removal", async () => {
    const child = childProcess();
    mocks.spawn.mockReturnValue(child);
    const direct = prepareEmbeddingModel(catalog);
    expect(getModelResourceProgress().activeDownloads[0]).toMatchObject({
      resourceId: "embedding",
      phase: "preparing",
    });
    const removal = removeModelResources(["embedding"], catalog);
    expect(removal.success).toBe(false);
    expect(removal.failed).toEqual([
      { resourceId: "embedding", reason: "download_active" },
    ]);
    const batched = prepareModelResources(["embedding"], catalog);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(
      cancelModelResources(["embedding", "embedding"], catalog).cancelled,
    ).toEqual(["embedding"]);
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit("close", 0);
    expect((await direct).success).toBe(false);
    expect((await batched).errorCode).toBe("cancelled");
    expect(getModelResourceProgress().activeDownloads).toEqual([]);
    expect(cancelModelResources(["embedding"], catalog).cancelled).toEqual([]);
  });
  it("cancels dependency probes before pip installation starts", async () => {
    const child = childProcess();
    mocks.spawn.mockReturnValue(child);
    const task = prepareSherpaSenseVoice(catalog);
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).toHaveBeenLastCalledWith(
      "fixture-python",
      ["-c", "import sherpa_onnx"],
      expect.any(Object),
    );
    expect(cancelModelResources(["sherpa"], catalog).cancelled).toEqual([
      "sherpa",
    ]);
    expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit("close", 0);
    const result = await task;
    expect(result.success).toBe(false);
    expect(result.errorCode).toBe("cancelled");
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(getModelResourceProgress().activeDownloads).toEqual([]);
  });
});
