import { ipcMain, nativeImage, screen } from 'electron'
import type { Display, NativeImage, Rectangle } from 'electron'
import type { ScreenCaptureEncodingOptions } from '../shared/types'
import { logger } from './logger'
import { assertTrustedIpcSender } from './trusted-renderer-url'
import {
  applyBlackPrivacyMasks,
  mapLogicalRegionToPixels,
  normalizeLogicalScreenRegion,
} from './screen-privacy-mask'

interface ScreenCaptureContext {
  captureDisplayPng: (display: Display, displayIndex: number) => Promise<Buffer>
}

const toPngDataUrl = (buf: Buffer): string => `data:image/png;base64,${buf.toString('base64')}`

interface CapturePrivacyContext {
  target: Display
  viewport: Rectangle
}

function applyPrivacyMasksToImage(
  image: NativeImage,
  options: ScreenCaptureEncodingOptions,
  context?: CapturePrivacyContext,
): NativeImage | null {
  if (!context || !Array.isArray(options.privacyMasks) || options.privacyMasks.length === 0) return image
  const imageSize = image.getSize()
  const masks = options.privacyMasks
    .slice(0, 8)
    .map((mask) => normalizeLogicalScreenRegion(mask, context.target.bounds))
    .filter((mask): mask is Rectangle => Boolean(mask))
    .map((mask) => mapLogicalRegionToPixels(mask, context.viewport, imageSize))
    .filter((mask): mask is Rectangle => Boolean(mask))
  if (masks.length === 0) return image

  const maskedBitmap = applyBlackPrivacyMasks(image.toBitmap(), imageSize, masks)
  const maskedImage = nativeImage.createFromBitmap(maskedBitmap, imageSize)
  return maskedImage.isEmpty() ? null : maskedImage
}

function encodeNativeImageDataUrl(
  source: NativeImage,
  options: ScreenCaptureEncodingOptions = {},
  privacyContext?: CapturePrivacyContext,
): string | null {
  const format = options.format === 'jpeg' ? 'jpeg' : 'png'
  let image = source
  const size = image.getSize()
  const maxWidth = Math.max(320, Math.min(1920, Math.round(options.maxWidth ?? size.width)))
  const maxHeight = Math.max(180, Math.min(1080, Math.round(options.maxHeight ?? size.height)))
  const scale = Math.min(1, maxWidth / Math.max(1, size.width), maxHeight / Math.max(1, size.height))
  if (scale < 1) {
    image = image.resize({
      width: Math.max(1, Math.round(size.width * scale)),
      height: Math.max(1, Math.round(size.height * scale)),
      quality: 'good',
    })
    if (image.isEmpty()) return null
  }

  const maskedImage = applyPrivacyMasksToImage(image, options, privacyContext)
  if (!maskedImage) return null
  image = maskedImage

  if (format === 'jpeg') {
    const quality = Math.max(40, Math.min(90, Math.round(options.quality ?? 72)))
    const encoded = image.toJPEG(quality)
    return `data:image/jpeg;base64,${encoded.toString('base64')}`
  }
  return toPngDataUrl(image.toPNG())
}

function encodeScreenCaptureDataUrl(
  buf: Buffer,
  options: ScreenCaptureEncodingOptions = {},
  privacyContext?: CapturePrivacyContext,
): string | null {
  const hasResizeRequest = options.maxWidth !== undefined || options.maxHeight !== undefined
  const hasPrivacyMasks = Array.isArray(options.privacyMasks) && options.privacyMasks.length > 0
  if (options.format !== 'jpeg' && !hasResizeRequest && !hasPrivacyMasks) return toPngDataUrl(buf)

  const image = nativeImage.createFromBuffer(buf)
  if (image.isEmpty()) return null
  return encodeNativeImageDataUrl(image, options, privacyContext)
}

function resolveDisplay(displayIndex?: number): { display: Display; index: number } | null {
  const displays = screen.getAllDisplays()
  const requestedIndex = displayIndex ?? 0
  const index = displays[requestedIndex] ? requestedIndex : 0
  const display = displays[index]
  return display ? { display, index } : null
}

function cropScreenshotToDataUrl(
  buf: Buffer,
  target: Display,
  payload: { x: number; y: number; width: number; height: number } & ScreenCaptureEncodingOptions,
): string | null {
  const image = nativeImage.createFromBuffer(buf)
  if (image.isEmpty()) {
    return null
  }
  const logicalRegion = normalizeLogicalScreenRegion(payload, target.bounds)
  if (!logicalRegion) {
    return null
  }
  const displayViewport = { x: 0, y: 0, width: target.bounds.width, height: target.bounds.height }
  const pixelRegion = mapLogicalRegionToPixels(logicalRegion, displayViewport, image.getSize())
  if (!pixelRegion) return null
  return encodeNativeImageDataUrl(image.crop(pixelRegion), payload, { target, viewport: logicalRegion })
}

export function registerScreenCaptureHandlers(ctx: ScreenCaptureContext): void {
  ipcMain.handle('screen:list-displays', (event) => {
    assertTrustedIpcSender(event)
    const primaryId = screen.getPrimaryDisplay().id
    return screen.getAllDisplays().map((display, index) => ({
      index,
      id: display.id,
      label: display.label || `显示器 ${index + 1}`,
      width: display.bounds.width,
      height: display.bounds.height,
      scaleFactor: display.scaleFactor,
      isPrimary: display.id === primaryId,
    }))
  })

  ipcMain.handle('screen:capture', async (
    event,
    options?: ({ displayIndex?: number } & ScreenCaptureEncodingOptions) | null,
  ) => {
    assertTrustedIpcSender(event)
    try {
      const resolved = resolveDisplay(options?.displayIndex)
      if (!resolved) {
        return null
      }
      const { display: target, index } = resolved
      const buf = await ctx.captureDisplayPng(target, index)
      return encodeScreenCaptureDataUrl(buf, options ?? undefined, {
        target,
        viewport: { x: 0, y: 0, width: target.bounds.width, height: target.bounds.height },
      })
    } catch (error) {
      logger.error('Screenshot failed:', error)
      return null
    }
  })

  ipcMain.handle(
    'screen:capture-region',
    async (
      event,
      payload: {
        displayIndex?: number
        x: number
        y: number
        width: number
        height: number
      } & ScreenCaptureEncodingOptions,
    ) => {
      assertTrustedIpcSender(event)
      try {
        const resolved = resolveDisplay(payload.displayIndex)
        if (!resolved) {
          return null
        }
        const { display: target, index } = resolved
        const buf = await ctx.captureDisplayPng(target, index)
        return cropScreenshotToDataUrl(buf, target, payload)
      } catch (error) {
        logger.error('Region screenshot failed:', error)
        return null
      }
    },
  )

}
