import { ipcMain } from 'electron'
import { logger } from './logger'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import type { InputBindingSettingsPatch } from '../shared/input-bindings'
import { stopDesktopAutomationWithPerceptionFence } from './perception-stop-coordinator'
import type { IpcContext } from './ipc-handlers'

export function registerInputBindingHandlers(ctx: IpcContext): void {
  ipcMain.handle('input-bindings:get', (event) => {
    assertTrustedIpcSender(event)
    return ctx.inputBindings.getSnapshot()
  })

  ipcMain.handle('input-bindings:update', async (event, patch: InputBindingSettingsPatch) => {
    assertTrustedIpcSender(event)
    const result = await ctx.inputBindings.update(patch && typeof patch === 'object' ? patch : {})
    logger.info('[Input] bindings updated')
    return result
  })

  ipcMain.handle('input-bindings:reset', async (event) => {
    assertTrustedIpcSender(event)
    const result = await ctx.inputBindings.reset()
    logger.info('[Input] bindings reset')
    return result
  })
}

export function registerComputerUseHandlers(ctx: IpcContext): void {
  ipcMain.handle('computer-use:preview', (event, payload: unknown) => {
    assertTrustedIpcSender(event)
    return ctx.computerUseBridge.preview(payload)
  })
  ipcMain.handle('computer-use:emergency-stop', (event) => {
    assertTrustedIpcSender(event)
    return stopDesktopAutomationWithPerceptionFence(
      ctx.computerUseBridge,
      ctx.desktopActionBridge,
      ctx.perceptionBridge,
      'ipc',
    ).then((result) => result.computerUse)
  })
  ipcMain.handle('computer-use:status', (event) => {
    assertTrustedIpcSender(event)
    return ctx.computerUseBridge.refreshStatus()
  })
}

export function registerDesktopActionHandlers(ctx: IpcContext): void {
  ipcMain.handle('desktop-action:status', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 0) return {
      ok: false,
      code: 'DA_INVALID_REQUEST',
      message: 'status does not accept arguments',
      status: ctx.desktopActionBridge.getStatus(),
    }
    return ctx.desktopActionBridge.refreshStatus()
  })
  ipcMain.handle('desktop-action:enable', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 0) return {
      ok: false,
      code: 'DA_INVALID_REQUEST',
      message: 'enable does not accept arguments',
      status: ctx.desktopActionBridge.getStatus(),
    }
    return ctx.desktopActionBridge.enable()
  })
  ipcMain.handle('desktop-action:disable', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 0) return {
      ok: false,
      code: 'DA_INVALID_REQUEST',
      message: 'disable does not accept arguments',
      status: ctx.desktopActionBridge.getStatus(),
    }
    return ctx.desktopActionBridge.disable()
  })
  ipcMain.handle('desktop-action:rearm', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 0) return {
      ok: false,
      code: 'DA_INVALID_REQUEST',
      message: 'rearm does not accept arguments',
      status: ctx.desktopActionBridge.getStatus(),
    }
    return ctx.desktopActionBridge.rearm()
  })
  ipcMain.handle('desktop-action:manage-authorization', (event, ...args: unknown[]) => {
    assertTrustedIpcSender(event)
    if (args.length !== 0) return {
      ok: false,
      code: 'DA_INVALID_REQUEST',
      message: 'manage authorization does not accept arguments',
      status: ctx.desktopActionBridge.getStatus(),
    }
    return ctx.desktopActionBridge.manageAuthorization()
  })
}

export function registerAuthorizedPerceptionHandlers(ctx: IpcContext): void {
  const methods = {
    'perception:collect-screenshot': (id: unknown) => ctx.perceptionBridge.collectScreenshot(id),
    'perception:collect-target-window': (id: unknown) => ctx.perceptionBridge.collectTargetWindow(id),
    'perception:collect-active-application': (id: unknown) => ctx.perceptionBridge.collectActiveApplication(id),
    'perception:collect-selected-file': (id: unknown) => ctx.perceptionBridge.collectSelectedFile(id),
    'perception:collect-clipboard': (id: unknown) => ctx.perceptionBridge.collectClipboard(id),
    'perception:collect-ocr': (id: unknown) => ctx.perceptionBridge.collectOcr(id),
  } as const
  for (const [channel, collect] of Object.entries(methods)) {
    ipcMain.handle(channel, (event, sessionId: unknown) => {
      assertTrustedIpcSender(event)
      return collect(sessionId)
    })
  }
}
