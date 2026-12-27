import { reactive, ref, type Ref } from 'vue'
import { t } from '@/i18n'
import { createEmptyRoleCard, hasRoleCardContent, parseCharacterCard, exportCharacterCard } from '@/domains/prompt/character-card'
import type { WorkspaceRoleCard, WorkspaceWorldBook } from '@/../shared/workspace'
import { exportJsonFile, isRecord, useWorkspacePromptEditorJsonFile } from './useWorkspacePromptEditorJsonFiles'
import { cloneWorldBook } from './useWorkspacePromptEditorWorldBook'

const roleCardToJson = (card: WorkspaceRoleCard) => hasRoleCardContent(card) ? JSON.stringify(exportCharacterCard(card), null, 2) : ''

export const useWorkspacePromptEditorRoleCard = (
  activeWorkspaceId: Readonly<Ref<string>>,
  worldBookModel: WorkspaceWorldBook,
  importEmbeddedWorldBook: (card: Record<string, unknown>) => void,
  isSyncing: () => boolean,
) => {
  const roleCardModel = reactive<WorkspaceRoleCard>(createEmptyRoleCard())
  const addGreeting = () => {
    if ((roleCardModel.alternateGreetings?.length || 0) >= 20) return
    roleCardModel.alternateGreetings = [...(roleCardModel.alternateGreetings || []), '']
  }
  const removeGreeting = (index: number) => {
    const greetings = roleCardModel.alternateGreetings || []
    if (index < 0 || index >= greetings.length) return
    greetings.splice(index, 1)
    const selected = roleCardModel.greetingIndex ?? -1
    if (selected === index) roleCardModel.greetingIndex = -1
    else if (selected > index) roleCardModel.greetingIndex = selected - 1
  }
  const moveGreeting = (index: number, delta: number) => {
    const greetings = roleCardModel.alternateGreetings || []
    const target = index + delta
    if (target < 0 || target >= greetings.length || index < 0 || index >= greetings.length) return
    const selected = roleCardModel.greetingIndex ?? -1
    const text = greetings[index]!
    greetings[index] = greetings[target]!
    greetings[target] = text
    if (selected === index) roleCardModel.greetingIndex = target
    else if (selected === target) roleCardModel.greetingIndex = index
  }
  const roleCardJson = ref('')
  const roleCardJsonError = ref('')
  const roleCardJsonDirty = ref(false)

  const resetRoleCardJson = () => {
    roleCardJson.value = roleCardToJson(roleCardModel)
    roleCardJsonError.value = ''
    roleCardJsonDirty.value = false
  }

  const applyRoleCardJson = (value: string) => {
    if (isSyncing()) return
    const trimmed = value.trim()
    if (!trimmed) {
      roleCardJsonError.value = ''
      Object.assign(roleCardModel, createEmptyRoleCard(roleCardModel.enabled))
      return
    }
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (!isRecord(parsed)) {
        roleCardJsonError.value = t('promptPanel.roleCard.invalidShape')
        return
      }
      roleCardJsonError.value = ''
      Object.assign(roleCardModel, createEmptyRoleCard(roleCardModel.enabled), parseCharacterCard(parsed, roleCardModel.enabled))
      importEmbeddedWorldBook(parsed)
      resetRoleCardJson()
    } catch {
      roleCardJsonError.value = t('promptPanel.roleCard.invalidJson')
    }
  }

  const setRoleCardJsonText = (value: string) => {
    roleCardJson.value = value
    roleCardJsonDirty.value = true
    applyRoleCardJson(value)
  }

  const {
    fileInput: roleCardFileInput,
    openFilePicker: openRoleCardFilePicker,
    importFile: importRoleCardFile,
  } = useWorkspacePromptEditorJsonFile(activeWorkspaceId, setRoleCardJsonText, roleCardJsonError)

  const exportRoleCardFile = () => {
    if (!hasRoleCardContent(roleCardModel)) return
    const original = roleCardModel.sourceCard
    const originalData = isRecord(original?.data) ? original.data : original
    const includeWorldBook = worldBookModel.enabled || worldBookModel.entries.length > 0 || Boolean(originalData?.character_book)
    exportJsonFile(exportCharacterCard(roleCardModel, includeWorldBook ? cloneWorldBook(worldBookModel) : undefined), `${activeWorkspaceId.value || 'workspace'}-role-card.json`)
  }

  return {
    roleCardModel, roleCardJson, roleCardJsonError, roleCardJsonDirty, resetRoleCardJson,
    addGreeting, removeGreeting, moveGreeting, applyRoleCardJson,
    roleCardFileInput, openRoleCardFilePicker, importRoleCardFile, exportRoleCardFile,
  }
}
