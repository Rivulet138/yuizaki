import { computed, ref } from "vue";
import { t } from "@/i18n";
import { pluginClient, systemClient } from "@/api/client";
import { describeFailure } from "@/shared/errors/describe-error";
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
import type { ToolPanelRequests } from "./useToolPanelRequests";

export function useToolPanelOverview(requests: ToolPanelRequests) {
  const { beginListRead, listSucceeded, listFailed } = requests;
  type TagType = "success" | "warning" | "danger" | "info" | "primary";

  type CapabilityKindFilter = CapabilityKind | "";

  type CapabilityRiskFilter = CapabilityRiskLevel | "";

  type ApprovalFilter = "all" | "required" | "free";

  type HealthActionKey =
    "ready" | "approval" | "mcp-error" | "plugin-error" | "trace";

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

  const logs = ref<ToolLogItem[]>([]);

  const pluginTools = ref<PluginToolCapabilityContribution[]>([]);

  const pluginStates = ref<PluginRuntimeState[]>([]);

  const pluginLoadFailures = ref<PluginLoadFailure[]>([]);

  const capabilities = ref<CapabilityDescriptor[]>([]);

  const agentTrace = ref<AgentTraceSnapshot | null>(null);

  const mcpSnapshot = ref<MCPSnapshot | null>(null);

  const filterKind = ref<CapabilityKindFilter>("");

  const filterRisk = ref<CapabilityRiskFilter>("");

  const filterApproval = ref<ApprovalFilter>("all");

  const searchText = ref("");

  const selectedCapabilityId = ref("");

  const activeHealthKey = ref<HealthActionKey | "">("");

  const loadingCapabilities = ref(false);

  const loadingPlugins = ref(false);

  const loadingMcp = ref(false);

  const capabilityLoadError = ref("");

  const mcpLoadError = ref("");

  let pluginLoadSequence = 0;

  let capabilityLoadSequence = 0;

  let toolTraceLoadSequence = 0;

  let mcpLoadSequence = 0;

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

  const normalizedSearch = computed(() =>
    searchText.value.trim().toLowerCase(),
  );

  const loadingSnapshots = computed(
    () => loadingCapabilities.value || loadingPlugins.value || loadingMcp.value,
  );

  const readyCapabilityCount = computed(
    () => capabilities.value.filter(isDirectExecutableCapability).length,
  );

  const approvalRequiredCount = computed(
    () => capabilities.value.filter((item) => item.requiresApproval).length,
  );

  const pluginIssueCount = computed(
    () =>
      pluginLoadFailures.value.length +
      pluginStates.value.filter((item) =>
        ["blocked", "error", "degraded"].includes(item.status),
      ).length,
  );

  const mcpRows = computed<MCPRow[]>(() => {
    const snapshot = mcpSnapshot.value;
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

  const mcpErrorCount = computed(() =>
    mcpLoadError.value ? 1 : mcpRows.value.filter(isMcpErrored).length,
  );

  const healthItems = computed<ToolHealthItem[]>(() =>
    buildToolHealthItems(
      {
        ready: readyCapabilityCount.value,
        approval: approvalRequiredCount.value,
        mcpError: mcpErrorCount.value,
        pluginError: pluginIssueCount.value,
        trace: recentToolLogs.value.length,
      },
      t,
    ),
  );

  const sourceCards = computed<CapabilitySourceCard[]>(() =>
    buildCapabilitySourceCards(capabilities.value, t),
  );

  const pluginHealthLabel = computed(() => {
    const blocked = pluginStates.value.filter((item) =>
      ["blocked", "error"].includes(item.status),
    ).length;
    const degraded = pluginStates.value.filter(
      (item) => item.status === "degraded",
    ).length;
    if (pluginLoadFailures.value.length)
      return t("tools.history.pluginLoadFailures", {
        count: pluginLoadFailures.value.length,
      });
    if (blocked) return t("tools.history.pluginBlocked", { count: blocked });
    if (degraded) return t("tools.history.pluginDegraded", { count: degraded });
    if (pluginStates.value.length)
      return t("tools.history.pluginLoaded", {
        count: pluginStates.value.length,
      });
    return t("tools.history.pluginEmpty");
  });

  const pluginHealthTagType = computed<TagType>(() => {
    if (pluginLoadFailures.value.length) return "danger";
    if (
      pluginStates.value.some((item) =>
        ["blocked", "error"].includes(item.status),
      )
    )
      return "danger";
    if (pluginStates.value.some((item) => item.status === "degraded"))
      return "warning";
    if (pluginStates.value.length) return "success";
    return "info";
  });

  const filteredCapabilities = computed(() =>
    filterCapabilityDescriptors(
      capabilities.value,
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
      (item) => item.id === selectedCapabilityId.value,
    );
    return selected ?? filteredCapabilities.value[0] ?? null;
  });

  const traceToolLogs = computed<ToolLogItem[]>(() => {
    const snapshot = agentTrace.value;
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
    [...logs.value, ...traceToolLogs.value]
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

  function applyHealthAction(action: HealthActionKey) {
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

  const pushLog = (text: string) => {
    const now = new Date();
    logs.value.unshift({
      time: now.toLocaleTimeString(),
      text,
      source: t("tools.stream.localSource"),
      status: "ok",
      sortKey: now.toISOString(),
    });
    if (logs.value.length > 20) logs.value.pop();
  };

  async function loadPlugins() {
    const isCurrent = beginListRead("plugins");
    const requestId = ++pluginLoadSequence;
    loadingPlugins.value = true;
    try {
      const payload = await pluginClient.list();
      if (!isCurrent()) return;
      if (requestId !== pluginLoadSequence) return;
      pluginTools.value = payload.toolCapabilities ?? [];
      pluginStates.value = payload.pluginStates ?? [];
      pluginLoadFailures.value = payload.loadFailures ?? [];
      listSucceeded("plugins");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("plugins", error);
      if (requestId !== pluginLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      pushLog(t("tools.log.pluginLoadFailed", { message }));
    } finally {
      if (requestId === pluginLoadSequence) loadingPlugins.value = false;
    }
  }

  async function loadCapabilities() {
    const isCurrent = beginListRead("capabilities");
    const requestId = ++capabilityLoadSequence;
    loadingCapabilities.value = true;
    capabilityLoadError.value = "";
    try {
      const snapshot = await systemClient.capabilities();
      if (!isCurrent()) return;
      if (requestId !== capabilityLoadSequence) return;
      capabilities.value = snapshot.capabilities ?? [];
      if (
        !capabilities.value.some(
          (item) => item.id === selectedCapabilityId.value,
        ) &&
        capabilities.value[0]
      ) {
        selectedCapabilityId.value = capabilities.value[0].id;
      }
      listSucceeded("capabilities");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("capabilities", error);
      if (requestId !== capabilityLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      capabilityLoadError.value = t("tools.log.capabilityLoadFailed", {
        message,
      });
    } finally {
      if (requestId === capabilityLoadSequence)
        loadingCapabilities.value = false;
    }
  }

  async function loadToolTrace() {
    const isCurrent = beginListRead("history");
    const requestId = ++toolTraceLoadSequence;
    try {
      const snapshot = await systemClient.agentTrace();
      if (!isCurrent()) return;
      if (requestId !== toolTraceLoadSequence) return;
      agentTrace.value = snapshot;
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
    loadingMcp.value = true;
    mcpLoadError.value = "";
    try {
      const snapshot = await systemClient.mcp();
      if (!isCurrent()) return;
      if (requestId !== mcpLoadSequence) return;
      mcpSnapshot.value = snapshot;
      listSucceeded("mcp");
    } catch (error) {
      if (!isCurrent()) return;
      listFailed("mcp", error);
      if (requestId !== mcpLoadSequence) return;
      const message = describeFailure(error, t("tools.log.unknownError"));
      mcpLoadError.value = t("tools.log.mcpLoadFailed", { message });
    } finally {
      if (requestId === mcpLoadSequence) loadingMcp.value = false;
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
    loadingPlugins.value = false;
    loadingCapabilities.value = false;
    loadingMcp.value = false;
  }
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
