import { spawn } from "node:child_process";
import type {
  ManagedModelResourceId,
  ResourceCommandResult,
  ResourceDownloadProgress,
} from "../shared/resource-manager";
import {
  buildProcessTreeTerminationPlan,
  parseResourceProgressLine,
} from "./resource-manager-policy";
import {
  PROJECT_ROOT,
  lockedResource,
  PYTHON_DIR,
  PYTHON_EXE,
} from "./resource-manager-environment";

export type CommandExecution = {
  success: boolean;
  cancelled: boolean;
  code: number;
  stdout: string[];
  stderr: string[];
  message: string;
};

export const resourcePreparation = new Map<
  ManagedModelResourceId,
  Promise<ResourceCommandResult>
>();
export const resourceProcesses = new Map<
  ManagedModelResourceId,
  ReturnType<typeof spawn>
>();
export const resourceCancellationRequests = new Set<ManagedModelResourceId>();
export const resourceProgress = new Map<
  ManagedModelResourceId,
  ResourceDownloadProgress
>();

export const beginResourceProgress = (
  resourceId: ManagedModelResourceId,
): void => {
  const timestamp = new Date().toISOString();
  const expectedBytes = lockedResource(resourceId).downloadBytes;
  resourceProgress.set(resourceId, {
    resourceId,
    phase: "preparing",
    message: "Preparing resource download",
    bytesDownloaded: null,
    bytesTotal: expectedBytes > 0 ? expectedBytes : null,
    percent: null,
    startedAt: timestamp,
    updatedAt: timestamp,
  });
};

const updateResourceProgress = (
  resourceId: ManagedModelResourceId,
  line: string,
): boolean => {
  const patch = parseResourceProgressLine(line);
  if (!patch) return false;
  const current = resourceProgress.get(resourceId);
  if (!current) return true;
  const bytesDownloaded = patch.bytesDownloaded ?? current.bytesDownloaded;
  const bytesTotal = patch.bytesTotal ?? current.bytesTotal;
  const percent =
    bytesDownloaded !== null && bytesTotal !== null && bytesTotal > 0
      ? Math.min(100, Math.round((bytesDownloaded * 100) / bytesTotal))
      : null;
  resourceProgress.set(resourceId, {
    ...current,
    ...patch,
    bytesDownloaded,
    bytesTotal,
    percent,
    updatedAt: new Date().toISOString(),
  });
  return true;
};

export const terminateProcessTree = (child: ReturnType<typeof spawn>): void => {
  const pid = child.pid;
  if (!pid) {
    child.kill();
    return;
  }
  const plan = buildProcessTreeTerminationPlan(process.platform, pid);
  if (plan.kind === "windows") {
    const terminator = spawn(plan.command, plan.args, {
      windowsHide: true,
      stdio: "ignore",
    });
    terminator.on("error", () => child.kill());
    return;
  }
  try {
    process.kill(plan.processGroupId, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  setTimeout(() => {
    if (child.exitCode !== null) return;
    try {
      process.kill(plan.processGroupId, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }, 1_500).unref();
};

export const runCommand = async (
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    resourceId?: ManagedModelResourceId;
  } = {},
): Promise<CommandExecution> =>
  new Promise((resolve) => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const child = spawn(command, args, {
      cwd: options.cwd ?? PROJECT_ROOT,
      env: {
        ...process.env,
        ...options.env,
      },
      windowsHide: true,
      detached: process.platform !== "win32",
    });
    if (options.resourceId) {
      resourceProcesses.set(options.resourceId, child);
      if (resourceCancellationRequests.has(options.resourceId)) {
        terminateProcessTree(child);
      }
    }

    let stdoutBuffer = "";
    const consumeStdoutLine = (line: string) => {
      const text = line.trim();
      if (!text) return;
      if (
        options.resourceId &&
        updateResourceProgress(options.resourceId, text)
      )
        return;
      stdout.push(text);
    };
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += String(chunk);
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      lines.forEach(consumeStdoutLine);
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) {
        stderr.push(...text.split(/\r?\n/).filter(Boolean));
      }
    });
    child.on("error", (error) => {
      stderr.push(String(error));
    });
    child.on("close", (code) => {
      consumeStdoutLine(stdoutBuffer);
      const cancelled = Boolean(
        options.resourceId &&
        resourceCancellationRequests.has(options.resourceId),
      );
      if (
        options.resourceId &&
        resourceProcesses.get(options.resourceId) === child
      ) {
        resourceProcesses.delete(options.resourceId);
      }
      const exitCode = code ?? 1;
      resolve({
        success: exitCode === 0 && !cancelled,
        cancelled,
        code: exitCode,
        stdout,
        stderr,
        message: cancelled
          ? "Resource download cancelled"
          : exitCode === 0
            ? "Command completed"
            : `Command failed with exit code ${exitCode}`,
      });
    });
  });

export const ensurePythonModule = async (
  moduleName: string,
  packageName: string = moduleName,
  resourceId?: ManagedModelResourceId,
): Promise<CommandExecution | null> => {
  const probe = await runCommand(PYTHON_EXE, ["-c", `import ${moduleName}`], {
    cwd: PYTHON_DIR,
    ...(resourceId === undefined ? {} : { resourceId }),
  });
  if (probe.success) {
    return null;
  }
  if (resourceId && resourceCancellationRequests.has(resourceId)) {
    return {
      success: false,
      cancelled: true,
      code: 1,
      stdout: probe.stdout,
      stderr: probe.stderr,
      message: "Resource download cancelled",
    };
  }
  return runCommand(PYTHON_EXE, ["-m", "pip", "install", packageName], {
    cwd: PYTHON_DIR,
    ...(resourceId === undefined ? {} : { resourceId }),
  });
};
