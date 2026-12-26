<template>
<section class="skill-catalog panel-card">
  <div class="section-heading">
    <div>
      <h3>{{ t('tools.skills.title') }}</h3>
    </div>
    <div class="section-actions">
      <input
        :ref="(input) => emit('import-input', input as HTMLInputElement | null)"
        class="file-input"
        type="file"
        accept=".json,.md,.markdown,application/json,text/markdown,text/plain"
        multiple
        @change="emit('import-files', $event)"
      />
      <div class="skill-summary">
        <el-tag type="success" effect="light">{{ t('tools.skills.builtInCount', { count: builtInSkillCount }) }}</el-tag>
        <el-tag v-if="importedSkillCount" type="info" effect="light">{{ t('tools.skills.importedCount', { count: importedSkillCount }) }}</el-tag>
        <el-tag v-if="importedSkillCount" :type="skillStorageTagType" effect="light">{{ skillStorageLabel }}</el-tag>
        <el-tag type="primary" effect="light">{{ t('tools.skills.categoryCount', { count: skillCategoryOptions.length }) }}</el-tag>
      </div>
      <el-button plain :icon="Upload" :loading="loadingImportedSkills || savingImportedSkills" @click="emit('open-import')">{{ t('tools.skills.import') }}</el-button>
    </div>
  </div>

  <div class="toolbar skill-toolbar">
    <el-input :model-value="searchText" @update:model-value="emit('update:searchText', $event)" clearable :placeholder="t('tools.skills.searchPlaceholder')">
      <template #prefix>
        <el-icon><Search /></el-icon>
      </template>
    </el-input>
    <el-select :model-value="categoryFilter" @update:model-value="emit('update:categoryFilter', $event)" :placeholder="t('tools.skills.categoryPlaceholder')" class="toolbar-select">
      <el-option :label="t('tools.skills.allCategories')" value="all" />
      <el-option v-for="category in skillCategoryOptions" :key="category" :label="skillCategoryLabel(category)" :value="category" />
    </el-select>
  </div>

  <div v-if="importedSkillCount" class="skill-bulkbar">
    <div class="skill-bulkbar-main">
      <el-checkbox
        :model-value="allFilteredImportedSelected"
        :indeterminate="filteredImportedIndeterminate"
        :disabled="!hasActiveSkillFilter || !filteredImportedSkillItems.length || savingImportedSkills"
        @change="(value) => emit('toggle-filtered', Boolean(value))"
      >
        {{ t('tools.skills.filterResult') }}
      </el-checkbox>
      <span>{{ t('tools.skills.selectedSummary', { selected: selectedSkillCount, total: importedSkillCount }) }}</span>
      <span v-if="hasActiveSkillFilter">{{ t('tools.skills.matchSummary', { count: filteredImportedSkillItems.length }) }}</span>
    </div>
    <div class="skill-bulkbar-actions">
      <el-button size="small" plain :icon="Check" :disabled="!hasActiveSkillFilter || !filteredImportedSkillItems.length || savingImportedSkills" @click="emit('select-filtered')">
        {{ t('tools.skills.selectFiltered') }}
      </el-button>
      <el-button size="small" plain :icon="Close" :disabled="!selectedSkillCount || savingImportedSkills" @click="emit('clear-selection')">
        {{ t('tools.skills.clearSelection') }}
      </el-button>
      <el-button size="small" plain type="danger" :icon="Delete" :disabled="!selectedSkillCount || savingImportedSkills" :loading="savingImportedSkills" @click="emit('delete-selected')">
        {{ t('tools.skills.deleteSelected') }}
      </el-button>
      <el-button size="small" plain type="danger" :icon="Delete" :disabled="!canDeleteFilteredSkills || savingImportedSkills" :loading="savingImportedSkills" @click="emit('delete-filtered')">
        {{ t('tools.skills.deleteFiltered') }}
      </el-button>
    </div>
  </div>

  <div v-if="filteredSkillItems.length" class="skill-grid">
    <article v-for="skill in filteredSkillItems" :key="skill.id" class="skill-card" :class="{ selected: skill.imported && isSkillSelected(selectedSkillIds, skill.id) }">
      <div class="skill-card-head">
        <div>
          <strong>{{ skill.name }}</strong>
          <span>{{ skillCategoryLabel(skill.category) }}</span>
        </div>
        <el-checkbox
          v-if="skill.imported"
          class="skill-select"
          :model-value="isSkillSelected(selectedSkillIds, skill.id)"
          :disabled="savingImportedSkills"
          @click.stop
          @change="(value) => emit('toggle-selection', skill.id, Boolean(value))"
        />
      </div>
      <p>{{ skill.description }}</p>
      <div class="skill-meta">
        <el-tag v-if="!skill.imported" size="small" type="success" effect="plain">{{ t('tools.kind.builtin') }}</el-tag>
        <el-tag v-else size="small" type="warning" effect="plain">{{ t('tools.skills.badgeImported') }}</el-tag>
        <el-tag v-if="skill.imported && skill.runtimeBinding === 'catalog_only'" size="small" type="info" effect="plain">{{ t('tools.skills.badgeCatalogOnly') }}</el-tag>
        <el-tag v-if="skill.fit === 'high'" size="small" type="primary" effect="plain">{{ t('tools.skills.badgeHighFit') }}</el-tag>
        <el-tag v-else-if="skill.fit === 'medium'" size="small" type="info" effect="plain">{{ t('tools.skills.badgeMediumFit') }}</el-tag>
      </div>
      <div v-if="skill.imported" class="skill-actions">
        <el-button size="small" plain type="danger" :icon="Delete" :loading="savingImportedSkills" @click="emit('remove', skill.id)">{{ t('tools.skills.delete') }}</el-button>
      </div>
    </article>
  </div>
  <el-empty v-else :description="t('tools.skills.emptyFiltered')" />
</section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ElButton, ElCheckbox, ElEmpty, ElIcon, ElInput, ElOption, ElSelect, ElTag } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/empty/style/css'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/tag/style/css'
import { Check, Close, Delete, Search, Upload } from '@element-plus/icons-vue'
import { t } from '@/i18n'
import type { ImportedSkillCatalogItem } from '../importedSkillFormat'
import {
  countBuiltInSkillItems, getImportedSkillSelectionProjection, getSkillCategoryOptions,
  skillCategoryLabel as projectSkillCategoryLabel,
  skillStorageLabel as projectSkillStorageLabel, skillStorageTagType as projectSkillStorageTagType,
} from '../skillCatalogProjection'
import { isSkillSelected } from '../skillSelection'

const props = defineProps<{
  allSkillItems: ImportedSkillCatalogItem[]
  filteredSkillItems: ImportedSkillCatalogItem[]
  importedSkillCount: number
  selectedSkillIds: ReadonlySet<string>
  searchText: string
  categoryFilter: string
  hasActiveSkillFilter: boolean
  canDeleteFilteredSkills: boolean
  loadingImportedSkills: boolean
  savingImportedSkills: boolean
  importedSkillBackendReady: boolean
  importedSkillStorageError: string
}>()

const emit = defineEmits<{
  'update:searchText': [value: string]
  'update:categoryFilter': [value: string]
  'import-input': [input: HTMLInputElement | null]
  'import-files': [event: Event]
  'open-import': []
  'toggle-selection': [skillId: string, selected: boolean]
  'toggle-filtered': [selected: boolean]
  'select-filtered': []
  'clear-selection': []
  'delete-selected': []
  'delete-filtered': []
  remove: [skillId: string]
}>()

const builtInSkillCount = computed(() => countBuiltInSkillItems(props.allSkillItems))
const skillCategoryOptions = computed(() => getSkillCategoryOptions(props.allSkillItems, t))
const skillCategoryLabel = (category: string) => projectSkillCategoryLabel(category, t)
const importedSkillSelection = computed(() => getImportedSkillSelectionProjection(props.filteredSkillItems, props.selectedSkillIds))
const filteredImportedSkillItems = computed(() => importedSkillSelection.value.importedItems)
const selectedSkillCount = computed(() => importedSkillSelection.value.selectedCount)
const allFilteredImportedSelected = computed(() => importedSkillSelection.value.allImportedSelected)
const filteredImportedIndeterminate = computed(() => importedSkillSelection.value.importedIndeterminate)
const skillStorageState = computed(() => ({
  saving: props.savingImportedSkills,
  loading: props.loadingImportedSkills,
  backendReady: props.importedSkillBackendReady,
  storageError: props.importedSkillStorageError,
}))
const skillStorageLabel = computed(() => projectSkillStorageLabel(skillStorageState.value, t))
const skillStorageTagType = computed(() => projectSkillStorageTagType(skillStorageState.value))
</script>

<style scoped src="./ToolSkillsPanel.css"></style>
