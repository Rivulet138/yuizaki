import { ref, type Ref } from 'vue'
import { t } from '@/i18n'

export const useWorkspacePromptEditorJsonFile = (
  activeWorkspaceId: Readonly<Ref<string>>,
  applyText: (text: string) => void,
  error: Ref<string>,
) => {
  const fileInput = ref<HTMLInputElement | null>(null)
  const openFilePicker = () => fileInput.value?.click()

  const importFile = async (event: Event) => {
    const input = event.target as HTMLInputElement | null
    const file = input?.files?.[0]
    if (!file) return
    const workspaceId = activeWorkspaceId.value
    try {
      const text = await file.text()
      if (workspaceId !== activeWorkspaceId.value) return
      applyText(text)
    } catch {
      if (workspaceId === activeWorkspaceId.value) error.value = t('promptPanel.common.readJsonFailed')
    } finally {
      input.value = ''
    }
  }

  return { fileInput, openFilePicker, importFile }
}

export const exportJsonFile = (payload: unknown, filename: string) => {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
