import type { HttpRouteHandler } from '../types'
import { handleSystemBackupRoutes } from './system-backup-routes'
import { handleSystemImportedSkillsRoutes } from './system-imported-skills-routes'
import {
  handleSystemBackendTokenRoutes,
  handleSystemConnectorConfigRoute,
  handleSystemPythonProxyRoutes,
  handleSystemTwitchConfigRoutes,
} from './system-python-proxy-routes'
import { handleSystemResourceRoutes } from './system-resource-routes'
import { handleSystemDiagnosticsRoutes, handleSystemEnvironmentRoute } from './system-runtime-routes'

export {
  isProactivePythonProxyRoute,
  isPythonBlobProxyPath,
  isPythonJsonProxyPath,
  proxyPythonJsonRequest,
  restoreVaultedLlmCredential,
  validatePythonRouteManifest,
} from './system-python-proxy-routes'

export const handleSystemRoutes: HttpRouteHandler = async (req, res, method, url, ctx) => {
  // Keep the local route order, including credential overrides before the Python proxy.
  if (await handleSystemDiagnosticsRoutes(req, res, method, url, ctx)) return true
  if (await handleSystemBackupRoutes(req, res, method, url, ctx)) return true
  if (await handleSystemEnvironmentRoute(req, res, method, url, ctx)) return true
  if (await handleSystemTwitchConfigRoutes(req, res, method, url, ctx)) return true
  if (method === 'GET' && await handleSystemBackendTokenRoutes(req, res, method, url, ctx)) return true
  if (await handleSystemConnectorConfigRoute(req, res, method, url, ctx)) return true
  if (method !== 'DELETE' && await handleSystemImportedSkillsRoutes(req, res, method, url, ctx)) return true
  if (await handleSystemResourceRoutes(req, res, method, url, ctx)) return true
  if (method !== 'GET' && await handleSystemBackendTokenRoutes(req, res, method, url, ctx)) return true
  if (method === 'DELETE' && await handleSystemImportedSkillsRoutes(req, res, method, url, ctx)) return true
  return handleSystemPythonProxyRoutes(req, res, method, url, ctx)
}
