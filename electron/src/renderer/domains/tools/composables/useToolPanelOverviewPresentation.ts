import { computed, ref, type Ref } from "vue";
import { t } from "@/i18n";
import type {
  PluginLoadFailure,
  PluginRuntimeState,
  PluginToolCapabilityContribution,
} from "../../../../shared/plugin";
import type {
  CapabilityDescriptor,
  CapabilityKind,
  CapabilityRiskLevel,
} from "../../../../shared/capability";
import type {
  AgentTraceSnapshot,
  MCPSnapshot,
  MCPServerConfigSnapshot,
  MCPServerStatusSnapshot,
} from "../../../../shared/agent";
import {
  toolLogFromRuntimeLoop,
  toolLogFromStep,
  type ToolLogItem,
} from "../toolLogProjection";
import { createCapabilityPresentation } from "../capabilityPresentation";
import { createToolCapabilityDescriptionOverrides } from "../capabilityDescriptionOverrides";
import {
  filterCapabilityDescriptors,
  isDirectExecutableCapability,
} from "../toolCapabilityFilters";
import {
  buildCapabilitySourceCards,
  buildToolHealthItems,
  type CapabilitySourceCard,
  type ToolHealthItem,
} from "../toolPanelOverviewProjection";

export type OverviewCapabilityKindFilter = CapabilityKind | "";
export type OverviewCapabilityRiskFilter = CapabilityRiskLevel | "";
export type OverviewApprovalFilter = "all" | "required" | "free";
export type OverviewHealthActionKey =
  | "ready"
  | "approval"
  | "mcp-error"
  | "plugin-error"
  | "trace";

interface RiskOption {
  value: CapabilityRiskLevel;
  label: string;
}

type MCPRow = MCPServerConfigSnapshot &
  MCPServerStatusSnapshot & {
    name: string;
    connected: boolean;
    tools_count: number;
    resources_count: number;
    prompts_count: number;
  };

export interface ToolPanelOverviewPresentationState {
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
  mcpLoadError: Ref<string>;
}

export function useToolPanelOverviewPresentation(
  state: ToolPanelOverviewPresentationState,
) {
  const filterKind = ref<OverviewCapabilityKindFilter>("");
  const filterRisk = ref<OverviewCapabilityRiskFilter>("");
  const filterApproval = ref<OverviewApprovalFilter>("all");
  const searchText = ref("");
  const activeHealthKey = ref<OverviewHealthActionKey | "">("");

  const riskOptions = computed<RiskOption[]>(() => [
    { value: "safe", label: t("tools.risk.safe") },
    { value: "low", label: t("tools.risk.low") },
    { value: "medium", label: t("tools.risk.medium") },
    { value: "high", label: t("tools.risk.high") },
    { value: "critical", label: t("tools.risk.critical") },
  ]);

  const capabilityDescriptionOverrides = computed(() =>
    createToolCapabilityDescriptionOverrides(t),
  );

  const capabilityPresentation = createCapabilityPresentation({
    translate: t,
    descriptionOverrides: () => ({
      byId: capabilityDescriptionOverrides.value.byId,
      byName: capabilityDescriptionOverrides.value.byName,
      byDescription: capabilityDescriptionOverrides.value.byDescription,
    }),
    riskOptions: () => riskOptions.value,
  });

  const { displayCapabilityDescription, riskLabel } = capabilityPresentation;
  const normalizedSearch = computed(() => searchText.value.trim().toLowerCase());
  const loadingSnapshots = computed(
    () => state.loadingCapabilities.value || state.loadingPlugins.value || state.loadingMcp.value,
  );
  const readyCapabilityCount = computed(
    () => state.capabilities.value.filter(isDirectExecutableCapability).length,
  );
  const approvalRequiredCount = computed(
    () => state.capabilities.value.filter((item) => item.requiresApproval).length,
  );
  const pluginIssueCount = computed(
    () =>
      state.pluginStates.value.filter((item) =>
        ["blocked", "error", "degraded"].includes(item.status),
      ).length + state.pluginLoadFailures.value.length,
  );
  const mcpRows = computed<MCPRow[]>(() => {
    const snapshot = state.mcpSnapshot.value;
    if (!snapshot) return [];
    return Object.entries(snapshot.servers || {})
      .map(([name, server]) => {
        const status = snapshot.status?.[name] || {};
        return {
          ...server,
          ...status,
          name,
          transport: status.transport || server.transport,
          enabled: server.enabled,
          connected: Boolean(status.connected),
          tools_count: status.tools_count ?? 0,
          resources_count: status.resources_count ?? 0,
          prompts_count: status.prompts_count ?? 0,
        };
      })
      .sort(
        (left, right) =>
          Number(right.enabled) - Number(left.enabled) ||
          left.name.localeCompare(right.name, "zh-CN"),
      );
  });
  const mcpErrorCount = computed(
    () => mcpRows.value.filter((server) => isMcpErrored(server)).length,
  );
  const healthItems = computed<ToolHealthItem[]>(() =>
    buildToolHealthItems(
      {
        ready: readyCapabilityCount.value,
        approval: approvalRequiredCount.value,
        mcpError: state.mcpLoadError.value ? 1 : mcpErrorCount.value,
        pluginError: pluginIssueCount.value,
        trace: recentToolLogs.value.length,
      },
      t,
    ),
  );
  const sourceCards = computed<CapabilitySourceCard[]>(() =>
    buildCapabilitySourceCards(state.capabilities.value, t),
  );
  const pluginHealthLabel = computed(() => {
    const blocked = state.pluginStates.value.filter((item) =>
      ["blocked", "error"].includes(item.status),
    ).length;
    const degraded = state.pluginStates.value.filter(
      (item) => item.status === "degraded",
    ).length;
    if (state.pluginLoadFailures.value.length)
      return t("tools.history.pluginLoadFailures", {
        count: state.pluginLoadFailures.value.length,
      });
    if (blocked) return t("tools.history.pluginBlocked", { count: blocked });
    if (degraded) return t("tools.history.pluginDegraded", { count: degraded });
    if (state.pluginStates.value.length)
      return t("tools.history.pluginLoaded", {
        count: state.pluginStates.value.length,
      });
    return t("tools.history.pluginEmpty");
  });
  const pluginHealthTagType = computed<
    "success" | "warning" | "danger" | "info" | "primary"
  >(() => {
    if (state.pluginLoadFailures.value.length) return "danger";
    if (
      state.pluginStates.value.some((item) =>
        ["blocked", "error"].includes(item.status),
      )
    )
      return "danger";
    if (state.pluginStates.value.some((item) => item.status === "degraded"))
      return "warning";
    if (state.pluginStates.value.length) return "success";
    return "info";
  });
  const filteredCapabilities = computed(() =>
    filterCapabilityDescriptors(
      state.capabilities.value,
      {
        health:
          activeHealthKey.value === "ready" || activeHealthKey.value === "trace"
            ? activeHealthKey.value
            : "",
        kind: filterKind.value,
        risk: filterRisk.value,
        approval: filterApproval.value,
        query: normalizedSearch.value,
      },
      displayCapabilityDescription,
    ),
  );
  const selectedCapability = computed(() => {
    const selected = filteredCapabilities.value.find(
      (item) => item.id === state.selectedCapabilityId.value,
    );
    return selected ?? filteredCapabilities.value[0] ?? null;
  });
  const traceToolLogs = computed<ToolLogItem[]>(() => {
    const snapshot = state.agentTrace.value;
    if (!snapshot) return [];
    const items: ToolLogItem[] = [];
    for (const step of snapshot.steps || []) {
      if (!step.tool && !step.capability_id && !step.capability_kind) continue;
      items.push(toolLogFromStep(step, t));
    }
    for (const loop of snapshot.runtime_loop || []) {
      const entry = toolLogFromRuntimeLoop(loop);
      if (entry) items.push(entry);
    }
    return items;
  });
  const recentToolLogs = computed(() =>
    [...state.logs.value, ...traceToolLogs.value]
      .sort((a, b) => b.sortKey.localeCompare(a.sortKey))
      .slice(0, 20),
  );
  const activeFilterLabel = computed(() => {
    const kind =
      sourceCards.value.find((item) => item.kind === filterKind.value)?.title ||
      t("tools.source.all");
    const risk = filterRisk.value
      ? riskLabel(filterRisk.value)
      : t("tools.filter.allRisks");
    const approval =
      filterApproval.value === "required"
        ? t("tools.health.approval")
        : filterApproval.value === "free"
          ? t("tools.approvalFree")
          : t("tools.filter.allApprovals");
    const preset = healthItems.value.find(
      (item) => item.key === activeHealthKey.value,
    )?.label;
    return `${preset || kind} 路 ${risk} 路 ${approval}`;
  });

  function isMcpErrored(server: MCPRow) {
    return Boolean(
      server.enabled &&
        !server.connected &&
        (server.last_error || server.inventory_error || server.message),
    );
  }

  function applyHealthAction(action: OverviewHealthActionKey) {
    activeHealthKey.value = action;
    if (action === "ready") {
      filterKind.value = "";
      filterRisk.value = "";
      filterApproval.value = "all";
      searchText.value = "";
      return;
    }
    if (action === "approval") {
      filterKind.value = "";
      filterRisk.value = "";
      filterApproval.value = "required";
      searchText.value = "";
      return;
    }
    if (action === "mcp-error") {
      filterKind.value = "mcp-tool";
      filterRisk.value = "";
      filterApproval.value = "all";
      searchText.value = "";
      return;
    }
    if (action === "plugin-error") {
      filterKind.value = "plugin-tool";
      filterRisk.value = "";
      filterApproval.value = "all";
      searchText.value = "";
      return;
    }
    if (action === "trace") {
      filterKind.value = "";
      filterRisk.value = "";
      filterApproval.value = "all";
      searchText.value = "";
    }
  }

  return {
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
  };
}
