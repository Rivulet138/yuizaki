<template>
  <el-dialog
    :model-value="props.expandedComposerVisible"
    :title="t('chat.dialog.expandedTitle')"
    width="min(560px, calc(100vw - 32px))"
    append-to-body
    @update:model-value="emit('update:expandedComposerVisible', $event)"
  >
    <el-input
      :model-value="props.expandedComposerText"
      type="textarea"
      :autosize="{ minRows: 8, maxRows: 14 }"
      resize="vertical"
      :placeholder="t('chat.dialog.inputPlaceholder')"
      @update:model-value="emit('update:expandedComposerText', String($event))"
    />
    <template #footer>
      <el-button @click="emit('update:expandedComposerVisible', false)">{{ t('chat.action.cancel') }}</el-button>
      <el-button plain @click="emit('applyExpandedComposer')">{{ t('chat.action.apply') }}</el-button>
      <el-button type="primary" :disabled="!props.expandedComposerText.trim()" @click="emit('sendExpandedComposer')">{{ t('chat.action.send') }}</el-button>
    </template>
  </el-dialog>

  <el-dialog
    :model-value="props.quickPhraseDialogVisible"
    :title="t('chat.dialog.quickPhrasesTitle')"
    width="min(560px, calc(100vw - 32px))"
    append-to-body
    @update:model-value="emit('update:quickPhraseDialogVisible', $event)"
  >
    <div class="phrase-manager">
      <article v-for="phrase in props.quickPhrases" :key="phrase.id" class="phrase-row">
        <el-input v-model="phrase.label" size="small" :placeholder="t('chat.dialog.phraseTitlePlaceholder')" />
        <el-input v-model="phrase.text" type="textarea" :autosize="{ minRows: 1, maxRows: 4 }" resize="none" :placeholder="t('chat.dialog.phraseTextPlaceholder')" />
        <el-button type="primary" link @click="emit('insertQuickPhrase', phrase.text)">{{ t('chat.action.insert') }}</el-button>
        <el-button type="danger" link @click="emit('removeQuickPhrase', phrase.id)">{{ t('chat.action.delete') }}</el-button>
      </article>
      <div class="phrase-create-row">
        <el-input
          :model-value="props.quickPhraseDraft.label"
          size="small"
          :placeholder="t('chat.dialog.newPhraseTitlePlaceholder')"
          @update:model-value="emit('updateQuickPhraseDraft', { ...props.quickPhraseDraft, label: String($event) })"
        />
        <el-input
          :model-value="props.quickPhraseDraft.text"
          type="textarea"
          :autosize="{ minRows: 2, maxRows: 5 }"
          resize="none"
          :placeholder="t('chat.dialog.newPhraseTextPlaceholder')"
          @update:model-value="emit('updateQuickPhraseDraft', { ...props.quickPhraseDraft, text: String($event) })"
        />
        <el-button type="primary" :disabled="!props.quickPhraseDraft.label.trim() || !props.quickPhraseDraft.text.trim()" @click="emit('addQuickPhrase')">{{ t('chat.action.add') }}</el-button>
      </div>
    </div>
    <template #footer>
      <el-button @click="emit('resetQuickPhrases')">{{ t('chat.action.reset') }}</el-button>
      <el-button type="primary" @click="emit('update:quickPhraseDialogVisible', false)">{{ t('chat.action.done') }}</el-button>
    </template>
  </el-dialog>

  <el-dialog
    :model-value="props.translationDialogVisible"
    :title="props.translationDialogTitle"
    width="min(520px, calc(100vw - 32px))"
    append-to-body
    @update:model-value="emit('update:translationDialogVisible', $event)"
  >
    <div class="translation-result">{{ props.translationResult }}</div>
    <template #footer>
      <el-button @click="emit('update:translationDialogVisible', false)">{{ t('chat.action.close') }}</el-button>
      <el-button plain :disabled="!props.translationResult" @click="emit('copyTranslation', props.translationResult)">{{ t('chat.action.copy') }}</el-button>
      <el-button type="primary" :disabled="!props.translationResult" @click="emit('applyTranslationToInput')">{{ t('chat.action.applyToInput') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ElButton, ElDialog, ElInput } from 'element-plus'
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/input/style/css'
import { useI18n } from '@/i18n'

type QuickPhrase = { id: string; label: string; text: string }
type QuickPhraseDraft = { label: string; text: string }

const props = defineProps<{
  expandedComposerVisible: boolean
  expandedComposerText: string
  quickPhraseDialogVisible: boolean
  quickPhrases: QuickPhrase[]
  quickPhraseDraft: QuickPhraseDraft
  translationDialogVisible: boolean
  translationDialogTitle: string
  translationResult: string
}>()

const emit = defineEmits<{
  'update:expandedComposerVisible': [value: boolean]
  'update:expandedComposerText': [value: string]
  applyExpandedComposer: []
  sendExpandedComposer: []
  'update:quickPhraseDialogVisible': [value: boolean]
  updateQuickPhraseDraft: [value: QuickPhraseDraft]
  insertQuickPhrase: [text: string]
  removeQuickPhrase: [id: string]
  addQuickPhrase: []
  resetQuickPhrases: []
  'update:translationDialogVisible': [value: boolean]
  copyTranslation: [text: string]
  applyTranslationToInput: []
}>()

const { t } = useI18n()
</script>
