import fs from 'node:fs'
import path from 'node:path'
import { logger } from './logger'

const getRendererLogPath = (): string =>
  path.join(__dirname, '../../live2d-renderer.log')

let rendererLogBuffer = ''
let rendererLogDroppedEntries = 0
let rendererLogFlushTimer: NodeJS.Timeout | null = null
let rendererLogWriteActive = false
let rendererLogDirectoryReady: Promise<void> | null = null
const RENDERER_LOG_FLUSH_DELAY_MS = 100
const RENDERER_LOG_BUFFER_LIMIT = 256 * 1024

const ensureRendererLogDirectory = (): Promise<void> => {
  if (rendererLogDirectoryReady) return rendererLogDirectoryReady
  const ready = fs.promises
    .mkdir(path.dirname(getRendererLogPath()), { recursive: true })
    .then(() => undefined)
    .catch((error) => {
      rendererLogDirectoryReady = null
      throw error
    })
  rendererLogDirectoryReady = ready
  return ready
}

const scheduleRendererLogFlush = (): void => {
  if (rendererLogFlushTimer || rendererLogWriteActive) return
  rendererLogFlushTimer = setTimeout(flushRendererLog, RENDERER_LOG_FLUSH_DELAY_MS)
}

const flushRendererLog = (): void => {
  if (rendererLogFlushTimer) clearTimeout(rendererLogFlushTimer)
  rendererLogFlushTimer = null
  if (rendererLogWriteActive || (!rendererLogBuffer && rendererLogDroppedEntries === 0)) return

  const dropped = rendererLogDroppedEntries
  const content = `${dropped > 0 ? `[renderer-log] dropped ${dropped} entries while the log writer was busy\n` : ''}${rendererLogBuffer}`
  rendererLogBuffer = ''
  rendererLogDroppedEntries = 0
  rendererLogWriteActive = true

  void ensureRendererLogDirectory()
    .then(() => fs.promises.appendFile(getRendererLogPath(), content, 'utf8'))
    .catch((error) => logger.warn('[Live2DWindow] renderer log write failed:', error))
    .finally(() => {
      rendererLogWriteActive = false
      if (rendererLogBuffer || rendererLogDroppedEntries > 0) scheduleRendererLogFlush()
    })
}

export const writeRendererLog = (message: string, payload?: unknown): void => {
  const prefix = `[${new Date().toISOString()}] ${message}`
  const entry = payload === undefined
    ? `${prefix}\n`
    : `${prefix} ${JSON.stringify(payload, null, 2)}\n`

  if (rendererLogBuffer.length + entry.length <= RENDERER_LOG_BUFFER_LIMIT) {
    rendererLogBuffer += entry
  } else {
    rendererLogDroppedEntries += 1
  }
  scheduleRendererLogFlush()
}

type RendererConsoleLevel = 'debug' | 'info' | 'warning' | 'error'

export const normalizeRendererConsoleLevel = (level: unknown): RendererConsoleLevel => {
  if (typeof level === 'number') {
    if (level <= 0) return 'debug'
    if (level === 2) return 'warning'
    if (level >= 3) return 'error'
    return 'info'
  }

  const value = String(level ?? 'info').toLowerCase()
  if (value === 'verbose' || value === 'debug') return 'debug'
  if (value === 'warning' || value === 'warn') return 'warning'
  if (value === 'error') return 'error'
  return 'info'
}

export const logRendererConsoleMessage = (
  level: unknown,
  message: string,
  sourceId: string,
  lineNumber: number,
): void => {
  const levelName = normalizeRendererConsoleLevel(level)
  const line = `[Live2DRenderer:${levelName}] ${message} (${sourceId}:${lineNumber})`
  if (levelName === 'error') {
    logger.error(line)
    return
  }
  if (levelName === 'warning') {
    logger.warn(line)
    return
  }
  logger.info(line)
}
