<template>
  <PanelShell :title="t('tools.title')" tone="tool">
    <div class="tool-panel">
      <ToolStreamRecovery
        :panel="stream"
        :audit-error="requests.listStatus.value.actionAudit?.error"
        @retry-audit="discoverStreamRecovery"
      />
      <p
        v-for="(status, source) in visibleListStatus"
        v-show="status.error"
        :key="`error:${source}`"
        role="alert"
      >
        {{
          t("tools.recovery.listRefreshFailed", {
            source: requests.listLabels.value[source] || source,
            error: status.error,
          })
        }}
      </p>
      <nav
        class="tool-view-nav"
        :aria-label="t('tools.viewNavAria')"
        role="tablist"
      >
        <button
          v-for="view in toolViews"
          :key="view.id"
          type="button"
          role="tab"
          class="tool-view-button"
          :class="{ active: activeToolView === view.id }"
          :aria-selected="activeToolView === view.id"
          @click="selectToolView(view.id)"
        >
          {{ view.label }}
        </button>
      </nav>

      <div v-show="activeToolView === 'capabilities'" class="tool-management-links">
        <RouterLink v-for="link in managementLinks" :key="link.to" :to="link.to">{{ link.label }}</RouterLink>
      </div>

      <ToolStreamPanel v-show="activeToolView === 'stream'" :panel="stream" />

      <CapabilityWorkspacePanel
        v-show="activeToolView === 'capabilities'"
        v-model:search-text="overview.searchText"
        v-model:filter-kind="overview.filterKind"
        v-model:filter-risk="overview.filterRisk"
        v-model:filter-approval="overview.filterApproval"
        :active-filter-label="overview.activeFilterLabel"
        :source-cards="overview.sourceCards"
        :risk-options="overview.riskOptions"
        :loading-capabilities="overview.loadingCapabilities"
        :capability-load-error="overview.capabilityLoadError"
        :filtered-capabilities="overview.filteredCapabilities"
        :selected-capability="overview.selectedCapability"
        :presentation="overview.capabilityPresentation"
        @select="overview.selectedCapabilityId = $event"
        @refresh="overview.loadCapabilities"
      />

      <ToolSkillsPanel
        v-show="activeToolView === 'skills'"
        v-model:search-text="skills.skillSearchText"
        v-model:category-filter="skills.skillCategoryFilter"
        :all-skill-items="skills.allSkillItems"
        :filtered-skill-items="skills.filteredSkillItems"
        :imported-skill-count="skills.importedSkillItems.length"
        :selected-skill-ids="skills.selectedSkillIds"
        :has-active-skill-filter="skills.hasActiveSkillFilter"
        :can-delete-filtered-skills="skills.canDeleteFilteredSkills"
        :loading-imported-skills="skills.loadingImportedSkills"
        :saving-imported-skills="skills.savingImportedSkills"
        :imported-skill-backend-ready="skills.importedSkillBackendReady"
        :imported-skill-storage-error="skills.importedSkillStorageError"
        @import-input="skills.skillImportInput = $event"
        @import-files="skills.handleSkillFileImport"
        @open-import="skills.openSkillImport"
        @toggle-selection="skills.toggleSkillSelection"
        @toggle-filtered="skills.toggleFilteredSkillSelection"
        @select-filtered="skills.selectFilteredImportedSkills"
        @clear-selection="skills.clearSkillSelection"
        @delete-selected="skills.deleteSelectedSkills"
        @delete-filtered="skills.deleteFilteredImportedSkills"
        @remove="skills.removeImportedSkill"
      />
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from "vue";
import { RouterLink, useRoute } from "vue-router";
import { usePanelLifecycle } from "@/app/composables/usePanelLifecycle";
import { useUiCapabilities } from "@/app/composables/useUiCapabilities";
import { buildSidebarRoute } from "@/navigation/sidebarNavigation";
import { usePanelView } from "@/navigation/usePanelView";
import PanelShell from "@/shared/components/panel/PanelShell.vue";
import ToolSkillsPanel from "./ToolSkillsPanel.vue";
import CapabilityWorkspacePanel from "./CapabilityWorkspacePanel.vue";
import ToolStreamPanel from "./ToolStreamPanel.vue";
import ToolStreamRecovery from "./ToolStreamRecovery.vue";
import { t } from "@/i18n";
import { useToolPanelRequests } from "../composables/useToolPanelRequests";
import { useToolPanelOverview } from "../composables/useToolPanelOverview";
import { useToolPanelSkills } from "../composables/useToolPanelSkills";
import { useToolPanelStream } from "../composables/useToolPanelStream";

type ToolViewId = "stream" | "capabilities" | "skills";

const toolViews = computed<Array<{ id: ToolViewId; label: string }>>(() => [
  { id: "capabilities", label: t("tools.view.capabilities") },
  { id: "skills", label: t("tools.view.skills") },
  { id: "stream", label: t("tools.view.stream") },
]);

const route = useRoute();
const workspaceId = computed(() => String(route.params.workspaceId || "default"));
const managementLinks = computed(() => [
  { to: buildSidebarRoute(workspaceId.value, "agent-governance", "mcp"), label: t("tools.manageMcp") },
  { to: buildSidebarRoute(workspaceId.value, "plugins"), label: t("navigation.plugins.title") },
  { to: buildSidebarRoute(workspaceId.value, "agent-trace", "traces"), label: t("tools.openTrace") },
]);
const { activeView: activeToolView, selectView: selectToolView, isCurrentPanel } = usePanelView("tool", toolViews, "capabilities");

const uiCapabilities = useUiCapabilities();

const requests = useToolPanelRequests();
const overview = reactive(useToolPanelOverview(requests));
const skills = reactive(useToolPanelSkills(requests));
const stream = reactive(useToolPanelStream(requests));
const visibleListStatus = computed(() => Object.fromEntries(
  Object.entries(requests.listStatus.value).filter(([source]) => {
    if (source === "capabilities" || source === "actionAudit") return false; // Rendered next to the owner.
    if (source === "skills") return activeToolView.value === "skills";
    return activeToolView.value === "stream" || (source === "actions" && Boolean(stream.uncertainStreamRequest));
  }),
));

async function refreshToolView(view: ToolViewId) {
  if (view === "skills") return skills.loadImportedSkills();
  if (view === "capabilities") return overview.loadCapabilities();
  await stream.refresh();
  if (stream.uncertainStreamRequest) await stream.reconcileStreamExecution();
}

async function discoverStreamRecovery() {
  if (stream.loadingStreamActions) return;
  await stream.loadStreamActions();
  if (requests.active.value && stream.uncertainStreamRequest) await stream.reconcileStreamExecution();
}

const lifecycle = usePanelLifecycle(
  async () => {
    requests.active.value = true;
    const view = activeToolView.value;
    await Promise.all([
      refreshToolView(view),
      uiCapabilities.refresh(),
      // Keep recovery discoverable from every view without loading the hidden live console.
      view !== "stream" ? discoverStreamRecovery() : undefined,
    ]);
  },
  () => {
    requests.invalidate();
    overview.pause();
    skills.pause();
    stream.pause();
  },
);
watch(activeToolView, (view) => {
  if (!isCurrentPanel() || !lifecycle.active.value || !requests.active.value) return;
  void refreshToolView(view);
});
</script>

<style scoped src="./ToolPanel.css"></style>
