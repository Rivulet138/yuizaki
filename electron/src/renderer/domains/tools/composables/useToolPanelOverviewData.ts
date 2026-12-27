import { t } from "@/i18n";
import { pluginClient, systemClient } from "@/api/client";
import { describeFailure } from "@/shared/errors/describe-error";
import type { Ref } from "vue";
import type {
  PluginLoadFailure,
  PluginRuntimeState,
  PluginToolCapabilityContribution,
} from "../../../../shared/plugin";
import type {
  CapabilityDescriptor,
  MCPSnapshot,
  AgentTraceSnapshot,
} from "../../../../shared/agent";
import type { ToolLogItem } from "../toolLogProjection";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export interface ToolPanelOverviewDataState {
  logs: Ref<ToolLogItem[]>;
  pluginTools: Ref<PluginToolCapabilityContribution[]>;
  pluginStates: Ref<PluginRuntimeState[]>;
  pluginLoadFailures: Ref<PluginLoadFailure[]>;
  capabilities: Ref<CapabilityDescriptor[]>;
  agentTrace: Ref<AgentTraceSnapshot | null>;
  mcpSnapshot: Ref<MCPSnapshot | null>;
  selectedCapabilityId: Ref<string>;
  loadingCapabilities: Ref<boolean>;
  loadingPlugins: Ref<boolean>;
  loadingMcp: Ref<boolean>;
  capabilityLoadError: Ref<string>;
  mcpLoadError: Ref<string>;
}

interface ToolPanelOverviewDataDependencies {
  requests: ToolPanelRequests;
  state: ToolPanelOverviewDataState;
}

export function useToolPanelOverviewData({
  requests,
  state,
}: ToolPanelOverviewDataDependencies) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  let pluginLoadSequence = 0;
  let capabilityLoadSequence = 0;
  let toolTraceLoadSequence = 0;
  let mcpLoadSequence = 0;

  const pushLog = (text: string) => {
    const now = new Date();
    state.logs.value.unshift({
      time: now.toLocaleTimeString(),
      text,
      source: t("tools.stream.localSource"),
      status: "ok",
      sortKey: now.toISOString(),
    });
    if (state.logs.value.length > 20) state.logs.value.pop();
  };

  async function loadPlugins() {
    const isCurrent = beginListRead("plugins");
    const requestId = ++pluginLoadSequence;
    state.loadingPlugins.value = true;
    try {
      const payload = await pluginClient.list();
      if (!isCurrent()) return;
      if (requestId !== pluginLoadSequence) return;
      state.pluginTools.value = payload.toolCapabilities ?? [];
      state.pluginStates.value = payload.pluginStates ?? [];
      state.pluginLoadFailures.value = payload.loadFailures ?? [];
      listSucceeded("plugins");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("plugins", error);
      if (requestId !== pluginLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      pushLog(t("tools.log.pluginLoadFailed", { message }));
    } finally {
      if (requestId === pluginLoadSequence) state.loadingPlugins.value = false;
    }
  }

  async function loadCapabilities() {
    const isCurrent = beginListRead("capabilities");
    const requestId = ++capabilityLoadSequence;
    state.loadingCapabilities.value = true;
    state.capabilityLoadError.value = "";
    try {
      const snapshot = await systemClient.capabilities();
      if (!isCurrent()) return;
      if (requestId !== capabilityLoadSequence) return;
      state.capabilities.value = snapshot.capabilities ?? [];
      if (
        !state.capabilities.value.some(
          (item) => item.id === state.selectedCapabilityId.value,
        ) &&
        state.capabilities.value[0]
      ) {
        state.selectedCapabilityId.value = state.capabilities.value[0].id;
      }
      listSucceeded("capabilities");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("capabilities", error);
      if (requestId !== capabilityLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      state.capabilityLoadError.value = t("tools.log.capabilityLoadFailed", {
        message,
      });
    } finally {
      if (requestId === capabilityLoadSequence)
        state.loadingCapabilities.value = false;
    }
  }

  async function loadToolTrace() {
    const isCurrent = beginListRead("history");
    const requestId = ++toolTraceLoadSequence;
    try {
      const snapshot = await systemClient.agentTrace();
      if (!isCurrent()) return;
      if (requestId !== toolTraceLoadSequence) return;
      state.agentTrace.value = snapshot;
      listSucceeded("history");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("history", error);
      if (requestId !== toolTraceLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      pushLog(t("tools.log.traceLoadFailed", { message }));
    }
  }

  async function loadMcpServers() {
    const isCurrent = beginListRead("mcp");
    const requestId = ++mcpLoadSequence;
    state.loadingMcp.value = true;
    state.mcpLoadError.value = "";
    try {
      const snapshot = await systemClient.mcp();
      if (!isCurrent()) return;
      if (requestId !== mcpLoadSequence) return;
      state.mcpSnapshot.value = snapshot;
      listSucceeded("mcp");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("mcp", error);
      if (requestId !== mcpLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      state.mcpLoadError.value = t("tools.log.mcpLoadFailed", { message });
    } finally {
      if (requestId === mcpLoadSequence) state.loadingMcp.value = false;
    }
  }

  async function refresh() {
    await Promise.all([
      loadPlugins(),
      loadCapabilities(),
      loadToolTrace(),
      loadMcpServers(),
    ]);
  }

  function pause() {
    pluginLoadSequence += 1;
    capabilityLoadSequence += 1;
    toolTraceLoadSequence += 1;
    mcpLoadSequence += 1;
    state.loadingPlugins.value = false;
    state.loadingCapabilities.value = false;
    state.loadingMcp.value = false;
  }

  return {
    loadCapabilities,
    refresh,
    pause,
  };
}
