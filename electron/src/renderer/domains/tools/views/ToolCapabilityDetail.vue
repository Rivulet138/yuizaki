<template>
  <aside class="detail-pane">
    <template v-if="capability">
      <div class="detail-heading">
        <el-tag :type="kindTagType(capability.kind)" effect="light">{{ kindLabel(capability.kind) }}</el-tag>
        <h3>{{ capability.name }}</h3>
        <p>{{ displayCapabilityDescription(capability) }}</p>
      </div>

      <div class="risk-card" :class="`risk-${capability.riskLevel}`">
        <div>
          <span>{{ t('tools.riskAndPermission') }}</span>
          <strong>{{ riskLabel(capability.riskLevel) }}</strong>
        </div>
        <small>{{ riskHint(capability) }}</small>
      </div>

      <div class="detail-grid">
        <div>
          <span>{{ t('tools.fieldType') }}</span>
          <strong>{{ kindLabel(capability.kind) }}</strong>
        </div>
        <div>
          <span>{{ t('tools.fieldOwner') }}</span>
          <strong>{{ ownerLabel(capability.owner) }}</strong>
        </div>
        <div>
          <span>{{ t('tools.fieldTimeout') }}</span>
          <strong>{{ formatTimeout(capability.timeoutMs) }}</strong>
        </div>
      </div>

      <details class="capability-identity-details">
        <summary>{{ t('tools.showInternalId') }}</summary>
        <code>{{ capability.id }}</code>
      </details>

      <div class="detail-section">
        <span class="section-label">{{ t('tools.scopes') }}</span>
        <div class="token-list">
          <el-tag v-for="scope in capability.scopes || []" :key="scope" size="small" effect="plain">{{ scope }}</el-tag>
          <span v-if="!(capability.scopes || []).length" class="muted-text">{{ t('tools.noScopes') }}</span>
        </div>
      </div>

      <div class="detail-section">
        <span class="section-label">{{ t('tools.tags') }}</span>
        <div class="token-list">
          <el-tag v-for="tag in capabilityTags(capability)" :key="tag" size="small" type="info" effect="plain">{{ tag }}</el-tag>
          <span v-if="!capabilityTags(capability).length" class="muted-text">{{ t('tools.noTags') }}</span>
        </div>
      </div>

      <div class="detail-section">
        <span class="section-label">{{ t('tools.inputSchema') }}</span>
        <div class="schema-summary">
          <strong>{{ schemaSummary(capability.inputSchema) }}</strong>
          <details>
            <summary>{{ t('tools.viewJsonSchema') }}</summary>
            <pre>{{ schemaPreview(capability.inputSchema) }}</pre>
          </details>
        </div>
      </div>
    </template>
    <el-empty v-else :description="t('tools.emptySelection')" />
  </aside>
</template>

<script setup lang="ts">
import { ElEmpty, ElTag } from 'element-plus'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/tag/style/css'
import { t } from '@/i18n'
import type { CapabilityDescriptor } from '../../../../shared/capability'
import type { createCapabilityPresentation } from '../capabilityPresentation'

type CapabilityPresentation = ReturnType<typeof createCapabilityPresentation>

defineProps<{
  capability: CapabilityDescriptor | null
  kindTagType: CapabilityPresentation['kindTagType']
  kindLabel: CapabilityPresentation['kindLabel']
  displayCapabilityDescription: CapabilityPresentation['displayCapabilityDescription']
  riskLabel: CapabilityPresentation['riskLabel']
  riskHint: CapabilityPresentation['riskHint']
  ownerLabel: CapabilityPresentation['ownerLabel']
  formatTimeout: CapabilityPresentation['formatTimeout']
  capabilityTags: CapabilityPresentation['capabilityTags']
  schemaSummary: CapabilityPresentation['schemaSummary']
  schemaPreview: CapabilityPresentation['schemaPreview']
}>()
</script>

<style scoped src="./ToolCapabilityDetail.css"></style>
