<template>
<section class="capability-workspace panel-card">
  <div class="capability-list-pane">
    <div class="section-heading compact">
      <div>
        <h3>{{ activeFilterLabel }}</h3>
      </div>
      <div class="section-actions">
        <el-button plain :icon="Refresh" :loading="loadingCapabilities" @click="emit('refresh')">{{ t('tools.refreshCapabilities') }}</el-button>
      </div>
    </div>

    <div class="toolbar">
      <el-input :model-value="searchText" @update:model-value="emit('update:searchText', $event)" clearable :placeholder="t('tools.searchPlaceholder')">
        <template #prefix>
          <el-icon><Search /></el-icon>
        </template>
      </el-input>
      <el-select :model-value="filterKind" @update:model-value="emit('update:filterKind', $event)" :placeholder="t('tools.sourcePlaceholder')" class="toolbar-select">
        <el-option v-for="item in sourceCards" :key="item.kind || 'all'" :label="loadingCapabilities || capabilityLoadError ? item.title : `${item.title} (${item.count})`" :value="item.kind" />
      </el-select>
      <el-select :model-value="filterRisk" @update:model-value="emit('update:filterRisk', $event)" clearable :placeholder="t('tools.riskPlaceholder')" class="toolbar-select">
        <el-option v-for="risk in riskOptions" :key="risk.value" :label="risk.label" :value="risk.value" />
      </el-select>
      <el-select :model-value="filterApproval" @update:model-value="emit('update:filterApproval', $event)" :placeholder="t('tools.approvalPlaceholder')" class="toolbar-select">
        <el-option :label="t('tools.approvalAll')" value="all" />
        <el-option :label="t('tools.approvalRequired')" value="required" />
        <el-option :label="t('tools.approvalFree')" value="free" />
        <el-option :label="t('tools.approvalDirect')" value="direct" />
      </el-select>
    </div>

    <el-alert v-if="capabilityLoadError" class="panel-alert" type="warning" :closable="false" show-icon>
      <p>{{ t('tools.capabilityRefreshHint') }}</p>
      <details>
        <summary>{{ t('tools.diagnosticDetails') }}</summary>
        <p>{{ redactDiagnosticText(capabilityLoadError) }}</p>
      </details>
    </el-alert>

    <div v-if="filteredCapabilities.length" class="capability-list">
      <button
        v-for="item in filteredCapabilities"
        :key="item.id"
        type="button"
        class="capability-row"
        :class="{ active: selectedCapability?.id === item.id }"
        @click="emit('select', item.id)"
      >
        <div class="row-title">
          <strong>{{ item.name }}</strong>
          <el-tag size="small" :type="presentation.kindTagType(item.kind)" effect="light">{{ presentation.kindLabel(item.kind) }}</el-tag>
          <el-tag size="small" :type="presentation.riskTagType(item.riskLevel)" effect="plain">{{ presentation.riskLabel(item.riskLevel) }}</el-tag>
        </div>
        <p>{{ presentation.displayCapabilityDescription(item) }}</p>
        <div class="row-meta">
          <span>{{ presentation.executionLabel(item) }}</span>
          <span>{{ item.observability?.trace ? t('tools.recordedCall') : t('tools.unrecordedCall') }}</span>
          <span>{{ t('tools.timeoutInline', { value: presentation.formatTimeout(item.timeoutMs) }) }}</span>
          <span v-if="item.hasPostcondition" class="completion-meta">{{ t('tools.verifiableCompletion') }}</span>
          <span v-else-if="item.hasRecheck" class="completion-meta">{{ t('tools.recheckable') }}</span>
        </div>
      </button>
    </div>
    <el-empty v-else-if="!loadingCapabilities && !capabilityLoadError" :description="t('tools.emptyCapabilities')" />
  </div>

  <ToolCapabilityDetail
    :capability="selectedCapability"
    :kind-tag-type="presentation.kindTagType"
    :kind-label="presentation.kindLabel"
    :display-capability-description="presentation.displayCapabilityDescription"
    :risk-label="presentation.riskLabel"
    :risk-hint="presentation.riskHint"
    :owner-label="presentation.ownerLabel"
    :format-timeout="presentation.formatTimeout"
    :capability-tags="presentation.capabilityTags"
    :schema-summary="presentation.schemaSummary"
    :schema-preview="presentation.schemaPreview"
  />
</section>
</template>

<script setup lang="ts">
import { ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import 'element-plus/es/components/alert/style/css'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/tag/style/css'
import { Refresh, Search } from '@element-plus/icons-vue'
import { t } from '@/i18n'
import { redactDiagnosticText } from '@/app/runtime/companionDiagnosticExport'
import ToolCapabilityDetail from './ToolCapabilityDetail.vue'
import type { CapabilityDescriptor, CapabilityKind, CapabilityRiskLevel } from '../../../../shared/capability'
import type { createCapabilityPresentation } from '../capabilityPresentation'
import type { CapabilitySourceCard } from '../toolPanelOverviewProjection'
import type { ApprovalFilter } from '../toolCapabilityFilters'

defineProps<{
  searchText: string
  filterKind: CapabilityKind | ''
  filterRisk: CapabilityRiskLevel | ''
  filterApproval: ApprovalFilter
  activeFilterLabel: string
  sourceCards: CapabilitySourceCard[]
  riskOptions: Array<{ value: CapabilityRiskLevel; label: string }>
  loadingCapabilities: boolean
  capabilityLoadError: string
  filteredCapabilities: CapabilityDescriptor[]
  selectedCapability: CapabilityDescriptor | null
  presentation: ReturnType<typeof createCapabilityPresentation>
}>()

const emit = defineEmits<{
  'update:searchText': [value: string]
  'update:filterKind': [value: CapabilityKind | '']
  'update:filterRisk': [value: CapabilityRiskLevel | '']
  'update:filterApproval': [value: ApprovalFilter]
  select: [id: string]
  refresh: []
}>()
</script>

<style scoped src="./CapabilityWorkspacePanel.css"></style>
