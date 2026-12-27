import { definePanelMessages } from './definePanelMessages'
import { promptPersonaMessages } from './promptPersonaMessages'
import { promptWorldBookMessages } from './promptWorldBookMessages'
import { petRelationshipHistoryMessages } from './petRelationshipHistoryMessages'

/**
 * Prompt surfaces and the pet relationship-history drawer.
 *
 * Covers `shared/components/prompt/WorkspacePromptEditor.vue`,
 * `domains/prompt/views/PromptPanel.vue` (`promptPanel.`) and
 * `domains/pet/components/RelationshipHistoryDrawer.vue` (`petPanel.`).
 *
 * Only UI chrome lives here: labels, buttons, hints, placeholders, validation
 * errors. The prompt template payload itself (work/daily prompts, role card
 * field values, world book entry content) is user data and is never translated.
 */

export const promptAndPetPanelMessages = definePanelMessages({
  'zh-CN': {
    ...promptPersonaMessages['zh-CN'],

    'promptPanel.mode.title': '提示词模式',
    'promptPanel.mode.auto': '自动',
    'promptPanel.mode.work': '任务',
    'promptPanel.mode.daily': '日常陪伴',

    'promptPanel.base.title': '基础提示词',
    'promptPanel.base.reset': '恢复默认',
    'promptPanel.base.workLabel': '任务模式',
    'promptPanel.base.dailyLabel': '日常陪伴',

    'promptPanel.switch.on': '开',
    'promptPanel.switch.off': '关',

    'promptPanel.roleCard.title': '人格角色卡',
    'promptPanel.roleCard.import': '导入',
    'promptPanel.roleCard.export': '导出',
    'promptPanel.roleCard.jsonLabel': '角色卡 JSON',
    'promptPanel.roleCard.jsonPlaceholder': '{\n  "name": "結崎",\n  "personality": "温暖、轻快",\n  "scenario": "住在桌面上的本地 AI 桌宠",\n  "instructions": "回答简短自然",\n  "firstMessage": "今天也在这里。"\n}',
    'promptPanel.roleCard.invalidShape': '角色卡 JSON 需要是一个对象',
    'promptPanel.roleCard.invalidJson': 'JSON 格式不正确，已保留上一次有效角色卡',

    ...promptWorldBookMessages['zh-CN'],

    'promptPanel.common.readJsonFailed': '无法读取 JSON 文件',
    'promptPanel.common.invalidJson': 'JSON 格式不正确',

    'promptPanel.panel.title': '人格设定',
    'promptPanel.workspace.title': '工作区系统提示词',
    'promptPanel.workspace.save': '保存工作区提示词',
    'promptPanel.workspace.saved': '场景提示词已保存',
    'promptPanel.workspace.saveFailed': '保存场景提示词失败',
    'promptPanel.companion.title': '桌宠人格提示词',
    'promptPanel.companion.noProfile': '未加载桌宠档案',
    'promptPanel.companion.refresh': '刷新桌宠档案',
    'promptPanel.companion.save': '保存人格提示词',
    'promptPanel.companion.saved': '桌宠人格提示词已保存',
    'promptPanel.companion.saveFailed': '保存桌宠人格提示词失败',
    'promptPanel.companion.loadFailed': '桌宠档案加载失败',
    'promptPanel.advanced.title': '高级提示词',
    'promptPanel.advanced.hint': '模式、角色卡与世界书',

    ...petRelationshipHistoryMessages['zh-CN'],
  },
  'en-US': {
    ...promptPersonaMessages['en-US'],

    'promptPanel.mode.title': 'Prompt mode',
    'promptPanel.mode.auto': 'Auto',
    'promptPanel.mode.work': 'Task',
    'promptPanel.mode.daily': 'Daily companion',

    'promptPanel.base.title': 'Base prompts',
    'promptPanel.base.reset': 'Restore defaults',
    'promptPanel.base.workLabel': 'Task mode',
    'promptPanel.base.dailyLabel': 'Daily companion',

    'promptPanel.switch.on': 'On',
    'promptPanel.switch.off': 'Off',

    'promptPanel.roleCard.title': 'Persona character card',
    'promptPanel.roleCard.import': 'Import',
    'promptPanel.roleCard.export': 'Export',
    'promptPanel.roleCard.jsonLabel': 'Character card JSON',
    'promptPanel.roleCard.jsonPlaceholder': '{\n  "name": "Yuizaki",\n  "personality": "Warm and cheerful",\n  "scenario": "A local AI desktop companion who lives on your desktop",\n  "instructions": "Reply briefly and naturally",\n  "firstMessage": "I am here again today."\n}',
    'promptPanel.roleCard.invalidShape': 'The character card JSON must be an object',
    'promptPanel.roleCard.invalidJson': 'Invalid JSON; the last valid character card was kept',

    ...promptWorldBookMessages['en-US'],

    'promptPanel.common.readJsonFailed': 'Unable to read the JSON file',
    'promptPanel.common.invalidJson': 'Invalid JSON format',

    'promptPanel.panel.title': 'Persona settings',
    'promptPanel.workspace.title': 'Workspace system prompt',
    'promptPanel.workspace.save': 'Save workspace prompt',
    'promptPanel.workspace.saved': 'Scene prompt saved',
    'promptPanel.workspace.saveFailed': 'Failed to save the scene prompt',
    'promptPanel.companion.title': 'Pet persona prompt',
    'promptPanel.companion.noProfile': 'No pet profile loaded',
    'promptPanel.companion.refresh': 'Refresh pet profiles',
    'promptPanel.companion.save': 'Save persona prompt',
    'promptPanel.companion.saved': 'Pet persona prompt saved',
    'promptPanel.companion.saveFailed': 'Failed to save the pet persona prompt',
    'promptPanel.companion.loadFailed': 'Failed to load the pet profiles',
    'promptPanel.advanced.title': 'Advanced prompts',
    'promptPanel.advanced.hint': 'Mode, character card, and world book',

    ...petRelationshipHistoryMessages['en-US'],
  },
  'ja-JP': {
    ...promptPersonaMessages['ja-JP'],

    'promptPanel.mode.title': 'プロンプトモード',
    'promptPanel.mode.auto': '自動',
    'promptPanel.mode.work': 'タスク',
    'promptPanel.mode.daily': '日常の寄り添い',

    'promptPanel.base.title': '基本プロンプト',
    'promptPanel.base.reset': '既定に戻す',
    'promptPanel.base.workLabel': 'タスクモード',
    'promptPanel.base.dailyLabel': '日常の寄り添い',

    'promptPanel.switch.on': 'オン',
    'promptPanel.switch.off': 'オフ',

    'promptPanel.roleCard.title': '人格キャラクターカード',
    'promptPanel.roleCard.import': '読み込み',
    'promptPanel.roleCard.export': '書き出し',
    'promptPanel.roleCard.jsonLabel': 'キャラクターカード JSON',
    'promptPanel.roleCard.jsonPlaceholder': '{\n  "name": "結崎",\n  "personality": "温かく、軽やか",\n  "scenario": "デスクトップに住むローカル AI ペット",\n  "instructions": "短く自然に答える",\n  "firstMessage": "今日もここにいるよ。"\n}',
    'promptPanel.roleCard.invalidShape': 'キャラクターカードの JSON はオブジェクトである必要があります',
    'promptPanel.roleCard.invalidJson': 'JSON の形式が正しくないため、前回の有効なキャラクターカードを保持しました',

    ...promptWorldBookMessages['ja-JP'],

    'promptPanel.common.readJsonFailed': 'JSON ファイルを読み込めません',
    'promptPanel.common.invalidJson': 'JSON の形式が正しくありません',

    'promptPanel.panel.title': '人格設定',
    'promptPanel.workspace.title': 'ワークスペースのシステムプロンプト',
    'promptPanel.workspace.save': 'ワークスペースのプロンプトを保存',
    'promptPanel.workspace.saved': 'シーンのプロンプトを保存しました',
    'promptPanel.workspace.saveFailed': 'シーンのプロンプトの保存に失敗しました',
    'promptPanel.companion.title': 'ペットの人格プロンプト',
    'promptPanel.companion.noProfile': 'ペットプロフィール未読み込み',
    'promptPanel.companion.refresh': 'ペットプロフィールを更新',
    'promptPanel.companion.save': '人格プロンプトを保存',
    'promptPanel.companion.saved': 'ペットの人格プロンプトを保存しました',
    'promptPanel.companion.saveFailed': 'ペットの人格プロンプトの保存に失敗しました',
    'promptPanel.companion.loadFailed': 'ペットプロフィールの読み込みに失敗しました',
    'promptPanel.advanced.title': '詳細プロンプト',
    'promptPanel.advanced.hint': 'モード・キャラクターカード・ワールドブック',

    ...petRelationshipHistoryMessages['ja-JP'],
  },
})
