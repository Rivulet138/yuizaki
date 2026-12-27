<template>
  <div class="world-preview" data-testid="world-book-preview">
    <div class="world-preview-head">
      <span>{{ t('promptPanel.persona.localPreview') }}</span>
      <span>{{ worldBookPreviewStatus }}</span>
    </div>
    <el-input
      :model-value="text"
      data-testid="world-book-preview-input"
      type="textarea"
      :rows="dense ? 2 : 3"
      resize="none"
      :placeholder="t('promptPanel.world.previewPlaceholder')"
      @update:model-value="emit('update:text', $event)"
    />
    <div v-if="worldBookPreviewMatches.length" class="world-preview-list">
      <button
        v-for="match in worldBookPreviewMatches"
        :key="match.entry.id"
        type="button"
        class="world-preview-item"
        @click="emit('focus-entry', match.entry)"
      >
        <span>{{ match.entry.title || t('promptPanel.world.untitledEntry') }}</span>
        <small>{{ match.reason }}</small>
      </button>
    </div>
    <div v-else class="world-preview-empty">{{ worldBookPreviewEmptyLabel }}</div>
  </div>
</template>

<script setup lang="ts">
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import { computed } from 'vue'
import { t } from '@/i18n'
import type { WorkspaceWorldBook, WorkspaceWorldBookEntry } from '@/../shared/workspace'

const props = defineProps<{
  worldBook: WorkspaceWorldBook
  text: string
  dense: boolean
}>()
const emit = defineEmits<{
  'update:text': [text: string]
  'focus-entry': [entry: WorkspaceWorldBookEntry]
}>()

interface WorldBookPreviewMatch {
  entry: WorkspaceWorldBookEntry
  primaryKeys: string[]
  secondaryKeys: string[]
  reason: string
  contentCharacters: number
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const getRegexKey = (key: string, caseSensitive: boolean) => {
  const trimmed = key.trim()
  if (!trimmed.startsWith('/') || trimmed.length < 3) return null
  const lastSlash = trimmed.lastIndexOf('/')
  if (lastSlash <= 0) return null
  const pattern = trimmed.slice(1, lastSlash)
  const rawFlags = trimmed.slice(lastSlash + 1)
  try {
    const flags = new Set(rawFlags.replace(/g/g, '').split('').filter(Boolean))
    if (!caseSensitive) flags.add('i')
    if (!flags.has('u') && !flags.has('v')) flags.add('u')
    return new RegExp(pattern, [...flags].join(''))
  } catch {
    return null
  }
}

const worldKeyMatches = (key: string, text: string, caseSensitive: boolean, matchWholeWords: boolean) => {
  const trimmed = key.trim()
  if (!trimmed || !text) return false
  const regexKey = getRegexKey(trimmed, caseSensitive)
  if (regexKey) return regexKey.test(text)
  if (matchWholeWords) {
    try {
      const flags = caseSensitive ? 'u' : 'iu'
      return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}_])`, flags).test(text)
    } catch {
      return false
    }
  }
  if (caseSensitive) return text.includes(trimmed)
  return text.toLowerCase().includes(trimmed.toLowerCase())
}

const matchWorldKeys = (keys: string[], text: string, entry: WorkspaceWorldBookEntry) =>
  keys
    .map((key) => key.trim())
    .filter((key) => worldKeyMatches(key, text, entry.caseSensitive, entry.matchWholeWords))
    .slice(0, 3)

const getWorldBookScanText = (value: string, depth: number) => {
  const chunks = value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (chunks.length <= 1) return value.trim()
  return chunks.slice(-Math.max(1, depth)).join('\n')
}

const createWorldBookPreviewMatch = (entry: WorkspaceWorldBookEntry, text: string): WorldBookPreviewMatch | null => {
  if (entry.enabled === false || entry.probability <= 0 || !entry.content.trim()) return null
  if (entry.constant) {
    return {
      entry,
      primaryKeys: [],
      secondaryKeys: [],
      reason: t('promptPanel.world.matchConstant'),
      contentCharacters: entry.content.length,
    }
  }
  const primaryKeys = matchWorldKeys(entry.keys, text, entry)
  if (!primaryKeys.length) return null
  const secondaryKeys = matchWorldKeys(entry.secondaryKeys, text, entry)
  if (entry.selective && entry.secondaryKeys.length && !secondaryKeys.length) return null
  const reason = entry.selective && entry.secondaryKeys.length
    ? `${primaryKeys[0]} + ${secondaryKeys[0]}`
    : primaryKeys[0]
  return {
    entry,
    primaryKeys,
    secondaryKeys,
    reason,
    contentCharacters: entry.content.length,
  }
}

const worldBookPreviewScanText = computed(() => getWorldBookScanText(props.text, props.worldBook.scanDepth))

const worldBookPreviewMatches = computed(() => {
  if (!props.worldBook.enabled) return []
  const text = worldBookPreviewScanText.value
  const budgetCharacters = Math.max(1, props.worldBook.budgetTokens * 4)
  const matches = props.worldBook.entries
    .map((entry) => createWorldBookPreviewMatch(entry, text))
    .filter((match): match is WorldBookPreviewMatch => Boolean(match))
    .sort((a, b) =>
      a.entry.insertionOrder - b.entry.insertionOrder ||
      b.entry.priority - a.entry.priority ||
      a.entry.title.localeCompare(b.entry.title, 'zh-Hans-CN'),
    )
  const limited: WorldBookPreviewMatch[] = []
  let usedCharacters = 0
  for (const match of matches) {
    if (limited.length >= props.worldBook.maxEntries) break
    if (limited.length > 0 && usedCharacters + match.contentCharacters > budgetCharacters) break
    limited.push(match)
    usedCharacters += match.contentCharacters
  }
  return limited
})

const worldBookPreviewStatus = computed(() => {
  if (!props.worldBook.enabled) return t('promptPanel.world.previewDisabled')
  const usedCharacters = worldBookPreviewMatches.value.reduce((total, match) => total + match.contentCharacters, 0)
  return t('promptPanel.world.previewStatus', {
    count: worldBookPreviewMatches.value.length,
    chars: usedCharacters,
  })
})

const worldBookPreviewEmptyLabel = computed(() => {
  if (!props.worldBook.enabled) return t('promptPanel.world.previewWorldDisabled')
  return props.text.trim()
    ? t('promptPanel.world.previewNoMatch')
    : t('promptPanel.world.previewWaiting')
})
</script>

<style scoped>
.world-preview {
  display: grid;
  min-width: 0;
  gap: 8px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 10px;
  background: var(--yui-surface-muted, #f8fafc);
  padding: 10px;
}

.world-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--yui-text, #111827);
  font-size: 12px;
  font-weight: 820;
}

.world-preview-head span:last-child {
  color: var(--yui-muted, #64748b);
  font-weight: 760;
  white-space: nowrap;
}

.world-preview-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.world-preview-item {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--yui-border, rgba(226, 232, 240, 0.9));
  border-radius: 8px;
  background: var(--yui-surface-raised, #fff);
  color: var(--yui-text, #111827);
  cursor: pointer;
  padding: 5px 8px;
  font-size: 12px;
  font-weight: 760;
}

.world-preview-item:hover,
.world-preview-item:focus-visible {
  border-color: color-mix(in srgb, var(--yui-accent, #047857) 38%, var(--yui-border, rgba(226, 232, 240, 0.9)));
  color: var(--yui-accent, #047857);
  outline: none;
}

.world-preview-item span,
.world-preview-item small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.world-preview-item small {
  color: var(--yui-muted, #64748b);
  font-size: 11px;
  font-weight: 700;
}

.world-preview-empty {
  color: var(--yui-muted, #64748b);
  font-size: 12px;
  font-weight: 760;
}
</style>
