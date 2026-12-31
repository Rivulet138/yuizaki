import { renderToString } from '@vue/server-renderer'
import { ID_INJECTION_KEY, ZINDEX_INJECTION_KEY } from 'element-plus'
import { expect, it, vi } from 'vitest'
import { createSSRApp, h } from 'vue'
import type { GenieCharacterResource } from '@/api/clients/settings-client'
import { t } from '@/i18n'
import SettingsTtsForm from './SettingsTtsForm.vue'
import type { TtsProfile } from '../ttsProfile'

vi.mock('element-plus/es/components/button/style/css', () => ({}))
vi.mock('element-plus/es/components/form-item/style/css', () => ({}))
vi.mock('element-plus/es/components/input/style/css', () => ({}))
vi.mock('element-plus/es/components/input-number/style/css', () => ({}))
vi.mock('element-plus/es/components/option/style/css', () => ({}))
vi.mock('element-plus/es/components/select/style/css', () => ({}))

const localCharacter: GenieCharacterResource = {
  id: 'local-voice',
  label: 'Local voice',
  language: 'auto',
  model_dir: 'CharacterModels/v2ProPlus/local-voice/tts_models',
  ref_audio: 'default.wav',
  ref_text: 'Reference text',
  ready: true,
  details: [],
}

const renderForm = (
  modelValue: Partial<TtsProfile>,
  selectedCharacter: GenieCharacterResource | null = null,
  noLocalCharacters = false,
) => {
  const app = createSSRApp({
    render: () => h(SettingsTtsForm, {
      modelValue,
      characters: selectedCharacter ? [selectedCharacter] : [],
      selectedCharacter,
      noLocalCharacters,
      characterOptionLabel: character => character.label,
      apiKeyStored: false,
      apiKeyDeleting: false,
    }, {
      feedback: () => h('p', 'Synthesis feedback'),
    }),
  })
  app.provide(ID_INJECTION_KEY, { prefix: 1, current: 0 })
  app.provide(ZINDEX_INJECTION_KEY, { current: 0 })
  return renderToString(app)
}

it('renders the Genie inference grid and current preferences separately from remote settings', async () => {
  const html = await renderForm({ provider: 'genie-tts', device: 'cpu', quality: '质量优先', mode: '串行推理' })
  expect(html).toMatch(/<section\b[^>]*class="[^"]*genie-settings[^"]*"[^>]*>[\s\S]*Synthesis feedback[\s\S]*<\/section>/)
  expect(html).toMatch(/<input\b[^>]*role="combobox"/)
  expect(html.match(/<input\b[^>]*>/g)?.some(input => input.includes(t('settings.tts.referenceAudioPlaceholder')))).toBe(true)
  expect(html.match(/<textarea\b[^>]*>/)?.[0]).toContain(t('settings.tts.referenceTextPlaceholder'))
  expect(html).toContain(t('settings.tts.sectionCharacter'))
  expect(html).toContain(t('settings.tts.sectionReference'))
  expect(html).toContain(t('settings.tts.sectionInference'))
  expect(html).toContain(t('settings.tts.split'))
  expect(html).toContain(t('settings.tts.device'))
  expect(html).toContain(t('settings.tts.quality'))
  expect(html).toContain(t('settings.tts.mode'))
  expect(html).not.toContain('设备和推理需求仅保存为偏好')
  expect(html).not.toContain('请选择角色的 tts_models 文件夹')
  expect(html.split('class="genie-inference-grid"')[1]?.match(/role="combobox"/g)).toHaveLength(4)
  expect(html).not.toContain(t('settings.tts.baseUrl'))
  expect(html).not.toMatch(/<el-(form-item|select|input)\b/)
  expect(html).not.toContain('<details')
})

it('offers a repair from a detected ready role, not from an incomplete or already applied role', async () => {
  const model = { provider: 'genie-tts', genie_character: localCharacter.id, genie_model_dir: '.cache/GenieData/GenieData' } as const
  const action = t('settings.tts.useDetectedModel')
  expect(await renderForm(model, localCharacter)).toContain(action)
  expect(await renderForm(model, { ...localCharacter, ready: false })).not.toContain(action)
  expect(await renderForm({ ...model, genie_model_dir: localCharacter.model_dir }, localCharacter)).not.toContain(action)
})

it('explains an empty result after scanning local roles', async () => {
  expect(await renderForm({ provider: 'genie-tts' }, null, true)).toContain(t('settings.tts.noLocalCharacters'))
})

it('shows only remote service controls for OpenAI-compatible TTS', async () => {
  const html = await renderForm({ provider: 'openai-compatible', response_format: 'pcm' })
  expect(html).toContain(t('settings.tts.baseUrl'))
  expect(html).toContain(t('settings.tts.pcmSampleRate'))
  expect(html).not.toContain(t('settings.tts.modelDir'))
  expect(html).not.toContain(t('settings.tts.referenceAudio'))
  expect(html).not.toContain(t('settings.tts.device'))
  expect(html).not.toContain(t('settings.tts.sectionInference'))
  expect(html).not.toContain('genie-settings')
  expect(html).toContain('Synthesis feedback')
})
