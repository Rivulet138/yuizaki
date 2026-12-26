import fs from 'node:fs'
import path from 'node:path'
import type {
  ManagedModelResourceId,
  ResumableResourceDownload,
} from '../shared/resource-manager'

export const readResumableResourceDownload = (
  resourceId: ManagedModelResourceId,
  partialPath: string,
  fallbackTotal: number | null = null,
): ResumableResourceDownload | null => {
  if (!fs.existsSync(partialPath)) return null
  const stat = fs.statSync(partialPath)
  if (!stat.isFile() || stat.size <= 0) return null
  let bytesTotal = fallbackTotal && fallbackTotal >= stat.size ? fallbackTotal : null
  let updatedAt = stat.mtime.toISOString()
  const journalPath = `${partialPath}.json`
  if (fs.existsSync(journalPath)) {
    try {
      const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as { bytesTotal?: unknown; updatedAt?: unknown }
      const journalTotal = Number(journal.bytesTotal)
      if (Number.isFinite(journalTotal) && journalTotal >= stat.size) bytesTotal = journalTotal
      const journalUpdatedAt = String(journal.updatedAt || '')
      if (!Number.isNaN(Date.parse(journalUpdatedAt))) updatedAt = new Date(journalUpdatedAt).toISOString()
    } catch {
      // The partial file remains resumable when its optional journal is unreadable.
    }
  }
  return {
    resourceId,
    bytesDownloaded: stat.size,
    bytesTotal,
    percent: bytesTotal && bytesTotal > 0 ? Math.min(100, Math.round(stat.size * 100 / bytesTotal)) : null,
    updatedAt,
  }
}

export const pathUsage = (targetPath: string): { bytes: number; mtimeMs: number } => {
  if (!fs.existsSync(targetPath)) return { bytes: 0, mtimeMs: 0 }
  try {
    const stat = fs.lstatSync(targetPath)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      return { bytes: stat.size, mtimeMs: stat.mtimeMs }
    }
    return fs.readdirSync(targetPath, { withFileTypes: true }).reduce((usage, entry) => {
      const child = pathUsage(path.join(targetPath, entry.name))
      return {
        bytes: usage.bytes + child.bytes,
        mtimeMs: Math.max(usage.mtimeMs, child.mtimeMs, stat.mtimeMs),
      }
    }, { bytes: 0, mtimeMs: stat.mtimeMs })
  } catch {
    return { bytes: 0, mtimeMs: 0 }
  }
}

export const readResumableResourceDirectories = (
  resourceId: ManagedModelResourceId,
  candidatePaths: readonly string[],
): ResumableResourceDownload | null => {
  const roots = [...new Set(candidatePaths.map((candidate) => path.resolve(candidate)))]
    .filter((candidate, _index, all) => !all.some((parent) => {
      if (parent === candidate) return false
      const relative = path.relative(parent, candidate)
      return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
    }))
  const usage = roots.reduce((total, candidate) => {
    const current = pathUsage(candidate)
    return {
      bytes: total.bytes + current.bytes,
      mtimeMs: Math.max(total.mtimeMs, current.mtimeMs),
    }
  }, { bytes: 0, mtimeMs: 0 })
  if (usage.bytes <= 0) return null
  return {
    resourceId,
    bytesDownloaded: usage.bytes,
    bytesTotal: null,
    percent: null,
    updatedAt: new Date(usage.mtimeMs || Date.now()).toISOString(),
  }
}

