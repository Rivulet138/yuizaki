<template>
  <el-card class="settings-admin-card" shadow="never">
    <template #header>{{ t('settings.admin.title') }}</template>
    <el-collapse :model-value="adminCollapseNames" @update:model-value="updateAdminCollapseNames">
      <el-collapse-item :title="t('settings.admin.editor')" name="metadata">
        <div class="button-row">
          <el-button plain @click="emit('load')">{{ t('settings.admin.metadata') }}</el-button>
          <el-button plain type="warning" @click="emit('clearHistory')">{{ t('settings.admin.clearHistory') }}</el-button>
        </div>
        <pre class="settings-json">{{ JSON.stringify(settingsMetadata, null, 2) }}</pre>
        <el-table :data="settingsHistory" size="small" height="220">
          <el-table-column type="index" width="52" />
          <el-table-column :label="t('settings.admin.details')">
            <template #default="scope">
              <pre class="table-json">{{ JSON.stringify(scope.row, null, 2) }}</pre>
            </template>
          </el-table-column>
        </el-table>
        <div class="form-grid">
          <el-form-item :label="t('settings.key.rollbackSteps')">
            <el-input-number :model-value="rollbackSteps" :min="1" :max="20" controls-position="right" @update:model-value="emit('update:rollbackSteps', Number($event))" />
          </el-form-item>
          <el-form-item :label="t('settings.key.delete')">
            <el-input :model-value="deleteKey" placeholder="llm.model / tts.lang" @update:model-value="emit('update:deleteKey', String($event))" />
          </el-form-item>
        </div>
        <div class="form-grid">
          <el-form-item :label="t('settings.key.lookup')">
            <el-input :model-value="lookupKey" placeholder="summary.trigger_messages" @update:model-value="emit('update:lookupKey', String($event))" />
          </el-form-item>
          <el-form-item :label="t('settings.key.write')">
            <el-input :model-value="setKey" placeholder="system.theme" @update:model-value="emit('update:setKey', String($event))" />
          </el-form-item>
        </div>
        <el-form-item :label="t('settings.key.valueMode')">
          <el-select :model-value="setValueMode" @update:model-value="emit('update:setValueMode', String($event) as 'json' | 'string')">
            <el-option :label="t('settings.key.jsonMode')" value="json" />
            <el-option :label="t('settings.key.stringMode')" value="string" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('settings.key.value')">
          <el-input :model-value="setValueJson" type="textarea" :rows="2" :placeholder="setValueMode === 'json' ? '&quot;dark&quot; / 42 / {&quot;enabled&quot;:true}' : t('settings.key.stringPlaceholder')" @update:model-value="emit('update:setValueJson', String($event))" />
        </el-form-item>
        <el-alert v-if="keyError" :title="keyError" type="error" show-icon :closable="false" />
        <pre v-if="lookupResult" class="settings-json">{{ lookupResult }}</pre>
        <div class="button-row">
          <el-button type="warning" plain :loading="keyOperation === 'rollback'" :disabled="Boolean(keyOperation)" @click="emit('rollback')">{{ t('common.rollback') }}</el-button>
          <el-button plain :loading="keyOperation === 'read'" :disabled="Boolean(keyOperation) || !lookupKey.trim()" @click="emit('read')">{{ t('common.read') }}</el-button>
          <el-button type="primary" plain :loading="keyOperation === 'write'" :disabled="Boolean(keyOperation) || !setKey.trim() || (setValueMode === 'json' && !setValueJson.trim())" @click="emit('write')">{{ t('common.write') }}</el-button>
          <el-button type="danger" plain :loading="keyOperation === 'reset'" :disabled="Boolean(keyOperation) || !deleteKey.trim()" @click="emit('reset')">{{ t('common.delete') }}</el-button>
        </div>
      </el-collapse-item>
    </el-collapse>
  </el-card>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElCard, ElCollapse, ElCollapseItem, ElFormItem, ElInput, ElInputNumber, ElOption, ElSelect, ElTable, ElTableColumn } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/card/style/css'
import 'element-plus/es/components/collapse/style/css'
import 'element-plus/es/components/collapse-item/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import { t } from '@/i18n'

defineProps<{
  adminCollapseNames: string[]
  settingsMetadata: Record<string, unknown> | null
  settingsHistory: Record<string, unknown>[]
  rollbackSteps: number
  deleteKey: string
  lookupKey: string
  lookupResult: string
  setKey: string
  setValueJson: string
  setValueMode: 'json' | 'string'
  keyOperation: 'read' | 'write' | 'reset' | 'rollback' | ''
  keyError: string
}>()

const emit = defineEmits<{
  'update:adminCollapseNames': [value: string[]]
  'update:rollbackSteps': [value: number]
  'update:deleteKey': [value: string]
  'update:lookupKey': [value: string]
  'update:setKey': [value: string]
  'update:setValueJson': [value: string]
  'update:setValueMode': [value: 'json' | 'string']
  load: []
  clearHistory: []
  rollback: []
  read: []
  write: []
  reset: []
}>()
const updateAdminCollapseNames = (value: unknown) => {
  const names = Array.isArray(value) ? value : [value]
  emit('update:adminCollapseNames', names.map(String))
}
</script>
