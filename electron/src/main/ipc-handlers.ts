import type { BrowserWindow, Display, WebContents } from 'electron'
import type {
  PetControlConfigPatch,
  PetControlState,
  PetDisplayInfo,
  PetModelCatalogPayload,
  PetModelDefinition,
  PetRendererStatePayload,
} from '../shared/pet-control'
import type { PluginRegistry } from './plugin-registry'
import type { LocalModelRoots } from '../shared/resource-manager'
import type { InputBindingSettingsPatch, InputBindingSnapshot } from '../shared/input-bindings'
import {
  registerPetInteractionHandlers,
  registerPetWindowHandlers,
  registerUiForwardingHandlers,
} from './ipc-pet-renderer-handlers'
import { registerPetControlHandlers } from './ipc-pet-control-handlers'
import {
  registerInputBindingHandlers,
  registerComputerUseHandlers,
  registerDesktopActionHandlers,
  registerAuthorizedPerceptionHandlers,
} from './ipc-desktop-handlers'
import { registerScreenCaptureHandlers } from './screen-capture-ipc'
import { registerOnboardingHandlers } from './onboarding-ipc-handlers'
import { registerPythonHandlers, registerRuntimeHandlers, registerShellHandlers, registerWindowControlHandlers } from './ipc-app-handlers'
import type { ComputerUseBridge } from './computer-use-bridge'
import type { AuthorizedPerceptionBridge } from './authorized-perception-bridge'
import type { DesktopActionBridge } from './desktop-action-bridge'
import type { OnboardingReadinessCoordinator } from './onboarding-readiness-coordinator'

export interface IpcContext {
  live2dWindow: {
    sendToRenderer: (channel: string, data: unknown) => void
    setInteractMode: (enabled: boolean) => void
    setLocked: (enabled: boolean) => void
    setClickThrough: (enabled: boolean) => void
    toggleInteract: () => boolean
    setMousePassthrough: (ignore: boolean, forward?: boolean, force?: boolean) => void
    getDisplays: () => PetDisplayInfo[]
    getBounds: () => { x: number; y: number; width: number; height: number } | null
    show: () => void
    hide: () => void
    reloadRenderer: () => void
    requestPetState: () => void
    requestPetStateAndWait: (timeoutMs?: number) => Promise<boolean>
    notifyPetStateUpdated: () => void
    handleRendererReady: (sender: WebContents) => boolean
    handleAvatarCapabilities: (sender: WebContents, payload: unknown) => boolean
    handleAvatarCommandResult: (sender: WebContents, payload: unknown) => boolean
    handleLipSyncReady: (sender: WebContents, payload: unknown) => boolean
    getAvatarCapabilities: () => unknown
    requestAvatarCapabilities: () => void
  }
  petWindow: {
    window: BrowserWindow | null
  }
  petStateStore: {
    getState: () => PetControlState
    applyConfigPatch: (patch: PetControlConfigPatch) => PetControlState
    applyRendererState: (payload: PetRendererStatePayload) => PetControlState
    setReady: (ready: boolean) => void
    setInteractMode: (enabled: boolean) => PetControlState
    setVisible: (visible: boolean) => PetControlState
  }
  petModelCatalog: {
    refresh: () => void
    normalizeModelId: (id: string | null | undefined) => string | null
    getDefaultModelId: () => string | null
    getModelById: (id: string | null | undefined) => PetModelDefinition | null
    getModels: () => PetModelDefinition[]
    resolveEmotionTrigger: (modelId: string | null, emotionId: string) => unknown | null
    getCatalog: (modelId: string | null) => PetModelCatalogPayload
    getLocalModelRoots: () => LocalModelRoots
    importLocalLive2dModel: (sourcePath: string) => Promise<PetModelDefinition>
    importLocalVrmModel: (sourcePath: string) => PetModelDefinition
    removeLocalModel: (modelId: string) => boolean
  }
  applyPetStateToRenderer: (state: PetControlState) => void
  normalizePetPatch: (patch: PetControlConfigPatch) => PetControlConfigPatch
  dockPetToBottomRight: () => void
  captureDisplayPng: (display: Display, displayIndex: number) => Promise<Buffer>
  pluginRegistry: PluginRegistry
  backendApiToken: string
  controlOrigin: string
  openPanel: (tab?: string) => Promise<void>
  pythonService: {
    start: () => Promise<void>
    stop: () => Promise<void>
    health: () => Promise<boolean>
  }
  onboardingCoordinator: OnboardingReadinessCoordinator
  inputBindings: {
    getSnapshot: () => InputBindingSnapshot
    update: (patch: InputBindingSettingsPatch) => InputBindingSnapshot | Promise<InputBindingSnapshot>
    reset: () => InputBindingSnapshot | Promise<InputBindingSnapshot>
  }
  computerUseBridge: ComputerUseBridge
  desktopActionBridge: DesktopActionBridge
  perceptionBridge: AuthorizedPerceptionBridge
}

export function registerIpcHandlers(ctx: IpcContext): void {
  registerPythonHandlers(ctx)
  registerOnboardingHandlers(ctx)
  registerWindowControlHandlers(ctx)
  registerPetControlHandlers(ctx)
  registerPetInteractionHandlers(ctx)
  registerPetWindowHandlers(ctx)
  registerUiForwardingHandlers(ctx)
  registerScreenCaptureHandlers(ctx)
  registerShellHandlers()
  registerRuntimeHandlers()
  registerInputBindingHandlers(ctx)
  registerComputerUseHandlers(ctx)
  registerDesktopActionHandlers(ctx)
  registerAuthorizedPerceptionHandlers(ctx)
}
