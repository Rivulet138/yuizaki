import fs from 'node:fs'
import path from 'node:path'
import { pathUsage } from './resource-manager-download-state'

/** Confine deletion targets to a descendant path of the managed resource root. */
export const isManagedResourceRemovalTarget = (targetPath: string, managedRoot: string): boolean => {
  const target = path.resolve(targetPath)
  const root = path.resolve(managedRoot)
  const relative = path.relative(root, target)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export const removeManagedResourceDirectory = (targetPath: string, managedRoot: string): number => {
  if (!isManagedResourceRemovalTarget(targetPath, managedRoot)) {
    throw new Error('unsafe_path')
  }
  if (!fs.existsSync(targetPath)) return 0
  if (fs.lstatSync(targetPath).isSymbolicLink()) {
    throw new Error('unsafe_path')
  }
  const reclaimedBytes = pathUsage(targetPath).bytes
  fs.rmSync(targetPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  return reclaimedBytes
}

export const validateManagedResourceRemovalTarget = (targetPath: string, managedRoot: string): string | null => {
  if (!isManagedResourceRemovalTarget(targetPath, managedRoot)) return 'unsafe_path'
  try {
    if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) return 'unsafe_path'
  } catch (error) {
    return error instanceof Error ? error.message : 'path_unreadable'
  }
  return null
}
