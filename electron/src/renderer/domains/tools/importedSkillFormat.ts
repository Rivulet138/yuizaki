import type { SkillCatalogItem } from '../../../shared/capability'

export type ImportedSkillCatalogItem = SkillCatalogItem & { imported?: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const stringField = (value: unknown): string => typeof value === 'string' ? value.trim() : ''

export function normalizeImportedSkill(
  candidate: unknown,
  fallbackId: string,
  fallbackDescription: string,
): ImportedSkillCatalogItem | null {
  if (!isRecord(candidate)) return null
  const name = stringField(candidate.name) || stringField(candidate.title) || stringField(candidate.id) || fallbackId
  const description = stringField(candidate.description) || stringField(candidate.desc) || stringField(candidate.summary) || fallbackDescription
  const tags = normalizeTags(candidate.tags)
  const category = normalizeSkillCategory(stringField(candidate.category), name, description, tags)

  return {
    id: normalizeSkillId(stringField(candidate.id) || name || fallbackId),
    name,
    description,
    category,
    source: 'imported',
    status: 'built-in',
    fit: normalizeSkillFit(stringField(candidate.fit)),
    installed: true,
    enabled_codex: true,
    executionReady: false,
    runtimeBinding: 'catalog_only',
    directory: stringField(candidate.directory) || null,
    tags,
    imported: true,
  }
}

export function parseImportedSkillJson(
  text: string,
  fileName: string,
  fallbackDescription: string,
  invalidJsonMessage: string,
): ImportedSkillCatalogItem[] {
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(invalidJsonMessage)
  }

  const candidates = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.items)
      ? payload.items
      : isRecord(payload) && Array.isArray(payload.skills)
        ? payload.skills
        : [payload]

  return candidates
    .map((candidate, index) => normalizeImportedSkill(candidate, `${fileName}-${index + 1}`, fallbackDescription))
    .filter((item): item is ImportedSkillCatalogItem => Boolean(item))
}

export function parseImportedSkillMarkdown(
  text: string,
  fileName: string,
  fallbackDescription: string,
): ImportedSkillCatalogItem | null {
  const frontmatter = parseFrontmatter(text)
  const body = text.replace(/^---\s*[\s\S]*?\s*---/, '').trim()
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim()
  const firstParagraph = body
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => line && !line.startsWith('#') && !line.startsWith('---'))
  const name = frontmatter.name || frontmatter.title || heading || fileName.replace(/\.(md|markdown)$/i, '')
  const description = frontmatter.description || firstParagraph || fallbackDescription

  return normalizeImportedSkill({
    id: frontmatter.id,
    name,
    description,
    category: frontmatter.category,
    fit: frontmatter.fit,
    tags: frontmatter.tags,
  }, fileName, fallbackDescription)
}

function parseFrontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/)
  if (!match) return {}
  return Object.fromEntries(
    match[1]
      .split(/\r?\n/)
      .map((line) => line.match(/^([A-Za-z0-9_-]+):\s*(.+)$/))
      .filter((item): item is RegExpMatchArray => Boolean(item))
      .map((item) => [item[1], item[2].replace(/^['"]|['"]$/g, '').trim()]),
  )
}

function normalizeTags(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(item => String(item).trim()).filter(Boolean)
  if (typeof value === 'string') return value.split(/[,\s]+/).map(item => item.trim()).filter(Boolean)
  return []
}

function normalizeSkillCategory(category: string, name: string, description: string, tags: string[]): string {
  const allowed = new Set(['companion', 'development', 'frontend', 'research', 'automation', 'document', 'mcp', 'governance', 'media', 'authoring', 'general'])
  if (allowed.has(category)) return category
  const haystack = `${name} ${description} ${tags.join(' ')}`.toLowerCase()
  if (haystack.includes('mcp')) return 'mcp'
  if (/(ui|ux|frontend|visual|design|界面)/i.test(haystack)) return 'frontend'
  if (/(memory|dialogue|companion|voice|tts|asr|桌宠|语音|记忆)/i.test(haystack)) return 'companion'
  if (/(doc|pdf|sheet|ppt|document|文档|表格)/i.test(haystack)) return 'document'
  if (/(test|debug|review|code|ci|repo|测试|代码)/i.test(haystack)) return 'development'
  if (/(image|media|audio|video|图像|媒体)/i.test(haystack)) return 'media'
  if (/(research|search|docs|调研|搜索)/i.test(haystack)) return 'research'
  if (/(plan|quality|cleanup|治理)/i.test(haystack)) return 'governance'
  if (/(skill|author|prompt|编写)/i.test(haystack)) return 'authoring'
  if (/(task|file|automation|自动化|任务|文件)/i.test(haystack)) return 'automation'
  return 'general'
}

function normalizeSkillFit(value: string): SkillCatalogItem['fit'] {
  if (value === 'high' || value === 'medium' || value === 'low') return value
  return 'medium'
}

function normalizeSkillId(value: string): string {
  const raw = value.trim() || 'skill'
  if (/^[a-z0-9_.:-]+$/i.test(raw)) return raw
  const slug = raw.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `imported.skill.${slug || hashString(raw)}`
}

function hashString(value: string): string {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0
  return Math.abs(hash).toString(36)
}
