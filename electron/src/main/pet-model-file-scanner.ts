import fs from 'node:fs'
import path from 'node:path'
import { isPathInsideRealBase } from './pet-model-archive'

const realpathOrNull = (inputPath: string): string | null => {
  try {
    return fs.realpathSync.native(inputPath)
  } catch {
    return null
  }
}

export const collectFilesBySuffix = (rootDir: string, suffix: string): string[] => {
  const files: string[] = []
  const realRoot = realpathOrNull(rootDir)
  if (!realRoot) {
    return files
  }

  const walk = (dirPath: string) => {
    const realDir = realpathOrNull(dirPath)
    if (!realDir || !isPathInsideRealBase(realRoot, realDir)) {
      return
    }
    const entries = fs.readdirSync(realDir, { withFileTypes: true })

    for (const entry of entries) {
      const absolutePath = path.join(realDir, entry.name)
      const linkStatus = fs.lstatSync(absolutePath)
      if (linkStatus.isSymbolicLink()) {
        continue
      }
      const realEntryPath = realpathOrNull(absolutePath)
      if (!realEntryPath || !isPathInsideRealBase(realRoot, realEntryPath)) {
        continue
      }
      const stat = fs.statSync(realEntryPath)
      if (stat.isDirectory()) {
        walk(realEntryPath)
        continue
      }

      if (stat.isFile() && entry.name.toLowerCase().endsWith(suffix.toLowerCase())) {
        files.push(realEntryPath)
      }
    }
  }

  walk(rootDir)
  return files
}
