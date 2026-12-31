<template>
  <aside class="sidebar">
    <div v-if="yuizakiConfig.decorations.letterDecor" class="brand">
      <img class="brand-wordmark" :src="yuizakiConfig.decorations.letterDecor" alt="Yuizaki" />
    </div>
    <nav class="menu" :aria-label="t('sidebar.aria')">
      <div class="menu-group">
        <router-link
          v-for="menu in menus"
          :key="menu.id"
          :to="buildSidebarRoute(workspaceId, menu.id)"
          class="menu-item"
          active-class="active"
          :aria-label="menu.title"
          :title="menu.title"
          @pointerenter="preloadNavigationModule(menu.id as NavigationModuleId)"
          @focus="preloadNavigationModule(menu.id as NavigationModuleId)"
        >
          <el-icon class="menu-icon" aria-hidden="true"><component :is="menu.icon" /></el-icon>
          <span class="menu-label">{{ menu.title }}</span>
        </router-link>
      </div>
      <details class="panel-directory">
        <summary class="directory-toggle" :aria-label="t('nav.advancedPanels')" :title="t('nav.advancedPanels')">
          <span class="menu-label">{{ t('nav.advancedPanels') }}</span>
          <el-icon class="directory-arrow" aria-hidden="true"><ArrowDown /></el-icon>
        </summary>
        <section v-for="group in panelGroups" :key="group.labelKey" class="menu-group" :aria-label="t(group.labelKey)">
          <div class="group-label">
            <span>{{ t(group.labelKey) }}</span>
            <small class="group-hint">{{ t(group.hintKey) }}</small>
          </div>
          <router-link
            v-for="panel in group.items"
            :key="panel.id"
            :to="buildSidebarRoute(workspaceId, panel.id)"
            class="menu-item directory-link"
            active-class="active"
            :aria-label="panel.title"
            :title="panel.title"
            @pointerenter="preloadNavigationModule(panel.id as NavigationModuleId)"
            @focus="preloadNavigationModule(panel.id as NavigationModuleId)"
          >
            <el-icon class="menu-icon" aria-hidden="true"><component :is="panel.icon" /></el-icon>
            <span class="menu-label">{{ panel.title }}</span>
          </router-link>
        </section>
      </details>
    </nav>
    <div class="sidebar-footer">
      <button
        type="button"
        class="menu-item workspace-entry"
        :title="t('workspaceDrawer.title')"
        :aria-label="t('workspaceDrawer.title')"
        :disabled="!workspaceReady"
        @click="dialogStore.openWorkspaceDrawer"
      >
        <el-icon class="menu-icon" aria-hidden="true"><Setting /></el-icon>
        <span class="menu-label">{{ t('workspaceDrawer.title') }}</span>
      </button>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { ElIcon } from 'element-plus'
import 'element-plus/es/components/icon/style/css'
import { ArrowDown, Setting } from '@element-plus/icons-vue'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { yuizakiConfig } from '@/config/yuizaki'
import { t } from '@/i18n'
import { enabledNavigationModules, preloadNavigationModule, type NavigationModuleId } from '@/navigation/modules'
import { buildSidebarRoute, panelSidebarGroups, primarySidebarMenus } from '@/navigation/sidebarNavigation'
import { useDialogStore } from '@/stores/dialogStore'

defineProps<{ workspaceReady: boolean }>()
const route = useRoute()
const dialogStore = useDialogStore()
const workspaceId = computed(() => String(route.params.workspaceId || 'default'))
const enabledModules = computed(enabledNavigationModules)
const menus = computed(() => primarySidebarMenus(enabledModules.value))
const panelGroups = computed(() => panelSidebarGroups(enabledModules.value))
</script>

<style scoped>
.sidebar {
  position: relative;
  display: flex;
  z-index: 6;
  --sidebar-width: 202px;
  flex: 0 0 var(--sidebar-width);
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 18px 12px 14px;
  border: 1px solid var(--yui-panel-outline, var(--yui-border));
  background: var(--yui-panel-surface, var(--yui-surface));
  box-sizing: border-box;
}

.brand {
  flex-shrink: 0;
  padding: 0 6px 16px 12px;
}

.brand-wordmark {
  display: block;
  width: min(108px, 100%);
  height: auto;
}

.menu {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}

.menu, .menu-group { gap: 5px; }

.menu > * {
  flex-shrink: 0;
}

.menu-item {
  position: relative;
  display: flex;
  box-sizing: content-box;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 12px;
  color: var(--yui-text);
  text-decoration: none;
}

.sidebar-footer {
  display: grid;
  flex-shrink: 0;
  padding-block-start: 10px;
  border-block-start: 1px solid var(--yui-border);
}

.workspace-entry {
  background: transparent;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.workspace-entry:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.directory-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
  padding-inline: 9px;
  color: var(--yui-muted);
  list-style: none;
  cursor: pointer;
}

.directory-toggle .menu-label {
  font-size: 11px;
  font-weight: 800;
}

.directory-toggle::-webkit-details-marker { display: none; }
.panel-directory[open] .directory-arrow { transform: rotate(180deg); }

.menu-group {
  display: flex;
  flex-direction: column;
}

.menu-group + .menu-group { margin-block-start: 10px; }

.group-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px 2px;
  color: var(--yui-muted);
  font-size: 10.5px;
  font-weight: 800;
  line-height: 1;
}

.group-label > span { flex-shrink: 0; }

.group-hint {
  overflow: hidden;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.menu-item:hover,
.menu-item.active {
  border-color: var(--yui-border-strong);
  background: var(--yui-surface-muted);
}

.menu-item.active {
  padding-inline-end: 24px;
  background: var(--yui-accent-soft);
}

.menu-item.active::after {
  position: absolute;
  inset-inline-end: 10px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ff7abd;
  box-shadow: 0 0 18px rgb(255 122 189 / 90%);
  content: '';
}

.menu-item:focus-visible,
.directory-toggle:focus-visible {
  outline: 2px solid var(--yui-accent);
  outline-offset: -3px;
}

.menu-icon {
  flex-shrink: 0;
  font-size: 18px;
}

.menu-label {
  overflow: hidden;
  font-size: 14px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 980px) {
  .sidebar { --sidebar-width: 76px; padding: 12px 8px; }
  .brand, .menu-label, .group-label, .menu-item.active::after { display: none; }
  .menu { gap: 8px; }
  .menu-item,
  .menu-item.active,
  .directory-toggle { justify-content: center; padding: 0; }
  .menu-icon { font-size: 19px; }
  .sidebar-footer { padding-block-start: 8px; }
}

@media (max-width: 760px) {
  .sidebar { --sidebar-width: 64px; padding: 10px 7px; }
  .menu-item, .directory-toggle { min-height: 44px; }
}
</style>
