import { ref, type Ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from '@/i18n'
import type { ChatAttachment } from '@/../shared/types'

const TEXT_ATTACHMENT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'yaml', 'yml', 'xml', 'html', 'css', 'js', 'ts', 'tsx', 'jsx', 'vue', 'py', 'bat', 'ps1', 'sh'])
const MAX_ATTACHMENT_TEXT_CHARS = 16000
const MAX_ATTACHMENT_BYTES = 1024 * 1024
const attachmentAccept = `text/*,${[...TEXT_ATTACHMENT_EXTENSIONS].map((extension) => `.${extension}`).join(',')}`

type ComposerAttachmentsOptions = {
  inputText: Ref<string>
  sessionId: () => string
  workspaceId: () => string
  isDisposed: () => boolean
}

export function useComposerAttachments({ inputText, sessionId: getSessionId, workspaceId: getWorkspaceId, isDisposed }: ComposerAttachmentsOptions) {
  const { t } = useI18n()
  const attachments = ref<ChatAttachment[]>([])
  const fileInput = ref<HTMLInputElement | null>(null)
  let attachmentReadEpoch = 0
  const attachmentReads = ref(0)
  const attachmentReaders = new Set<FileReader>()
  const cancelAttachmentReads = () => {
    attachmentReadEpoch += 1
    for (const reader of attachmentReaders) reader.abort()
    attachmentReaders.clear()
  }

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`
    return `${Math.round(bytes / 1024)} KB`
  }

  const triggerFilePicker = () => {
    fileInput.value?.click()
  }

  const fileExtension = (fileName: string) => fileName.split('.').pop()?.toLowerCase() || ''
  const isTextLikeFile = (file: File) => file.type.startsWith('text/') || TEXT_ATTACHMENT_EXTENSIONS.has(fileExtension(file.name))

  const readFileText = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    const finish = () => attachmentReaders.delete(reader)
    reader.onload = () => { finish(); resolve(String(reader.result || '')) }
    reader.onerror = () => { finish(); reject(reader.error) }
    reader.onabort = () => { finish(); reject(new Error('Attachment read cancelled')) }
    attachmentReaders.add(reader)
    try {
      reader.readAsText(file)
    } catch (error) {
      finish()
      reject(error)
    }
  })

  const addFiles = async (files: FileList | File[]) => {
    const sessionId = getSessionId()
    const workspaceId = getWorkspaceId()
    const epoch = attachmentReadEpoch
    const isCurrent = () => !isDisposed() && epoch === attachmentReadEpoch
      && getSessionId() === sessionId && getWorkspaceId() === workspaceId
    attachmentReads.value += 1
    try {
      for (const file of Array.from(files)) {
        if (!isCurrent()) return
        if (!isTextLikeFile(file) || file.type.startsWith('image/')) {
          ElMessage.warning(t('chat.attachment.unsupported', { name: file.name }))
          continue
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          ElMessage.warning(t('chat.attachment.tooLarge', { name: file.name }))
          continue
        }
        try {
          const content = await readFileText(file)
          if (!isCurrent()) return
          if (content.includes('\0')) {
            ElMessage.warning(t('chat.attachment.unsupported', { name: file.name }))
            continue
          }
          attachments.value.push({
            id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            name: file.name,
            type: file.type || 'text/plain',
            size: file.size,
            kind: 'text',
            content: content.slice(0, MAX_ATTACHMENT_TEXT_CHARS),
          })
        } catch {
          if (!isCurrent()) return
          ElMessage.warning(t('chat.attachment.readFailed', { name: file.name }))
        }
      }
    } finally {
      attachmentReads.value -= 1
    }
  }

  const handleFileInputChange = async (event: Event) => {
    const input = event.target as HTMLInputElement
    if (input.files?.length) {
      await addFiles(input.files)
    }
    input.value = ''
  }

  const removeAttachment = (id: string) => {
    attachments.value = attachments.value.filter((attachment) => attachment.id !== id)
  }

  const attachmentPromptBlock = (attachment: ChatAttachment) => {
    const header = t('chatPanel.panel.attachmentHeader', {
      name: attachment.name,
      type: attachment.type || 'unknown',
      size: formatBytes(attachment.size),
    })
    if (attachment.kind === 'text') {
      const truncated = attachment.content && attachment.content.length >= MAX_ATTACHMENT_TEXT_CHARS ? t('chatPanel.panel.attachmentTruncated') : ''
      return `${header}\n${attachment.content || ''}${truncated}`
    }
    return ''
  }

  const buildComposerMessage = () => {
    const text = inputText.value.trim()
    const attachmentText = attachments.value.map(attachmentPromptBlock).join('\n\n')
    if (!attachmentText) return text
    return [text, t('chatPanel.panel.attachmentIntro', { content: attachmentText })].filter(Boolean).join('\n\n')
  }

  return {
    attachments,
    fileInput,
    attachmentAccept,
    attachmentReads,
    cancelAttachmentReads,
    triggerFilePicker,
    addFiles,
    handleFileInputChange,
    removeAttachment,
    formatBytes,
    buildComposerMessage,
  }
}
