import { app, ipcMain, shell } from 'electron'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import type { IpcContext } from './ipc-handlers'

export function registerPythonHandlers(ctx: IpcContext): void {
  ipcMain.handle('python:start', async (event) => {
    assertTrustedIpcSender(event)
    try {
      await ctx.pythonService.start()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('python:stop', async (event) => {
    assertTrustedIpcSender(event)
    try {
      await ctx.pythonService.stop()
      return { success: true }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('python:health', async (event) => {
    assertTrustedIpcSender(event)
    const isHealthy = await ctx.pythonService.health()
    return { healthy: isHealthy }
  })
}

export function registerWindowControlHandlers(ctx: IpcContext): void {
  ipcMain.handle('window:show', (event) => {
    assertTrustedIpcSender(event)
    ctx.petWindow.window?.show()
    return Boolean(ctx.petWindow.window)
  })
  ipcMain.handle('window:hide', (event) => {
    assertTrustedIpcSender(event)
    ctx.petWindow.window?.hide()
    return Boolean(ctx.petWindow.window)
  })
  ipcMain.handle('window:toggle', (event) => {
    assertTrustedIpcSender(event)
    const window = ctx.petWindow.window
    if (!window) return false
    if (window.isVisible()) {
      window.hide()
    } else {
      window.show()
    }
    return true
  })
  ipcMain.handle('window:minimize', (event) => {
    assertTrustedIpcSender(event)
    ctx.petWindow.window?.minimize()
    return Boolean(ctx.petWindow.window)
  })
  ipcMain.handle('window:maximize', (event) => {
    assertTrustedIpcSender(event)
    const window = ctx.petWindow.window
    if (!window) return false
    if (window.isMaximized()) {
      window.unmaximize()
    } else {
      window.maximize()
    }
    return true
  })
  ipcMain.handle('window:close', (event) => {
    assertTrustedIpcSender(event)
    ctx.petWindow.window?.close()
    return Boolean(ctx.petWindow.window)
  })
}

export function registerShellHandlers(): void {
  ipcMain.handle('shell:open-external', async (event, url: string) => {
    assertTrustedIpcSender(event)
    const parsed = new URL(String(url || ''))
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error('Unsupported external URL protocol')
    }
    await shell.openExternal(parsed.toString())
  })
}

export function registerRuntimeHandlers(): void {
  ipcMain.handle('runtime:get-resource-snapshot', async (event) => {
    assertTrustedIpcSender(event)
    const metrics = app.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      privateKb: metric.memory.privateBytes ?? metric.memory.workingSetSize,
      workingSetKb: metric.memory.workingSetSize,
      peakWorkingSetKb: metric.memory.peakWorkingSetSize,
    }))
    const cacheBytes = await event.sender.session.getCacheSize()
    return {
      measuredAt: new Date().toISOString(),
      cacheBytes,
      totalPrivateKb: metrics.reduce((sum, metric) => sum + Number(metric.privateKb || 0), 0),
      processes: metrics,
    }
  })

  ipcMain.handle('runtime:clear-session-cache', async (event) => {
    assertTrustedIpcSender(event)
    const cacheBytesBefore = await event.sender.session.getCacheSize()
    await event.sender.session.clearCache()
    const cacheBytesAfter = await event.sender.session.getCacheSize()
    return {
      ok: true,
      cacheBytesBefore,
      cacheBytesAfter,
      clearedBytes: Math.max(0, cacheBytesBefore - cacheBytesAfter),
    }
  })
}
