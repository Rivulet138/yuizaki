<template>
  <PanelShell :title="t('tools.title')" tone="tool">
    <div class="tool-panel">
      <ToolStreamRecovery :panel="stream" />
      <p
        v-for="(status, source) in requests.listStatus.value"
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
          @click="activeToolView = view.id"
        >
          {{ view.label }}
        </button>
      </nav>

      <div v-show="activeToolView === 'status'" class="tool-view-stack">
        <ToolHealthSummary
          :items="overview.healthItems"
          :active-key="overview.activeHealthKey"
          @select="applyHealthAction"
        />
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
        :loading-snapshots="overview.loadingSnapshots"
        :loading-capabilities="overview.loadingCapabilities"
        :capability-load-error="overview.capabilityLoadError"
        :filtered-capabilities="overview.filteredCapabilities"
        :selected-capability="overview.selectedCapability"
        :presentation="overview.capabilityPresentation"
        @source-change="overview.activeHealthKey = ''"
        @select="overview.selectedCapabilityId = $event"
        @refresh="refreshSnapshots"
        @retry="overview.loadCapabilities"
        @manage-mcp="openMcpManagement"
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

      <ToolHistoryPanel
        v-show="activeToolView === 'history'"
        :plugin-tools="overview.pluginTools"
        :plugin-health-tag-type="overview.pluginHealthTagType"
        :plugin-health-label="overview.pluginHealthLabel"
        :recent-tool-logs="overview.recentToolLogs"
      />
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { usePanelLifecycle } from "@/app/composables/usePanelLifecycle";
import { useUiCapabilities } from "@/app/composables/useUiCapabilities";
import PanelShell from "@/shared/components/panel/PanelShell.vue";
import ToolHistoryPanel from "./ToolHistoryPanel.vue";
import ToolSkillsPanel from "./ToolSkillsPanel.vue";
import ToolHealthSummary from "./ToolHealthSummary.vue";
import CapabilityWorkspacePanel from "./CapabilityWorkspacePanel.vue";
import ToolStreamPanel from "./ToolStreamPanel.vue";
import ToolStreamRecovery from "./ToolStreamRecovery.vue";
import { t } from "@/i18n";
import { useToolPanelRequests } from "../composables/useToolPanelRequests";
import { useToolPanelOverview } from "../composables/useToolPanelOverview";
import { useToolPanelSkills } from "../composables/useToolPanelSkills";
import { useToolPanelStream } from "../composables/useToolPanelStream";

type ToolViewId = "status" | "stream" | "capabilities" | "skills" | "history";

const toolViews = computed<Array<{ id: ToolViewId; label: string }>>(() => [
  { id: "status", label: t("tools.view.status") },
  { id: "stream", label: t("tools.view.stream") },
  { id: "capabilities", label: t("tools.view.capabilities") },
  { id: "skills", label: t("tools.view.skills") },
  { id: "history", label: t("tools.view.history") },
]);

const activeToolView = ref<ToolViewId>("status");

const route = useRoute();

const router = useRouter();

const uiCapabilities = useUiCapabilities();

const openMcpManagement = () => {
  const workspaceId = String(route.params.workspaceId || "default");
  void router.push(`/w/${encodeURIComponent(workspaceId)}/agent-governance`);
};

const requests = useToolPanelRequests();
const overview = reactive(useToolPanelOverview(requests));
const skills = reactive(useToolPanelSkills(requests));
const stream = reactive(useToolPanelStream(requests));

function applyHealthAction(
  action: Parameters<typeof overview.applyHealthAction>[0],
) {
  overview.applyHealthAction(action);
  activeToolView.value = "capabilities";
}

async function refreshSnapshots() {
  await Promise.all([overview.refresh(), stream.refresh()]);
}

usePanelLifecycle(
  async () => {
    requests.active.value = true;
    await Promise.all([
      skills.loadImportedSkills(),
      refreshSnapshots(),
      uiCapabilities.refresh(),
    ]);
    if (stream.uncertainStreamRequest) await stream.reconcileStreamExecution();
  },
  () => {
    requests.invalidate();
    overview.pause();
    skills.pause();
    stream.pause();
  },
);
</script>

<style scoped src="./ToolPanel.css"></style>
