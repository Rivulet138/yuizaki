import { ipcMain } from 'electron'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import type { PetControlConfigPatch, PetControlState, PetPlacementPreset } from '../shared/pet-control'
import type {
  LocalModelImportResponse,
  LocalModelPickerImportResponse,
  LocalModelPickerResponse,
  PetModelImportMode,
} from '../shared/resource-manager'
import {
  deleteLocalModelById,
  importLocalModelFromPath,
  isModelImportMode,
  pickLocalModelSource,
  refreshPetCatalog,
  type PetModelMutationContext,
} from './pet-local-model-import'
import type { IpcContext } from './ipc-handlers'

export function registerPetControlHandlers(ctx: IpcContext): void {
  let adjustmentSnapshot: PetControlState | null = null

  const createModelMutationContext = (): PetModelMutationContext => ({
    petModelCatalog: ctx.petModelCatalog,
    petStateStore: ctx.petStateStore,
    applyStateToLive2D: (state: PetControlState) => {
      ctx.applyPetStateToRenderer(state)
      return ctx.petStateStore.getState()
    },
  })

  ipcMain.handle('pet:toggle-interact', (event) => {
    assertTrustedIpcSender(event)
    const interacting = ctx.live2dWindow.toggleInteract()
    const state = ctx.petStateStore.setInteractMode(interacting)
    return { interacting, state }
  })

  ipcMain.handle('pet:get-state', (event) => {
    assertTrustedIpcSender(event)
    ctx.live2dWindow.requestPetState()
    return ctx.petStateStore.getState()
  })

  ipcMain.handle('pet:get-catalog', (event) => {
    assertTrustedIpcSender(event)
    return refreshPetCatalog(createModelMutationContext()).catalog
  })

  ipcMain.handle('pet:get-displays', (event) => {
    assertTrustedIpcSender(event)
    const displays = ctx.live2dWindow.getDisplays()
    return {
      activeDisplayId: ctx.petStateStore.getState().displayId ?? displays.find((display) => display.primary)?.id ?? null,
      displays,
    }
  })

  ipcMain.handle('pet:get-placement-presets', (event): { presets: PetPlacementPreset[] } => {
    assertTrustedIpcSender(event)
    return {
      presets: [
        { id: 'bottom-right', name: '右下角', placement: 'bottom-right' },
        { id: 'bottom-left', name: '左下角', placement: 'bottom-left' },
        { id: 'top-right', name: '右上角', placement: 'top-right' },
        { id: 'top-left', name: '左上角', placement: 'top-left' },
        { id: 'center', name: '居中', placement: 'center' },
      ],
    }
  })

  ipcMain.handle('pet:set-model', (event, modelId: string | null) => {
    assertTrustedIpcSender(event)
    const requestedModelId = typeof modelId === 'string' ? modelId : null
    const matchedModel = requestedModelId
      ? ctx.petModelCatalog.getModelById(requestedModelId)
      : ctx.petModelCatalog.getModelById(ctx.petModelCatalog.getDefaultModelId())
    if (!matchedModel) {
      return ctx.petStateStore.getState()
    }
    const patch: PetControlConfigPatch = { modelId: matchedModel.id, modelType: matchedModel.type }
    const nextState = ctx.petStateStore.applyConfigPatch(patch)
    ctx.applyPetStateToRenderer(nextState)
    return nextState
  })

  ipcMain.handle('pet:trigger-emotion', (event, emotionId: string) => {
    assertTrustedIpcSender(event)
    const resolvedTrigger = ctx.petModelCatalog.resolveEmotionTrigger(
      ctx.petStateStore.getState().modelId,
      emotionId,
    )
    if (!resolvedTrigger) {
      return { success: false }
    }
    ctx.live2dWindow.sendToRenderer('pet:trigger-emotion', resolvedTrigger)
    return { success: true }
  })

  ipcMain.handle('pet:update-config', (event, patch: PetControlConfigPatch) => {
    assertTrustedIpcSender(event)
    let nextState = ctx.petStateStore.applyConfigPatch(ctx.normalizePetPatch(patch))
    if (patch.clickThrough === true) {
      ctx.live2dWindow.setInteractMode(false)
      nextState = ctx.petStateStore.setInteractMode(false)
    }
    if (typeof patch.locked === 'boolean') {
      ctx.live2dWindow.setLocked(patch.locked)
    }
    if (typeof patch.visible === 'boolean') {
      if (patch.visible) {
        ctx.live2dWindow.show()
      } else {
        ctx.live2dWindow.hide()
      }
    }
    ctx.applyPetStateToRenderer(nextState)
    return nextState
  })

  ipcMain.handle('pet:snap-bottom-right', (event) => {
    assertTrustedIpcSender(event)
    ctx.dockPetToBottomRight()
    return ctx.petStateStore.getState()
  })

  ipcMain.handle('pet:place', (event, payload: { placement?: unknown; displayId?: unknown } | undefined) => {
    assertTrustedIpcSender(event)
    const placement = payload?.placement
    if (
      placement !== 'bottom-right' &&
      placement !== 'bottom-left' &&
      placement !== 'top-right' &&
      placement !== 'top-left' &&
      placement !== 'center'
    ) {
      return ctx.petStateStore.getState()
    }

    const displayId = payload?.displayId === null || payload?.displayId === undefined
      ? null
      : Number(payload.displayId)
    const nextState = ctx.petStateStore.applyConfigPatch({
      placement,
      displayId: displayId !== null && Number.isFinite(displayId) ? Math.trunc(displayId) : null,
    })
    ctx.applyPetStateToRenderer(nextState)
    return ctx.petStateStore.getState()
  })

  ipcMain.handle('pet:set-interact-mode', (event, enabled: boolean) => {
    assertTrustedIpcSender(event)
    const interactMode = Boolean(enabled)
    ctx.live2dWindow.setInteractMode(interactMode)
    let state = ctx.petStateStore.setInteractMode(interactMode)
    if (interactMode) {
      ctx.live2dWindow.show()
      ctx.live2dWindow.setLocked(false)
      ctx.live2dWindow.setClickThrough(false)
      state = ctx.petStateStore.applyConfigPatch({ visible: true, locked: false, clickThrough: false })
    }
    return ctx.applyPetStateToRenderer(state)
  })

  ipcMain.handle('pet:begin-adjustment', (event) => {
    assertTrustedIpcSender(event)
    if (!adjustmentSnapshot) {
      adjustmentSnapshot = ctx.petStateStore.getState()
    }

    ctx.live2dWindow.show()
    ctx.live2dWindow.setLocked(false)
    ctx.live2dWindow.setClickThrough(false)
    ctx.live2dWindow.setInteractMode(true)
    ctx.petStateStore.applyConfigPatch({
      visible: true,
      locked: false,
      clickThrough: false,
    })
    const state = ctx.petStateStore.setInteractMode(true)
    ctx.applyPetStateToRenderer(state)
    return state
  })

  ipcMain.handle('pet:complete-adjustment', (event) => {
    assertTrustedIpcSender(event)
    const previous = adjustmentSnapshot
    adjustmentSnapshot = null
    const clickThrough = previous?.clickThrough ?? true
    const locked = previous?.locked ?? false

    ctx.live2dWindow.setInteractMode(false)
    ctx.live2dWindow.setLocked(locked)
    ctx.live2dWindow.setClickThrough(clickThrough)
    ctx.petStateStore.setInteractMode(false)
    const state = ctx.petStateStore.applyConfigPatch({ clickThrough, locked })
    ctx.applyPetStateToRenderer(state)
    return state
  })

  ipcMain.handle('pet:cancel-adjustment', (event) => {
    assertTrustedIpcSender(event)
    const previous = adjustmentSnapshot
    adjustmentSnapshot = null
    if (!previous) {
      ctx.live2dWindow.setInteractMode(false)
      const state = ctx.petStateStore.setInteractMode(false)
      ctx.applyPetStateToRenderer(state)
      return state
    }

    const restorePatch: PetControlConfigPatch = {
      displayId: previous.displayId,
      scale: previous.scale,
      placement: previous.placement,
      visible: previous.visible,
      clickThrough: previous.clickThrough,
      locked: previous.locked,
      opacity: previous.opacity,
    }
    if (
      previous.placement === 'free' &&
      typeof previous.positionX === 'number' &&
      typeof previous.positionY === 'number'
    ) {
      restorePatch.positionX = previous.positionX
      restorePatch.positionY = previous.positionY
    }

    ctx.live2dWindow.setInteractMode(false)
    ctx.live2dWindow.setLocked(previous.locked)
    ctx.live2dWindow.setClickThrough(previous.clickThrough)
    if (previous.visible) ctx.live2dWindow.show()
    else ctx.live2dWindow.hide()
    ctx.petStateStore.applyConfigPatch(restorePatch)
    const state = ctx.petStateStore.setInteractMode(false)
    ctx.applyPetStateToRenderer(state)
    return state
  })

  ipcMain.handle('pet:set-locked', (event, enabled: boolean) => {
    assertTrustedIpcSender(event)
    const locked = Boolean(enabled)
    ctx.live2dWindow.setLocked(locked)
    const state = ctx.petStateStore.applyConfigPatch({ locked })
    ctx.applyPetStateToRenderer(state)
    return state
  })

  ipcMain.handle('pet:set-click-through', (event, enabled: boolean) => {
    assertTrustedIpcSender(event)
    const clickThrough = Boolean(enabled)
    if (clickThrough) {
      ctx.live2dWindow.setInteractMode(false)
      ctx.petStateStore.setInteractMode(false)
    }
    ctx.live2dWindow.setClickThrough(clickThrough)
    const state = ctx.petStateStore.applyConfigPatch({ clickThrough })
    ctx.applyPetStateToRenderer(state)
    return state
  })

  ipcMain.handle('pet:reload-renderer', (event) => {
    assertTrustedIpcSender(event)
    ctx.live2dWindow.reloadRenderer()
    return { success: true }
  })

  ipcMain.handle('pet:set-visible', (event, enabled: boolean) => {
    assertTrustedIpcSender(event)
    if (enabled) {
      ctx.live2dWindow.show()
    } else {
      ctx.live2dWindow.hide()
    }
    const state = ctx.petStateStore.setVisible(Boolean(enabled))
    ctx.applyPetStateToRenderer(state)
    return { success: true, visible: state.visible }
  })

  ipcMain.handle('pet:pick-local-model', async (event, modelType: unknown): Promise<LocalModelPickerResponse> => {
    assertTrustedIpcSender(event)
    const importMode = isModelImportMode(modelType) ? modelType : 'live2d'
    return pickLocalModelSource(importMode)
  })

  ipcMain.handle('pet:import-local-model', async (
    event,
    payload: { sourcePath?: string; modelType?: unknown } | undefined,
  ): Promise<LocalModelImportResponse> => {
    assertTrustedIpcSender(event)
    const importMode = isModelImportMode(payload?.modelType) ? payload.modelType : 'live2d'
    return importLocalModelFromPath(createModelMutationContext(), payload?.sourcePath ?? '', importMode)
  })

  ipcMain.handle('pet:import-local-model-from-picker', async (
    event,
    modelType: unknown,
  ): Promise<LocalModelPickerImportResponse> => {
    assertTrustedIpcSender(event)
    const importMode: PetModelImportMode = isModelImportMode(modelType) ? modelType : 'live2d'
    const picked = await pickLocalModelSource(importMode)
    if (!picked.sourcePath) {
      return {
        success: false,
        canceled: true,
        modelType: importMode,
        sourcePath: null,
      }
    }

    return {
      ...(await importLocalModelFromPath(createModelMutationContext(), picked.sourcePath, importMode)),
      canceled: false,
      sourcePath: picked.sourcePath,
    }
  })

  ipcMain.handle('pet:delete-local-model', (event, modelId: string) => {
    assertTrustedIpcSender(event)
    const result = deleteLocalModelById(createModelMutationContext(), String(modelId || ''))
    if (!result) {
      return { success: false, error: 'Local model not found' }
    }
    return result
  })

}
