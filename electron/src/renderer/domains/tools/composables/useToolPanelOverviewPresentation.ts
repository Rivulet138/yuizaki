import { computed, ref, type Ref } from "vue";
import { t } from "@/i18n";
import type {
  CapabilityDescriptor,
  CapabilityKind,
  CapabilityRiskLevel,
} from "../../../../shared/capability";
import { createCapabilityPresentation } from "../capabilityPresentation";
import { createToolCapabilityDescriptionOverrides } from "../capabilityDescriptionOverrides";
import { filterCapabilityDescriptors, type ApprovalFilter } from "../toolCapabilityFilters";
import { buildCapabilitySourceCards } from "../toolPanelOverviewProjection";

export type OverviewCapabilityKindFilter = CapabilityKind | "";
export type OverviewCapabilityRiskFilter = CapabilityRiskLevel | "";

interface RiskOption {
  value: CapabilityRiskLevel;
  label: string;
}

interface ToolPanelOverviewPresentationState {
  capabilities: Ref<CapabilityDescriptor[]>;
  selectedCapabilityId: Ref<string>;
}

export function useToolPanelOverviewPresentation(
  state: ToolPanelOverviewPresentationState,
) {
  const filterKind = ref<OverviewCapabilityKindFilter>("");
  const filterRisk = ref<OverviewCapabilityRiskFilter>("");
  const filterApproval = ref<ApprovalFilter>("all");
  const searchText = ref("");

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
  const sourceCards = computed(() =>
    buildCapabilitySourceCards(state.capabilities.value, t),
  );
  const filteredCapabilities = computed(() =>
    filterCapabilityDescriptors(
      state.capabilities.value,
      {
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
  const activeFilterLabel = computed(() => {
    const kind =
      sourceCards.value.find((item) => item.kind === filterKind.value)?.title ||
      t("tools.source.all");
    const risk = filterRisk.value
      ? riskLabel(filterRisk.value)
      : t("tools.filter.allRisks");
    const approval = t({
      all: "tools.approvalAll",
      required: "tools.approvalRequired",
      free: "tools.approvalFree",
      direct: "tools.approvalDirect",
    }[filterApproval.value]);
    return [kind, risk, approval].join(" \u00b7 ");
  });

  return {
    filterKind,
    filterRisk,
    filterApproval,
    searchText,
    riskOptions,
    capabilityPresentation,
    sourceCards,
    filteredCapabilities,
    selectedCapability,
    activeFilterLabel,
  };
}
