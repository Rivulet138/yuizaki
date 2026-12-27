<template>
  <section class="prompt-section">
    <header class="prompt-section-header">
      <h3>{{ t('promptPanel.world.title') }}</h3>
      <el-switch v-model="worldBookModel.enabled" size="small" inline-prompt :active-text="t('promptPanel.switch.on')" :inactive-text="t('promptPanel.switch.off')" />
    </header>

    <div class="world-book-options">
      <label>
        <span>{{ t('promptPanel.world.scanDepth') }}</span>
        <el-input-number v-model="worldBookModel.scanDepth" size="small" :min="1" :max="32" controls-position="right" />
      </label>
      <label>
        <span>{{ t('promptPanel.world.maxEntries') }}</span>
        <el-input-number v-model="worldBookModel.maxEntries" size="small" :min="1" :max="64" controls-position="right" />
      </label>
      <label>
        <span>{{ t('promptPanel.world.budget') }}</span>
        <el-input-number v-model="worldBookModel.budgetTokens" size="small" :min="128" :max="32000" :step="128" controls-position="right" />
      </label>
    </div>

    <div class="world-toolbar">
      <el-input v-model="worldBookSearch" size="small" :placeholder="t('promptPanel.world.searchPlaceholder')" clearable />
      <div class="mode-segment world-state-filter">
        <button
          v-for="option in worldBookStateFilterOptions"
          :key="option.value"
          type="button"
          :class="{ active: worldBookStateFilter === option.value }"
          @click="worldBookStateFilter = option.value"
        >
          {{ option.label }}
        </button>
      </div>
      <span class="world-entry-count">{{ worldEntryRangeLabel }}</span>
    </div>

    <div v-if="worldBookModel.entries.length" class="world-batch-bar">
      <el-checkbox
        :model-value="allFilteredWorldEntriesSelected"
        :indeterminate="isWorldEntrySelectionPartial"
        :disabled="filteredWorldEntries.length === 0"
        @change="toggleFilteredWorldEntrySelection($event === true)"
      >
        {{ t('promptPanel.world.selectAllFiltered') }}
      </el-checkbox>
      <span>{{ t('promptPanel.world.selectedCount', { count: selectedWorldEntryIds.length }) }}</span>
      <el-button size="small" plain :disabled="selectedWorldEntryIds.length === 0" @click="batchSetWorldEntriesEnabled(true)">{{ t('promptPanel.world.enableSelected') }}</el-button>
      <el-button size="small" plain :disabled="selectedWorldEntryIds.length === 0" @click="batchSetWorldEntriesEnabled(false)">{{ t('promptPanel.world.disableSelected') }}</el-button>
      <el-button size="small" plain :disabled="selectedWorldEntryIds.length === 0" @click="exportSelectedWorldBookFile">{{ t('promptPanel.world.exportSelected') }}</el-button>
      <el-button size="small" text type="danger" :disabled="selectedWorldEntryIds.length === 0" @click="removeSelectedWorldEntries">{{ t('promptPanel.world.deleteSelected') }}</el-button>
    </div>

    <div class="world-import-row">
      <el-input
        v-model="worldBookJson"
        type="textarea"
        :rows="dense ? 3 : 4"
        resize="none"
        :placeholder="t('promptPanel.world.importPlaceholder')"
      />
      <div class="world-import-actions">
        <div class="mode-segment world-import-mode">
          <button
            type="button"
            :class="{ active: worldBookImportMode === 'replace' }"
            @click="worldBookImportMode = 'replace'"
          >
            {{ t('promptPanel.world.importModeReplace') }}
          </button>
          <button
            type="button"
            :class="{ active: worldBookImportMode === 'merge' }"
            @click="worldBookImportMode = 'merge'"
          >
            {{ t('promptPanel.world.importModeMerge') }}
          </button>
        </div>
        <input ref="worldBookFileInput" class="hidden-file-input" type="file" accept=".json,application/json" @change="importWorldBookFile">
        <el-button size="small" plain @click="openWorldBookFilePicker">{{ t('promptPanel.world.importFile') }}</el-button>
        <el-button size="small" type="primary" plain :disabled="!worldBookJson.trim()" @click="importWorldBookJson">{{ t('promptPanel.world.importJson') }}</el-button>
        <el-button size="small" plain :disabled="!worldBookModel.entries.length" @click="exportWorldBookFile">{{ t('promptPanel.world.exportFile') }}</el-button>
        <el-button size="small" text :disabled="!worldBookJson.trim()" @click="worldBookJson = ''">{{ t('promptPanel.world.clear') }}</el-button>
      </div>
    </div>
    <p v-if="worldBookJsonError" class="prompt-field-error">{{ worldBookJsonError }}</p>

    <WorkspacePromptEditorWorldBookPreview
      v-if="worldBookModel.entries.length"
      v-model:text="worldBookPreviewText"
      :world-book="worldBookModel"
      :dense="dense"
      @focus-entry="focusWorldEntryFromPreview"
    />

    <div class="world-entry-create">
      <el-input v-model="worldEntryDraft.title" size="small" :placeholder="t('promptPanel.world.entryTitlePlaceholder')" />
      <el-input v-model="worldEntryDraft.keys" size="small" :placeholder="t('promptPanel.world.entryKeysPlaceholder')" />
      <el-button size="small" type="primary" plain :disabled="!worldEntryDraft.title.trim() && !worldEntryDraft.content.trim()" @click="addWorldEntry">{{ t('promptPanel.world.addEntry') }}</el-button>
    </div>
    <el-input v-model="worldEntryDraft.content" class="world-entry-draft-content" type="textarea" :rows="2" resize="none" :placeholder="t('promptPanel.world.entryContentPlaceholder')" />

    <template v-if="filteredWorldEntries.length">
      <div class="world-entry-list">
        <article v-for="entry in pagedWorldEntries" :key="entry.id" class="world-entry">
          <div class="world-entry-head">
            <el-checkbox :model-value="isWorldEntrySelected(entry.id)" @change="($event) => setWorldEntrySelected(entry.id, $event === true)" />
            <el-switch v-model="entry.enabled" size="small" />
            <el-input v-model="entry.title" size="small" :placeholder="t('promptPanel.world.entryTitlePlaceholder')" />
            <el-input-number v-model="entry.priority" size="small" :min="0" :max="99" controls-position="right" />
            <el-button size="small" text type="danger" @click="removeWorldEntry(entry.id)">{{ t('promptPanel.world.deleteEntry') }}</el-button>
          </div>
          <el-input :model-value="entry.keys.join(', ')" size="small" :placeholder="t('promptPanel.world.entryKeys')" @update:model-value="(value: string) => updateWorldEntryKeys(entry.id, value)" />
          <el-input :model-value="entry.secondaryKeys.join(', ')" size="small" :placeholder="t('promptPanel.world.entrySecondaryKeys')" @update:model-value="(value: string) => updateWorldEntrySecondaryKeys(entry.id, value)" />
          <div class="world-entry-options">
            <label>
              <span>{{ t('promptPanel.world.entryOrder') }}</span>
              <el-input-number v-model="entry.insertionOrder" size="small" :min="-999" :max="999" controls-position="right" />
            </label>
            <label>
              <span>{{ t('promptPanel.world.entryProbability') }}</span>
              <el-input-number v-model="entry.probability" size="small" :min="0" :max="100" controls-position="right" />
            </label>
            <el-switch v-model="entry.constant" size="small" inline-prompt :active-text="t('promptPanel.world.entryConstant')" :inactive-text="t('promptPanel.world.entryConstant')" />
            <el-switch v-model="entry.selective" size="small" inline-prompt :active-text="t('promptPanel.world.entrySelective')" :inactive-text="t('promptPanel.world.entrySelective')" />
            <el-switch v-model="entry.caseSensitive" size="small" inline-prompt :active-text="t('promptPanel.world.entryCaseSensitive')" :inactive-text="t('promptPanel.world.entryCaseSensitive')" />
            <el-switch v-model="entry.matchWholeWords" size="small" inline-prompt :active-text="t('promptPanel.world.entryWholeWords')" :inactive-text="t('promptPanel.world.entryWholeWords')" />
          </div>
          <el-input v-model="entry.content" type="textarea" :rows="dense ? 2 : 3" resize="none" :placeholder="t('promptPanel.world.entryContent')" />
        </article>
      </div>
      <div v-if="worldBookTotalPages > 1" class="world-pager">
        <span>{{ t('promptPanel.world.pageIndicator', { page: worldBookPage, total: worldBookTotalPages }) }}</span>
        <div>
          <el-button size="small" plain :disabled="worldBookPage <= 1" @click="goWorldBookPage(-1)">{{ t('promptPanel.world.prevPage') }}</el-button>
          <el-button size="small" plain :disabled="worldBookPage >= worldBookTotalPages" @click="goWorldBookPage(1)">{{ t('promptPanel.world.nextPage') }}</el-button>
        </div>
      </div>
    </template>
    <el-empty v-else :description="worldBookModel.entries.length ? t('promptPanel.world.emptyFiltered') : t('promptPanel.world.emptyAll')" :image-size="48" />
  </section>
</template>

<script setup lang="ts">
import { ElEmpty } from 'element-plus'
import 'element-plus/es/components/empty/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { ElCheckbox, ElSwitch } from 'element-plus'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/switch/style/css'
import { ElInputNumber } from 'element-plus'
import 'element-plus/es/components/input-number/style/css'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import { t } from '@/i18n'
import WorkspacePromptEditorWorldBookPreview from './WorkspacePromptEditorWorldBookPreview.vue'
import type { useWorkspacePromptEditorWorldBook } from './useWorkspacePromptEditorWorldBook'

const props = defineProps<{
  dense: boolean
  state: ReturnType<typeof useWorkspacePromptEditorWorldBook>
}>()

const {
  worldBookModel, worldEntryDraft, worldBookJson, worldBookJsonError, worldBookFileInput,
  worldBookImportMode, worldBookStateFilter, worldBookSearch, worldBookPreviewText,
  selectedWorldEntryIds, worldBookPage, worldBookStateFilterOptions, filteredWorldEntries,
  worldBookTotalPages, pagedWorldEntries, worldEntryRangeLabel, allFilteredWorldEntriesSelected,
  isWorldEntrySelectionPartial, addWorldEntry, removeWorldEntry, updateWorldEntryKeys,
  updateWorldEntrySecondaryKeys, isWorldEntrySelected, setWorldEntrySelected,
  toggleFilteredWorldEntrySelection, batchSetWorldEntriesEnabled, removeSelectedWorldEntries,
  goWorldBookPage, focusWorldEntryFromPreview, importWorldBookJson, openWorldBookFilePicker,
  importWorldBookFile, exportWorldBookFile, exportSelectedWorldBookFile,
} = props.state
</script>

<style scoped>
.world-entry-create {
  display: grid;
  grid-template-columns: minmax(90px, 0.8fr) minmax(130px, 1fr) auto;
  gap: 8px;
}

.world-book-options,
.world-entry-options {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(94px, 1fr));
  align-items: center;
  gap: 8px;
}

.world-book-options label,
.world-entry-options label {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.world-book-options span,
.world-entry-options span {
  color: var(--yui-muted, #64748b);
  font-size: 12px;
  font-weight: 700;
}

.world-toolbar {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) minmax(170px, 210px) auto;
  align-items: center;
  gap: 8px;
}

.mode-segment.world-import-mode {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.world-entry-count {
  min-width: 56px;
  color: var(--yui-muted, #64748b);
  font-size: 12px;
  font-weight: 760;
  text-align: right;
  white-space: nowrap;
}

.world-import-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px;
}

.world-import-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 132px;
}

.hidden-file-input {
  display: none;
}

.world-batch-bar {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 10px;
  background: var(--yui-surface-muted, #f8fafc);
  padding: 8px 10px;
}

.world-batch-bar span {
  color: var(--yui-muted, #64748b);
  font-size: 12px;
  font-weight: 760;
}

.world-entry-draft-content {
  margin-top: -4px;
}

.world-entry-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.world-pager {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--yui-muted, #64748b);
  font-size: 12px;
  font-weight: 760;
}

.world-pager > div {
  display: inline-flex;
  gap: 8px;
}

.world-entry {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 10px;
  background: var(--yui-surface-muted, #f8fafc);
  padding: 10px;
}

.world-entry-head {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) 92px auto;
  align-items: center;
  gap: 8px;
}

@media (max-width: 720px) {
  .world-entry-create,
  .world-toolbar,
  .world-import-row,
  .world-entry-head {
    grid-template-columns: 1fr;
  }

  .world-entry-count {
    text-align: left;
  }

  .world-import-actions {
    align-items: stretch;
    flex-direction: column;
    min-width: 0;
  }

  .world-pager {
    align-items: stretch;
    flex-direction: column;
  }
}
</style>
