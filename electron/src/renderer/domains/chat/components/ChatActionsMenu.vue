<template>
  <el-dropdown trigger="click" @command="handleTopMoreCommand">
    <slot />
    <template #dropdown>
      <el-dropdown-menu @click.stop>
        <el-dropdown-item command="copy-transcript" :disabled="!chatState.messages.length">{{ t('chat.more.copyTranscript') }}</el-dropdown-item>
        <el-dropdown-item command="copy-last" :disabled="!lastAssistantMessage">{{ t('chat.more.copyLast') }}</el-dropdown-item>
        <el-dropdown-item command="quick-phrases">{{ t('chat.more.quickPhrases') }}</el-dropdown-item>
        <el-dropdown-item command="clear-context" :disabled="!hasConversationContent">{{ t('chat.more.clearContext') }}</el-dropdown-item>
        <el-dropdown-item command="reset-context" :disabled="chatState.contextStartIndex <= 0">{{ t('chat.more.resetContext') }}</el-dropdown-item>
        <el-dropdown-item divided command="toggle-theme">
          <el-icon><Sunny v-if="resolvedTheme === 'dark'" /><Moon v-else /></el-icon>
          <span>{{ resolvedTheme === 'dark' ? t('chat.theme.light') : t('chat.theme.dark') }}</span>
        </el-dropdown-item>
        <el-dropdown-item command="pet-settings" data-testid="chat-pet-settings">
          <el-icon><StarFilled /></el-icon><span>{{ t('chat.petSettings') }}</span>
        </el-dropdown-item>
        <el-dropdown-item command="settings">
          <el-icon><Setting /></el-icon><span>{{ t('chat.settings') }}</span>
        </el-dropdown-item>
        <el-dropdown-item divided command="clear-conversation" :disabled="!hasConversationContent">{{ t('chat.more.clearConversation') }}</el-dropdown-item>
        <el-dropdown-item command="interrupt" :disabled="!(chatState.isGenerating || chatState.isTTSPlaying)">{{ t('chat.more.interrupt') }}</el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ElIcon, ElMessage } from 'element-plus'
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'
import 'element-plus/es/components/icon/style/css'
import { Moon, Setting, StarFilled, Sunny } from '@element-plus/icons-vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '@/i18n'
import { useSettingsStore } from '@/state/settingsStore'
import { useChatStore } from '@/stores/chatStore'

const { chatState } = defineProps<{
  chatState: Pick<ReturnType<typeof useChatStore>['state'], 'messages' | 'contextStartIndex' | 'isGenerating' | 'isTTSPlaying'>
  hasConversationContent: boolean
}>()

const emit = defineEmits<{
  'clear-context': []
  'reset-context': []
  'clear-conversation': []
  'open-expanded-composer': []
  'open-quick-phrases': []
  interrupt: []
}>()

const { t } = useI18n()
const chatStore = useChatStore()
const settingsStore = useSettingsStore()
const route = useRoute()
const router = useRouter()

const lastAssistantMessage = computed(() => {
  for (let index = chatState.messages.length - 1; index >= 0; index -= 1) {
    const message = chatState.messages[index]
    if (message?.role === 'assistant') return message
  }
  return undefined
})

const resolvedTheme = computed(() => {
  const preferred = settingsStore.state.system.theme || 'light'
  if (preferred !== 'system') return preferred
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
})

const applyDocumentTheme = () => {
  const theme = resolvedTheme.value
  document.documentElement.setAttribute('data-theme', theme)
  document.documentElement.style.colorScheme = theme
}

const toggleTheme = async () => {
  const nextTheme = resolvedTheme.value === 'dark' ? 'light' : 'dark'
  settingsStore.state.system.theme = nextTheme
  applyDocumentTheme()
  try {
    await settingsStore.saveSettings({ system: { ...settingsStore.state.system, theme: nextTheme } })
  } catch {
    ElMessage.warning(t('chat.feedback.themeLocal'))
  }
}

const handleTopMoreCommand = (command: string) => {
  switch (command) {
    case 'toggle-theme':
      void toggleTheme()
      break
    case 'pet-settings':
      openPetSettings()
      break
    case 'settings':
      openSettings()
      break
    case 'copy-transcript':
      void chatStore.copyTranscript()
      break
    case 'copy-last':
      void chatStore.copyLastAssistantMessage()
      break
    case 'clear-context':
      emit('clear-context')
      break
    case 'reset-context':
      emit('reset-context')
      break
    case 'clear-conversation':
      emit('clear-conversation')
      break
    case 'open-expanded-composer':
      emit('open-expanded-composer')
      break
    case 'quick-phrases':
      emit('open-quick-phrases')
      break
    case 'interrupt':
      emit('interrupt')
      break
    default:
      break
  }
}

const openSettings = () => {
  const workspaceId = String(route.params.workspaceId || 'default')
  void router.push(`/w/${encodeURIComponent(workspaceId)}/settings`)
}

const openPetSettings = () => {
  const workspaceId = String(route.params.workspaceId || 'default')
  void router.push(`/w/${encodeURIComponent(workspaceId)}/pet`)
}
</script>
