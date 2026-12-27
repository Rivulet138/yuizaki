<template>
  <el-drawer
    :model-value="visible"
    :title="t('workspaceDrawer.title')"
    direction="rtl"
    size="400px"
    class="workspace-drawer"
    @update:model-value="$emit('update:visible', $event)"
  >
    <div class="drawer-content">
      <section class="drawer-section">
        <h3>{{ t('workspaceDrawer.scene.title') }}</h3>
        <el-form label-position="top" size="default" class="w-full">
          <el-form-item :label="t('workspaceDrawer.scene.name')">
            <el-input data-testid="workspace-name" :model-value="workspace.name" :placeholder="t('workspaceDrawer.scene.namePlaceholder')" @change="updateField('name', $event)" />
          </el-form-item>
          <el-form-item :label="t('workspaceDrawer.scene.description')">
            <el-input :model-value="workspace.description || ''" type="textarea" :rows="3" :placeholder="t('workspaceDrawer.scene.descriptionPlaceholder')" resize="none" @change="updateField('description', $event)" />
          </el-form-item>
        </el-form>
      </section>

      <el-divider />

      <section class="drawer-section">
        <div class="section-heading">
          <h3>{{ t('workspaceDrawer.avatar.title') }}</h3>
          <router-link :to="canonicalRoute('pet')" class="text-link" data-testid="workspace-companion-manage">
            {{ t('workspaceDrawer.avatar.manage') }}
          </router-link>
        </div>
        <el-select :model-value="workspace.companion_profile_id || 'default'" class="w-full" @change="updateField('companion_profile_id', $event)">
          <el-option v-for="companion in companions" :key="companion.id" :label="companion.name" :value="companion.id" />
        </el-select>
        <div class="quick-summary" :aria-label="t('workspaceDrawer.avatar.summaryAria')">
          <div><span>{{ t('workspaceDrawer.avatar.model') }}</span><strong>{{ activeCompanion?.model_id || t('workspaceDrawer.avatar.followProfile') }}</strong></div>
          <div><span>{{ t('workspaceDrawer.avatar.voice') }}</span><strong>{{ t('workspaceDrawer.avatar.followVoice') }}</strong></div>
        </div>
      </section>

      <el-divider />

      <section class="drawer-section" :aria-label="t('workspaceDrawer.runtime.aria')">
        <h3>{{ t('workspaceDrawer.runtime.title') }}</h3>
        <label class="toggle-row">
          <span>
            <strong>{{ t('workspaceDrawer.runtime.mute') }}</strong>
          </span>
          <input
            data-testid="workspace-mute"
            type="checkbox"
            :checked="muted"
            :aria-label="t('workspaceDrawer.runtime.mute')"
            @change="emitMuted($event)"
          />
        </label>
      </section>

      <el-divider />

      <ProactiveSettingsSection
        :visible="visible"
        :workspace-id="workspace.id"
        :opportunity="proactiveOpportunity"
      />

      <el-divider />

      <section class="drawer-section">
        <h3>{{ t('workspaceDrawer.capabilities.title') }}</h3>
        <el-form label-position="top" class="w-full">
          <el-form-item :label="t('workspaceDrawer.capabilities.modelProfile')">
            <el-select :model-value="workspace.llm_profile_id || ''" class="w-full" @change="updateField('llm_profile_id', $event || null)">
              <el-option :label="t('workspaceDrawer.capabilities.globalModel')" value="" />
              <el-option v-for="profile in modelProfiles" :key="profile.id" :label="profile.label" :value="profile.id" />
            </el-select>
          </el-form-item>
          <el-form-item :label="t('workspaceDrawer.capabilities.model')">
            <el-input :model-value="workspace.default_model || ''" :placeholder="t('workspaceDrawer.capabilities.profileModel')" @change="updateField('default_model', $event)" />
          </el-form-item>
          <el-form-item :label="t('workspaceDrawer.capabilities.plugins')">
            <el-select :model-value="workspace.plugin_preset == null ? 'global' : 'custom'" class="w-full" @change="updateField('plugin_preset', $event === 'global' ? null : optionalPlugins.filter(plugin => plugin.enabled).map(plugin => plugin.id))">
              <el-option :label="t('workspaceDrawer.capabilities.globalPlugins')" value="global" />
              <el-option :label="t('workspaceDrawer.capabilities.customPlugins')" value="custom" />
            </el-select>
            <el-select v-if="workspace.plugin_preset != null" :model-value="workspace.plugin_preset" multiple class="w-full" @change="updateField('plugin_preset', $event)">
              <el-option v-for="plugin in optionalPlugins" :key="plugin.id" :label="plugin.name" :value="plugin.id" :disabled="!plugin.enabled || !plugin.loaded" />
            </el-select>
          </el-form-item>
        </el-form>
        <div class="summary-link">
          <span>{{ t('workspaceDrawer.capabilities.memory') }}</span><strong>{{ memoryScopeSummary }}</strong>
        </div>
        <div class="summary-link">
          <span>{{ t('workspaceDrawer.capabilities.tools') }}</span><strong>{{ toolSummary }}</strong>
        </div>
        <div class="summary-link">
          <span>MCP</span><strong>{{ workspace.mcp_preset_id || t('workspaceDrawer.capabilities.allMcp') }}</strong>
        </div>
      </section>
    </div>
  </el-drawer>
</template>

<script setup lang="ts">
import { ElDivider } from 'element-plus'
import 'element-plus/es/components/divider/style/css'
import { ElOption, ElSelect } from 'element-plus'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import { ElDrawer, ElForm, ElFormItem } from 'element-plus'
import 'element-plus/es/components/drawer/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { settingsClient, systemClient } from '@/api/client'
import type { PluginSnapshot } from '@/../shared/agent'
import type { LlmProviderProfile } from '@/api/clients/settings-client'
import type { CompanionRuntimeSnapshot } from '@/../shared/agent'
import { parseProactiveOpportunityIdentity } from '@/../shared/proactive'
import type { WorkspaceRecord } from '@/../shared/workspace'
import type { CompanionRecord } from '@/api/clients/companion-client'
import { useI18n } from '@/i18n'
import ProactiveSettingsSection from './components/ProactiveSettingsSection.vue'

const props = defineProps<{
  visible: boolean
  workspace: WorkspaceRecord
  companions: CompanionRecord[]
  activeCompanion: CompanionRecord | null
  muted: boolean
  runtimeSnapshot?: CompanionRuntimeSnapshot | null
}>()

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'update-field', field: string, value: string | string[] | null): void
  (e: 'set-muted', value: boolean): void
}>()

const { t } = useI18n()
const availableProfiles = ref<Record<string, LlmProviderProfile>>({})
const optionalPlugins = ref<PluginSnapshot[]>([])
const modelProfiles = computed(() => Object.entries(availableProfiles.value).map(([id, profile]) => ({
  id,
  label: `${id} · ${profile.model || profile.provider || id}`,
})))
watch(() => props.visible, async (visible) => {
  if (!visible) return
  try {
    const [settings, plugins] = await Promise.all([settingsClient.load(), systemClient.agentPlugins()])
    availableProfiles.value = settings.llm.profiles || {}
    optionalPlugins.value = plugins.plugins.filter(plugin => plugin.workspace_optional)
  } catch {
    ElMessage.error(t('workspaceDrawer.capabilities.loadFailed'))
  }
}, { immediate: true })
const proactiveOpportunity = computed(() => {
  const events = props.runtimeSnapshot?.heartbeat?.behavior_events ?? []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const identity = parseProactiveOpportunityIdentity(events[index])
    if (identity) return identity
  }
  return null
})
const updateField = (field: string, value: string | string[] | null) => emit('update-field', field, value)
const canonicalRoute = (panel: string) => `/w/${encodeURIComponent(props.workspace.id)}/${panel}`
const emitMuted = (value: Event) => {
  if (!(value.target instanceof HTMLInputElement)) return
  emit('set-muted', value.target.checked)
}

const memoryScopeSummary = computed(() => ({
  global: t('workspaceDrawer.memoryScope.global'),
  workspace: t('workspaceDrawer.memoryScope.workspace'),
  session: t('workspaceDrawer.memoryScope.session'),
}[props.workspace.memory_scope || 'workspace'] || props.workspace.memory_scope || t('workspaceDrawer.memoryScope.workspace')))

const toolSummary = computed(() => {
  const preset = props.workspace.tool_preset?.trim()
  if (!preset) return t('workspaceDrawer.capabilities.allTools')
  try {
    const parsed = JSON.parse(preset) as unknown
    if (Array.isArray(parsed)) {
      const ids = parsed.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      return ids.length ? ids.join(t('workspaceDrawer.toolSeparator')) : t('workspaceDrawer.capabilities.allTools')
    }
  } catch {
    // Older backends may store a named preset instead of a JSON list.
  }
  return preset
})
</script>

<style scoped>
:global(.el-drawer.workspace-drawer),
:global(.el-drawer.workspace-drawer .el-drawer__header),
:global(.el-drawer.workspace-drawer .el-drawer__body) {
  background: #fff !important;
  color: #000 !important;
}

:global(.el-drawer.workspace-drawer .el-drawer__header),
:global(.el-drawer.workspace-drawer .el-drawer__body),
:global(.el-drawer.workspace-drawer .el-drawer__body *) {
  color: #000;
}

:global(.el-drawer.workspace-drawer .el-input__wrapper),
:global(.el-drawer.workspace-drawer .el-textarea__inner),
:global(.el-drawer.workspace-drawer .el-select__wrapper) {
  background: #fff !important;
  color: #000 !important;
}

/* The drawer is teleported to body, so the light defaults above must be
   explicitly reversed for the global dark theme. Keep the whole selector
   inside :global(); otherwise Vue scoped CSS emits a bare :root rule. */
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-drawer__header),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-drawer__body) {
  background: #0f172a !important;
  color: #e5e7eb !important;
}

:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-drawer__header),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-drawer__body),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-drawer__body *) {
  color: #e5e7eb;
}

:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-input__wrapper),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-textarea__inner),
:global(:root[data-theme='dark'] .el-drawer.workspace-drawer .el-select__wrapper) {
  background: #111827 !important;
  color: #e5e7eb !important;
}

:global(.el-drawer.workspace-drawer .el-drawer__header) {
  margin-bottom: 0;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--yui-border);
}

:global(.el-drawer.workspace-drawer .el-drawer__body) {
  padding: 20px;
}

.drawer-content,
.drawer-section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.drawer-section h3 {
  margin: 0;
  color: var(--yui-text);
  font-size: 14px;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.text-link {
  color: var(--yui-accent);
  font-size: 12px;
  font-weight: 700;
  text-decoration: none;
}

.quick-summary {
  display: grid;
  gap: 8px;
}

.quick-summary > div,
.summary-link {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.quick-summary span,
.summary-link span {
  color: var(--yui-muted);
}

.quick-summary strong,
.summary-link strong {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
}

.toggle-row,
.preset-row {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
}

.toggle-row > span,
.preset-row > span {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.preset-row small {
  color: var(--yui-muted);
  line-height: 1.4;
}

.toggle-row input {
  width: 18px;
  height: 18px;
  flex: 0 0 auto;
  accent-color: var(--yui-primary);
}

.segmented-control {
  display: inline-flex;
  flex: 0 0 auto;
  border: 1px solid var(--yui-border-strong);
  border-radius: 6px;
  overflow: hidden;
}

.segmented-control button {
  min-height: 32px;
  padding: 0 10px;
  border: 0;
  background: var(--yui-surface);
  color: var(--yui-muted);
  cursor: pointer;
}

.segmented-control button + button {
  border-left: 1px solid var(--yui-border-strong);
}

.segmented-control button[aria-pressed='true'] {
  background: var(--yui-primary);
  color: #fff;
}

.summary-link {
  padding: 10px 0;
  border-bottom: 1px solid var(--yui-border);
  color: inherit;
  text-decoration: none;
}

.summary-link:focus-visible,
.text-link:focus-visible,
.segmented-control button:focus-visible,
.toggle-row input:focus-visible {
  outline: 2px solid var(--yui-primary);
  outline-offset: 2px;
}
</style>
