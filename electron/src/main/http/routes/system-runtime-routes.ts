import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { getRuntimeExceptions } from '../../runtime-diagnostics'
import type { HttpRouteHandler } from '../types'
import { resolvePythonRuntime } from '../../python-runtime'
import { isPackagedRuntime, resolveRuntimeProjectRoot } from '../../runtime-paths'
import { sendJson } from '../utils'
import { resolvePythonApiOrigin } from '../python-origin'

export const resolveProjectRoot = (): string => resolveRuntimeProjectRoot({
  projectRootOverride: process.env['YUIZAKI_PROJECT_ROOT'],
})

export const resolveElectronRoot = (): string => {
  const explicitRoot = process.env['YUIZAKI_ELECTRON_ROOT']?.trim()
  if (explicitRoot) return path.resolve(explicitRoot)
  const cwd = process.cwd()
  if (fs.existsSync(path.join(cwd, 'package.json')) && fs.existsSync(path.join(cwd, 'src/main'))) return cwd
  if (fs.existsSync(path.join(cwd, 'electron', 'package.json'))) return path.join(cwd, 'electron')
  return path.resolve(__dirname, '../..')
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

export const resolveBackupRoot = (): string => {
  const projectRoot = resolveProjectRoot()
  return isPackagedRuntime(projectRoot)
    ? path.join(app.getPath('userData'), 'backups')
    : path.join(projectRoot, 'backups')
}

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

export const handleSystemDiagnosticsRoutes: HttpRouteHandler = async (_req, res, method, url, ctx) => {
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

  return false
}

export const handleSystemEnvironmentRoute: HttpRouteHandler = async (_req, res, method, url) => {
  if (method === 'GET' && url.pathname === '/api/system/env-check') {
    sendJson(res, 200, {
      status: 'ok',
      pythonApiOrigin: resolvePythonApiOrigin(),
      checks: collectEnvironmentChecks(),
    })
    return true
  }

  return false
}
