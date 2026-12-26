<template>
  <el-card class="panel-card register-card" shadow="never">
    <template #header>
      <div class="card-head compact">
        <div>
          <strong>{{ t('governance.addMcpTitle') }}</strong>
        </div>
        <el-tag type="primary">{{ transportLabel(mcpForm.transport) }}</el-tag>
      </div>
    </template>
    <div v-if="mcpPresets.length" class="preset-grid">
      <article v-for="preset in mcpPresets" :key="preset.id" class="preset-card" :class="{ installed: preset.installed }">
        <div>
          <strong>{{ preset.name }}</strong>
          <span>{{ preset.description }}</span>
        </div>
        <div class="preset-meta">
          <el-tag size="small" type="info">{{ presetCategoryLabel(preset.category) }}</el-tag>
          <el-tag size="small" type="primary">{{ transportLabel(preset.transport) }}</el-tag>
          <el-tag v-if="preset.env_keys?.length" size="small" type="warning">{{ t('governance.envKeyCount', { count: preset.env_keys.length }) }}</el-tag>
          <el-tag v-if="preset.header_keys?.length" size="small" type="danger">{{ t('governance.headerKeyCount', { count: preset.header_keys.length }) }}</el-tag>
        </div>
        <el-button
          size="small"
          type="primary"
          plain
          :disabled="preset.installed"
          :loading="installMcpPresetRequest.loading"
          @click="installPreset(preset.id)"
        >
          {{ preset.installed ? t('governance.installed') : t('governance.install') }}
        </el-button>
      </article>
    </div>
    <el-alert v-if="installMcpPresetRequest.error" class="panel-alert" :title="installMcpPresetRequest.error" type="error" show-icon :closable="false" />
    <div class="form-grid">
      <el-input v-model="mcpForm.name" size="small" :placeholder="t('governance.mcpNamePlaceholder')" />
      <el-select v-model="mcpForm.transport" size="small">
        <el-option label="HTTP" value="http" />
        <el-option label="SSE" value="sse" />
        <el-option label="STDIO" value="stdio" />
        <el-option :label="t('governance.transportStreamableHttp')" value="streamable_http" />
      </el-select>
      <el-input v-if="mcpForm.transport !== 'stdio'" v-model="mcpForm.base_url" size="small" class="wide" :placeholder="t('governance.mcpBaseUrlPlaceholder')" />
      <el-input v-if="mcpForm.transport === 'stdio'" v-model="mcpForm.command" size="small" :placeholder="t('governance.mcpCommandPlaceholder')" />
    </div>
    <details class="advanced-connection-details">
      <summary>{{ t('governance.advancedConnection') }}</summary>
      <div class="advanced-connection-fields">
        <el-input v-if="mcpForm.transport === 'stdio'" v-model="mcpForm.args_text" size="small" :placeholder="t('governance.argsPlaceholder')" />
        <el-input v-model="mcpForm.env_text" size="small" class="wide" :placeholder="t('governance.envPlaceholder')" />
        <el-input v-model="mcpForm.headers_text" size="small" class="wide" :placeholder="t('governance.headersPlaceholder')" />
      </div>
    </details>
    <el-alert v-if="addMcpRequest.error" class="panel-alert" :title="addMcpRequest.error" type="error" show-icon :closable="false" />
    <div class="submit-row">
      <el-button type="primary" :disabled="!canSubmitMcp" :loading="addMcpRequest.loading" @click="submitMcp">{{ t('governance.registerAndRefresh') }}</el-button>
    </div>
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { MCPServerPresetSnapshot } from '@/../shared/agent'
import { createGovernancePresentation } from '../governancePresentation'
import { useMcpRegistration } from '../composables/useMcpRegistration'
import type { McpRegistrationActions, McpRegistrationRequest } from '../composables/useMcpRegistration'

const props = defineProps<McpRegistrationActions & {
  mcpPresets: MCPServerPresetSnapshot[]
  installMcpPresetRequest: McpRegistrationRequest
}>()

const { mcpForm, canSubmitMcp, submitMcp, installPreset } = useMcpRegistration(props)
const { transportLabel, presetCategoryLabel } = createGovernancePresentation(t)
</script>

<style scoped>
.panel-card,
.preset-card {
  border: 1px solid var(--yui-border);
  background: var(--yui-surface);
  box-shadow: var(--yui-shadow-card);
}

.panel-card {
  border-radius: var(--yui-radius-card);
}

.advanced-connection-details {
  color: var(--yui-muted);
  font-size: 12px;
}

.advanced-connection-details summary {
  cursor: pointer;
  color: var(--yui-muted);
}

.advanced-connection-details summary:hover {
  color: var(--yui-text);
}

.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.card-head > div:first-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.card-head.compact {
  align-items: flex-start;
}

.panel-alert {
  margin-bottom: 12px;
  border-radius: 14px;
}

.form-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 120px;
  gap: 10px;
}

.preset-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
  margin-bottom: 12px;
}

.preset-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border-radius: var(--yui-radius-card);
}

.preset-card.installed {
  opacity: 0.72;
}

.preset-card > div:first-child {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 4px;
}

.preset-card strong {
  color: var(--yui-text);
}

.preset-card span {
  color: var(--yui-muted);
  font-size: 12px;
  line-height: 1.45;
}

.preset-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  justify-content: flex-end;
}

.form-grid .wide {
  grid-column: 1 / -1;
}

.advanced-connection-details {
  margin-top: 10px;
}

.advanced-connection-fields {
  display: grid;
  gap: 10px;
  margin-top: 10px;
}

.submit-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

@media (max-width: 760px) {
  .card-head {
    align-items: flex-start;
  }

  .card-head {
    flex-direction: column;
  }

  .preset-card {
    grid-template-columns: 1fr;
  }

  .preset-meta {
    justify-content: flex-start;
  }
}
</style>
