import {
  cancelModelResources,
  getModelResourceStatus,
  getModelResourceProgress,
  importSoulxReferenceAudio,
  prepareEmbeddingModel,
  prepareGenieTts,
  prepareModelResources,
  prepareSherpaSenseVoice,
  prepareSherpaStreamingZipformer,
  prepareSoulxModels,
  removeModelResources,
} from '../../resource-manager'
import type { ManagedModelResourceId } from '../../../shared/resource-manager'
import type { HttpRouteHandler } from '../types'
import { parseRequestBody, sendJson } from '../utils'

export const handleSystemResourceRoutes: HttpRouteHandler = async (_req, res, method, url, ctx) => {
  if (method === 'GET' && url.pathname === '/api/system/resources') {
    sendJson(res, 200, getModelResourceStatus(ctx.petModelCatalog))
    return true
  }

  if (method === 'GET' && url.pathname === '/api/system/resources/progress') {
    sendJson(res, 200, getModelResourceProgress())
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/prepare') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[] }>(_req)
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, await prepareModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/cancel') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[] }>(_req)
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, cancelModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/remove') {
    const body = await parseRequestBody<{ resources?: ManagedModelResourceId[]; confirmation?: string }>(_req)
    if (body.confirmation !== 'PERMANENT_REMOVE') {
      sendJson(res, 400, { error: 'PERMANENT_REMOVE confirmation is required' })
      return true
    }
    const resources = Array.isArray(body.resources) ? body.resources.slice(0, 5) : []
    sendJson(res, 200, removeModelResources(resources, ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/soulx/download') {
    sendJson(res, 200, await prepareSoulxModels(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/soulx/reference') {
    sendJson(res, 200, await importSoulxReferenceAudio(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/sherpa/download') {
    sendJson(res, 200, await prepareSherpaSenseVoice(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/sherpa-online/download') {
    sendJson(res, 200, await prepareSherpaStreamingZipformer(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/embedding/prefetch') {
    sendJson(res, 200, await prepareEmbeddingModel(ctx.petModelCatalog))
    return true
  }

  if (method === 'POST' && url.pathname === '/api/system/resources/tts/prefetch') {
    sendJson(res, 200, await prepareGenieTts(ctx.petModelCatalog))
    return true
  }

  return false
}
