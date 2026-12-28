<template>
  <div v-for="({ message, answer, answerHtml }, index) in presentedMessages" :key="message.id ?? index">
    <div v-if="contextStartIndex === index && index > 0" class="context-start-divider">
      <span>{{ t('chatPanel.message.contextStart') }}</span>
    </div>
    <div
      class="message-row"
      :class="[
        messageRowClass(message.role),
        {
          'is-search-match': searchMatchSet.has(index),
          'is-search-active': activeSearchMessageIndex === index,
          'is-context-anchor': contextStartIndex === index && index > 0,
        },
      ]"
      :data-role="message.role"
      :data-message-index="index"
    >
      <div class="message-stack" :class="message.role === 'user' ? 'items-end' : 'items-start'">
        <div
          class="message-bubble group"
          :class="messageBubbleClass(message.role)"
          @contextmenu.prevent="emit('open-context-menu', $event, index, message)"
        >
          <template v-if="editingMessage.index === index">
            <el-input
              :model-value="editingMessage.content"
              class="message-edit-input"
              type="textarea"
              :autosize="{ minRows: 2, maxRows: 10 }"
              resize="none"
              @update:model-value="emit('update-edit-content', String($event))"
              @keydown.ctrl.enter.prevent="emit('save-edit', false)"
              @keydown.meta.enter.prevent="emit('save-edit', false)"
              @keydown.esc.prevent="emit('cancel-edit')"
            />
            <div class="message-edit-actions">
              <el-button size="small" text @click.stop="emit('cancel-edit')">{{ t('chatPanel.message.cancel') }}</el-button>
              <el-button
                size="small"
                type="primary"
                :disabled="!editingMessage.content.trim()"
                :loading="editingMessage.saving"
                @click.stop="emit('save-edit', false)"
              >{{ t('chatPanel.message.save') }}</el-button>
              <el-button
                v-if="message.role === 'user'"
                size="small"
                plain
                :disabled="!editingMessage.content.trim()"
                :loading="editingMessage.saving"
                @click.stop="emit('save-edit', true)"
              >{{ t('chatPanel.message.saveAndResend') }}</el-button>
            </div>
          </template>
          <template v-else>
            <span v-if="message.role === 'user'">{{ message.content }}</span>
            <template v-else>
              <span
                v-if="answer"
                class="md-content"
                v-html="answerHtml"
              ></span>
              <div
                v-if="message.agentSteps?.length || message.memorySources?.length"
                class="message-provenance"
              >
                <details v-if="message.agentSteps?.length" class="message-disclosure">
                  <summary>
                    <span>{{ t('chatPanel.message.agentSteps', { count: message.agentSteps.length }) }}</span>
                  </summary>
                  <ol class="agent-step-list">
                    <li v-for="step in message.agentSteps" :key="step.id" class="agent-step-row">
                      <span class="agent-step-status" :data-status="step.status">{{ agentStepStatusLabel(step.status) }}</span>
                      <span class="agent-step-copy">
                        <strong>{{ step.title }}</strong>
                        <small v-if="step.progress !== undefined">{{ Math.round(step.progress * 100) }}%</small>
                        <small v-if="step.resultSummary">{{ step.resultSummary }}</small>
                        <small v-if="step.artifacts?.length" class="agent-step-artifacts">
                          <a
                            v-for="artifact in step.artifacts"
                            :key="artifact.id || artifact.url || artifact.name"
                            :href="artifact.url"
                            target="_blank"
                            rel="noreferrer"
                            @click.stop
                          >{{ artifact.name || artifact.id || 'artifact' }}</a>
                        </small>
                        <div v-if="step.error" class="agent-step-error">
                          <small>{{ t('chatPanel.message.stepFailed') }}</small>
                          <details><summary>{{ t('chat.feedback.errorDetails') }}</summary><small>{{ step.error }}</small></details>
                        </div>
                      </span>
                    </li>
                  </ol>
                </details>
                <details v-if="message.memorySources?.length" class="message-disclosure">
                  <summary>
                    <span>{{ t('chatPanel.message.memorySources', { count: message.memorySources.length }) }}</span>
                  </summary>
                  <ul class="memory-source-list">
                    <li v-for="source in message.memorySources" :key="source.id" class="memory-source-row">
                      <p>{{ source.text }}</p>
                       <div v-if="source.confidence !== undefined" class="memory-source-meta">
                          {{ t('chatPanel.message.relevance', { percent: Math.round(source.confidence * 100) }) }}
                       </div>
                      <div class="memory-source-actions">
                        <button type="button" data-memory-action="correct" @click.stop="emit('correct-memory', source)">{{ t('chatPanel.message.correct') }}</button>
                        <button type="button" data-memory-action="forget" @click.stop="emit('forget-memory', source)">{{ t('chatPanel.message.forget') }}</button>
                      </div>
                    </li>
                  </ul>
                </details>
              </div>
            </template>
          </template>

          <template v-if="editingMessage.index !== index">
            <div class="message-footline" :class="message.role === 'user' ? 'justify-end' : 'justify-start'">
              <span>{{ messageRoleLabel(message.role) }}</span>
              <span v-if="formatMessageTime(message.timestamp)">{{ formatMessageTime(message.timestamp) }}</span>
            </div>
            <div class="message-actions" :class="message.role === 'user' ? 'justify-end' : 'justify-start'">
              <el-tooltip :content="t('chatPanel.message.copy')" placement="top" :show-after="250">
                <button class="message-action-button" type="button" :aria-label="t('chatPanel.message.copyAria')" @click.stop="emit('copy', message.content)">
                  <el-icon><CopyDocument /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.quote')" placement="top" :show-after="250">
                <button class="message-action-button" type="button" :aria-label="t('chatPanel.message.quoteAria')" @click.stop="emit('quote', message)">
                  <el-icon><ChatLineRound /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.edit')" placement="top" :show-after="250">
                <button class="message-action-button" type="button" :aria-label="t('chatPanel.message.editAria')" @click.stop="emit('start-edit', index, message)">
                  <el-icon><EditPen /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="message.role === 'assistant' ? t('chatPanel.message.regenerate') : t('chatPanel.message.resendFromHere')" placement="top" :show-after="250">
                <button
                  class="message-action-button"
                  type="button"
                  :aria-label="message.role === 'assistant' ? t('chatPanel.message.regenerateAria') : t('chatPanel.message.resendAria')"
                  :disabled="!canRegenerateFromIndex(index)"
                  @click.stop="emit('regenerate', index)"
                >
                  <el-icon><Refresh /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.branch')" placement="top" :show-after="250">
                <button
                  class="message-action-button"
                  type="button"
                  :aria-label="t('chatPanel.message.branchAria')"
                  :disabled="isGenerating || !hasPersistedMessageId(message)"
                  @click.stop="emit('create-branch', index, message)"
                >
                  <el-icon><Share /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.setContextStart')" placement="top" :show-after="250">
                <button
                  class="message-action-button"
                  type="button"
                  :aria-label="t('chatPanel.message.setContextStart')"
                  :disabled="isGenerating"
                  @click.stop="emit('set-context-start', index)"
                >
                  <el-icon><Aim /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.translate')" placement="top" :show-after="250">
                <button
                  class="message-action-button"
                  type="button"
                  :aria-label="t('chatPanel.message.translateAria')"
                  :disabled="messageTranslatingIndex !== null"
                  @click.stop="emit('translate', message, index)"
                >
                  <el-icon><Connection /></el-icon>
                </button>
              </el-tooltip>
              <el-tooltip :content="t('chatPanel.message.delete')" placement="top" :show-after="250">
                <button class="message-action-button danger" type="button" :aria-label="t('chatPanel.message.deleteAria')" @click.stop="emit('delete', index)">
                  <el-icon><Delete /></el-icon>
                </button>
              </el-tooltip>
            </div>
          </template>

          <div
            v-if="contextMenu.visible && contextMenu.index === index"
            class="context-menu"
            :style="{ top: `${contextMenu.y}px`, left: `${contextMenu.x}px` }"
          >
            <button type="button" @click="emit('copy', message.content); emit('close-context-menu')">{{ t('chatPanel.message.copy') }}</button>
            <button type="button" @click="emit('quote', message); emit('close-context-menu')">{{ t('chatPanel.message.quote') }}</button>
            <button type="button" @click="emit('start-edit', index, message); emit('close-context-menu')">{{ t('chatPanel.message.edit') }}</button>
            <button type="button" :disabled="messageTranslatingIndex !== null" @click="emit('translate', message, index); emit('close-context-menu')">{{ t('chatPanel.message.translate') }}</button>
            <button type="button" :disabled="isGenerating" @click="emit('set-context-start', index); emit('close-context-menu')">{{ t('chatPanel.message.contextStart') }}</button>
            <button type="button" :disabled="!canRegenerateFromIndex(index)" @click="emit('regenerate', index); emit('close-context-menu')">
              {{ message.role === 'assistant' ? t('chatPanel.message.regenerate') : t('chatPanel.message.resendFromHere') }}
            </button>
            <button type="button" :disabled="isGenerating || !hasPersistedMessageId(message)" @click="emit('create-branch', index, message); emit('close-context-menu')">{{ t('chatPanel.message.branch') }}</button>
            <button type="button" class="danger" :title="t('chatPanel.message.deleteFromHistory')" @click="emit('delete', index); emit('close-context-menu')">{{ t('chatPanel.message.delete') }}</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <div v-if="currentText" class="message-row items-start animate-fade-in" data-role="assistant">
    <div class="message-stack items-start">
      <div class="message-bubble message-bubble-streaming">
        <span v-if="currentAssistantAnswer" class="md-content" v-html="renderMarkdown(currentAssistantAnswer)"></span>
        <span class="stream-caret"></span>
      </div>
    </div>
  </div>
  <div v-else-if="isGenerating" class="message-row items-start animate-fade-in" data-role="assistant">
    <div class="message-stack items-start">
      <div class="message-bubble message-bubble-streaming message-pending">
        <span class="pending-dot"></span>
        <span>{{ pendingAssistantLabel }}</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ElIcon, ElTooltip } from 'element-plus'
import 'element-plus/es/components/icon/style/css'
import 'element-plus/es/components/tooltip/style/css'
import { ElButton } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import { computed } from 'vue'
import { ElInput } from 'element-plus'
import 'element-plus/es/components/input/style/css'
import { Aim, ChatLineRound, Connection, CopyDocument, Delete, EditPen, Refresh, Share } from '@element-plus/icons-vue'
import type { ChatMemorySource, ChatMessage } from '@/../shared/types'
import { t } from '@/i18n'
import { renderMarkdown } from '@/utils/markdown'

interface EditingMessageState {
  index: number
  content: string
  saving: boolean
}

interface MessageContextMenuState {
  visible: boolean
  x: number
  y: number
  index: number
}

const props = defineProps<{
  messages: ChatMessage[]
  contextStartIndex: number
  currentText: string
  isGenerating: boolean
  pendingAssistantLabel: string
  editingMessage: EditingMessageState
  searchMatches: number[]
  activeSearchMessageIndex: number | null
  messageTranslatingIndex: number | null
  contextMenu: MessageContextMenuState
  canRegenerateFromIndex: (index: number) => boolean
}>()

const emit = defineEmits<{
  copy: [content: string]
  quote: [message: ChatMessage]
  'start-edit': [index: number, message: ChatMessage]
  regenerate: [index: number]
  'create-branch': [index: number, message: ChatMessage]
  'set-context-start': [index: number]
  translate: [message: ChatMessage, index: number]
  delete: [index: number]
  'open-context-menu': [event: MouseEvent, index: number, message: ChatMessage]
  'close-context-menu': []
  'update-edit-content': [content: string]
  'save-edit': [resend: boolean]
  'cancel-edit': []
  'correct-memory': [source: ChatMemorySource]
  'forget-memory': [source: ChatMemorySource]
}>()

const hasPersistedMessageId = (message: ChatMessage) => Number.isInteger(Number(message.id))

const extractVisibleAnswer = (content: string) => {
  const withoutTaggedReasoning = content
    .replace(/<(think|thinking|reasoning|analysis)[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '\n')
    .trim()
  // Marker words stay Chinese/locale-independent because they parse model output,
  // not UI: they are written as unicode escapes so the i18n gate sees no CJK here.
  const match = content.match(/^\s*(?:\u601d\u8003\u8fc7\u7a0b|\u601d\u8003|\u63a8\u7406|Reasoning|Thoughts)\s*[:：]\s*([\s\S]*?)(?:\n{1,3}\s*(?:\u6700\u7ec8\u56de\u7b54|\u7b54\u590d|\u56de\u7b54|Answer|Final Answer)\s*[:：]\s*([\s\S]*))\s*$/i)
  return match?.[2]?.trim() || withoutTaggedReasoning
}

const presentedMessages = computed(() => props.messages.map((message) => {
  const answer = message.role === 'user' ? message.content : extractVisibleAnswer(message.content)
  return { message, answer, answerHtml: message.role === 'user' ? '' : renderMarkdown(answer) }
}))
const searchMatchSet = computed(() => new Set(props.searchMatches))
const currentAssistantAnswer = computed(() => extractVisibleAnswer(props.currentText))
const messageRowClass = (role: ChatMessage['role']) => role === 'user' ? 'items-end' : 'items-start'
const messageRoleLabel = (role: ChatMessage['role']) => role === 'user'
  ? t('chatPanel.message.roleUser')
  : role === 'assistant'
    ? t('chatPanel.message.roleAssistant')
    : t('chatPanel.message.roleSystem')
const messageBubbleClass = (role: ChatMessage['role']) => role === 'user'
  ? 'message-bubble-user'
  : role === 'system'
    ? 'message-bubble-system'
    : 'message-bubble-assistant'

const agentStepStatusLabel = (status: string) => {
  if (status === 'completed' || status === 'success') return t('chatPanel.message.stepCompleted')
  if (status === 'failed' || status === 'error') return t('chatPanel.message.stepFailed')
  if (status === 'running' || status === 'started') return t('chatPanel.message.stepRunning')
  return t('chatPanel.message.stepRecorded')
}

const formatMessageTime = (timestamp?: string | null) => {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  const sameDay = date.toDateString() === new Date().toDateString()
  return date.toLocaleString('zh-CN', {
    month: sameDay ? undefined : '2-digit',
    day: sameDay ? undefined : '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}
</script>

<style scoped src="./ChatMessageList.css"></style>
