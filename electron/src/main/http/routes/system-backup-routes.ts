import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import type { HttpRouteHandler } from '../types'
import { parseBackupSources, resolveConfiguredBackupSources, restoreSqliteDatabase, snapshotSqliteDatabase } from '../../backup-snapshot'
import { isPackagedRuntime, resolveWritableRuntimePaths } from '../../runtime-paths'
import { parseRequestBody, sendJson } from '../utils'
import { resolvePythonApiOrigin } from '../python-origin'
import { buildProxyHeaders, proxyPythonJsonRequest } from './system-python-proxy-routes'
import { resolveBackupRoot, resolveElectronRoot, resolveProjectRoot } from './system-runtime-routes'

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

let backupRestoreInProgress = false

export const handleSystemBackupRoutes: HttpRouteHandler = async (_req, res, method, url, ctx) => {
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

  return false
}
