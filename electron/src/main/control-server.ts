import http, { type IncomingMessage, type ServerResponse } from 'http'
import path from 'path'
import fs, { createReadStream } from 'fs'
import { timingSafeEqual } from 'node:crypto'
import { type AddressInfo } from 'net'
import { Live2DWindow } from './live2d-window'
import { PetWindow } from './window'
import { PetStateStore } from './pet-state-store'
import { PetModelCatalog } from './pet-model-catalog'
import { type PetControlState } from '../shared/pet-control'
import { logger } from './logger'
import { type PluginRegistry } from './plugin-registry'
import { HttpRequestError, isPathInsideBase, sendJson } from './http/utils'
import { resolvePythonApiOrigin } from './http/python-origin'
import { handlePetRoutes } from './http/routes/pet-routes'
import { handleModelRoutes } from './http/routes/model-routes'
import { handleSystemRoutes } from './http/routes/system-routes'
import { handlePluginRoutes } from './http/routes/plugin-routes'
import { handlePerceptionRoutes } from './http/routes/perception-routes'
import type { AuthorizedPerceptionBridge } from './authorized-perception-bridge'
import { createTransientBackendApiTokenStore, type BackendApiTokenStoreLike } from './backend-api-token-store'
import { ProviderCredentialStore } from './provider-credential-store'
import type { OnboardingReadinessCoordinator } from './onboarding-readiness-coordinator'
import { handleOnboardingRoutes } from './http/routes/onboarding-routes'
import { handleMcpVaultRoutes } from './http/routes/mcp-vault-routes'
import type { McpConfigVault } from './mcp-config-vault'

const parseLocalPort = (value: string | undefined, fallback: number): number => {
  const port = Number.parseInt(String(value || '').trim(), 10)
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : fallback
}

const DEFAULT_PORT = parseLocalPort(process.env['CONTROL_SERVER_PORT'], 38945)
const TRUSTED_PACKAGED_RENDERER_ORIGIN = 'yuizaki-app://renderer'
const CONTROL_CORS_METHODS = 'GET,POST,PUT,PATCH,DELETE,OPTIONS'
const CONTROL_CORS_HEADERS = 'Content-Type, Authorization, x-trace-id, x-yuizaki-backend-token'
const CONTROL_TOKEN_QUERY_PARAM = 'control_token'
const CONTROL_TOKEN_HEADER = 'x-yuizaki-backend-token'

const MIME_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

const escapeHtmlAttribute = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

const injectRuntimeMetadata = (
  html: string,
  metadata: { controlToken: string; controlOrigin: string; apiOrigin: string },
): string => {
  const meta = [
    `<meta name="yuizaki-control-token" content="${escapeHtmlAttribute(metadata.controlToken)}" />`,
    `<meta name="yuizaki-control-origin" content="${escapeHtmlAttribute(metadata.controlOrigin)}" />`,
    `<meta name="yuizaki-api-origin" content="${escapeHtmlAttribute(metadata.apiOrigin)}" />`,
  ].join('')
  return html.includes('</head>')
    ? html.replace('</head>', `${meta}</head>`)
    : `${meta}${html}`
}

const isLoopbackAddress = (address: string | undefined): boolean =>
  address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'

const constantTimeTokenEqual = (provided: string, expected: string): boolean => {
  if (!provided || !expected) return false
  const providedBytes = Buffer.from(provided)
  const expectedBytes = Buffer.from(expected)
  return providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes)
}

const readBearerToken = (value: string | string[] | undefined): string => {
  if (typeof value !== 'string') return ''
  const match = /^Bearer\s+(\S+)$/i.exec(value.trim())
  return match?.[1] || ''
}

/**
 * Control-server API authentication. Query bootstrap is accepted only for a
 * local, no-Origin GET, keeping the existing panel URL bootstrap useful while
 * avoiding token-bearing URLs for cross-origin or mutating requests.
 */
export const isControlRequestAuthorized = (
  req: Pick<IncomingMessage, 'headers' | 'socket' | 'method'>,
  url: URL,
  expectedToken: string,
): boolean => {
  const authorizationToken = readBearerToken(req.headers.authorization)
  const headerToken = typeof req.headers[CONTROL_TOKEN_HEADER] === 'string'
    ? req.headers[CONTROL_TOKEN_HEADER].trim()
    : ''
  const hasOrigin = Boolean(String(req.headers.origin || '').trim())
  const queryToken = !hasOrigin && req.method === 'GET' && isLoopbackAddress(req.socket.remoteAddress)
    ? (url.searchParams.get(CONTROL_TOKEN_QUERY_PARAM)?.trim() || '')
    : ''
  return constantTimeTokenEqual(authorizationToken || headerToken || queryToken, expectedToken)
}

export const isPublicControlPath = (method: string, pathname: string, isPetAssetPath: boolean): boolean =>
  (method === 'GET' && (pathname === '/health' || pathname === '/api/health')) ||
  (method === 'GET' && isPetAssetPath)

export class ControlServer {
  private server: http.Server | null = null
  private port = DEFAULT_PORT
  private perceptionBridge: AuthorizedPerceptionBridge | null = null
  private onboardingCoordinator: OnboardingReadinessCoordinator | null = null
  private pythonProviderEnvironmentUpdater: ((environment: Record<string, string>) => void) | undefined

  constructor(
    private readonly live2dWindow: Live2DWindow,
    private readonly petWindow: PetWindow,
    private readonly petStateStore: PetStateStore,
    private readonly petModelCatalog: PetModelCatalog,
    private readonly pluginRegistry: PluginRegistry,
    private readonly rendererDistDir: string,
    private readonly applyPetStateToRenderer: ((state: PetControlState) => PetControlState) | undefined,
    private readonly providerCredentialStore: ProviderCredentialStore,
    private readonly backendApiTokenStore: BackendApiTokenStoreLike = createTransientBackendApiTokenStore(),
    private readonly hostPerceptionToken: string = '',
    private readonly mcpConfigVault: McpConfigVault | null = null,
    private readonly mcpVaultToken: string = '',
  ) {}

  private readonly rendererRoot = path.resolve(this.rendererDistDir)
  private realRendererRoot: string | null = null
  private indexHtmlTemplate: string | null = null

  private resolveAllowedOrigin(originHeader: string | undefined): string | null {
    const origin = String(originHeader || '').trim()
    if (!origin) {
      return null
    }
    if (origin === TRUSTED_PACKAGED_RENDERER_ORIGIN) {
      return origin
    }
    try {
      const parsed = new URL(origin)
      const isLoopbackHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]'
      const isHttpOrigin = parsed.protocol === 'http:' || parsed.protocol === 'https:'
      return isLoopbackHost && isHttpOrigin && parsed.origin === origin ? origin : null
    } catch {
      return null
    }
  }

  private isPetAssetPath(pathname: string): boolean {
    return pathname.startsWith('/api/pet/assets/live2d/') || pathname.startsWith('/api/pet/assets/vrm/')
  }

  private isRoutedApiPath(pathname: string): boolean {
    return pathname.startsWith('/api/') ||
      pathname === '/health' ||
      pathname.startsWith('/memory/') ||
      pathname.startsWith('/system/') ||
      pathname.startsWith('/v1/')
  }

  get panelUrl(): string {
    return `http://localhost:${this.port}/`
  }

  getControlToken(): string {
    return this.backendApiTokenStore.getBackendApiToken()
  }

  get mcpVaultUrl(): string {
    return `http://127.0.0.1:${this.port}/api/internal/mcp-config-vault`
  }

  setPerceptionBridge(bridge: AuthorizedPerceptionBridge): void {
    this.perceptionBridge = bridge
  }

  setOnboardingCoordinator(coordinator: OnboardingReadinessCoordinator): void {
    this.onboardingCoordinator = coordinator
  }

  setPythonProviderEnvironmentUpdater(updater: (environment: Record<string, string>) => void): void {
    this.pythonProviderEnvironmentUpdater = updater
  }

  authorizePanelUrl(url: URL): URL {
    url.searchParams.set('control_token', this.getControlToken())
    return url
  }

  async start(): Promise<void> {
    if (this.server) {
      return
    }

    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res)
    })

    try {
      await new Promise<void>((resolve, reject) => {
        this.server!.once('error', reject)
        this.server!.listen(DEFAULT_PORT, '127.0.0.1', () => {
          const address = this.server!.address() as AddressInfo
          this.port = address.port
          resolve()
        })
      })
    } catch (error) {
      const failedServer = this.server
      this.server = null
      this.port = DEFAULT_PORT
      try {
        failedServer?.close()
      } catch {
        // The listen failure already contains the actionable error.
      }
      throw error
    }

    this.pluginRegistry.resumeExecutions()

    logger.info(`[ControlServer] listening at ${this.panelUrl}`)
  }

  async stop(): Promise<void> {
    this.pluginRegistry.beginShutdown()
    const activeServer = this.server
    this.server = null
    this.pluginRegistry.cancelAllExecutions()
    const serverClose = activeServer
      ? new Promise<void>((resolve, reject) => {
          activeServer.close((error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
      : Promise.resolve()

    await Promise.all([
      serverClose,
      this.pluginRegistry.waitForExecutionsToSettle(),
    ])
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const method = req.method ?? 'GET'
      const url = new URL(req.url ?? '/', this.panelUrl)
      const isPetAssetPath = this.isPetAssetPath(url.pathname)
      const allowedOrigin = this.resolveAllowedOrigin(req.headers.origin)
      const hasOrigin = Boolean(String(req.headers.origin || '').trim())

      if (method === 'OPTIONS') {
        if (hasOrigin && !allowedOrigin) {
          res.writeHead(403)
          res.end()
          return
        }
        const headers: Record<string, string> = {
          'Access-Control-Allow-Headers': CONTROL_CORS_HEADERS,
          'Access-Control-Allow-Methods': CONTROL_CORS_METHODS,
        }
        if (allowedOrigin) {
          headers['Access-Control-Allow-Origin'] = allowedOrigin
          headers['Vary'] = 'Origin'
        }
        res.writeHead(204, headers)
        res.end()
        return
      }

      if (method === 'GET' && isPetAssetPath) {
        if (hasOrigin && !allowedOrigin) {
          sendJson(res, 403, { error: 'Origin not allowed' })
          return
        }
        if (allowedOrigin) {
          res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
          res.setHeader('Access-Control-Allow-Headers', CONTROL_CORS_HEADERS)
          res.setHeader('Access-Control-Allow-Methods', CONTROL_CORS_METHODS)
          res.setHeader('Vary', 'Origin')
        }
        await this.handleApiRequest(req, res, method, url)
        return
      }

      if (this.isRoutedApiPath(url.pathname)) {
        if (hasOrigin && !allowedOrigin) {
          sendJson(res, 403, { error: 'Origin not allowed' })
          return
        }
        if (allowedOrigin) {
          res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
          res.setHeader('Access-Control-Allow-Headers', CONTROL_CORS_HEADERS)
          res.setHeader('Access-Control-Allow-Methods', CONTROL_CORS_METHODS)
          res.setHeader('Vary', 'Origin')
        }
        // Product contract: ordinary control APIs trust local callers. No-Origin
        // clients and HTTP(S) loopback Origins (any port) need no token; wrong or
        // stale tokens do not change that policy. The backend token is used by
        // the server's Python proxy, not enforced as local API access control.
        // Vault, perception and desktop capabilities retain their own checks.
        await this.handleApiRequest(req, res, method, url)
        return
      }

      if (hasOrigin && !allowedOrigin) {
        sendJson(res, 403, { error: 'Origin not allowed' })
        return
      }
      if (allowedOrigin) {
        res.setHeader('Access-Control-Allow-Origin', allowedOrigin)
        res.setHeader('Access-Control-Allow-Headers', CONTROL_CORS_HEADERS)
        res.setHeader('Access-Control-Allow-Methods', CONTROL_CORS_METHODS)
        res.setHeader('Vary', 'Origin')
      }

      this.serveStaticFile(res, url.pathname)
    } catch (error) {
      if (error instanceof HttpRequestError) {
        sendJson(res, error.statusCode, error.payload)
        return
      }
      logger.error('[ControlServer] request failed:', error)
      sendJson(res, 500, { error: 'Internal server error' })
    }
  }

  private async handleApiRequest(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    url: URL,
  ): Promise<void> {
    if (await handleMcpVaultRoutes(req, res, method, url, this.mcpConfigVault, this.mcpVaultToken)) {
      return
    }
    if (this.onboardingCoordinator && await handleOnboardingRoutes(req, res, method, url, this.onboardingCoordinator)) {
      return
    }
    const routeContext = {
      live2dWindow: this.live2dWindow,
      petWindow: this.petWindow,
      petStateStore: this.petStateStore,
      petModelCatalog: this.petModelCatalog,
      pluginRegistry: this.pluginRegistry,
      backendApiToken: this.getControlToken(),
      backendApiTokenStore: this.backendApiTokenStore,
      providerCredentialStore: this.providerCredentialStore,
      ...(this.pythonProviderEnvironmentUpdater
        ? { updatePythonProviderEnvironment: this.pythonProviderEnvironmentUpdater }
        : {}),
      applyPetStateToRenderer: this.applyPetStateToRenderer,
      applyStateToLive2D: (state: PetControlState) =>
        this.applyPetStateToRenderer ? this.applyPetStateToRenderer(state) : state,
    }

    if (await handleSystemRoutes(req, res, method, url, routeContext)) {
      return
    }

    if (await handlePerceptionRoutes(req, res, method, url, this.perceptionBridge, this.hostPerceptionToken)) {
      return
    }

    if (await handleModelRoutes(req, res, method, url, routeContext)) {
      return
    }

    if (await handlePluginRoutes(req, res, method, url, routeContext)) {
      return
    }

    if (await handlePetRoutes(req, res, method, url, routeContext)) {
      return
    }

    sendJson(res, 404, { error: 'Not found' })
  }

  private serveStaticFile(res: ServerResponse, pathname: string): void {
    const requestedPath = pathname === '/' ? '/index.html' : pathname
    let decodedPath: string
    try {
      decodedPath = decodeURIComponent(requestedPath)
    } catch {
      sendJson(res, 400, { error: 'Invalid path encoding' })
      return
    }

    const rendererRoot = this.rendererRoot
    const realRendererRoot = this.realRendererRoot ?? (() => {
      try {
        const resolved = fs.realpathSync.native(rendererRoot)
        this.realRendererRoot = resolved
        return resolved
      } catch {
        return null
      }
    })()
    if (!realRendererRoot) {
      sendJson(res, 404, { error: 'File not found' })
      return
    }

    const absolutePath = path.resolve(rendererRoot, `.${decodedPath}`)

    if (!isPathInsideBase(rendererRoot, absolutePath)) {
      sendJson(res, 403, { error: 'Forbidden' })
      return
    }

    let filePath = absolutePath
    let fileStat: fs.Stats | null = null
    try {
      fileStat = fs.statSync(filePath)
    } catch {
      // SPA routes fall back to the entry document.
    }
    if (!fileStat?.isFile()) {
      filePath = path.join(rendererRoot, 'index.html')
      try {
        fileStat = fs.statSync(filePath)
      } catch {
        fileStat = null
      }
    }

    if (!fileStat?.isFile()) {
      sendJson(res, 404, { error: 'File not found' })
      return
    }

    let realFilePath: string
    try {
      realFilePath = fs.realpathSync.native(filePath)
    } catch {
      sendJson(res, 404, { error: 'File not found' })
      return
    }

    if (!isPathInsideBase(realRendererRoot, realFilePath)) {
      sendJson(res, 403, { error: 'Forbidden' })
      return
    }

    if (fileStat.isDirectory()) {
      sendJson(res, 404, { error: 'File not found' })
      return
    }

    const extension = path.extname(realFilePath)
    const mimeType = MIME_TYPES[extension] ?? 'application/octet-stream'

    if (extension === '.html' && path.basename(realFilePath).toLowerCase() === 'index.html') {
      this.indexHtmlTemplate ??= fs.readFileSync(realFilePath, 'utf8')
      res.writeHead(200, {
        'Content-Type': mimeType,
        'Cache-Control': 'no-store',
      })
      res.end(injectRuntimeMetadata(this.indexHtmlTemplate, {
        controlToken: this.getControlToken(),
        controlOrigin: this.panelUrl.replace(/\/$/, ''),
        apiOrigin: resolvePythonApiOrigin(),
      }))
      return
    }

    // Vite's content-hashed assets can be reused across page loads. Mutable
    // public files and the HTML bootstrap keep their existing cache behavior.
    const immutableAsset = filePath === absolutePath
      && /^\/assets\/[^/]+-[\w-]{8}\.(?:js|css|png|jpe?g|webp|svg|woff2?)$/i.test(decodedPath)
    res.writeHead(200, {
      'Content-Type': mimeType,
      ...(immutableAsset ? { 'Cache-Control': 'public, max-age=31536000, immutable' } : {}),
    })
    createReadStream(realFilePath).pipe(res)
  }
}
