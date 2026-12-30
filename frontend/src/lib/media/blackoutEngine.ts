import {
  EDITOR_MAX_EDGE,
  JPEG_QUALITY,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_MAX_WIDTH,
  type RedactionBox,
} from '../../types/upload'
import { canvasToJpegBlob, releaseCanvas } from './photoNormalizer'

export interface NormalizedPoint {
  readonly x: number
  readonly y: number
}

export interface PixelRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface BurnedRedactionImage {
  readonly blob: Blob
  readonly thumbnailBlob: Blob
  readonly width: number
  readonly height: number
}

export type BlackoutEngineErrorCode =
  'INVALID_CANVAS_SIZE' | 'CANVAS_CONTEXT_UNAVAILABLE' | 'JPEG_ENCODING_FAILED'

export class BlackoutEngineError extends Error {
  readonly code: BlackoutEngineErrorCode

  constructor(code: BlackoutEngineErrorCode, message: string) {
    super(message)
    this.name = 'BlackoutEngineError'
    this.code = code
  }
}

function clampNormalized(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

export function normalizeRedactionBox(start: NormalizedPoint, end: NormalizedPoint): RedactionBox {
  const startX = clampNormalized(start.x)
  const startY = clampNormalized(start.y)
  const endX = clampNormalized(end.x)
  const endY = clampNormalized(end.y)

  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    w: Math.abs(endX - startX),
    h: Math.abs(endY - startY),
  }
}

export function redactionBoxToPixelRect(
  box: RedactionBox,
  canvasWidth: number,
  canvasHeight: number,
): PixelRect {
  const firstX = clampNormalized(box.x)
  const firstY = clampNormalized(box.y)
  const secondX = clampNormalized(box.x + box.w)
  const secondY = clampNormalized(box.y + box.h)
  const left = Math.floor(Math.min(firstX, secondX) * canvasWidth)
  const top = Math.floor(Math.min(firstY, secondY) * canvasHeight)
  const right = Math.ceil(Math.max(firstX, secondX) * canvasWidth)
  const bottom = Math.ceil(Math.max(firstY, secondY) * canvasHeight)

  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  }
}

function fitThumbnailWithinBounds(width: number, height: number, mode: 'pdf' | 'images') {
  const maxHeight = mode === 'pdf' ? EDITOR_MAX_EDGE : THUMBNAIL_MAX_WIDTH
  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / width, maxHeight / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function encodeJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  try {
    return await canvasToJpegBlob(canvas, quality)
  } catch {
    throw new BlackoutEngineError(
      'JPEG_ENCODING_FAILED',
      'The redacted page could not be encoded as a JPEG.',
    )
  }
}

export async function burnRedactionsToJpeg(
  sourceCanvas: HTMLCanvasElement,
  redactions: readonly RedactionBox[],
  mode: 'pdf' | 'images',
): Promise<BurnedRedactionImage> {
  const { width, height } = sourceCanvas
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    Math.max(width, height) > EDITOR_MAX_EDGE
  ) {
    throw new BlackoutEngineError(
      'INVALID_CANVAS_SIZE',
      `The editor canvas must be between 1px and ${EDITOR_MAX_EDGE}px on each edge.`,
    )
  }

  const burnCanvas = document.createElement('canvas')
  const thumbnailCanvas = document.createElement('canvas')

  try {
    burnCanvas.width = width
    burnCanvas.height = height
    const burnContext = burnCanvas.getContext('2d')
    if (!burnContext) {
      throw new BlackoutEngineError(
        'CANVAS_CONTEXT_UNAVAILABLE',
        'The browser could not create a canvas for redaction.',
      )
    }

    burnContext.drawImage(sourceCanvas, 0, 0)
    burnContext.fillStyle = '#000000'
    for (const box of redactions) {
      const rect = redactionBoxToPixelRect(box, width, height)
      if (rect.width > 0 && rect.height > 0) {
        burnContext.fillRect(rect.x, rect.y, rect.width, rect.height)
      }
    }

    const thumbnailSize = fitThumbnailWithinBounds(width, height, mode)
    thumbnailCanvas.width = thumbnailSize.width
    thumbnailCanvas.height = thumbnailSize.height
    const thumbnailContext = thumbnailCanvas.getContext('2d')
    if (!thumbnailContext) {
      throw new BlackoutEngineError(
        'CANVAS_CONTEXT_UNAVAILABLE',
        'The browser could not create a thumbnail canvas.',
      )
    }
    thumbnailContext.imageSmoothingEnabled = true
    thumbnailContext.imageSmoothingQuality = 'high'
    thumbnailContext.drawImage(burnCanvas, 0, 0, thumbnailSize.width, thumbnailSize.height)

    const [blob, thumbnailBlob] = await Promise.all([
      encodeJpeg(burnCanvas, JPEG_QUALITY),
      encodeJpeg(thumbnailCanvas, THUMBNAIL_JPEG_QUALITY),
    ])

    return { blob, thumbnailBlob, width, height }
  } finally {
    releaseCanvas(burnCanvas)
    releaseCanvas(thumbnailCanvas)
  }
}
