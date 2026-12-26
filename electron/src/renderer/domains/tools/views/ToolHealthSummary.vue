<template>
  <section class="tool-health panel-card" :aria-label="t('tools.healthAria')">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="health-item"
      :class="[`tone-${item.tone}`, { active: activeKey === item.key }]"
      @click="emit('select', item.key)"
    >
      <span>{{ item.label }}</span>
      <strong>{{ item.value }}</strong>
      <small>{{ item.detail }}</small>
    </button>
  </section>
</template>

<script setup lang="ts">
import { t } from '@/i18n'
import type { ToolHealthAction, ToolHealthItem } from '../toolPanelOverviewProjection'

defineProps<{ items: ToolHealthItem[]; activeKey: ToolHealthAction | '' }>()
const emit = defineEmits<{ select: [key: ToolHealthAction] }>()
</script>

<style scoped src="./ToolHealthSummary.css"></style>
