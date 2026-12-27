<template>
  <div class="workspace-prompt-editor" :class="{ 'is-dense': dense }">
    <section v-if="showMode" v-show="section === 'all' || section === 'behavior'" class="prompt-section">
      <header class="prompt-section-header">
        <h3>{{ t('promptPanel.mode.title') }}</h3>
      </header>
      <div class="mode-segment">
        <button
          v-for="mode in promptModeOptions"
          :key="mode.value"
          type="button"
          :class="{ active: workspacePromptMode === mode.value }"
          @click="workspacePromptMode = mode.value"
        >
          {{ mode.label }}
        </button>
      </div>
    </section>

    <section v-show="section === 'all' || section === 'behavior'" class="prompt-section">
      <header class="prompt-section-header">
        <h3>{{ t('promptPanel.base.title') }}</h3>
        <el-button size="small" text @click="resetBasePrompts">{{ t('promptPanel.base.reset') }}</el-button>
      </header>
      <el-form class="prompt-form" label-position="top" @submit.prevent>
        <el-form-item :label="t('promptPanel.base.workLabel')">
          <el-input v-model="promptEngineeringModel.workPrompt" type="textarea" :rows="dense ? 4 : 6" resize="none" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.base.dailyLabel')">
          <el-input v-model="promptEngineeringModel.dailyPrompt" type="textarea" :rows="dense ? 4 : 6" resize="none" />
        </el-form-item>
      </el-form>
    </section>

    <section v-show="section === 'all' || section === 'role'" class="prompt-section role-section">
      <header class="prompt-section-header">
        <h3>{{ t('promptPanel.persona.workspaceCard') }}</h3>
        <div class="section-actions">
          <input ref="roleCardFileInput" class="hidden-file-input" type="file" accept=".json,application/json" @change="importRoleCardFile">
          <el-button size="small" plain :title="t('promptPanel.persona.importCardHint')" @click="openRoleCardFilePicker">{{ t('promptPanel.roleCard.import') }}</el-button>
          <el-button size="small" plain :title="t('promptPanel.persona.exportCardHint')" :disabled="!hasRoleCardContent(roleCardModel)" @click="exportRoleCardFile">{{ t('promptPanel.roleCard.export') }}</el-button>
          <el-switch v-model="roleCardModel.enabled" size="small" :aria-label="t('promptPanel.persona.enableCard')" />
        </div>
      </header>
      <el-form class="prompt-form role-fields" label-position="top" @submit.prevent>
        <el-form-item class="role-field-wide" :label="t('promptPanel.persona.characterName')">
          <el-input v-model="roleCardModel.name" :maxlength="240" :placeholder="t('promptPanel.persona.nameHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.identity')">
          <el-input v-model="roleCardModel.description" type="textarea" :maxlength="1600" show-word-limit :rows="4" resize="vertical" :placeholder="t('promptPanel.persona.identityHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.personality')">
          <el-input v-model="roleCardModel.personality" type="textarea" :maxlength="1600" show-word-limit :rows="4" resize="vertical" :placeholder="t('promptPanel.persona.personalityHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.scenario')">
          <el-input v-model="roleCardModel.scenario" type="textarea" :maxlength="1600" show-word-limit :rows="4" resize="vertical" :placeholder="t('promptPanel.persona.scenarioHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.voice')">
          <el-input v-model="roleCardModel.instructions" type="textarea" :maxlength="1600" show-word-limit :rows="4" resize="vertical" :placeholder="t('promptPanel.persona.voiceHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.examples')">
          <el-input v-model="roleCardModel.exampleDialogue" type="textarea" :maxlength="1600" show-word-limit :rows="5" resize="vertical" :placeholder="t('promptPanel.persona.exampleHint')" />
        </el-form-item>
        <el-form-item :label="t('promptPanel.persona.greetingReference')">
          <el-input v-model="roleCardModel.firstMessage" type="textarea" :rows="5" :maxlength="500" show-word-limit resize="vertical" :placeholder="t('promptPanel.persona.greetingHint')" />
        </el-form-item>
      </el-form>
      <details class="alternate-greetings">
        <summary>{{ t('promptPanel.persona.alternateGreetings') }} <span>{{ roleCardModel.alternateGreetings?.length || 0 }}</span></summary>
        <div class="greeting-actions">
          <el-button size="small" plain :aria-pressed="(roleCardModel.greetingIndex ?? -1) === -1" @click="roleCardModel.greetingIndex = -1">{{ (roleCardModel.greetingIndex ?? -1) === -1 ? t('promptPanel.persona.mainSelected') : t('promptPanel.persona.useMain') }}</el-button>
          <el-button size="small" plain :disabled="(roleCardModel.alternateGreetings?.length || 0) >= 20" @click="addGreeting">{{ t('promptPanel.persona.addGreeting') }}</el-button>
        </div>
        <article v-for="(_, index) in roleCardModel.alternateGreetings" :key="index" class="greeting-entry">
          <header>
            <strong>{{ t('promptPanel.persona.greeting') }} {{ index + 1 }}</strong>
            <div class="greeting-actions">
              <el-button size="small" plain :aria-pressed="roleCardModel.greetingIndex === index" @click="roleCardModel.greetingIndex = index">{{ roleCardModel.greetingIndex === index ? t('promptPanel.persona.selected') : t('promptPanel.persona.useReference') }}</el-button>
              <el-button size="small" plain :disabled="index === 0" :aria-label="t('promptPanel.persona.moveGreetingUp')" @click="moveGreeting(index, -1)">↑</el-button>
              <el-button size="small" plain :disabled="index === (roleCardModel.alternateGreetings?.length || 0) - 1" :aria-label="t('promptPanel.persona.moveGreetingDown')" @click="moveGreeting(index, 1)">↓</el-button>
              <el-button size="small" plain @click="removeGreeting(index)">{{ t('promptPanel.persona.remove') }}</el-button>
            </div>
          </header>
          <el-input v-model="roleCardModel.alternateGreetings![index]" type="textarea" :rows="3" :maxlength="500" show-word-limit resize="vertical" :aria-label="`${t('promptPanel.persona.greeting')} ${index + 1}`" />
        </article>
      </details>
      <details class="role-json-editor">
        <summary>{{ t('promptPanel.persona.editJson') }}</summary>
        <el-input v-model="roleCardJson" type="textarea" :rows="10" resize="vertical" :aria-label="t('promptPanel.roleCard.jsonLabel')" @input="roleCardJsonDirty = true" />
        <p v-if="roleCardJsonError" class="prompt-field-error" role="alert">{{ roleCardJsonError }}</p>
        <div class="section-actions">
          <el-button size="small" plain @click="resetRoleCardJson">{{ t('promptPanel.persona.readCard') }}</el-button>
          <el-button size="small" type="primary" :disabled="!roleCardJson.trim() || !roleCardJsonDirty" @click="applyRoleCardJson(roleCardJson)">{{ t('promptPanel.persona.applyJson') }}</el-button>
        </div>
      </details>
    </section>

    <WorkspacePromptEditorWorldBook
      v-show="section === 'all' || section === 'world'"
      :dense="dense"
      :state="worldBook"
    />
  </div>
</template>

<script setup lang="ts">
import { ElButton, ElForm, ElFormItem, ElInput, ElSwitch } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import { computed, nextTick, reactive, watch } from 'vue'
import { t } from '@/i18n'
import { cloneRoleCard, hasRoleCardContent } from '@/domains/prompt/character-card'
import { defaultDailyPrompt, defaultWorkPrompt, isBuiltinDailyPrompt, isBuiltinWorkPrompt, useWorkspaceStore } from '@/stores/workspaceStore'
import type { WorkspacePromptEngineering, WorkspacePromptMode } from '@/../shared/workspace'
import WorkspacePromptEditorWorldBook from './WorkspacePromptEditorWorldBook.vue'
import { useWorkspacePromptEditorRoleCard } from './useWorkspacePromptEditorRoleCard'
import { cloneWorldBook, useWorkspacePromptEditorWorldBook } from './useWorkspacePromptEditorWorldBook'

withDefaults(defineProps<{
  showMode?: boolean
  dense?: boolean
  section?: 'all' | 'role' | 'world' | 'behavior'
}>(), {
  showMode: true,
  dense: false,
  section: 'all',
})

const workspaceStore = useWorkspaceStore()
let syncingPromptContext = false

const promptEngineeringModel = reactive<WorkspacePromptEngineering>({
  workPrompt: defaultWorkPrompt(),
  dailyPrompt: defaultDailyPrompt(),
})

const promptModeOptions = computed<Array<{ label: string; value: WorkspacePromptMode }>>(() => [
  { label: t('promptPanel.mode.auto'), value: 'auto' },
  { label: t('promptPanel.mode.work'), value: 'work' },
  { label: t('promptPanel.mode.daily'), value: 'daily' },
])

const activeWorkspaceId = computed(() => workspaceStore.activeWorkspaceId)
const workspacePromptMode = computed<WorkspacePromptMode>({
  get: () => workspaceStore.activeWorkspace.context.promptMode || 'auto',
  set: (mode) => workspaceStore.updateWorkspaceContext(activeWorkspaceId.value, { promptMode: mode }),
})

const worldBook = useWorkspacePromptEditorWorldBook(activeWorkspaceId)
const {
  worldBookModel, selectedWorldEntryIds, worldBookPreviewText, worldBookJson, worldBookJsonError,
} = worldBook
const {
  roleCardModel, roleCardJson, roleCardJsonError, roleCardJsonDirty, resetRoleCardJson,
  addGreeting, removeGreeting, moveGreeting, applyRoleCardJson,
  roleCardFileInput, openRoleCardFilePicker, importRoleCardFile, exportRoleCardFile,
} = useWorkspacePromptEditorRoleCard(
  activeWorkspaceId, worldBookModel, worldBook.importEmbeddedWorldBook, () => syncingPromptContext,
)

const clonePromptEngineering = (source?: Partial<WorkspacePromptEngineering>): WorkspacePromptEngineering => ({
  workPrompt: source?.workPrompt?.trim() && !isBuiltinWorkPrompt(source.workPrompt) ? source.workPrompt : defaultWorkPrompt(),
  dailyPrompt: source?.dailyPrompt?.trim() && !isBuiltinDailyPrompt(source.dailyPrompt) ? source.dailyPrompt : defaultDailyPrompt(),
})

const syncPromptModelsFromWorkspace = () => {
  syncingPromptContext = true
  selectedWorldEntryIds.value = []
  worldBookPreviewText.value = ''
  Object.assign(promptEngineeringModel, clonePromptEngineering(workspaceStore.activeWorkspace.context.promptEngineering))
  Object.assign(roleCardModel, cloneRoleCard(workspaceStore.activeWorkspace.context.roleCard))
  resetRoleCardJson()
  Object.assign(worldBookModel, cloneWorldBook(workspaceStore.activeWorkspace.context.worldBook))
  worldBookJson.value = ''
  worldBookJsonError.value = ''
  void nextTick(() => { syncingPromptContext = false })
}

const persistPromptContext = (patch: Parameters<typeof workspaceStore.updateWorkspaceContext>[1]) => {
  if (!syncingPromptContext) workspaceStore.updateWorkspaceContext(activeWorkspaceId.value, patch)
}

const resetBasePrompts = () => {
  promptEngineeringModel.workPrompt = defaultWorkPrompt()
  promptEngineeringModel.dailyPrompt = defaultDailyPrompt()
}

syncPromptModelsFromWorkspace()
watch(activeWorkspaceId, syncPromptModelsFromWorkspace, { flush: 'sync' })
watch(promptEngineeringModel, () => persistPromptContext({ promptEngineering: clonePromptEngineering(promptEngineeringModel) }), { deep: true })
watch(roleCardModel, () => {
  persistPromptContext({ roleCard: cloneRoleCard(roleCardModel) })
  if (!syncingPromptContext && !roleCardJsonDirty.value) resetRoleCardJson()
}, { deep: true })
watch(worldBookModel, () => persistPromptContext({ worldBook: cloneWorldBook(worldBookModel) }), { deep: true })
</script>

<style scoped>
.alternate-greetings { border-top: 1px solid var(--yui-border); padding-top: 14px; }
.alternate-greetings > summary { cursor: pointer; font-size: 13px; font-weight: 650; color: var(--yui-text); }
.alternate-greetings > summary span { color: var(--yui-muted); font-weight: 400; margin-left: 6px; }
.greeting-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.alternate-greetings > .greeting-actions { margin: 14px 0; }
.greeting-actions :deep(.el-button + .el-button) { margin-left: 0; }
.greeting-entry { padding: 14px 0; border-top: 1px solid var(--yui-border); }
.greeting-entry > header { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; margin-bottom: 10px; font-size: 13px; }

.role-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px 22px; }
.role-field-wide { grid-column: 1 / -1; }
.role-fields :deep(.el-form-item) { margin-bottom: 0; min-width: 0; }
.role-json-editor { border-top: 1px solid var(--yui-border); padding-top: 12px; }
.role-json-editor summary { cursor: pointer; color: var(--yui-text); font-size: 13px; padding: 4px 0 12px; }
.role-json-editor .section-actions { margin-top: 10px; justify-content: flex-end; }
@media (max-width: 1060px) { .role-fields { grid-template-columns: minmax(0, 1fr); } }

.workspace-prompt-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.prompt-section {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 12px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 10px;
  background: var(--yui-surface-raised, #fff);
  padding: 14px;
}

.is-dense .prompt-section {
  padding: 12px;
}

:deep(.prompt-section-header) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

:deep(.prompt-section-header h3) {
  margin: 0;
  color: var(--yui-text, #111827);
  font-size: 14px;
  font-weight: 820;
  letter-spacing: 0;
}

.section-actions {
  display: inline-flex;
  min-width: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

:deep(.mode-segment) {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 10px;
  background: var(--yui-surface-muted, #f8fafc);
  padding: 4px;
}

:deep(.mode-segment button) {
  min-width: 0;
  min-height: 30px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--yui-muted, #64748b);
  cursor: pointer;
  font-size: 13px;
  font-weight: 760;
}

:deep(.mode-segment button:hover),
:deep(.mode-segment button:focus-visible) {
  background: var(--yui-surface-raised, #fff);
  color: var(--yui-text, #111827);
  outline: none;
}

:deep(.mode-segment button.active) {
  background: var(--yui-surface-raised, #fff);
  color: var(--yui-accent, #047857);
  box-shadow: var(--yui-shadow-card, 0 6px 16px rgba(15, 23, 42, 0.08));
}

.prompt-form {
  min-width: 0;
}

:deep(.prompt-field-error) {
  margin: -6px 0 0;
  color: #b91c1c;
  font-size: 12px;
  line-height: 1.5;
}

:deep(.hidden-file-input) {
  display: none;
}

:deep(.el-form-item) {
  margin-bottom: 12px;
}

:deep(.el-form-item:last-child) {
  margin-bottom: 0;
}
</style>
