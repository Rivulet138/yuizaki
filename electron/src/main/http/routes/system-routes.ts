import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import { getRuntimeExceptions } from '../../runtime-diagnostics'
import {
  cancelModelResources,
  getModelResourceStatus,
  getModelResourceProgress,
  importSoulxReferenceAudio,
  prepareEmbeddingModel,
  prepareGenieTts,
  prepareModelResources,
  prepareSherpaSenseVoice,
  prepareSherpaStreamingZipformer,
  prepareSoulxModels,
  removeModelResources,
} from '../../resource-manager'
import type { ManagedModelResourceId } from '../../../shared/resource-manager'
import type { HttpRouteHandler } from '../types'
import { SETTINGS_SECRET_MASK } from '../../provider-credential-store'
import { resolvePythonRuntime } from '../../python-runtime'
import { parseBackupSources, resolveConfiguredBackupSources, restoreSqliteDatabase, snapshotSqliteDatabase } from '../../backup-snapshot'
import { isPackagedRuntime, resolveRuntimeProjectRoot, resolveWritableRuntimePaths } from '../../runtime-paths'
import { parseRequestBody, sendJson } from '../utils'
import { resolvePythonApiOrigin } from '../python-origin'
import { resolvePythonProxyRequestTimeout } from '../python-proxy-timeout'
import type { SkillCatalogItem, SkillCatalogSnapshot } from '../../../shared/capability'

const PYTHON_PING_MAX_ATTEMPTS = 3

export const proxyPythonJsonRequest = async (
  target: string,
  init: RequestInit,
  pathname: string,
  timeoutMs: number = resolvePythonProxyRequestTimeout(pathname),
): Promise<{ ok: boolean; status: number; text: string }> => {
  const attempts = pathname === '/api/ping' ? PYTHON_PING_MAX_ATTEMPTS : 1
  const attemptTimeout = timeoutMs
  let lastError: unknown
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), attemptTimeout)
    try {
      const response = await fetch(target, { ...init, signal: controller.signal })
      return { ok: response.ok, status: response.status, text: await response.text() }
    } catch (error) {
      lastError = error
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 150))
    } finally {
      clearTimeout(timeout)
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

export const restoreVaultedLlmCredential = (
  body: unknown,
  credentials: Record<string, string>,
): unknown => {
  if (!isRecord(body) || !isRecord(body['llm'])) return body
  const llm = body['llm']
  const apiKey = llm['api_key']
  if (typeof apiKey !== 'string' || (apiKey.trim() && apiKey !== SETTINGS_SECRET_MASK)) return body
  const provider = typeof llm['provider'] === 'string' ? llm['provider'].trim().toLowerCase() : ''
  const baseUrl = typeof llm['base_url'] === 'string' ? llm['base_url'].trim() : ''
  if (provider === 'ollama' || provider === 'lmstudio') return body
  try {
    const endpoint = new URL(baseUrl)
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') return body
    if (['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) return body
  } catch {
    return body
  }
  const profileId = typeof llm['profile_id'] === 'string' ? llm['profile_id'] : ''
  const vaultedKey = profileId ? credentials[`llm.profiles.${profileId}.api_key`] : credentials['llm.api_key']
  if (!vaultedKey) return body
  return { ...body, llm: { ...llm, api_key: vaultedKey } }
}

const resolveProjectRoot = (): string => resolveRuntimeProjectRoot({
  projectRootOverride: process.env['YUIZAKI_PROJECT_ROOT'],
})

const resolveElectronRoot = (): string => {
  const explicitRoot = process.env['YUIZAKI_ELECTRON_ROOT']?.trim()
  if (explicitRoot) return path.resolve(explicitRoot)
  const cwd = process.cwd()
  if (fs.existsSync(path.join(cwd, 'package.json')) && fs.existsSync(path.join(cwd, 'src/main'))) return cwd
  if (fs.existsSync(path.join(cwd, 'electron', 'package.json'))) return path.join(cwd, 'electron')
  return path.resolve(__dirname, '../..')
}

const buildProxyHeaders = (ctx: Parameters<HttpRouteHandler>[4], bodyIncluded: boolean, traceId: string | null) => {
  const headers: { Connection: string; 'Content-Type'?: string; 'x-trace-id'?: string; 'x-yuizaki-backend-token'?: string } = {
    Connection: 'close',
  }
  if (ctx.backendApiToken) {
    headers['x-yuizaki-backend-token'] = ctx.backendApiToken
  }
  if (bodyIncluded) {
    headers['Content-Type'] = 'application/json'
  }
  if (traceId) {
    headers['x-trace-id'] = traceId
  }
  return headers
}

const proxyPythonJson = async (
  req: Parameters<HttpRouteHandler>[0],
  res: Parameters<HttpRouteHandler>[1],
  method: string,
  url: URL,
  ctx: Parameters<HttpRouteHandler>[4],
  bodyOverride?: unknown,
  onSuccess?: (body: unknown) => void | Promise<void>,
) => {
  let body = bodyOverride !== undefined
    ? bodyOverride
    : method === 'GET' || method === 'DELETE'
      ? undefined
      : await parseRequestBody<unknown>(req)
  if (method === 'PATCH' && url.pathname === '/api/settings/') {
    body = restoreVaultedLlmCredential(body, ctx.providerCredentialStore.getAll())
  }
  const init: RequestInit = {
    method,
    headers: buildProxyHeaders(ctx, body !== undefined, String(req.headers['x-trace-id'] || '').trim() || null),
  }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
  }
  let response: { ok: boolean; status: number; text: string }
  try {
    response = await proxyPythonJsonRequest(
      `${resolvePythonApiOrigin()}${url.pathname}${url.search}`,
      init,
      url.pathname,
      resolvePythonProxyRequestTimeout(url.pathname, body),
    )
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError'
    sendJson(res, aborted ? 504 : 502, {
      error: aborted ? 'Python backend request timed out' : 'Python backend request failed',
      path: url.pathname,
      detail: error instanceof Error ? error.message : String(error),
    })
    return
  }

  const text = response.text
  let payload: unknown = {}
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = { raw: text }
    }
  }
  if (response.ok) {
    try {
      await onSuccess?.(body)
      if (method === 'PATCH' && url.pathname === '/api/settings/' && body !== undefined) {
        const changed = await ctx.providerCredentialStore.captureSettingsPayload(body)
        if (changed) {
          ctx.updatePythonProviderEnvironment?.(ctx.providerCredentialStore.getPythonEnvironment())
        }
      } else if (method === 'POST' && url.pathname.startsWith('/api/settings/') && body !== undefined) {
        const fieldPath = decodeURIComponent(url.pathname.slice('/api/settings/'.length))
        const changed = await ctx.providerCredentialStore.captureSettingValue(fieldPath, body)
        if (changed) {
          ctx.updatePythonProviderEnvironment?.(ctx.providerCredentialStore.getPythonEnvironment())
        }
      } else if (method === 'DELETE' && url.pathname.startsWith('/api/settings/')) {
        const fieldPath = decodeURIComponent(url.pathname.slice('/api/settings/'.length))
        const changed = await ctx.providerCredentialStore.delete(fieldPath)
        if (changed) {
          ctx.updatePythonProviderEnvironment?.(ctx.providerCredentialStore.getPythonEnvironment())
        }
      }
    } catch {
      sendJson(res, 500, { error: 'Credential persistence failed after backend accepted the request' })
      return
    }
  }
  sendJson(res, response.status, payload)
}

const sendProxyBlob = async (
  req: Parameters<HttpRouteHandler>[0],
  res: Parameters<HttpRouteHandler>[1],
  method: string,
  url: URL,
  ctx: Parameters<HttpRouteHandler>[4],
) => {
  const body = method === 'GET' || method === 'DELETE' ? undefined : await parseRequestBody<unknown>(req)
  const abortController = new AbortController()
  const timeout = setTimeout(() => abortController.abort(), resolvePythonProxyRequestTimeout(url.pathname, body))
  const init: RequestInit = {
    method,
    headers: buildProxyHeaders(ctx, body !== undefined, String(req.headers['x-trace-id'] || '').trim() || null),
    signal: abortController.signal,
  }
  if (body !== undefined) {
    init.body = JSON.stringify(body)
  }

  let response: Response
  try {
    response = await fetch(`${resolvePythonApiOrigin()}${url.pathname}${url.search}`, init)
  } catch (error) {
    const aborted = abortController.signal.aborted
    sendJson(res, aborted ? 504 : 502, {
      error: aborted ? 'Python backend request timed out' : 'Python backend request failed',
      path: url.pathname,
      detail: error instanceof Error ? error.message : String(error),
    })
    return
  } finally {
    clearTimeout(timeout)
  }

  const allowHeaders = res.getHeader('Access-Control-Allow-Headers')
  const allowMethods = res.getHeader('Access-Control-Allow-Methods')
  const allowOrigin = res.getHeader('Access-Control-Allow-Origin')
  const vary = res.getHeader('Vary')
  const contentType = response.headers.get('Content-Type') || 'application/octet-stream'
  const contentDisposition = response.headers.get('Content-Disposition')
  const cacheControl = response.headers.get('Cache-Control')
  const headers: Record<string, string> = {
    ...(allowHeaders ? { 'Access-Control-Allow-Headers': String(allowHeaders) } : {}),
    ...(allowMethods ? { 'Access-Control-Allow-Methods': String(allowMethods) } : {}),
    ...(allowOrigin ? { 'Access-Control-Allow-Origin': String(allowOrigin) } : {}),
    ...(vary ? { Vary: String(vary) } : {}),
    'Content-Type': contentType,
    ...(contentDisposition ? { 'Content-Disposition': contentDisposition } : {}),
    ...(cacheControl ? { 'Cache-Control': cacheControl } : {}),
  }
  res.writeHead(response.status, headers)
  res.end(Buffer.from(await response.arrayBuffer()))
}

const readLogTail = (logPath: string, maxChars = 8000): string | null => {
  if (!fs.existsSync(logPath)) {
    return null
  }

  const stats = fs.statSync(logPath)
  const bytesToRead = Math.min(stats.size, maxChars)
  const buffer = Buffer.alloc(bytesToRead)
  const file = fs.openSync(logPath, 'r')
  try {
    fs.readSync(file, buffer, 0, bytesToRead, stats.size - bytesToRead)
  } finally {
    fs.closeSync(file)
  }

  const content = buffer.toString('utf8')
  return content.length > maxChars ? content.slice(-maxChars) : content
}

const resolveFirstExistingPath = (...candidatePaths: string[]): string | null => {
  for (const candidatePath of candidatePaths) {
    if (fs.existsSync(candidatePath)) {
      return candidatePath
    }
  }
  return null
}

const isPathInside = (baseDir: string, targetPath: string): boolean => {
  const relative = path.relative(path.resolve(baseDir), path.resolve(targetPath))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

type BackupTargetSnapshot = {
  path: string
  exists: boolean
  type?: 'file' | 'directory' | 'other'
  backupPath?: string
  skippedReason?: string
  snapshotMethod?: 'sqlite_online_backup'
}

type BackupManifest = {
  createdAt?: string
  targets?: BackupTargetSnapshot[]
}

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

const collectBackupTargets = async (ctx: Parameters<HttpRouteHandler>[4]) => {
  const projectRoot = resolveProjectRoot()
  const pythonDir = path.join(projectRoot, 'python')
  let sources
  try {
    const response = await proxyPythonJsonRequest(
      `${resolvePythonApiOrigin()}/api/system/storage/backup-sources`,
      { headers: buildProxyHeaders(ctx, false, null) },
      '/api/system/storage/backup-sources', 2500,
    )
    if (!response.ok && response.status !== 404) throw new Error(`backup_sources_unavailable:${response.status}`)
    if (response.ok) sources = parseBackupSources(JSON.parse(response.text))
  } catch (error) {
    // A reachable backend error must not silently select a different database.
    if (error instanceof Error && (error.message.startsWith('backup_sources_') || error.message.startsWith('invalid_') || error instanceof SyntaxError)) throw error
  }
  if (!sources) {
    const writable = isPackagedRuntime(projectRoot) ? resolveWritableRuntimePaths(app.getPath('userData')) : null
    sources = await resolveConfiguredBackupSources(pythonDir, writable ? {
      YUIZAKI_DATA_DIR: writable.dataDir,
      YUIZAKI_SETTINGS_PATH: writable.settingsPath,
      AUDIO_CACHE_DIR: writable.audioCacheDir,
    } : undefined)
  }
  return {
    sources,
    targets: [sources.database, sources.memory, sources.settings,
      path.join(sources.data_dir, 'governance_alert_state.json'), sources.audio_cache,
      path.join(app.getPath('userData'), 'pet-state.json'), path.join(resolveElectronRoot(), 'plugins')],
  }
}

const comparablePath = (targetPath: string): string => {
  const resolved = path.resolve(targetPath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

const validateRestoreDestination = (targetPath: string): string | null => {
  const resolvedTarget = path.resolve(targetPath)
  if (fs.existsSync(resolvedTarget) && fs.lstatSync(resolvedTarget).isSymbolicLink()) {
    return 'backup restore target must not be a symbolic link'
  }

  const parentDir = path.dirname(resolvedTarget)
  const parsed = path.parse(parentDir)
  let currentPath = parsed.root
  const relativeParts = path.relative(parsed.root, parentDir).split(path.sep).filter(Boolean)
  for (const part of relativeParts) {
    currentPath = path.join(currentPath, part)
    try {
      const parentStats = fs.lstatSync(currentPath)
      const resolvedParent = fs.realpathSync.native(currentPath)
      // Windows junctions are not reported as symbolic links by lstat. Comparing
      // the canonical path with the lexical absolute path catches junctions and
      // links at every ancestor without resolving the same link on both sides.
      if (parentStats.isSymbolicLink() || comparablePath(resolvedParent) !== comparablePath(path.resolve(currentPath))) {
        return 'backup restore target parent must not be a symbolic link'
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
  }

  return null
}

const copyBackupEntry = (sourcePath: string, destinationPath: string): { copied: boolean; type: 'file' | 'directory' | 'other'; skippedReason?: string } => {
  const stats = fs.lstatSync(sourcePath)
  if (stats.isSymbolicLink()) {
    return { copied: false, type: 'other', skippedReason: 'symbolic_link' }
  }

  if (stats.isDirectory()) {
    const realSource = fs.realpathSync.native(sourcePath)
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true })
    const realParent = fs.realpathSync.native(path.dirname(destinationPath))
    if (isPathInside(realSource, path.join(realParent, path.basename(destinationPath)))) throw new Error('backup_directory_overlaps_source')
    fs.mkdirSync(destinationPath, { recursive: true })
    for (const item of fs.readdirSync(sourcePath)) {
      const childSource = path.join(sourcePath, item)
      const childDestination = path.join(destinationPath, item)
      copyBackupEntry(childSource, childDestination)
    }
    return { copied: true, type: 'directory' }
  }

  if (stats.isFile()) {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true })
    fs.copyFileSync(sourcePath, destinationPath)
    return { copied: true, type: 'file' }
  }

  return { copied: false, type: 'other', skippedReason: 'unsupported_file_type' }
}

const createBackupManifest = async (backupDir: string, selection: Awaited<ReturnType<typeof collectBackupTargets>>): Promise<BackupManifest> => {
  const targets: BackupTargetSnapshot[] = []
  for (const [index, target] of selection.targets.entries()) {
    if (index === 1 && selection.sources.memory_persistence === 'memory_only') {
      targets.push({ path: target, exists: false, skippedReason: 'memory_only' })
      continue
    }
    if (!fs.existsSync(target)) {
      targets.push({ path: target, exists: false })
      continue
    }
    const backupPath = path.join('targets', `${index}-${path.basename(target) || 'target'}`)
    const destination = path.join(backupDir, backupPath)
    if (index < 2 && fs.lstatSync(target).isFile() && !fs.lstatSync(target).isSymbolicLink()) {
      await snapshotSqliteDatabase(path.join(resolveProjectRoot(), 'python'), target, destination)
      targets.push({ path: target, exists: true, type: 'file', backupPath, snapshotMethod: 'sqlite_online_backup' })
      continue
    }
    const result = copyBackupEntry(target, destination)
    targets.push({ path: target, exists: true, type: result.type,
      ...(result.copied ? { backupPath } : {}), ...(result.skippedReason ? { skippedReason: result.skippedReason } : {}) })
  }
  return { createdAt: new Date().toISOString(), targets }
}

const restoreBackupEntry = (sourcePath: string, destinationPath: string, type: BackupTargetSnapshot['type']): void => {
  if (type === 'directory') {
    fs.rmSync(destinationPath, { recursive: true, force: true })
    copyBackupEntry(sourcePath, destinationPath)
    return
  }

  if (type === 'file') {
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true })
    fs.copyFileSync(sourcePath, destinationPath)
  }
}

type RestorePlanItem = {
  path: string
  currentlyExists: boolean
  backedUpAtSnapshot: boolean
  restored: boolean
  skippedReason?: string
}

type RestoreEffectStatus = 'will_restore' | 'restored' | 'rebuild_required' | 'unchanged' | 'skipped'

type RestoreEffectSummary = {
  database: RestoreEffectStatus
  memoryIndex: RestoreEffectStatus
  settings: RestoreEffectStatus
  governance: RestoreEffectStatus
  audioCache: RestoreEffectStatus
  petState: RestoreEffectStatus
  plugins: RestoreEffectStatus
}

type RestoreSummary = {
  totalTargets: number
  restoreCount: number
  skippedCount: number
  overwriteCount: number
  missingCurrentCount: number
}

const buildRestoreImpact = (restorePlan: RestorePlanItem[], dryRun: boolean, backupTargets: string[]): { summary: RestoreSummary; effects: RestoreEffectSummary } => {
  const restorable = restorePlan.filter((item) => item.backedUpAtSnapshot && !item.skippedReason)
  const summary: RestoreSummary = {
    totalTargets: restorePlan.length,
    restoreCount: restorable.length,
    skippedCount: restorePlan.length - restorable.length,
    overwriteCount: restorable.filter((item) => item.currentlyExists).length,
    missingCurrentCount: restorable.filter((item) => !item.currentlyExists).length,
  }

  const statusForTarget = (targetPath: string): RestoreEffectStatus => {
    const item = restorePlan.find((candidate) => comparablePath(candidate.path) === comparablePath(targetPath))
    if (!item || !item.backedUpAtSnapshot || item.skippedReason) return item ? 'skipped' : 'unchanged'
    return dryRun ? 'will_restore' : item.restored ? 'restored' : 'skipped'
  }
  const memoryStatus = statusForTarget(backupTargets[1]!)
  const effects: RestoreEffectSummary = {
    database: statusForTarget(backupTargets[0]!),
    memoryIndex: memoryStatus === 'unchanged' ? 'unchanged' : memoryStatus === 'skipped' ? 'skipped' : 'rebuild_required',
    settings: statusForTarget(backupTargets[2]!),
    governance: statusForTarget(backupTargets[3]!),
    audioCache: statusForTarget(backupTargets[4]!),
    petState: statusForTarget(backupTargets[5]!),
    plugins: statusForTarget(backupTargets[6]!),
  }

  return { summary, effects }
}

const resolveBackupRoot = (): string => {
  const projectRoot = resolveProjectRoot()
  return isPackagedRuntime(projectRoot)
    ? path.join(app.getPath('userData'), 'backups')
    : path.join(projectRoot, 'backups')
}

const buildRestorePlan = async (manifest: BackupManifest, realBackupDir: string, dryRun: boolean, backupTargets: string[], sourcesUnchanged?: () => boolean) => {
  const allowedTargets = new Set(backupTargets.map((target) => comparablePath(target)))
  const restorePlan: RestorePlanItem[] = []

  for (const target of manifest.targets ?? []) {
    if (!dryRun && sourcesUnchanged && !sourcesUnchanged()) return { error: 'restore_plan_changed', partial: restorePlan.some(item => item.restored), restorePlan }
    if (!allowedTargets.has(comparablePath(target.path))) {
      return {
        error: 'backup manifest contains unmanaged target',
        target: target.path,
        restorePlan,
      }
    }

    const plan: RestorePlanItem = {
      path: target.path,
      currentlyExists: fs.existsSync(target.path),
      backedUpAtSnapshot: target.exists,
      restored: false,
    }

    if (!target.exists) {
      plan.skippedReason = 'not_present_at_snapshot'
    } else if (!target.backupPath || !target.type || target.skippedReason) {
      plan.skippedReason = target.skippedReason ?? 'snapshot_missing'
    } else {
      const backupSource = path.resolve(realBackupDir, target.backupPath)
      if (!isPathInside(realBackupDir, backupSource)) {
        return {
          error: 'backup manifest contains invalid snapshot path',
          target: target.path,
          restorePlan,
        }
      }

      if (!fs.existsSync(backupSource)) {
        plan.skippedReason = 'snapshot_missing'
      } else {
        const realBackupSource = fs.realpathSync.native(backupSource)
        if (!isPathInside(realBackupDir, realBackupSource)) {
          return {
            error: 'backup manifest contains invalid snapshot path',
            target: target.path,
            restorePlan,
          }
        }
        if (target.type === 'directory' && isPathInside(target.path, realBackupDir)) return { error: 'restore target contains backup directory', target: target.path, restorePlan }
        // Validate every destination during the pure preview too, so a later
        // invalid target cannot be discovered only after earlier files changed.
        const destinationError = validateRestoreDestination(target.path)
        if (destinationError) {
          return { error: destinationError, target: target.path, restorePlan }
        }
        if (!dryRun) {
          if (target.type === 'file' && backupTargets.slice(0, 2).some(database => comparablePath(database) === comparablePath(target.path))) {
            await restoreSqliteDatabase(path.join(resolveProjectRoot(), 'python'), realBackupSource, target.path)
          } else {
            restoreBackupEntry(realBackupSource, target.path, target.type)
          }
          plan.restored = true
          plan.currentlyExists = fs.existsSync(target.path)
          if (sourcesUnchanged && !sourcesUnchanged()) return { error: 'restore_plan_changed', partial: true, restorePlan: [...restorePlan, plan] }
        }
      }
    }

    restorePlan.push(plan)
  }

  return { restorePlan, impact: buildRestoreImpact(restorePlan, dryRun, backupTargets) }
}

const restoreSourceFingerprint = (sourcePath: string): unknown => {
  if (!fs.existsSync(sourcePath)) return { path: sourcePath, missing: true }
  const stat = fs.lstatSync(sourcePath)
  const fingerprint = {
    path: comparablePath(sourcePath), size: stat.size, mtimeMs: stat.mtimeMs,
    ctimeMs: stat.ctimeMs, ino: stat.ino, dev: stat.dev, mode: stat.mode,
  }
  // Copying skips nested symlinks; record the link itself without following it.
  return stat.isDirectory() && !stat.isSymbolicLink()
    ? { ...fingerprint, children: fs.readdirSync(sourcePath).sort().map(name => restoreSourceFingerprint(path.join(sourcePath, name))) }
    : fingerprint
}

const restoreSourcesSignature = (realBackupDir: string, manifest: BackupManifest): string =>
  JSON.stringify((manifest.targets ?? []).map(target => {
    if (!target.exists || !target.backupPath || !target.type || target.skippedReason) return null
    const source = path.resolve(realBackupDir, target.backupPath)
    // Missing inputs are part of the frozen plan too: a late file must not turn
    // a skipped target into an unconfirmed write after a SQLite await.
    return restoreSourceFingerprint(fs.existsSync(source) ? fs.realpathSync.native(source) : source)
  }))

const restorePlanId = (
  realBackupDir: string,
  manifestContent: string,
  manifest: BackupManifest,
  preview: { restorePlan: RestorePlanItem[]; impact: { summary: RestoreSummary; effects: RestoreEffectSummary } },
): string => createHash('sha256').update(JSON.stringify({
  version: 1,
  backupDir: comparablePath(realBackupDir),
  manifestContent,
  sources: (manifest.targets ?? []).map((target, index) => target.exists && target.backupPath && !preview.restorePlan[index]?.skippedReason
    ? { path: comparablePath(path.resolve(realBackupDir, target.backupPath)), snapshot: restoreSourceFingerprint(fs.realpathSync.native(path.resolve(realBackupDir, target.backupPath))) }
    : null),
  restorePlan: preview.restorePlan.map(item => ({ ...item, path: comparablePath(item.path) })),
  impact: preview.impact,
})).digest('hex')

const collectEnvironmentChecks = () => {
  const electronRoot = resolveElectronRoot()
  const projectRoot = resolveProjectRoot()
  const pythonRuntime = resolvePythonRuntime(path.join(projectRoot, 'python'))
  return {
    electronRoot,
    projectRoot,
    pythonAppExists: fs.existsSync(path.join(projectRoot, 'python/app.py')),
    pythonVenvExists: pythonRuntime.venvExists,
    pythonVenvPath: path.relative(projectRoot, pythonRuntime.venvPath).split(path.sep).join('/'),
    rendererDistExists: fs.existsSync(path.join(electronRoot, 'dist/renderer/index.html')),
    pluginDirExists: fs.existsSync(path.join(electronRoot, 'plugins')),
    backupDirExists: fs.existsSync(resolveBackupRoot()),
  }
}

const resolveControlPanelUrl = (): string => {
  const rawPort = Number.parseInt(String(process.env['CONTROL_SERVER_PORT'] || '').trim(), 10)
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 38945
  return `http://localhost:${port}/`
}

const scanPetOverlayVisibility = async (ctx: Parameters<HttpRouteHandler>[4]): Promise<boolean | null> => {
  try {
    return await ctx.live2dWindow.hasVisiblePixels()
  } catch {
    return null
  }
}

const PYTHON_JSON_PROXY_PATHS = new Set([
  '/api/ping',
  '/api/system/ui-capabilities',
  '/api/system/route-manifest',
  '/api/perception/active-application',
  '/api/readiness',
  '/health',
  '/memory/docs',
  '/memory/overview',
  '/memory/query',
  '/memory/candidates',
  '/memory/index/status',
  '/memory/index/rebuild',
  '/memory/operations',
  '/memory/export',
  '/memory/import',
  '/memory/memory/add',
  '/memory/rag/query',
  '/memory/maintenance/preview',
  '/memory/maintenance/apply',
  '/api/memory/pipeline/query',
  '/api/agent/recovery/resume',
  '/api/companions',
  '/api/chat/translate',
  '/api/i18n/locales',
  '/api/i18n/messages',
  '/api/summary',
  '/api/summary/audit',
  '/api/summary/report/json',
  '/system/status',
  '/api/database/stats',
  '/api/statistics',
  '/api/statistics/update',
  '/v1/models',
  '/api/settings',
  '/api/settings/',
  '/api/summary/alerts/ack',
  '/api/summary/alerts/snooze',
  '/api/summary/alerts/clear',
  '/api/system/permissions',
  '/api/system/capabilities',
  '/api/system/providers',
  '/api/system/voice-diagnostics',
  '/api/system/voice-diagnostics/run',
  '/api/system/voice-diagnostics/comfort',
  '/api/system/voice-diagnostics/comfort-signal',
  '/api/system/voice-diagnostics/sample',
  '/api/system/connectors',
  '/api/system/stream',
  '/api/system/platforms',
  '/api/system/orchestration',
  '/api/system/schedules',
  '/api/system/mcp',
  '/api/system/agent-trace',
  '/api/system/experience-metrics',
  '/api/system/product-metrics/consent',
  '/api/system/agent-plugins',
  '/api/system/heartbeat',
  '/api/system/companion-runtime',
  '/api/system/storage',
  '/api/system/storage/cleanup',
  '/api/system/active-workspace',
  '/api/workspaces',
  '/api/sessions',
  '/api/session-branches',
])

/** Validate the backend route contract without widening the control-server proxy surface. */
export const validatePythonRouteManifest = (payload: unknown): { ok: boolean; missing: string[] } => {
  if (!isRecord(payload) || payload['schema_version'] !== 1 || !Array.isArray(payload['routes'])) {
    return { ok: false, missing: ['<invalid-manifest>'] }
  }
  const advertised = new Set<string>()
  for (const route of payload['routes']) {
    if (!isRecord(route) || typeof route['path'] !== 'string' || !Array.isArray(route['methods'])) continue
    for (const method of route['methods']) {
      if (typeof method === 'string') advertised.add(`${method.toUpperCase()} ${route['path']}`)
    }
  }
  const required = [
    'GET /api/ping',
    'GET /api/system/route-manifest',
    'GET /memory/candidates',
  ]
  return { ok: required.every((entry) => advertised.has(entry)), missing: required.filter((entry) => !advertised.has(entry)) }
}

/**
 * Keep this allowlist aligned with python/route_manifest.py. Dynamic routes
 * are deliberately narrow so a malformed path cannot widen the proxy.
 */
export const isPythonJsonProxyPath = (pathname: string): boolean =>
  PYTHON_JSON_PROXY_PATHS.has(pathname) ||
  pathname.startsWith('/memory/docs/') ||
  pathname.startsWith('/api/companions/') ||
  pathname.startsWith('/api/history/') ||
  pathname.startsWith('/api/i18n/') ||
  pathname.startsWith('/api/summary/') ||
  pathname.startsWith('/api/settings/') ||
  pathname.startsWith('/api/memory/') ||
  pathname.startsWith('/api/system/permissions/') ||
  pathname.startsWith('/api/system/schedules/') ||
  pathname.startsWith('/api/system/mcp/') ||
  pathname.startsWith('/api/system/agent-plugins/') ||
  pathname.startsWith('/api/system/connectors/') ||
  pathname.startsWith('/api/system/stream/') ||
  /^\/memory\/index\/rebuild\/[^/]+$/.test(pathname) ||
  /^\/memory\/index\/rebuild\/[^/]+\/(cancel|retry)$/.test(pathname) ||
  /^\/api\/messages\/[^/]+$/.test(pathname) ||
  /^\/api\/sessions\/[^/]+$/.test(pathname) ||
  /^\/api\/sessions\/[^/]+\/messages$/.test(pathname) ||
  /^\/api\/workspaces\/[^/]+$/.test(pathname) ||
  /^\/api\/workspaces\/[^/]+\/sessions$/.test(pathname) ||
  /^\/api\/workspaces\/[^/]+\/effective-preset$/.test(pathname)

export const isPythonBlobProxyPath = (pathname: string): boolean =>
  pathname === '/api/summary/report/csv' ||
  pathname === '/api/export/json' ||
  pathname === '/api/export/csv'

export const isProactivePythonProxyRoute = (method: string, pathname: string): boolean =>
  (method === 'GET' && pathname === '/api/system/proactive/settings')
  || (method === 'PATCH' && pathname === '/api/system/proactive/settings')
  || (method === 'POST' && pathname === '/api/system/proactive/feedback')
  || (method === 'GET' && pathname === '/api/system/proactive/feedback-summary')
  || (method === 'POST' && /^\/api\/system\/companion-runtime\/opportunities\/outcome\/[^/]+$/.test(pathname))
  || (method === 'POST' && /^\/api\/system\/heartbeat\/goals\/[^/]+\/cancel$/.test(pathname))
  || (method === 'GET' && pathname === '/api/system/activity-frames')
  || (method === 'POST' && pathname === '/api/system/activity-frames/rebuild')
  || (method === 'DELETE' && /^\/api\/system\/activity-frames\/(?!rebuild$)[^/]+$/.test(pathname))

let backupRestoreInProgress = false

export const handleSystemRoutes: HttpRouteHandler = async (_req, res, method, url, ctx) => {
  if (method === 'GET' && url.pathname === '/api/health') {
    sendJson(res, 200, { status: 'ok', service: 'yuizaki-control', signal: 'liveness', checkedAt: new Date().toISOString() })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/diagnostics') {
    const snapshot = ctx.pluginRegistry.snapshot()
    const petOverlayHasVisiblePixels = await scanPetOverlayVisibility(ctx)
    sendJson(res, 200, {
      status: 'ok',
      panelUrl: resolveControlPanelUrl(),
      petWindowVisible: Boolean(ctx.petWindow.window?.isVisible()),
      petOverlayVisible: Boolean(ctx.live2dWindow.window?.isVisible()),
      petOverlayHasVisiblePixels,
      petBounds: ctx.live2dWindow.getBounds(),
      petState: ctx.petStateStore.getState(),
      pluginCount: snapshot.plugins.length,
      pluginErrorCount: snapshot.loadFailures.length,
      activePluginExecutions: snapshot.pluginStates.reduce((sum, item) => sum + item.activeExecutions.length, 0),
      runtimeExceptions: getRuntimeExceptions(),
      envCheck: collectEnvironmentChecks(),
    })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/logs') {
    const electronRoot = resolveElectronRoot()
    const projectRoot = resolveProjectRoot()
    const rendererPath = resolveFirstExistingPath(
      path.join(electronRoot, 'live2d-renderer.log'),
      path.join(projectRoot, 'logs/dev/live2d-renderer.log'),
      path.join(projectRoot, 'logs/prod/live2d-renderer.log'),
    )
    const pythonPath = resolveFirstExistingPath(
      path.join(projectRoot, 'logs/dev/python.log'),
      path.join(projectRoot, 'logs/prod/python.log'),
      path.join(projectRoot, 'logs/python.log'),
    )
    const electronPath = resolveFirstExistingPath(
      path.join(projectRoot, 'logs/dev/electron.log'),
      path.join(projectRoot, 'logs/prod/electron.log'),
      path.join(projectRoot, 'logs/electron.log'),
    )

    sendJson(res, 200, {
      logs: {
        renderer: rendererPath ? readLogTail(rendererPath) : null,
        python: pythonPath ? readLogTail(pythonPath) : null,
        electron: electronPath ? readLogTail(electronPath) : null,
      },
      metadata: {
        rendererExists: Boolean(rendererPath),
        pythonExists: Boolean(pythonPath),
        electronExists: Boolean(electronPath),
      },
      pluginAudit: ctx.pluginRegistry.getAuditLog().slice(0, 20),
      runtimeExceptions: getRuntimeExceptions(),
    })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/backup/targets') {
    const selection = await collectBackupTargets(ctx)
    const targets = selection.targets.map((target, index) => ({
      path: target,
      exists: !(index === 1 && selection.sources.memory_persistence === 'memory_only') && fs.existsSync(target),
      type: fs.existsSync(target) && fs.statSync(target).isDirectory() ? 'directory' : 'file',
    }))

    sendJson(res, 200, { targets, source: selection.sources.source })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/backup/create') {
    const selection = await collectBackupTargets(ctx)
    const backupRoot = resolveBackupRoot()
    fs.mkdirSync(backupRoot, { recursive: true })
    const backupDir = fs.mkdtempSync(path.join(backupRoot, 'backup-'))

    const manifest = await createBackupManifest(backupDir, selection)

    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    sendJson(res, 200, { ok: true, backupDir, manifest })
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/backup/restore') {
    const body = await parseRequestBody<{ backupDir?: string; dryRun?: boolean; planId?: string }>(_req)
    if (!body || typeof body.backupDir !== 'string' || !body.backupDir.trim()) {
      sendJson(res, 400, { error: 'backupDir is required' })
      return true
    }

    const backupRoot = path.resolve(resolveBackupRoot())
    const backupDir = path.resolve(body.backupDir)
    if (!isPathInside(backupRoot, backupDir)) {
      sendJson(res, 403, { error: 'backupDir must stay within the managed backups directory' })
      return true
    }

    let realBackupRoot: string
    let realBackupDir: string
    try {
      realBackupRoot = fs.realpathSync.native(backupRoot)
      realBackupDir = fs.realpathSync.native(backupDir)
    } catch {
      sendJson(res, 404, { error: 'backup manifest not found' })
      return true
    }

    if (!isPathInside(realBackupRoot, realBackupDir)) {
      sendJson(res, 403, { error: 'backupDir must stay within the managed backups directory' })
      return true
    }

    const manifestPath = path.join(realBackupDir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) {
      sendJson(res, 404, { error: 'backup manifest not found' })
      return true
    }

    const manifestContent = fs.readFileSync(manifestPath, 'utf8')
    const manifest = JSON.parse(manifestContent) as BackupManifest
    const dryRun = body.dryRun !== false
    const selection = await collectBackupTargets(ctx)
    const preview = await buildRestorePlan(manifest, realBackupDir, true, selection.targets)
    if ('error' in preview) {
      sendJson(res, 403, preview)
      return true
    }
    const planId = restorePlanId(realBackupDir, manifestContent, manifest, preview)
    const frozenSources = restoreSourcesSignature(realBackupDir, manifest)
    const sourcesUnchanged = () => {
      try {
        return fs.readFileSync(manifestPath, 'utf8') === manifestContent && restoreSourcesSignature(realBackupDir, manifest) === frozenSources
      } catch { return false }
    }
    if (!dryRun && (typeof body.planId !== 'string' || body.planId !== planId)) {
      sendJson(res, 409, { ok: false, error: 'restore_plan_changed', message: 'Backup restore plan changed or is missing. Preview again before applying.', planId })
      return true
    }
    if (!dryRun && backupRestoreInProgress) {
      sendJson(res, 409, { error: 'restore_in_progress', message: 'Another backup restore is in progress. Wait for its result before previewing again.' })
      return true
    }
    if (!dryRun) backupRestoreInProgress = true
    try {
      // No write occurs before the plan comparison. Retain destination and
      // realpath checks during apply; SQLite restores use its transaction protocol.
      const restoreResult = dryRun ? preview : await buildRestorePlan(manifest, realBackupDir, false, selection.targets, sourcesUnchanged)
      if ('error' in restoreResult) {
        const restoredPaths = restoreResult.restorePlan.filter(item => item.restored).map(item => item.path)
        sendJson(res, restoreResult.error === 'restore_plan_changed' ? 409 : 403, {
          ...restoreResult,
          ...(restoredPaths.length ? { message: `Restore stopped after ${restoredPaths.length} target(s) were restored. Remaining targets were not restored. Preview again. Restored: ${restoredPaths.join(', ')}` } : {}),
        })
        return true
      }

      sendJson(res, 200, {
        ok: true,
        dryRun,
        planId,
        backupDir: realBackupDir,
        manifest,
        restorePlan: restoreResult.restorePlan,
        summary: restoreResult.impact.summary,
        effects: restoreResult.impact.effects,
      })
    } finally {
      if (!dryRun) backupRestoreInProgress = false
    }

    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/env-check') {
    sendJson(res, 200, {
      status: 'ok',
      pythonApiOrigin: resolvePythonApiOrigin(),
      checks: collectEnvironmentChecks(),
    })
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/stream/twitch/config') {
    sendJson(res, 200, {
      ok: true,
      schemaVersion: 'yuizaki.twitch-credentials.v1',
      ...await ctx.providerCredentialStore.getTwitchCredentialStatus(),
    })
    return true
  }

  if (method === 'PUT' && url.pathname === '/api/system/stream/twitch/config') {
    const body = await parseRequestBody<Record<string, unknown>>(_req)
    if (!isRecord(body)) {
      sendJson(res, 400, { ok: false, error: 'payload_must_be_object' })
      return true
    }
    const credentialFields = [
      'clientId', 'eventsubSecret', 'eventsubToken', 'chatToken',
      'broadcasterId', 'senderId', 'moderatorId', 'channel', 'username',
      'eventsubCallbackUrl', 'subscriptionProvider',
    ]
    const touchesCredential = credentialFields.some((field) =>
      typeof body[field] === 'string'
      || body[`clear${field.charAt(0).toUpperCase()}${field.slice(1)}`] === true,
    )
    if (touchesCredential && !(await ctx.providerCredentialStore.isSecureStorageAvailable())) {
      sendJson(res, 503, { ok: false, error: 'secure_credential_storage_unavailable' })
      return true
    }
    await proxyPythonJson(
      _req,
      res,
      method,
      url,
      ctx,
      body,
      async () => {
        const changed = await ctx.providerCredentialStore.captureTwitchCredentials(body)
        if (changed) {
          ctx.updatePythonProviderEnvironment?.(ctx.providerCredentialStore.getPythonEnvironment())
        }
      },
    )
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/backend-token') {
    sendJson(res, 200, ctx.backendApiTokenStore.getBackendApiTokenStatus())
    return true
  }

  const connectorConfigMatch = /^\/api\/system\/connectors\/(telegram|discord|qq|wechat)\/config$/.exec(url.pathname)
  if (method === 'PUT' && connectorConfigMatch) {
    const connectorId = connectorConfigMatch[1] ?? ''
    const body = await parseRequestBody<Record<string, unknown>>(_req)
    if (!isRecord(body)) {
      sendJson(res, 400, { ok: false, error: 'payload_must_be_object' })
      return true
    }
    const secretFields = ['botToken', 'webhookSecret', 'publicKey', 'bridgeToken']
    const touchesSecret = secretFields.some((field) =>
      typeof body[field] === 'string'
      || body[`clear${field.charAt(0).toUpperCase()}${field.slice(1)}`] === true,
    )
    if (touchesSecret && !(await ctx.providerCredentialStore.isSecureStorageAvailable())) {
      sendJson(res, 503, { ok: false, error: 'secure_credential_storage_unavailable' })
      return true
    }
    await proxyPythonJson(
      _req,
      res,
      method,
      url,
      ctx,
      body,
      async (payload) => {
        const changed = await ctx.providerCredentialStore.captureConnectorCredentials(connectorId, payload)
        if (changed) {
          ctx.updatePythonProviderEnvironment?.(ctx.providerCredentialStore.getPythonEnvironment())
        }
      },
    )
    return true
  }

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

  if (method === 'GET' && url.pathname === '/api/system/resources') {
    sendJson(res, 200, getModelResourceStatus(ctx.petModelCatalog))
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/resources/progress') {
    sendJson(res, 200, getModelResourceProgress())
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/prepare') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[] }>(_req)
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, await prepareModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/cancel') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[] }>(_req)
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, cancelModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/remove') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[]; confirmation?: string }>(_req)
    if (body.confirmation !== 'PERMANENT_REMOVE') {
      sendJson(res, 400, { error: 'PERMANENT_REMOVE confirmation is required' })
      return true
    }
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, removeModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/soulx/download') {
    sendJson(res, 200, await prepareSoulxModels(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/soulx/reference') {
    sendJson(res, 200, await importSoulxReferenceAudio(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/sherpa/download') {
    sendJson(res, 200, await prepareSherpaSenseVoice(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/sherpa-online/download') {
    sendJson(res, 200, await prepareSherpaStreamingZipformer(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/embedding/prefetch') {
    sendJson(res, 200, await prepareEmbeddingModel(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/tts/prefetch') {
    sendJson(res, 200, await prepareGenieTts(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/backend-token') {
    const body = await parseRequestBody<{ token?: string }>(_req)
    try {
      sendJson(res, 200, ctx.backendApiTokenStore.setBackendApiToken(String(body.token || '')))
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : 'Invalid backend API token' })
    }
    return true
  }

  if (method === 'DELETE' && url.pathname === '/api/system/backend-token') {
    sendJson(res, 200, ctx.backendApiTokenStore.resetBackendApiToken())
    return true
  }

  if (method === 'DELETE' && url.pathname === '/api/system/skills/imported') {
    const body = await parseRequestBody<{ ids?: unknown[] }>(_req)
    sendJson(res, 200, deleteImportedSkills(body.ids))
    return true
  }

  if (method === 'POST' && /^\/api\/summary\/[^/]+\/rewrite$/.test(url.pathname)) {
    await proxyPythonJson(_req, res, method, url, ctx)
    return true
  }

  // Dispatch blobs before JSON: export/report routes must preserve the
  // backend's content type and disposition instead of JSON parsing bytes.
  if (isPythonBlobProxyPath(url.pathname)) {
    await sendProxyBlob(_req, res, method, url, ctx)
    return true
  }

  // Proactive routes are method-aware because they share path prefixes with
  // ordinary JSON routes. The path allowlist remains explicit to prevent a
  // malformed dynamic URL from turning the control server into an open proxy.
  if (isProactivePythonProxyRoute(method, url.pathname) || isPythonJsonProxyPath(url.pathname)) {
    await proxyPythonJson(
      _req,
      res,
      method,
      url,
      ctx,
      undefined,
      url.pathname === '/api/system/route-manifest'
        ? (payload) => {
            const validation = validatePythonRouteManifest(payload)
            if (!validation.ok) {
              console.warn('[proxy-contract] Python route manifest is missing required routes', validation.missing)
            }
          }
        : undefined,
    )
    return true
  }

  return false
}
