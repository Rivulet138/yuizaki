import { ref } from "vue";
import { useToolPanelOverviewData } from "./useToolPanelOverviewData";
import type {
  PluginLoadFailure,
  PluginRuntimeState,
  PluginToolCapabilityContribution,
} from "../../../../shared/plugin";
import type { CapabilityDescriptor } from "../../../../shared/capability";
import type { ToolLogItem } from "../toolLogProjection";
import type { AgentTraceSnapshot, MCPSnapshot } from "../../../../shared/agent";
import { useToolPanelOverviewPresentation } from "./useToolPanelOverviewPresentation";
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelOverview(requests: ToolPanelRequests) {
  const logs = ref<ToolLogItem[]>([]);

  const pluginTools = ref<PluginToolCapabilityContribution[]>([]);

  const pluginStates = ref<PluginRuntimeState[]>([]);

  const pluginLoadFailures = ref<PluginLoadFailure[]>([]);

  const capabilities = ref<CapabilityDescriptor[]>([]);

  const agentTrace = ref<AgentTraceSnapshot | null>(null);

  const mcpSnapshot = ref<MCPSnapshot | null>(null);

  const selectedCapabilityId = ref("");

  const loadingCapabilities = ref(false);

  const loadingPlugins = ref(false);

  const loadingMcp = ref(false);

  const capabilityLoadError = ref("");

  const mcpLoadError = ref("");
  const {
    loadCapabilities,
    refresh,
    pause,
  } = useToolPanelOverviewData({
    requests,
    state: {
      logs,
      pluginTools,
      pluginStates,
      pluginLoadFailures,
      capabilities,
      agentTrace,
      mcpSnapshot,
      selectedCapabilityId,
      loadingCapabilities,
      loadingPlugins,
      loadingMcp,
      capabilityLoadError,
      mcpLoadError,
    },
  });


  const {
    filterKind,
    filterRisk,
    filterApproval,
    searchText,
    activeHealthKey,
    riskOptions,
    capabilityPresentation,
    loadingSnapshots,
    healthItems,
    sourceCards,
    pluginHealthLabel,
    pluginHealthTagType,
    filteredCapabilities,
    selectedCapability,
    recentToolLogs,
    activeFilterLabel,
    applyHealthAction,
  } = useToolPanelOverviewPresentation({
    logs,
    pluginTools,
    pluginStates,
    pluginLoadFailures,
    capabilities,
    agentTrace,
    mcpSnapshot,
    selectedCapabilityId,
    loadingCapabilities,
    loadingPlugins,
    loadingMcp,
    mcpLoadError,
  });

  return {
    logs,
    pluginStates,
    pluginLoadFailures,
    mcpLoadError,
    pluginTools,
    capabilities,
    filterKind,
    filterRisk,
    filterApproval,
    searchText,
    selectedCapabilityId,
    activeHealthKey,
    loadingCapabilities,
    capabilityLoadError,
    riskOptions,
    capabilityPresentation,
    loadingSnapshots,
    healthItems,
    sourceCards,
    pluginHealthLabel,
    pluginHealthTagType,
    filteredCapabilities,
    selectedCapability,
    recentToolLogs,
    activeFilterLabel,
    applyHealthAction,
    loadCapabilities,
    refresh,
    pause,
  };
}
