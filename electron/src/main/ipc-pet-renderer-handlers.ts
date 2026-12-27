import { ipcMain, screen } from 'electron'
import { logger } from './logger'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import { isPetLipSyncViseme } from '../shared/pet-control'
import type { AvatarCapabilitySnapshot, AvatarCommandResult } from '../shared/avatar-command'
import type { PetLipSyncLevelPayload, PetLipSyncVisemePayload, PetRendererStatePayload } from '../shared/pet-control'
import type {
  DesktopPetEventDispatchResult,
  DesktopPetEventDispatchTarget,
  DesktopPetEventName,
  DesktopPetEventRecord,
} from '../shared/plugin'
import type { IpcContext } from './ipc-handlers'

const PET_EVENT_NAMES = new Set<DesktopPetEventName>([
  'onPetClicked',
  'onPetDragged',
  'onPetIdle',
  'onEmotionChanged',
  'onSpeechStart',
  'onSpeechEnd',
  'onToolStart',
  'onToolEnd',
  'requestPetAction',
])
const PET_EVENT_DISPATCH_LIMIT = 4
const PET_EVENT_ROUTE_COOLDOWN_MS = 500
const PET_EVENT_BODY_LIMIT_BYTES = 16 * 1024
const lastPetEventDispatchAt = new Map<string, number>()

const isDesktopPetEventName = (value: unknown): value is DesktopPetEventName =>
  typeof value === 'string' && PET_EVENT_NAMES.has(value as DesktopPetEventName)

const isPlainPayload = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const normalizeDesktopPetEvent = (value: unknown): DesktopPetEventRecord | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const event = record['event']
  const payload = record['payload']
  if (!isDesktopPetEventName(event) || !isPlainPayload(payload)) {
    return null
  }
  const timestamp = typeof record['timestamp'] === 'string' && record['timestamp'].trim()
    ? record['timestamp']
    : new Date().toISOString()
  return {
    event,
    timestamp,
    payload,
  }
}

const dispatchDesktopPetEventToPlugins = async (
  ctx: IpcContext,
  detail: DesktopPetEventRecord,
): Promise<DesktopPetEventDispatchResult> => {
  const plugins = ctx.pluginRegistry.snapshot().plugins
  const targets = plugins.flatMap((plugin) =>
    (plugin.petEvents ?? [])
      .filter((subscription) => subscription.event === detail.event && typeof subscription.routeId === 'string')
      .map((subscription) => ({
        pluginId: plugin.id,
        routeId: subscription.routeId as string,
        event: subscription.event,
        description: subscription.description,
      })),
  )

  if (targets.length === 0) {
    return { ok: true, event: detail.event, matched: 0, dispatched: 0, skipped: 0, results: [] }
  }

  const now = Date.now()
  const selectedTargets = targets.slice(0, PET_EVENT_DISPATCH_LIMIT)
  const overflow: DesktopPetEventDispatchTarget[] = targets.slice(PET_EVENT_DISPATCH_LIMIT).map((target) => ({
    pluginId: target.pluginId,
    routeId: target.routeId,
    event: target.event,
    status: 'skipped',
    reason: 'dispatch-limit',
  }))

  const results = await Promise.all(selectedTargets.map(async (target): Promise<DesktopPetEventDispatchTarget> => {
    const cooldownKey = `${target.pluginId}:${target.routeId}:${target.event}`
    const lastDispatchedAt = lastPetEventDispatchAt.get(cooldownKey) ?? 0
    if (now - lastDispatchedAt < PET_EVENT_ROUTE_COOLDOWN_MS) {
      return {
        pluginId: target.pluginId,
        routeId: target.routeId,
        event: target.event,
        status: 'skipped',
        reason: 'cooldown',
      }
    }

    const routeUrl = new URL(
      `/api/plugin/${encodeURIComponent(target.pluginId)}/${encodeURIComponent(target.routeId)}`,
      ctx.controlOrigin,
    )
    const body = JSON.stringify({
      ...detail,
      source: 'desktop-pet',
      subscription: {
        event: target.event,
        routeId: target.routeId,
        description: target.description,
      },
    })
    if (Buffer.byteLength(body, 'utf8') > PET_EVENT_BODY_LIMIT_BYTES) {
      return {
        pluginId: target.pluginId,
        routeId: target.routeId,
        event: target.event,
        status: 'skipped',
        reason: 'payload-too-large',
      }
    }

    lastPetEventDispatchAt.set(cooldownKey, now)
    try {
      const response = await fetch(routeUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.backendApiToken}`,
          'Content-Type': 'application/json',
        },
        body,
      })
      const responseBody = await response.json().catch(() => ({})) as Record<string, unknown>
      if (!response.ok) {
        return {
          pluginId: target.pluginId,
          routeId: target.routeId,
          event: target.event,
          status: 'failed',
          reason: typeof responseBody['error'] === 'string' ? responseBody['error'] : `HTTP ${response.status}`,
        }
      }
      return {
        pluginId: target.pluginId,
        routeId: target.routeId,
        event: target.event,
        status: 'dispatched',
        ...(typeof responseBody['invocationId'] === 'string' ? { invocationId: responseBody['invocationId'] } : {}),
        ...(typeof responseBody['traceId'] === 'string' ? { traceId: responseBody['traceId'] } : {}),
      }
    } catch (error) {
      return {
        pluginId: target.pluginId,
        routeId: target.routeId,
        event: target.event,
        status: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      }
    }
  }))

  const allResults = [...results, ...overflow]
  const dispatched = allResults.filter((item) => item.status === 'dispatched').length
  const skipped = allResults.filter((item) => item.status === 'skipped').length
  return {
    ok: allResults.every((item) => item.status !== 'failed'),
    event: detail.event,
    matched: targets.length,
    dispatched,
    skipped,
    results: allResults,
  }
}

function allowTrustedIpcSender(event: Parameters<typeof assertTrustedIpcSender>[0]): boolean {
  try {
    assertTrustedIpcSender(event)
    return true
  } catch (error) {
    logger.warn('Blocked IPC from untrusted renderer:', error)
    return false
  }
}

export function registerPetInteractionHandlers(ctx: IpcContext): void {
  ipcMain.on('pet:renderer-ready', (event) => {
    ctx.live2dWindow.handleRendererReady(event.sender)
  })

  ipcMain.on('pet:avatar-capabilities', (event, payload: AvatarCapabilitySnapshot) => {
    ctx.live2dWindow.handleAvatarCapabilities(event.sender, payload)
  })

  ipcMain.on('pet:avatar-command-result', (event, payload: AvatarCommandResult) => {
    ctx.live2dWindow.handleAvatarCommandResult(event.sender, payload)
  })

  ipcMain.on('pet:lipsync-ready', (event, payload: unknown) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.live2dWindow.handleLipSyncReady(event.sender, payload)
  })

  ipcMain.on('pet:interact-enable', (event) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.applyPetStateToRenderer(ctx.petStateStore.setInteractMode(true))
  })

  ipcMain.on('pet:interact-disable', (event) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.applyPetStateToRenderer(ctx.petStateStore.setInteractMode(false))
  })

  ipcMain.on('pet:open-control-panel', (event) => {
    if (!allowTrustedIpcSender(event)) return
    void ctx.openPanel('pet')
  })

  ipcMain.on('pet:open-chat-center', (event) => {
    if (!allowTrustedIpcSender(event)) return
    void ctx.openPanel('chat')
  })

  ipcMain.on('pet:set-position', (event, data: { x: number; y: number }) => {
    if (!allowTrustedIpcSender(event)) return
    if (ctx.petWindow.window) {
      ctx.petWindow.window.webContents.send('pet:position-updated', data)
    }
  })

  ipcMain.on('pet:drag-window', (event, payload: { deltaX?: number; deltaY?: number } | undefined) => {
    if (!allowTrustedIpcSender(event)) return
    const deltaX = Number(payload?.deltaX ?? 0)
    const deltaY = Number(payload?.deltaY ?? 0)
    const state = ctx.petStateStore.getState()

    if (state.locked || !Number.isFinite(deltaX) || !Number.isFinite(deltaY)) {
      return
    }

    const workArea = screen.getPrimaryDisplay().workArea
    const currentX = state.positionX ?? workArea.x + workArea.width - 160
    const currentY = state.positionY ?? workArea.y + workArea.height - 24
    const nextState = ctx.petStateStore.applyConfigPatch({
      positionX: currentX + Math.round(deltaX),
      positionY: currentY + Math.round(deltaY),
      placement: 'free',
    })
    ctx.applyPetStateToRenderer(nextState)
  })

  ipcMain.on('pet:drag-window-end', (event) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.applyPetStateToRenderer(ctx.petStateStore.getState())
  })

  ipcMain.on(
    'pet:set-ignore-mouse-events',
    (event, payload: { ignore?: boolean; forward?: boolean; force?: boolean } | undefined) => {
      if (!allowTrustedIpcSender(event)) return
      ctx.live2dWindow.setMousePassthrough(Boolean(payload?.ignore), payload?.forward !== false, payload?.force === true)
    },
  )

  ipcMain.on('pet:save-position', (event, data: { x: number; y: number }) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.petStateStore.applyConfigPatch({
      positionX: data.x,
      positionY: data.y,
      placement: 'free',
    })
  })

  ipcMain.on('pet:save-scale', (event, data: { scale: number }) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.petStateStore.applyConfigPatch({
      scale: data.scale,
    })
  })

  ipcMain.on('pet:state-changed', (event, payload: PetRendererStatePayload) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.petStateStore.applyRendererState(payload)
    ctx.live2dWindow.notifyPetStateUpdated()
  })

  ipcMain.handle('pet:dispatch-event', async (event, payload: unknown) => {
    assertTrustedIpcSender(event)
    const detail = normalizeDesktopPetEvent(payload)
    if (!detail) {
      return {
        ok: false,
        matched: 0,
        dispatched: 0,
        skipped: 0,
        results: [],
        error: 'Invalid desktop pet event payload',
      } satisfies DesktopPetEventDispatchResult
    }
    return await dispatchDesktopPetEventToPlugins(ctx, detail)
  })
}

export function registerPetWindowHandlers(ctx: IpcContext): void {
  ipcMain.on('pet:set-expression', (event, data: { name: string }) => {
    if (!allowTrustedIpcSender(event)) return
    if (ctx.petWindow.window) {
      ctx.petWindow.window.webContents.send('pet:expression-updated', data)
    }
  })

  ipcMain.on('pet:play-animation', (event, data: { name: string }) => {
    if (!allowTrustedIpcSender(event)) return
    if (ctx.petWindow.window) {
      ctx.petWindow.window.webContents.send('pet:animation-triggered', data)
    }
  })
}

export function registerUiForwardingHandlers(ctx: IpcContext): void {
  ipcMain.on('ui:trigger-expression', (event, data: { name: string }) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.live2dWindow.sendToRenderer('pet:trigger-expression', data)
  })

  ipcMain.on('ui:trigger-animation', (event, data: { name?: string; group?: string; index?: number }) => {
    if (!allowTrustedIpcSender(event)) return
    ctx.live2dWindow.sendToRenderer('pet:trigger-animation', data)
  })

  const normalizeLipSyncLevel = (
    data: Partial<PetLipSyncLevelPayload>,
    forcedSource?: PetLipSyncLevelPayload['source'],
  ): PetLipSyncLevelPayload | null => {
    const parsedLevel = Number(data?.level)
    const source = forcedSource ?? data?.source
    if (
      !Number.isFinite(parsedLevel)
      || typeof data?.active !== 'boolean'
      || (source !== 'realtime' && source !== 'tts-pcm')
    ) return null
    const active = data.active
    return {
      level: active ? Math.max(0, Math.min(1, parsedLevel)) : 0,
      active,
      source,
    }
  }

  ipcMain.on('ui:set-lipsync-level', (event, data: Partial<PetLipSyncLevelPayload>) => {
    if (!allowTrustedIpcSender(event)) return
    const payload = normalizeLipSyncLevel(data)
    if (payload) {
      ctx.live2dWindow.sendToRenderer('pet:lipsync-level', payload)
    }
  })

  ipcMain.on('ui:set-realtime-lipsync', (event, data: Partial<PetLipSyncLevelPayload>) => {
    if (!allowTrustedIpcSender(event)) return
    const payload = normalizeLipSyncLevel(data, 'realtime')
    if (payload) {
      ctx.live2dWindow.sendToRenderer('pet:lipsync-level', payload)
    }
  })

  ipcMain.on('ui:set-lipsync-viseme', (event, data: Partial<PetLipSyncVisemePayload>) => {
    if (!allowTrustedIpcSender(event)) return
    const parsedWeight = Number(data?.weight)
    if (
      typeof data?.active !== 'boolean'
      || data?.source !== 'tts-pcm'
      || !isPetLipSyncViseme(data?.viseme)
      || !Number.isFinite(parsedWeight)
    ) return
    const active = data.active
    ctx.live2dWindow.sendToRenderer('pet:lipsync-viseme', {
      viseme: active ? data.viseme : 'sil',
      weight: active ? Math.max(0, Math.min(1, parsedWeight)) : 0,
      active,
      source: 'tts-pcm',
    } satisfies PetLipSyncVisemePayload)
  })
}
