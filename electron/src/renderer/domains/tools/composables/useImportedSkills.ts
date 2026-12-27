import type { ComputedRef, Ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { t } from '@/i18n'
import { systemClient } from '@/api/client'
import { describeFailure } from '@/shared/errors/describe-error'
import { parseImportedSkillJson, parseImportedSkillMarkdown, type ImportedSkillCatalogItem } from '../importedSkillFormat'
import { mergeImportedSkillItems, normalizeImportedSkillList, readImportedSkillsFromStorage, readStorageFlag, toPersistableImportedSkills, writeImportedSkillsToStorage, writeStorageFlag } from '../importedSkillStorage'
import { isSkillSelected as isSkillSelectedFromSet, pruneSelectedSkillIds as pruneSelectedSkillIdsFromSet, toggleSkillIds, toggleSkillSelection as toggleSkillSelectionFromSet } from '../skillSelection'

interface UseImportedSkillsOptions {
  skillImportInput: Ref<HTMLInputElement | null>
  importedSkillItems: Ref<ImportedSkillCatalogItem[]>
  selectedSkillIds: Ref<Set<string>>
  loadingImportedSkills: Ref<boolean>
  savingImportedSkills: Ref<boolean>
  importedSkillStorageError: Ref<string>
  importedSkillBackendReady: Ref<boolean>
  hasActiveSkillFilter: ComputedRef<boolean>
  filteredImportedSkillIds: ComputedRef<string[]>
  canDeleteFilteredSkills: ComputedRef<boolean>
  beginListRead: (key: string) => () => boolean
  listSucceeded: (key: string) => void
  listFailed: (key: string, error: unknown) => void
}

const IMPORTED_SKILLS_STORAGE_KEY = 'yuizaki.importedSkills'
const IMPORTED_SKILLS_MIGRATION_KEY = 'yuizaki.importedSkills.backendMigrated'
const IMPORTED_SKILLS_DIRTY_KEY = 'yuizaki.importedSkills.localDirty'

export function useImportedSkills({
  skillImportInput, importedSkillItems, selectedSkillIds, loadingImportedSkills, savingImportedSkills,
  importedSkillStorageError, importedSkillBackendReady, hasActiveSkillFilter, filteredImportedSkillIds,
  canDeleteFilteredSkills, beginListRead, listSucceeded, listFailed,
}: UseImportedSkillsOptions) {
function openSkillImport() {
  skillImportInput.value?.click()
}

async function handleSkillFileImport(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return

  try {
    const imported = await importSkillFiles(files)
    if (!imported.length) {
      ElMessage.warning(t('tools.skills.importNone'))
      return
    }
    await mergeImportedSkills(imported)
    ElMessage.success(t('tools.skills.imported', { count: imported.length }))
  } catch (error) {
    const message = describeFailure(error, t('tools.skills.importFailed'))
    ElMessage.error(message)
  }
}

async function importSkillFiles(files: File[]) {
  const imported: ImportedSkillCatalogItem[] = []
  for (const file of files) {
    const text = await file.text()
    if (file.name.toLowerCase().endsWith('.json')) {
      imported.push(...parseImportedSkillJson(text, file.name, t('tools.skills.importedDescription'), t('tools.skills.invalidJson', { fileName: file.name })))
    } else {
      const skill = parseImportedSkillMarkdown(text, file.name, t('tools.skills.importedDescription'))
      if (skill) imported.push(skill)
    }
  }
  return imported
}

async function mergeImportedSkills(skills: ImportedSkillCatalogItem[]) {
  if (savingImportedSkills.value || loadingImportedSkills.value) return
  importedSkillItems.value = mergeImportedSkillItems(importedSkillItems.value, skills)
  await persistImportedSkills()
}

async function removeImportedSkill(skillId: string) {
  await deleteImportedSkills([skillId], { confirm: false, successMessage: t('tools.skills.deleted') })
}

async function loadImportedSkills() {
  if (typeof window === 'undefined' || savingImportedSkills.value || loadingImportedSkills.value) return
  const isCurrent = beginListRead('skills')
  loadingImportedSkills.value = true
  const localItems = readImportedSkillsFromLocalStorage()
  importedSkillItems.value = localItems
  try {
    const snapshot = await systemClient.importedSkills()
    if (!isCurrent()) return
    let backendItems = normalizeImportedSkillList(snapshot.items || [], t('tools.skills.importedDescription'))
    if (localItems.length && (!hasMigratedImportedSkills() || hasDirtyImportedSkills())) {
      backendItems = await saveImportedSkillsToBackend(mergeImportedSkillItems(backendItems, localItems))
    }
    if (!isCurrent()) return
    importedSkillItems.value = backendItems
    listSucceeded('skills')
    importedSkillBackendReady.value = true
    importedSkillStorageError.value = ''
    markImportedSkillsMigrated()
    markImportedSkillsDirty(false)
    persistImportedSkillsToLocalStorage()
  } catch (error) {
    if (!isCurrent()) return
    listFailed('skills', error)
    importedSkillBackendReady.value = false
    importedSkillStorageError.value = describeFailure(error, t('tools.skills.backendUnavailable'))
    importedSkillItems.value = localItems
  } finally {
    if (isCurrent()) loadingImportedSkills.value = false
  }
}

function readImportedSkillsFromLocalStorage() {
  return readImportedSkillsFromStorage(
    typeof window === 'undefined' ? undefined : window.localStorage,
    IMPORTED_SKILLS_STORAGE_KEY,
    t('tools.skills.importedDescription'),
  )
}

async function persistImportedSkills() {
  persistImportedSkillsToLocalStorage()
  if (!importedSkillBackendReady.value) {
    markImportedSkillsDirty(true)
    return
  }
  savingImportedSkills.value = true
  try {
    const savedItems = await saveImportedSkillsToBackend(importedSkillItems.value)
    importedSkillItems.value = savedItems
    importedSkillStorageError.value = ''
    markImportedSkillsDirty(false)
  } catch (error) {
    importedSkillBackendReady.value = false
    importedSkillStorageError.value = describeFailure(error, t('tools.skills.backendSaveFailed'))
    markImportedSkillsDirty(true)
    ElMessage.warning(t('tools.skills.backendSaveWarning'))
  } finally {
    savingImportedSkills.value = false
  }
}

function persistImportedSkillsToLocalStorage() {
  writeImportedSkillsToStorage(
    typeof window === 'undefined' ? undefined : window.localStorage,
    IMPORTED_SKILLS_STORAGE_KEY,
    importedSkillItems.value,
  )
}

async function saveImportedSkillsToBackend(skills: ImportedSkillCatalogItem[]) {
  const snapshot = await systemClient.saveImportedSkills(toPersistableImportedSkills(skills))
  return normalizeImportedSkillList(snapshot.items || [], t('tools.skills.importedDescription'))
}

function hasMigratedImportedSkills() {
  return typeof window === 'undefined' || readStorageFlag(window.localStorage, IMPORTED_SKILLS_MIGRATION_KEY)
}

function markImportedSkillsMigrated() {
  if (typeof window === 'undefined') return
  writeStorageFlag(window.localStorage, IMPORTED_SKILLS_MIGRATION_KEY, true)
}

function hasDirtyImportedSkills() {
  return typeof window !== 'undefined' && readStorageFlag(window.localStorage, IMPORTED_SKILLS_DIRTY_KEY)
}

function markImportedSkillsDirty(dirty: boolean) {
  if (typeof window === 'undefined') return
  writeStorageFlag(window.localStorage, IMPORTED_SKILLS_DIRTY_KEY, dirty)
}

function isSkillSelected(skillId: string) {
  return isSkillSelectedFromSet(selectedSkillIds.value, skillId)
}

function toggleSkillSelection(skillId: string, selected: boolean) {
  selectedSkillIds.value = toggleSkillSelectionFromSet(
    selectedSkillIds.value,
    new Set(importedSkillItems.value.map(skill => skill.id)),
    skillId,
    selected,
  )
}

function toggleFilteredSkillSelection(selected: boolean) {
  selectedSkillIds.value = toggleSkillIds(selectedSkillIds.value, filteredImportedSkillIds.value, selected)
}

function selectFilteredImportedSkills() {
  if (!hasActiveSkillFilter.value) return
  toggleFilteredSkillSelection(true)
}

function clearSkillSelection() {
  selectedSkillIds.value = new Set()
}

async function deleteSelectedSkills() {
  await deleteImportedSkills([...selectedSkillIds.value], {
    confirm: true,
    title: t('tools.skills.deleteSelectedTitle'),
    successMessage: t('tools.skills.deleteSelectedDone'),
  })
}

async function deleteFilteredImportedSkills() {
  if (!canDeleteFilteredSkills.value) return
  await deleteImportedSkills(filteredImportedSkillIds.value, {
    confirm: true,
    title: t('tools.skills.deleteFilteredTitle'),
    successMessage: t('tools.skills.deleteFilteredDone'),
  })
}

async function deleteImportedSkills(skillIds: string[], options: { confirm?: boolean; title?: string; successMessage?: string } = {}) {
  if (savingImportedSkills.value || loadingImportedSkills.value) return
  const uniqueIds = [...new Set(skillIds.filter(Boolean))]
  if (!uniqueIds.length) return
  // Freeze selection before the dialog; do not reinterpret filters after await.
  savingImportedSkills.value = true
  try {
    if (options.confirm !== false) {
      try {
        await ElMessageBox.confirm(t('tools.skills.deleteConfirm', { count: uniqueIds.length }), options.title || t('tools.skills.deleteTitle'), {
          confirmButtonText: t('tools.action.delete'), cancelButtonText: t('tools.action.cancel'), type: 'warning',
        })
      } catch { return }
    }
    if (importedSkillBackendReady.value) {
      const snapshot = await systemClient.removeImportedSkills(uniqueIds)
      importedSkillItems.value = normalizeImportedSkillList(snapshot.items || [], t('tools.skills.importedDescription'))
      markImportedSkillsDirty(false)
    } else {
      importedSkillItems.value = importedSkillItems.value.filter(skill => !uniqueIds.includes(skill.id))
      markImportedSkillsDirty(true)
    }
    persistImportedSkillsToLocalStorage()
    pruneSelectedSkillIds()
    importedSkillStorageError.value = ''
    ElMessage.success(importedSkillBackendReady.value ? options.successMessage || t('tools.skills.deleted') : t('tools.recovery.browserDeleted'))
  } catch (error) {
    // A timeout may have applied the delete. Never fall back to replacing the whole catalog.
    importedSkillStorageError.value = t('tools.recovery.deleteUnconfirmed', { error: describeFailure(error, t('tools.skills.backendDeleteFailed')) })
    ElMessage.warning(importedSkillStorageError.value)
  } finally { savingImportedSkills.value = false }
}

function pruneSelectedSkillIds() {
  const next = pruneSelectedSkillIdsFromSet(
    selectedSkillIds.value,
    new Set(importedSkillItems.value.map(skill => skill.id)),
  )
  if (next.size !== selectedSkillIds.value.size) selectedSkillIds.value = next
}

  return { openSkillImport, handleSkillFileImport, mergeImportedSkills, removeImportedSkill, loadImportedSkills, isSkillSelected, toggleSkillSelection, toggleFilteredSkillSelection, selectFilteredImportedSkills, clearSkillSelection, deleteSelectedSkills, deleteFilteredImportedSkills, pruneSelectedSkillIds }
}
