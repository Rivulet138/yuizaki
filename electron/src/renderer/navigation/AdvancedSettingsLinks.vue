<template>
  <div class="feature-links">
    <router-link
      v-for="item in advancedFeatureDestinations"
      :key="item.view"
      :to="buildSidebarRoute(workspaceId, item.id, item.view)"
    >
      {{ 'labelKey' in item ? t(item.labelKey) : item.label }}
    </router-link>
  </div>
  <ul class="advanced-links">
    <li v-for="id in advancedSettingsDestinations" :key="id">
      <router-link :to="buildSidebarRoute(workspaceId, id)">
        {{ t(id === 'infrastructure' ? 'onboarding.diagnostics.destination' : `navigation.${id}.title`) }}
      </router-link>
      <small>{{ t(`navigation.${id}.desc`) }}</small>
    </li>
  </ul>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { t } from '@/i18n'
import { advancedFeatureDestinations, advancedSettingsDestinations, buildSidebarRoute } from './sidebarNavigation'

const route = useRoute()
const workspaceId = computed(() => String(route.params.workspaceId || 'default'))
</script>

<style scoped>
.feature-links { display: flex; flex-wrap: wrap; gap: 8px; }
.feature-links a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--yui-border);
  border-radius: 8px;
  background: var(--yui-surface-raised);
  color: var(--yui-text);
  text-decoration: none;
}
.feature-links a:hover { background: var(--yui-accent-soft); }
.advanced-links {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
  gap: 8px 16px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.advanced-links li { min-width: 0; }
.advanced-links a {
  display: inline-flex;
  min-height: 36px;
  align-items: center;
  color: var(--yui-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.advanced-links a:focus-visible,
.feature-links a:focus-visible { outline: 2px solid var(--yui-accent); outline-offset: 2px; }
.advanced-links small { display: block; color: var(--yui-muted); }
</style>
