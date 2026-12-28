<template>
  <el-dropdown trigger="click" @command="handleTopMoreCommand">
    <slot />
    <template #dropdown>
      <el-dropdown-menu @click.stop>
        <el-dropdown-item command="copy-transcript" :disabled="!chatState.messages.length">{{ t('chat.more.copyTranscript') }}</el-dropdown-item>
        <el-dropdown-item command="copy-last" :disabled="!lastAssistantMessage">{{ t('chat.more.copyLast') }}</el-dropdown-item>
        <el-dropdown-item command="quick-phrases">{{ t('chat.more.quickPhrases') }}</el-dropdown-item>
        <el-dropdown-item command="open-expanded-composer">{{ t('chat.tool.expandInput') }}</el-dropdown-item>
        <el-dropdown-item command="clear-context" :disabled="!hasConversationContent">{{ t('chat.more.clearContext') }}</el-dropdown-item>
        <el-dropdown-item command="reset-context" :disabled="chatState.contextStartIndex <= 0">{{ t('chat.more.resetContext') }}</el-dropdown-item>
        <el-dropdown-item divided command="pet-settings" data-testid="chat-pet-settings">
          <el-icon><StarFilled /></el-icon><span>{{ t('chat.petSettings') }}</span>
        </el-dropdown-item>
        <el-dropdown-item divided command="clear-conversation" :disabled="!hasConversationContent">{{ t('chat.more.clearConversation') }}</el-dropdown-item>
      </el-dropdown-menu>
    </template>
  </el-dropdown>
</template>

<script setup lang="ts">
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ElIcon } from 'element-plus'
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'
import 'element-plus/es/components/icon/style/css'
import { StarFilled } from '@element-plus/icons-vue'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '@/i18n'
import { useChatStore } from '@/stores/chatStore'

const { chatState } = defineProps<{
  chatState: Pick<ReturnType<typeof useChatStore>['state'], 'messages' | 'contextStartIndex'>
  hasConversationContent: boolean
}>()

const emit = defineEmits<{
  'clear-context': []
  'reset-context': []
  'clear-conversation': []
  'open-expanded-composer': []
  'open-quick-phrases': []
}>()

const { t } = useI18n()
const chatStore = useChatStore()
const route = useRoute()
const router = useRouter()

const lastAssistantMessage = computed(() => {
  for (let index = chatState.messages.length - 1; index >= 0; index -= 1) {
    const message = chatState.messages[index]
    if (message?.role === 'assistant') return message
  }
  return undefined
})

const handleTopMoreCommand = (command: string) => {
  switch (command) {
    case 'pet-settings':
      openPetSettings()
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
    default:
      break
  }
}

const openPetSettings = () => {
  const workspaceId = String(route.params.workspaceId || 'default')
  void router.push(`/w/${encodeURIComponent(workspaceId)}/pet`)
}
</script>
