import { computed, reactive, ref, watch, type Ref } from 'vue'
import { t } from '@/i18n'
import type { WorkspaceWorldBook, WorkspaceWorldBookEntry } from '@/../shared/workspace'
import { exportJsonFile, isRecord, useWorkspacePromptEditorJsonFile } from './useWorkspacePromptEditorJsonFiles'

const WORLD_ENTRY_PAGE_SIZE = 40

const parseWorldKeys = (value: string) =>
  splitWorldKeys(value)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 24)

const splitWorldKeys = (value: string) => {
  const parts: string[] = []
  let current = ''
  let inRegex = false
  let escaped = false
  for (const char of value) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (inRegex) {
      current += char
      if (char === '\\') {
        escaped = true
      } else if (char === '/') {
        inRegex = false
      }
      continue
    }
    if (char === '/' && !current.trim()) {
      current += char
      inRegex = true
      continue
    }
    if (char === ',' || char === '，' || char === '\n') {
      parts.push(current)
      current = ''
      continue
    }
    current += char
  }
  parts.push(current)
  return parts
}

const createWorldEntryId = () => `world_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`

const readString = (source: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string') return value
  }
  return ''
}

const readIdentifier = (source: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

const readNumber = (source: Record<string, unknown>, keys: string[], fallback = 0) => {
  for (const key of keys) {
    const value = source[key]
    const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

const readBoolean = (source: Record<string, unknown>, keys: string[], fallback = false) => {
  for (const key of keys) {
    const value = source[key]
    if (typeof value === 'boolean') return value
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (['1', 'true', 'yes', 'on', 'enabled'].includes(normalized)) return true
      if (['0', 'false', 'no', 'off', 'disabled'].includes(normalized)) return false
    }
  }
  return fallback
}

const readStringList = (source: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) {
    const value = source[key]
    if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 24)
    if (typeof value === 'string') return parseWorldKeys(value)
  }
  return []
}

const cloneWorldEntry = (entry: WorkspaceWorldBookEntry): WorkspaceWorldBookEntry => ({
  id: entry.id || createWorldEntryId(),
  title: entry.title || '',
  keys: Array.isArray(entry.keys) ? entry.keys.map(String).filter(Boolean) : [],
  secondaryKeys: Array.isArray(entry.secondaryKeys) ? entry.secondaryKeys.map(String).filter(Boolean) : [],
  content: entry.content || '',
  enabled: entry.enabled !== false,
  priority: Number.isFinite(Number(entry.priority)) ? Number(entry.priority) : 0,
  insertionOrder: Number.isFinite(Number(entry.insertionOrder)) ? Number(entry.insertionOrder) : 0,
  constant: entry.constant === true,
  selective: entry.selective === true,
  caseSensitive: entry.caseSensitive === true,
  matchWholeWords: entry.matchWholeWords === true,
  probability: Math.max(0, Math.min(100, Number.isFinite(Number(entry.probability)) ? Number(entry.probability) : 100)),
})

export const cloneWorldBook = (source: WorkspaceWorldBook): WorkspaceWorldBook => ({
  enabled: source.enabled === true,
  scanDepth: Math.max(1, Math.min(32, Math.round(Number(source.scanDepth) || 8))),
  maxEntries: Math.max(1, Math.min(64, Math.round(Number(source.maxEntries) || 8))),
  budgetTokens: Math.max(128, Math.min(32000, Math.round(Number(source.budgetTokens) || 1200))),
  entries: Array.isArray(source.entries) ? source.entries.map(cloneWorldEntry) : [],
})

const resolveImportedWorldBook = (source: unknown): Record<string, unknown> | null => {
  if (Array.isArray(source)) return { entries: source }
  if (!isRecord(source)) return null
  if (isRecord(source.data) && isRecord(source.data.character_book)) return source.data.character_book
  if (isRecord(source.character_book)) return source.character_book
  if (isRecord(source.worldBook)) return source.worldBook
  if (isRecord(source.lorebook)) return source.lorebook
  if (isRecord(source.world_info)) return source.world_info
  if (isRecord(source.worldInfo)) return source.worldInfo
  return source
}

const resolveEmbeddedWorldBook = (source: unknown): Record<string, unknown> | null => {
  if (!isRecord(source)) return null
  const data = isRecord(source.data) ? source.data : null
  if (data && isRecord(data.character_book)) return data.character_book
  if (data && isRecord(data.worldBook)) return data.worldBook
  if (data && isRecord(data.lorebook)) return data.lorebook
  if (data && isRecord(data.world_info)) return data.world_info
  if (data && isRecord(data.worldInfo)) return data.worldInfo
  if (isRecord(source.character_book)) return source.character_book
  if (isRecord(source.worldBook)) return source.worldBook
  if (isRecord(source.lorebook)) return source.lorebook
  if (isRecord(source.world_info)) return source.world_info
  if (isRecord(source.worldInfo)) return source.worldInfo
  return null
}

const resolveImportedEntries = (book: Record<string, unknown>) => {
  const rawEntries = book.entries ?? book.items ?? book.worldEntries ?? book.world_entries
  if (Array.isArray(rawEntries)) return rawEntries
  if (isRecord(rawEntries)) {
    return Object.entries(rawEntries).map(([id, value]) =>
      isRecord(value) && !('id' in value) && !('uid' in value) ? { id, ...value } : value,
    )
  }
  return []
}

const normalizeImportedWorldEntry = (raw: unknown, index: number): WorkspaceWorldBookEntry | null => {
  if (!isRecord(raw)) return null
  const extensions = isRecord(raw.extensions) ? raw.extensions : {}
  const local = isRecord(extensions.yuizaki) ? extensions.yuizaki : {}
  const content = readString(raw, ['content', 'entry', 'text', 'value', 'prompt']).trim()
  if (!content) return null
  const disabled = readBoolean(raw, ['disable', 'disabled'], false)
  const order = readNumber(raw, ['insertionOrder', 'insertion_order', 'order'], index)
  const secondaryKeys = readStringList(raw, ['secondaryKeys', 'secondary_keys', 'keysecondary', 'secondary', 'secondaryKeywords', 'secondary_keywords'])
  const id = readIdentifier(raw, ['id', 'uid']) || readIdentifier(local, ['id'])
  return {
    id: id || createWorldEntryId(),
    title: readString(raw, ['title', 'comment', 'name', 'memo', 'displayName']) || id || t('promptPanel.world.entryFallbackTitle', { index: index + 1 }),
    keys: readStringList(raw, ['keys', 'key', 'primaryKeys', 'primary_keys', 'keywords', 'triggers']),
    secondaryKeys,
    content,
    enabled: raw.enabled === false ? false : !disabled,
    priority: readNumber(raw, ['priority'], 0),
    insertionOrder: order,
    constant: readBoolean(raw, ['constant'], false),
    selective: readBoolean(raw, ['selective'], secondaryKeys.length > 0),
    caseSensitive: readBoolean(raw, ['caseSensitive', 'case_sensitive'], false) || readBoolean(extensions, ['case_sensitive'], false),
    matchWholeWords: readBoolean(raw, ['matchWholeWords', 'match_whole_words'], false) || readBoolean(extensions, ['match_whole_words'], false) || readBoolean(local, ['matchWholeWords'], false),
    probability: readBoolean(raw, ['useProbability', 'use_probability'], true) === false
      ? 100
      : Math.max(0, Math.min(100, readNumber(raw, ['probability'], readNumber(local, ['probability'], 100)))),
  }
}

const worldEntrySignature = (entry: WorkspaceWorldBookEntry) =>
  [
    entry.title.trim(),
    entry.content.trim(),
    entry.keys.join('\u0001'),
    entry.secondaryKeys.join('\u0001'),
  ].join('\u0002')

const mergeWorldEntries = (current: WorkspaceWorldBookEntry[], imported: WorkspaceWorldBookEntry[]) => {
  const usedIds = new Set(current.map((entry) => entry.id))
  const usedSignatures = new Set(current.map(worldEntrySignature))
  const merged = [...current]
  for (const entry of imported) {
    const signature = worldEntrySignature(entry)
    if (usedSignatures.has(signature)) continue
    const nextEntry = usedIds.has(entry.id) ? { ...entry, id: createWorldEntryId() } : entry
    merged.push(nextEntry)
    usedIds.add(nextEntry.id)
    usedSignatures.add(signature)
  }
  return merged
}

export const useWorkspacePromptEditorWorldBook = (activeWorkspaceId: Readonly<Ref<string>>) => {
  const worldBookModel = reactive<WorkspaceWorldBook>({
    enabled: false,
    scanDepth: 8,
    maxEntries: 8,
    budgetTokens: 1200,
    entries: [],
  })
  const worldEntryDraft = reactive({ title: '', keys: '', content: '' })
  const worldBookJson = ref('')
  const worldBookJsonError = ref('')
  const worldBookImportMode = ref<'replace' | 'merge'>('replace')
  const worldBookStateFilter = ref<'all' | 'enabled' | 'disabled'>('all')
  const worldBookSearch = ref('')
  const worldBookPreviewText = ref('')
  const selectedWorldEntryIds = ref<string[]>([])
  const worldBookPage = ref(1)

  const worldBookStateFilterOptions = computed<Array<{ label: string; value: 'all' | 'enabled' | 'disabled' }>>(() => [
    { label: t('promptPanel.world.filterAll'), value: 'all' },
    { label: t('promptPanel.world.filterEnabled'), value: 'enabled' },
    { label: t('promptPanel.world.filterDisabled'), value: 'disabled' },
  ])

  const filteredWorldEntries = computed(() => {
    const keyword = worldBookSearch.value.trim().toLowerCase()
    const entries = worldBookModel.entries.filter((entry) => {
      if (worldBookStateFilter.value === 'enabled') return entry.enabled !== false
      if (worldBookStateFilter.value === 'disabled') return entry.enabled === false
      return true
    })
    if (!keyword) return entries
    return entries.filter((entry) => [
      entry.title,
      entry.content,
      entry.keys.join(' '),
      entry.secondaryKeys.join(' '),
    ].join(' ').toLowerCase().includes(keyword))
  })

  const worldBookTotalPages = computed(() =>
    Math.max(1, Math.ceil(filteredWorldEntries.value.length / WORLD_ENTRY_PAGE_SIZE)),
  )

  const pagedWorldEntries = computed(() => {
    const page = Math.min(worldBookPage.value, worldBookTotalPages.value)
    const start = (page - 1) * WORLD_ENTRY_PAGE_SIZE
    return filteredWorldEntries.value.slice(start, start + WORLD_ENTRY_PAGE_SIZE)
  })

  const worldEntryRangeLabel = computed(() => {
    const total = filteredWorldEntries.value.length
    if (!total) return `0 / ${worldBookModel.entries.length}`
    const page = Math.min(worldBookPage.value, worldBookTotalPages.value)
    const start = (page - 1) * WORLD_ENTRY_PAGE_SIZE + 1
    const end = Math.min(total, start + pagedWorldEntries.value.length - 1)
    return `${start}-${end} / ${total} / ${worldBookModel.entries.length}`
  })

  const selectedWorldEntryIdSet = computed(() => new Set(selectedWorldEntryIds.value))

  const selectedWorldEntries = computed(() =>
    worldBookModel.entries.filter((entry) => selectedWorldEntryIdSet.value.has(entry.id)),
  )

  const allFilteredWorldEntriesSelected = computed(() =>
    filteredWorldEntries.value.length > 0
    && filteredWorldEntries.value.every((entry) => selectedWorldEntryIdSet.value.has(entry.id)),
  )

  const isWorldEntrySelectionPartial = computed(() => {
    if (!filteredWorldEntries.value.length || allFilteredWorldEntriesSelected.value) return false
    return filteredWorldEntries.value.some((entry) => selectedWorldEntryIdSet.value.has(entry.id))
  })

  const addWorldEntry = () => {
    const title = worldEntryDraft.title.trim()
    const content = worldEntryDraft.content.trim()
    if (!title && !content) return
    worldBookModel.enabled = true
    worldBookModel.entries.unshift({
      id: createWorldEntryId(),
      title: title || t('promptPanel.world.untitledEntry'),
      keys: parseWorldKeys(worldEntryDraft.keys),
      secondaryKeys: [],
      content,
      enabled: true,
      priority: 0,
      insertionOrder: worldBookModel.entries.length,
      constant: false,
      selective: false,
      caseSensitive: false,
      matchWholeWords: false,
      probability: 100,
    })
    worldEntryDraft.title = ''
    worldEntryDraft.keys = ''
    worldEntryDraft.content = ''
  }

  const removeWorldEntry = (id: string) => {
    worldBookModel.entries = worldBookModel.entries.filter((entry) => entry.id !== id)
    selectedWorldEntryIds.value = selectedWorldEntryIds.value.filter((entryId) => entryId !== id)
  }

  const updateWorldEntryKeys = (id: string, value: string) => {
    const entry = worldBookModel.entries.find((item) => item.id === id)
    if (entry) entry.keys = parseWorldKeys(value)
  }

  const updateWorldEntrySecondaryKeys = (id: string, value: string) => {
    const entry = worldBookModel.entries.find((item) => item.id === id)
    if (entry) entry.secondaryKeys = parseWorldKeys(value)
  }

  const isWorldEntrySelected = (id: string) => selectedWorldEntryIdSet.value.has(id)

  const setWorldEntrySelected = (id: string, selected: boolean) => {
    const ids = new Set(selectedWorldEntryIds.value)
    if (selected) ids.add(id)
    else ids.delete(id)
    selectedWorldEntryIds.value = [...ids]
  }

  const toggleFilteredWorldEntrySelection = (selected: boolean) => {
    const ids = new Set(selectedWorldEntryIds.value)
    for (const entry of filteredWorldEntries.value) {
      if (selected) ids.add(entry.id)
      else ids.delete(entry.id)
    }
    selectedWorldEntryIds.value = [...ids]
  }

  const batchSetWorldEntriesEnabled = (enabled: boolean) => {
    if (!selectedWorldEntryIds.value.length) return
    const ids = selectedWorldEntryIdSet.value
    for (const entry of worldBookModel.entries) {
      if (ids.has(entry.id)) entry.enabled = enabled
    }
  }

  const removeSelectedWorldEntries = () => {
    if (!selectedWorldEntryIds.value.length) return
    const ids = selectedWorldEntryIdSet.value
    worldBookModel.entries = worldBookModel.entries.filter((entry) => !ids.has(entry.id))
    selectedWorldEntryIds.value = []
    if (worldBookPage.value > worldBookTotalPages.value) {
      worldBookPage.value = worldBookTotalPages.value
    }
  }

  const goWorldBookPage = (delta: number) => {
    worldBookPage.value = Math.max(1, Math.min(worldBookTotalPages.value, worldBookPage.value + delta))
  }

  const focusWorldEntryFromPreview = (entry: WorkspaceWorldBookEntry) => {
    worldBookStateFilter.value = 'all'
    worldBookSearch.value = entry.title || entry.keys[0] || entry.content.slice(0, 20)
    const index = filteredWorldEntries.value.findIndex((item) => item.id === entry.id)
    if (index >= 0) worldBookPage.value = Math.floor(index / WORLD_ENTRY_PAGE_SIZE) + 1
  }

  const applyImportedWorldBook = (book: Record<string, unknown>, mode: 'replace' | 'merge') => {
    const entries = resolveImportedEntries(book)
      .map(normalizeImportedWorldEntry)
      .filter((entry): entry is WorkspaceWorldBookEntry => Boolean(entry))
    if (!entries.length) return false
    const extensions = isRecord(book.extensions) ? book.extensions : {}
    const local = isRecord(extensions.yuizaki) ? extensions.yuizaki : {}
    worldBookModel.enabled = readBoolean(book, ['enabled'], readBoolean(local, ['enabled'], true))
    worldBookModel.scanDepth = Math.max(1, Math.min(32, Math.round(readNumber(book, ['scanDepth', 'scan_depth', 'depth'], worldBookModel.scanDepth))))
    worldBookModel.maxEntries = Math.max(1, Math.min(64, Math.round(readNumber(book, ['maxEntries', 'max_entries'], readNumber(local, ['maxEntries'], Math.max(worldBookModel.maxEntries, entries.length))))))
    worldBookModel.budgetTokens = Math.max(128, Math.min(32000, Math.round(readNumber(book, ['budgetTokens', 'budget_tokens', 'token_budget'], worldBookModel.budgetTokens))))
    worldBookModel.entries = mode === 'merge'
      ? mergeWorldEntries(worldBookModel.entries, entries)
      : entries
    if (mode === 'replace') selectedWorldEntryIds.value = []
    return true
  }

  const importEmbeddedWorldBook = (card: Record<string, unknown>) => {
    const book = resolveEmbeddedWorldBook(card)
    if (book) applyImportedWorldBook(book, worldBookModel.entries.length ? 'merge' : 'replace')
  }

  const importWorldBookFromText = (value: string) => {
    const trimmed = value.trim()
    if (!trimmed) return
    try {
      const parsed = JSON.parse(trimmed) as unknown
      const book = resolveImportedWorldBook(parsed)
      if (!book) {
        worldBookJsonError.value = t('promptPanel.world.invalidShape')
        return
      }
      if (!applyImportedWorldBook(book, worldBookImportMode.value)) {
        worldBookJsonError.value = t('promptPanel.world.noImportableEntries')
        return
      }
      worldBookJsonError.value = ''
      worldBookJson.value = ''
    } catch {
      worldBookJsonError.value = t('promptPanel.common.invalidJson')
    }
  }

  const importWorldBookJson = () => {
    importWorldBookFromText(worldBookJson.value)
  }

  const {
    fileInput: worldBookFileInput,
    openFilePicker: openWorldBookFilePicker,
    importFile: importWorldBookFile,
  } = useWorkspacePromptEditorJsonFile(activeWorkspaceId, importWorldBookFromText, worldBookJsonError)

  const exportWorldBookFile = () => {
    if (!worldBookModel.entries.length) return
    exportWorldBookEntries(worldBookModel.entries, 'world-book')
  }

  const exportSelectedWorldBookFile = () => {
    if (!selectedWorldEntries.value.length) return
    exportWorldBookEntries(selectedWorldEntries.value, 'world-book-selected')
  }

  const exportWorldBookEntries = (entries: WorkspaceWorldBookEntry[], suffix: string) => {
    exportJsonFile({
      worldBook: {
        ...cloneWorldBook(worldBookModel),
        entries: entries.map(cloneWorldEntry),
      },
    }, `${activeWorkspaceId.value || 'workspace'}-${suffix}.json`)
  }

  watch([worldBookSearch, worldBookStateFilter], () => {
    worldBookPage.value = 1
  })
  watch(() => filteredWorldEntries.value.length, () => {
    worldBookPage.value = Math.max(1, Math.min(worldBookPage.value, worldBookTotalPages.value))
    const validIds = new Set(worldBookModel.entries.map((entry) => entry.id))
    selectedWorldEntryIds.value = selectedWorldEntryIds.value.filter((id) => validIds.has(id))
  })

  return {
    worldBookModel, worldEntryDraft, worldBookJson, worldBookJsonError, worldBookFileInput,
    worldBookImportMode, worldBookStateFilter, worldBookSearch, worldBookPreviewText,
    selectedWorldEntryIds, worldBookPage, worldBookStateFilterOptions, filteredWorldEntries,
    worldBookTotalPages, pagedWorldEntries, worldEntryRangeLabel, allFilteredWorldEntriesSelected,
    isWorldEntrySelectionPartial, addWorldEntry, removeWorldEntry, updateWorldEntryKeys,
    updateWorldEntrySecondaryKeys, isWorldEntrySelected, setWorldEntrySelected,
    toggleFilteredWorldEntrySelection, batchSetWorldEntriesEnabled, removeSelectedWorldEntries,
    goWorldBookPage, focusWorldEntryFromPreview, importEmbeddedWorldBook, importWorldBookJson,
    openWorldBookFilePicker, importWorldBookFile, exportWorldBookFile, exportSelectedWorldBookFile,
  }
}
