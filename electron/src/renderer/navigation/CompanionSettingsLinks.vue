<template>
  <div class="companion-links">
    <router-link
      v-for="id in companionSettingsDestinations"
      :key="id"
      :to="buildSidebarRoute(workspaceId, id)"
    >
      {{ t(`navigation.${id}.title`) }}
    </router-link>
    <button type="button" data-testid="workspace-settings" @click="dialogStore.openWorkspaceDrawer">
      {{ t('workspaceDrawer.title') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { t } from '@/i18n'
import { useDialogStore } from '@/stores/dialogStore'
import { buildSidebarRoute, companionSettingsDestinations } from './sidebarNavigation'

const route = useRoute()
const workspaceId = computed(() => String(route.params.workspaceId || 'default'))
const dialogStore = useDialogStore()
</script>

<style scoped>
.companion-links { display: flex; flex-wrap: wrap; gap: 8px; }
.companion-links > * {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface-raised);
  color: var(--yui-text);
  font: inherit;
  text-decoration: none;
  cursor: pointer;
}
.companion-links > :hover { background: var(--yui-surface-muted); }
.companion-links > :focus-visible { outline: 2px solid var(--yui-accent); outline-offset: 2px; }
</style>
