<template>
  <section class="model-setup" aria-labelledby="onboarding-model-title">
    <h3 id="onboarding-model-title">{{ t('onboarding.model.title') }}</h3>

    <el-form label-position="top" @submit.prevent="saveAndTest">
      <div class="model-fields">
        <el-form-item :label="t('onboarding.model.provider')">
          <el-select v-model="draft.provider" :disabled="busy || checking" @change="applyProvider">
            <el-option v-for="option in providers" :key="option.value" :label="option.label" :value="option.value" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('onboarding.model.model')">
          <el-input v-model="draft.model" :disabled="busy || checking" autocomplete="off" :placeholder="t('onboarding.model.modelPlaceholder')" />
        </el-form-item>
        <el-form-item class="wide-field" :label="t('onboarding.model.endpoint')">
          <el-input v-model="draft.baseUrl" :disabled="busy || checking" autocomplete="url" placeholder="https://api.example.com/v1" />
        </el-form-item>
        <el-form-item class="wide-field" :label="t('onboarding.model.apiKey')">
          <el-input v-model="draft.apiKey" :disabled="busy || checking" type="password" show-password autocomplete="new-password" :placeholder="t('onboarding.model.apiKeyPlaceholder')" />
        </el-form-item>
      </div>
      <p v-if="error" class="model-error" role="alert">{{ t(error) }}</p>
      <details v-if="errorDetail">
        <summary>{{ t('onboarding.probeDetails') }}</summary>
        <p>{{ errorDetail }}</p>
      </details>
      <div class="model-actions">
        <el-button native-type="submit" type="primary" :loading="busy || checking" :disabled="!canSubmit || checking">
          <el-icon><Connection /></el-icon>{{ t('onboarding.model.saveAndTest') }}
        </el-button>
      </div>
    </el-form>
  </section>
</template>

<script setup lang="ts">
import { ElIcon } from 'element-plus'
import 'element-plus/es/components/icon/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { ElOption, ElSelect } from 'element-plus'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import { computed, onMounted, ref } from 'vue'
import { ElForm, ElFormItem } from 'element-plus'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import { Connection } from '@element-plus/icons-vue'
import { settingsClient } from '@/api/clients/settings-client'
import { t } from '@/i18n'
import { useSettingsStore } from '@/state/settingsStore'
import { LLM_PROVIDER_BASE_URLS, getLlmProviderOptions, type LlmProviderPreset } from '@/domains/settings/llmProviders'

const props = defineProps<{ checking: boolean }>()
const emit = defineEmits<{ saved: []; saving: [active: boolean] }>()
const settingsStore = useSettingsStore()
const busy = ref(false)
const error = ref('')
const errorDetail = ref('')
const draft = ref({ provider: 'custom' as LlmProviderPreset, baseUrl: '', apiKey: '', model: '' })
const providers = computed(() => getLlmProviderOptions(t('common.custom')))
const canSubmit = computed(() => Boolean(draft.value.baseUrl.trim() && draft.value.model.trim()))

const syncDraft = (): void => {
  draft.value.provider = providers.value.some(item => item.value === settingsStore.state.llm.provider)
    ? settingsStore.state.llm.provider as LlmProviderPreset
    : 'custom'
  draft.value.baseUrl = settingsStore.state.llm.base_url
  draft.value.model = settingsStore.state.llm.model
}

const applyProvider = (value: string | number | boolean): void => {
  const provider = String(value) as LlmProviderPreset
  draft.value.provider = provider
  if (provider !== 'custom') draft.value.baseUrl = LLM_PROVIDER_BASE_URLS[provider]
}

const saveAndTest = async (): Promise<void> => {
  if (!canSubmit.value || busy.value || props.checking) return
  busy.value = true
  emit('saving', true)
  error.value = ''
  errorDetail.value = ''
  let settingsSaved = false
  try {
    const apiKey = draft.value.apiKey.trim()
    const saved = await settingsClient.save({
      llm: {
        provider: draft.value.provider,
        base_url: draft.value.baseUrl.trim(),
        model: draft.value.model.trim(),
        ...(apiKey ? { api_key: apiKey } : {}),
      },
    })
    settingsSaved = true
    draft.value.apiKey = ''
    let reload = saved.runtime_reload?.sections?.['llm']
    if (reload) {
      const target = reload.target_revision
      const deadline = Date.now() + 10_000
      while (reload.state === 'pending' || reload.state === 'applying') {
        if (Date.now() >= deadline) {
          error.value = 'onboarding.model.savedPending'
          return
        }
        await new Promise(resolve => setTimeout(resolve, 350))
        const current = (await settingsClient.runtimeStatus()).sections?.['llm']
        if (!current || current.target_revision !== target) {
          error.value = 'onboarding.model.savedPending'
          return
        }
        reload = current
      }
      if (reload.state !== 'applied' || reload.applied_revision !== target) {
        error.value = reload.state === 'failed' || reload.state === 'unavailable'
          ? 'onboarding.model.applyFailed' : 'onboarding.model.savedPending'
        errorDetail.value = reload.error || ''
        return
      }
    }
    emit('saved')
  } catch (cause) {
    error.value = settingsSaved ? 'onboarding.model.savedPending' : 'onboarding.model.saveUnconfirmed'
    errorDetail.value = cause instanceof Error ? cause.message : ''
  } finally {
    busy.value = false
    emit('saving', false)
  }
}

onMounted(async () => {
  if (!settingsStore.state.loading) await settingsStore.fetchSettings()
  syncDraft()
})
</script>

<style scoped>
.model-setup {
  padding-top: 20px;
  border-top: 1px solid var(--yui-border, #d9e1ea);
}

.model-setup h3 { margin: 0 0 12px; font-size: 16px; }

.model-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 16px; }
.wide-field { grid-column: 1 / -1; }
.model-actions { display: flex; justify-content: flex-end; }
.model-error { margin: 0 0 12px; overflow-wrap: anywhere; color: #b91c1c; font-size: 13px; }

@media (max-width: 520px) {
  .model-fields { grid-template-columns: minmax(0, 1fr); }
  .wide-field { grid-column: auto; }
  .model-actions :deep(.el-button) { width: 100%; }
}
</style>
