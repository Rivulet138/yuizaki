import type { AvatarManifest, PetEmotionPreset } from '../shared/pet-control'

interface DerivedEmotionRule {
  id: string
  label: string
  keywords: string[]
}

const DERIVED_EMOTION_RULES: DerivedEmotionRule[] = [
  { id: 'neutral', label: '平静', keywords: ['neutral', 'normal', 'default', 'idle', '平静', '普通', '默认'] },
  { id: 'happy', label: '开心', keywords: ['happy', 'smile', 'laugh', 'joy', '开心', '高兴', '笑'] },
  { id: 'sad', label: '难过', keywords: ['sad', 'cry', 'tear', 'down', '难过', '伤心', '哭', '泪'] },
  { id: 'angry', label: '生气', keywords: ['angry', 'mad', 'rage', '生气', '愤怒', '怒'] },
  { id: 'surprised', label: '惊讶', keywords: ['surprise', 'surprised', 'shock', '惊讶', '震惊', '惊', '呆'] },
  { id: 'shy', label: '害羞', keywords: ['shy', 'blush', 'red', '害羞', '脸红', '羞'] },
  { id: 'love', label: '喜欢', keywords: ['love', 'heart', 'like', '喜欢', '爱心', '心'] },
  { id: 'sleepy', label: '困倦', keywords: ['sleep', 'sleepy', 'asleep', '困', '睡', '眠'] },
  { id: 'thinking', label: '思考', keywords: ['think', 'thinking', 'question', '疑问', '思考', '问号'] },
]

const normalizeEmotionText = (value: string): string => value.toLowerCase().replace(/[\s_-]+/g, '')

const inferDerivedEmotion = (expression: { id: string; label: string; prompt: string }): DerivedEmotionRule | null => {
  const candidates = [expression.id, expression.label, expression.prompt].map(normalizeEmotionText)
  return DERIVED_EMOTION_RULES.find((rule) =>
    rule.keywords.some((keyword) => candidates.some((candidate) => candidate.includes(normalizeEmotionText(keyword)))),
  ) ?? null
}

export const deriveManifestEmotionPresets = (
  manifest: AvatarManifest,
  expressionNames: Set<string>,
): PetEmotionPreset[] => {
  const byId = new Map<string, PetEmotionPreset>()

  for (const expression of manifest.expressions) {
    if (expression.kind !== 'emotion' || !expressionNames.has(expression.id)) {
      continue
    }

    const rule = inferDerivedEmotion(expression)
    const id = rule?.id ?? expression.id
    const preset = byId.get(id) ?? {
      id,
      label: rule?.label ?? expression.label,
      motions: [],
      expressions: [],
    }

    if (!preset.expressions.includes(expression.id)) {
      preset.expressions.push(expression.id)
    }
    byId.set(id, preset)
  }

  return [...byId.values()]
}
