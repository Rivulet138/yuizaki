import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type { SkillCatalogItem, SkillCatalogSnapshot } from '../../../shared/capability'
import type { HttpRouteHandler } from '../types'
import { parseRequestBody, sendJson } from '../utils'

type ImportedSkillStore = {
  savedAt?: string
  items?: unknown[]
}

const IMPORTED_SKILLS_STORE_FILE = 'imported-skills.json'
const MAX_IMPORTED_SKILLS = 1000

const resolveImportedSkillsStorePath = (): string =>
  path.join(app.getPath('userData'), 'skills', IMPORTED_SKILLS_STORE_FILE)

const normalizeStoredString = (value: unknown, maxLength = 2000): string => {
  if (typeof value !== 'string') {
    return ''
  }
  return value.trim().slice(0, maxLength)
}

const hashImportedSkillString = (value: string): string => {
  let hash = 0
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash + value.charCodeAt(index)) | 0
  }
  return Math.abs(hash).toString(36)
}

const normalizeImportedSkillId = (value: string, fallback: string): string => {
  const raw = (value || fallback).trim()
  if (/^[a-z0-9_.:-]+$/i.test(raw)) {
    return raw.slice(0, 160)
  }

  const slug = raw
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)

  return `imported.skill.${slug || hashImportedSkillString(raw)}`
}

const normalizeSkillFit = (value: unknown): SkillCatalogItem['fit'] => {
  if (value === 'high' || value === 'medium' || value === 'low') {
    return value
  }
  return 'medium'
}

const normalizeSkillTags = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return []
  }

  return [...new Set(value.map((item) => normalizeStoredString(item, 48)).filter(Boolean))].slice(0, 16)
}

const normalizeOptionalField = (value: unknown, maxLength = 1000): string | null => {
  const normalized = normalizeStoredString(value, maxLength)
  return normalized || null
}

const normalizeImportedSkillItem = (
  value: unknown,
  index: number,
  usedIds: Set<string>,
): SkillCatalogItem | null => {
  if (!value || typeof value !== 'object') {
    return null
  }

  const raw = value as Record<string, unknown>
  const name = normalizeStoredString(raw['name'], 120) || normalizeStoredString(raw['id'], 120) || `Skill ${index + 1}`
  const baseId = normalizeImportedSkillId(
    normalizeStoredString(raw['id'], 160) || name,
    `imported.skill.${index + 1}`,
  )
  let id = baseId
  let suffix = 2
  while (usedIds.has(id)) {
    id = `${baseId}-${suffix}`
    suffix += 1
  }
  usedIds.add(id)

  return {
    id,
    name,
    description: normalizeStoredString(raw['description'], 2000) || '未填写说明',
    category: normalizeStoredString(raw['category'], 80) || '通用',
    source: 'imported',
    status: 'built-in',
    fit: normalizeSkillFit(raw['fit']),
    installed: true,
    enabled_codex: true,
    executionReady: false,
    runtimeBinding: 'catalog_only',
    directory: normalizeOptionalField(raw['directory']),
    repo: normalizeOptionalField(raw['repo']),
    url: normalizeOptionalField(raw['url']),
    tags: normalizeSkillTags(raw['tags']),
  }
}

const normalizeImportedSkillItems = (items: unknown[]): SkillCatalogItem[] => {
  const usedIds = new Set<string>()
  return items
    .slice(0, MAX_IMPORTED_SKILLS)
    .map((item, index) => normalizeImportedSkillItem(item, index, usedIds))
    .filter((item): item is SkillCatalogItem => Boolean(item))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

const buildImportedSkillsSnapshot = (items: SkillCatalogItem[]): SkillCatalogSnapshot => {
  const categories = items.reduce<Record<string, number>>((acc, item) => {
    acc[item.category] = (acc[item.category] ?? 0) + 1
    return acc
  }, {})

  return {
    schemaVersion: 'yuizaki.skill-catalog.v1',
    items,
    summary: {
      total: items.length,
      built_in: items.filter((item) => item.status === 'built-in').length,
      ready: items.filter((item) => item.installed).length,
      execution_ready: items.filter((item) => item.executionReady === true).length,
      catalog_only: items.filter((item) => item.runtimeBinding === 'catalog_only').length,
      planned: items.filter((item) => item.status === 'planned').length,
      high_fit: items.filter((item) => item.fit === 'high').length,
      medium_fit: items.filter((item) => item.fit === 'medium').length,
      recommended: items.filter((item) => item.fit === 'high' || item.fit === 'medium').length,
      categories,
    },
  }
}

const readImportedSkillsSnapshot = (): SkillCatalogSnapshot => {
  const storePath = resolveImportedSkillsStorePath()
  if (!fs.existsSync(storePath)) {
    return buildImportedSkillsSnapshot([])
  }

  try {
    const payload = JSON.parse(fs.readFileSync(storePath, 'utf8')) as ImportedSkillStore | unknown[]
    const items = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as ImportedSkillStore).items)
        ? (payload as ImportedSkillStore).items ?? []
        : []
    return buildImportedSkillsSnapshot(normalizeImportedSkillItems(items))
  } catch {
    return buildImportedSkillsSnapshot([])
  }
}

const writeImportedSkillsSnapshot = (items: SkillCatalogItem[]): SkillCatalogSnapshot => {
  const snapshot = buildImportedSkillsSnapshot(normalizeImportedSkillItems(items))
  const storePath = resolveImportedSkillsStorePath()
  fs.mkdirSync(path.dirname(storePath), { recursive: true })
  const tempPath = `${storePath}.${process.pid}.${Date.now()}.tmp`
  try {
    fs.writeFileSync(tempPath, JSON.stringify({
      schemaVersion: 'yuizaki.skill-catalog.v1',
      savedAt: new Date().toISOString(),
      items: snapshot.items,
    }, null, 2), 'utf8')
    fs.renameSync(tempPath, storePath)
  } finally {
    if (fs.existsSync(tempPath)) {
      fs.rmSync(tempPath, { force: true })
    }
  }
  return snapshot
}

const deleteImportedSkills = (ids: unknown): SkillCatalogSnapshot & { ok: boolean; removed: number } => {
  const idSet = new Set(Array.isArray(ids) ? ids.map((id) => normalizeStoredString(id, 160)).filter(Boolean) : [])
  const currentItems = readImportedSkillsSnapshot().items
  const nextItems = currentItems.filter((item) => !idSet.has(item.id))
  const snapshot = writeImportedSkillsSnapshot(nextItems)
  return {
    ...snapshot,
    ok: true,
    removed: currentItems.length - nextItems.length,
  }
}

export const handleSystemImportedSkillsRoutes: HttpRouteHandler = async (_req, res, method, url) => {
  if (method === 'GET' && url.pathname === '/api/system/skills/imported') {
    sendJson(res, 200, readImportedSkillsSnapshot())
    return true
  }

  if (method === 'PUT' && url.pathname === '/api/system/skills/imported') {
    const body = await parseRequestBody<{ items?: unknown[] }>(_req)
    const items = Array.isArray(body.items) ? body.items : []
    sendJson(res, 200, writeImportedSkillsSnapshot(normalizeImportedSkillItems(items)))
    return true
  }

  if (method === 'DELETE' && url.pathname === '/api/system/skills/imported') {
    const body = await parseRequestBody<{ ids?: unknown[] }>(_req)
    sendJson(res, 200, deleteImportedSkills(body.ids))
    return true
  }

  return false
}
