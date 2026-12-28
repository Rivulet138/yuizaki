<template>
  <PanelShell :title="t('i18n.title')" tone="admin">
    <div class="i18n-panel">
      <el-card shadow="never">
        <template #header>
          <div class="card-header">
            <strong>{{ t('i18n.backend.title') }}</strong>
            <el-button plain :loading="loading" @click="loadAll">{{ t('i18n.refresh') }}</el-button>
          </div>
        </template>
        <div class="language-row">
          <label for="diagnostic-locale">{{ t('i18n.previewLocale') }}</label>
          <el-select id="diagnostic-locale" v-model="selectedLocale" :disabled="!locales.length" class="locale-select">
            <el-option v-for="localeOption in locales" :key="localeOption" :label="backendLocaleLabel(localeOption)" :value="localeOption" />
          </el-select>
          <el-tag type="info">{{ t('i18n.currentBackend') }} · {{ currentLocale ? backendLocaleLabel(currentLocale) : t('i18n.unknown') }}</el-tag>
        </div>
        <el-alert v-if="loadError" :title="t('misc.backendDiagnosticsLoadFailed')" type="warning" show-icon :closable="false" />
        <details v-if="loadError && loadError !== t('misc.backendDiagnosticsLoadFailed')" class="messages-details">
          <summary>{{ t('i18n.title') }}</summary>
          <p>{{ redactDiagnosticText(loadError) }}</p>
        </details>
      </el-card>

      <el-card shadow="never">
        <template #header>
          <div class="card-header">
            <strong>{{ t('i18n.messages.title') }}</strong>
            <el-input v-model="messageKey" placeholder="common.save / errors.networkError" clearable class="key-input" />
          </div>
        </template>
        <div class="button-row">
          <el-button plain :disabled="!messageKey.trim()" :loading="lookupKind === 'message'" @click="lookupMessage">{{ t('i18n.lookup.message') }}</el-button>
          <el-button plain :disabled="!messageKey.trim()" :loading="lookupKind === 'error'" @click="lookupError">{{ t('i18n.lookup.error') }}</el-button>
        </div>
        <el-alert v-if="lastLookup" :title="lastLookup" :type="lookupFailed ? 'error' : 'info'" show-icon :closable="false" />
        <details v-if="lookupErrorDetail && lookupErrorDetail !== lastLookup" class="messages-details">
          <summary>{{ t('i18n.title') }}</summary>
          <p>{{ redactDiagnosticText(lookupErrorDetail) }}</p>
        </details>
        <details v-if="selectedLocale" class="messages-details" @toggle="onDictionaryToggle">
          <summary>{{ t('i18n.previewDictionary') }}</summary>
          <p v-if="dictionaryLoading" role="status">{{ t('i18n.loadingDictionary') }}</p>
          <template v-else-if="dictionaryError">
            <el-alert :title="t('misc.backendDiagnosticsLoadFailed')" type="warning" show-icon :closable="false" />
            <details v-if="dictionaryError !== t('misc.backendDiagnosticsLoadFailed')">
              <summary>{{ t('i18n.title') }}</summary>
              <p>{{ redactDiagnosticText(dictionaryError) }}</p>
            </details>
          </template>
          <pre v-else-if="Object.keys(messages).length" class="messages-preview">{{ messagesPreview }}</pre>
          <el-empty v-else :description="t('misc.translationsNotLoaded')" :image-size="48" />
        </details>
      </el-card>
    </div>
  </PanelShell>
</template>

<script setup lang="ts">
import { ElAlert } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { ElCard } from 'element-plus'
import 'element-plus/es/components/card/style/css'
import { ElEmpty } from 'element-plus'
import 'element-plus/es/components/empty/style/css'
import { ElTag } from 'element-plus'
import 'element-plus/es/components/tag/style/css'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import { ElOption, ElSelect } from 'element-plus'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import { useI18nDiagnostics } from '../composables/useI18nDiagnostics'
import PanelShell from '@/shared/components/panel/PanelShell.vue'
import { t } from '@/i18n'
import { redactDiagnosticText } from '@/app/runtime/companionDiagnosticExport'

const {
  loading, locales, currentLocale, selectedLocale, messages, messageKey, lastLookup, lookupFailed, lookupErrorDetail, loadError,
  dictionaryLoading, dictionaryError, lookupKind, messagesPreview, backendLocaleLabel, loadAll, setDictionaryOpen,
  lookupMessage, lookupError,
} = useI18nDiagnostics()
const onDictionaryToggle = (event: Event) => setDictionaryOpen((event.currentTarget as HTMLDetailsElement).open)
</script>

<style scoped>
.i18n-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card-header,
.language-row,
.button-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.card-header {
  justify-content: space-between;
}

.language-row,
.button-row {
  flex-wrap: wrap;
}

.locale-select,
.key-input {
  max-width: 320px;
}

.messages-preview {
  max-height: 360px;
  overflow: auto;
  padding: 12px;
  border: 1px solid var(--yui-border);
  border-radius: var(--yui-radius-card);
  background: var(--yui-surface-muted);
  color: var(--yui-text);
  font-size: 12px;
  line-height: 1.55;
}

.messages-details summary {
  cursor: pointer;
  color: var(--yui-muted);
  font-size: 12px;
}

.messages-details .messages-preview {
  margin-top: 10px;
}

@media (max-width: 760px) {
  .card-header,
  .language-row {
    align-items: stretch;
    flex-direction: column;
  }

  .locale-select,
  .key-input {
    max-width: none;
    width: 100%;
  }
}
</style>
