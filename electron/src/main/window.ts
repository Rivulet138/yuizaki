import { BrowserWindow, screen, type Event, type WebContentsConsoleMessageEventParams } from 'electron'
import path from 'path'
import { resolveAppIcon } from './app-icon'
import {
  configureTrustedNavigation,
  resolveTrustedDevServerUrl,
} from './trusted-renderer-url'
import { buildPackagedRendererUrl } from './renderer-protocol'
import { logger } from './logger'
import { recordRuntimeException } from './runtime-diagnostics'

export interface PetWindowRuntimeOptions {
  controlOrigin: string
  apiOrigin: string
  controlToken: string
  tab?: string
}

interface PendingRendererMessage {
  channel: string
  args: unknown[]
}

export class PetWindow {
  private mainWindow: BrowserWindow | null = null
  private allowClose = false
  private rendererReady = false
  private pendingRendererMessages: PendingRendererMessage[] = []

  create(runtime?: PetWindowRuntimeOptions, beforeLoad?: (window: BrowserWindow) => void): BrowserWindow {
    if (this.mainWindow) {
      return this.mainWindow
    }

    const workArea = screen.getPrimaryDisplay().workArea
    const width = Math.min(1180, Math.max(760, workArea.width - 80))
    const height = Math.min(780, Math.max(620, workArea.height - 80))

    this.mainWindow = new BrowserWindow({
      width,
      height,
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + Math.round((workArea.height - height) / 2),
      show: false,
      icon: resolveAppIcon(),
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
      transparent: true,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
    })

    configureTrustedNavigation(this.mainWindow.webContents)
    beforeLoad?.(this.mainWindow)

    const window = this.mainWindow
    this.rendererReady = false
    window.webContents.on('console-message', (details: Event<WebContentsConsoleMessageEventParams>) => {
      const message = String((details as Event<WebContentsConsoleMessageEventParams> & Partial<WebContentsConsoleMessageEventParams>).message ?? '')
      if (/^\[Activity\] (MCP|Web search|Speech output|Pet link|Vision) (enabled|disabled)$/.test(message)
        || /^\[AudioCapture\] Microphone (started|stopped)$/.test(message)
      ) {
        logger.info(message)
      } else if (message.startsWith('[AudioCapture] Failed to start microphone:')) {
        logger.error(message)
      }
    })
    window.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument && this.mainWindow === window) {
        this.rendererReady = false
      }
    })
    window.webContents.on('did-finish-load', () => {
      if (this.mainWindow !== window) return
      this.rendererReady = true
      const messages = this.pendingRendererMessages.splice(0)
      for (const message of messages) {
        this.mainWindow?.webContents.send(message.channel, ...message.args)
      }
    })
    window.webContents.on('did-fail-load', (_event, errorCode, _description, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || this.mainWindow !== window) return
      this.rendererReady = false
      const detail = `Main panel failed to load (error code ${errorCode})`
      logger.error('[PetWindow]', detail)
      recordRuntimeException('panelLoadFailure', detail)
    })
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.mainWindow !== window) return
      this.rendererReady = false
      const detail = `Main panel renderer exited (reason ${details.reason}, exit code ${details.exitCode})`
      logger.error('[PetWindow]', detail)
      recordRuntimeException('panelRendererGone', detail)
    })

    const query = runtime
      ? {
          control_origin: runtime.controlOrigin,
          api_origin: runtime.apiOrigin,
          control_token: runtime.controlToken,
          ...(runtime.tab ? { tab: runtime.tab } : {}),
        }
      : undefined

    const devServerUrl = resolveTrustedDevServerUrl(process.env['VITE_DEV_SERVER_URL'])
    let rendererUrl: string
    if (devServerUrl) {
      const url = new URL(devServerUrl)
      for (const [key, value] of Object.entries(query ?? {})) {
        url.searchParams.set(key, value)
      }
      rendererUrl = url.toString()
    } else {
      rendererUrl = buildPackagedRendererUrl('index.html', query)
    }
    void window.loadURL(rendererUrl).catch((error: unknown) => {
      if (this.mainWindow !== window) return
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ERR_ABORTED') return
      // The rejected error can contain the renderer URL and its control token.
      const detail = 'Main panel renderer navigation was rejected'
      logger.error('[PetWindow]', detail)
      recordRuntimeException('panelNavigationFailure', detail)
    })

    this.mainWindow.on('closed', () => {
      this.mainWindow = null
      this.rendererReady = false
      this.pendingRendererMessages = []
    })

    this.mainWindow.on('close', (event) => {
      if (this.allowClose) {
        return
      }
      event.preventDefault()
      this.hide()
    })

    return this.mainWindow
  }

  get window(): BrowserWindow | null {
    return this.mainWindow
  }

  send(channel: string, ...args: unknown[]): boolean {
    if (!this.mainWindow) {
      return false
    }
    if (!this.rendererReady) {
      this.pendingRendererMessages.push({ channel, args })
      return true
    }
    this.mainWindow.webContents.send(channel, ...args)
    return true
  }

  show(): void {
    if (!this.mainWindow) return
    this.mainWindow.show()
    this.mainWindow.focus()
  }

  hide(): void {
    this.mainWindow?.hide()
  }

  toggle(): void {
    if (this.mainWindow?.isVisible()) {
      this.hide()
    } else {
      this.show()
    }
  }

  close(): void {
    this.allowClose = true
    this.mainWindow?.close()
  }
}
