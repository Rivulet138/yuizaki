<template>
  <PanelShell :title="t('promptPanel.panel.title')" tone="companion">
    <div class="prompt-panel">
      <div v-if="contextSaveError" class="persona-save-error" role="alert">
        <div>
          <span>{{ t(contextSaveStatus === 'conflict' ? 'shell.workspaceSave.conflict' : 'promptPanel.persona.contextSaveFailed') }}</span>
          <details v-if="contextSaveStatus !== 'conflict'" :key="contextSaveError">
            <summary>{{ t('promptPanel.persona.errorDetails') }}</summary>
            <div>{{ contextSaveError }}</div>
          </details>
        </div>
        <el-button
          size="small"
          plain
          @click="workspaceStore.retryContextSave(activeWorkspace.id)"
          >{{ t("promptPanel.persona.retrySave") }}</el-button
        >
      </div>
      <nav
        class="persona-tabs"
        role="tablist"
        :aria-label="t('promptPanel.persona.personaSections')"
      >
        <button
          v-for="view in views"
          :id="`persona-tab-${view.id}`"
          :key="view.id"
          type="button"
          role="tab"
          :aria-selected="activeView === view.id"
          :aria-controls="`persona-view-${view.id}`"
          :tabindex="activeView === view.id ? 0 : -1"
          :class="{ active: activeView === view.id }"
          @click="activeView = view.id"
          @keydown="onViewKeydown($event, view.id)"
        >
          {{ view.label }}
        </button>
      </nav>
      <div class="persona-workbench">
        <div
          class="persona-main"
          role="tabpanel"
          :id="`persona-view-${activeView}`"
          :aria-labelledby="`persona-tab-${activeView}`"
        >
          <WorkspacePromptEditor :section="activeView" />
          <details
            v-show="activeView === 'role'"
            class="prompt-card persona-source"
            id="companion-persona"
          >
            <summary>
              {{ t("promptPanel.persona.companionPersona")
              }}<span>{{ activeCompanion?.name || "—" }}</span>
            </summary>
            <header class="prompt-card-header">
              <div>
                <h3>
                  {{ t("promptPanel.persona.companionPrompt") }}
                </h3>
                <span>{{
                  activeCompanion?.name || t("promptPanel.companion.noProfile")
                }}</span>
              </div>
              <div class="prompt-card-actions">
                <el-button
                  size="small"
                  plain
                  :loading="companionLoading"
                  @click="loadCompanions"
                  >{{ t("promptPanel.companion.refresh") }}</el-button
                >
                <el-button
                  size="small"
                  type="primary"
                  :disabled="
                    !activeCompanion ||
                    !companionPromptDirty ||
                    applyingCompanionRuntime
                  "
                  :loading="savingCompanionPrompt"
                  @click="saveCompanionPersonaPrompt"
                  >{{ t("promptPanel.companion.save") }}</el-button
                >
              </div>
            </header>
            <el-input
              v-model="companionPersonaPrompt"
              type="textarea"
              :rows="4"
              resize="vertical"
              :disabled="!activeCompanion"
              :aria-label="t('promptPanel.persona.companionPrompt')"
            />
            <el-button
              v-if="companionPromptDirty"
              size="small"
              plain
              @click="resetCompanionDraft"
              >{{ t("promptPanel.persona.discardSaved") }}</el-button
            >
            <p v-if="activeRuntimeApplication" role="status">
              {{ t(runtimeStatusLabels[activeRuntimeApplication.status]) }}
            </p>
            <el-button
              v-if="
                activeRuntimeApplication &&
                activeRuntimeApplication.status !== 'applied'
              "
              size="small"
              plain
              :loading="applyingCompanionRuntime"
              :disabled="savingCompanionPrompt"
              @click="applySavedCompanionPrompt"
              >{{ t("promptPanel.persona.retryRuntime") }}</el-button
            >
            <details v-if="companionConflict" role="status">
              <summary>
                {{ t("promptPanel.persona.remotePersona") }}
              </summary>
              <pre>{{ activeCompanion?.persona_prompt }}</pre>
            </details>
          </details>

          <SessionPersonaOverrides v-show="activeView === 'behavior'" />

          <section
            v-show="activeView === 'behavior'"
            class="prompt-card persona-source"
            id="workspace-instructions"
          >
            <header class="prompt-card-header">
              <div>
                <h3>{{ t("promptPanel.persona.workspaceInstructions") }}</h3>
                <span>{{ activeWorkspace.name }}</span>
              </div>
              <el-button
                size="small"
                type="primary"
                :disabled="!workspacePromptDirty"
                :loading="savingWorkspacePrompt"
                @click="saveWorkspaceSystemPrompt"
                >{{ t("promptPanel.workspace.save") }}</el-button
              >
            </header>
            <el-input
              v-model="workspaceSystemPrompt"
              type="textarea"
              :rows="4"
              resize="vertical"
              :aria-label="t('promptPanel.persona.workspaceInstructions')"
            />
            <el-button
              v-if="workspacePromptDirty"
              size="small"
              plain
              @click="resetWorkspaceDraft"
              >{{ t("promptPanel.persona.discardSaved") }}</el-button
            >
            <details v-if="workspaceConflict" role="status">
              <summary>
                {{ t("promptPanel.persona.remotePrompt") }}
              </summary>
              <pre>{{ activeWorkspace.system_prompt }}</pre>
            </details>
          </section>
        </div>
        <PersonaOverview :context="activeWorkspace.context" />
      </div>
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElButton, ElInput } from "element-plus";
import "element-plus/es/components/button/style/css";
import "element-plus/es/components/input/style/css";
import { computed, ref } from "vue";
import PanelShell from "@/shared/components/panel/PanelShell.vue";
import { t } from "@/i18n";
import WorkspacePromptEditor from "@/shared/components/prompt/WorkspacePromptEditor.vue";
import { useWorkspaceStore } from "@/stores/workspaceStore";
import PersonaOverview from "../components/PersonaOverview.vue";
import SessionPersonaOverrides from "../components/SessionPersonaOverrides.vue";
import { usePersonaPromptSources } from "../composables/usePersonaPromptSources";

const workspaceStore = useWorkspaceStore();
const {
  activeWorkspace,
  activeCompanion,
  companionLoading,
  workspaceSystemPrompt,
  workspacePromptDirty,
  workspaceConflict,
  savingWorkspacePrompt,
  saveWorkspaceSystemPrompt,
  resetWorkspaceDraft,
  companionPersonaPrompt,
  companionPromptDirty,
  companionConflict,
  savingCompanionPrompt,
  saveCompanionPersonaPrompt,
  resetCompanionDraft,
  loadCompanions,
  applyingCompanionRuntime,
  activeRuntimeApplication,
  applySavedCompanionPrompt,
} = usePersonaPromptSources(workspaceStore);

const activeView = ref<"role" | "world" | "behavior">("role");
const views = computed(
  () =>
    [
      { id: "role", label: t("promptPanel.persona.character") },
      { id: "world", label: t("promptPanel.persona.lorebook") },
      { id: "behavior", label: t("promptPanel.persona.behavior") },
    ] as const,
);
const onViewKeydown = (event: KeyboardEvent, id: string) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index = views.value.findIndex((view) => view.id === id);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? views.value.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + views.value.length) %
          views.value.length;
  activeView.value = views.value[next]!.id;
  (event.currentTarget as HTMLElement).parentElement
    ?.querySelector<HTMLButtonElement>(`#persona-tab-${activeView.value}`)
    ?.focus();
};
const contextSaveError = computed(
  () => workspaceStore.contextSaveError?.[activeWorkspace.value.id] || "",
);
const contextSaveStatus = computed(
  () => workspaceStore.contextSaveStatus?.[activeWorkspace.value.id],
);
const runtimeStatusLabels = {
  pending: "promptPanel.persona.runtimeIncomplete",
  selectionChanged: "promptPanel.persona.selectionChanged",
  failed: "promptPanel.persona.runtimeFailed",
  applied: "promptPanel.persona.runtimeApplied",
} as const;
</script>

<style scoped>
.prompt-panel {
  --el-text-color-primary: var(--yui-text);
  --el-text-color-regular: var(--yui-text);
  --el-text-color-secondary: var(--yui-muted);
  --el-text-color-placeholder: var(--yui-muted);
  --el-bg-color: var(--yui-surface-raised);
  --el-fill-color-blank: var(--yui-surface-raised);
  --el-fill-color-light: var(--yui-surface-muted);
  --el-border-color: var(--yui-border);
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.prompt-panel :deep(.el-input__count),
.prompt-panel :deep(.el-textarea .el-input__count) {
  color: var(--yui-muted);
  background: var(--yui-surface-raised);
}
.persona-tabs {
  display: flex;
  gap: 6px;
  border-bottom: 1px solid var(--yui-border);
  padding-bottom: 8px;
}
.persona-tabs button {
  font: inherit;
  font-size: 13px;
  font-weight: 650;
  color: var(--yui-muted);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  padding: 9px 16px;
  cursor: pointer;
  white-space: nowrap;
}
.persona-tabs button:hover {
  background: var(--yui-surface-muted);
  color: var(--yui-text);
}
.persona-tabs button.active {
  background: var(--yui-accent-soft);
  color: var(--yui-accent);
  border-color: var(--yui-border);
}
.persona-tabs button:focus-visible,
.persona-source summary:focus-visible {
  outline: 2px solid var(--yui-accent);
  outline-offset: 3px;
}
.persona-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 250px;
  gap: 22px;
  align-items: start;
}
.persona-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.prompt-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-raised);
  padding: 16px;
}
.persona-source summary {
  cursor: pointer;
  color: var(--yui-text);
  font-size: 13px;
  font-weight: 650;
}
.persona-source summary span {
  float: right;
  font-size: 12px;
  color: var(--yui-muted);
  font-weight: 400;
}
.persona-source[open] > summary {
  margin-bottom: 16px;
}
.prompt-card-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.prompt-card-header h3 {
  margin: 0;
  color: var(--yui-text);
  font-size: 13px;
}
.prompt-card-header span {
  display: block;
  margin-top: 5px;
  color: var(--yui-muted);
  font-size: 12px;
}
.prompt-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.persona-save-error {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--el-color-danger);
  font-size: 13px;
  overflow-wrap: anywhere;
}
@media (max-width: 1180px) {
  .persona-workbench {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 760px) {
  .persona-tabs {
    gap: 2px;
  }
  .persona-tabs button {
    padding: 9px 10px;
  }
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    transition: none !important;
  }
}
</style>
