import { JPEG_QUALITY, PHOTO_MAX_EDGE, THUMBNAIL_JPEG_QUALITY } from '../../types/upload'
import { calculateThumbnailSize } from './thumbnailSizing'

export type PhotoNormalizationErrorCode =
  | 'INVALID_IMAGE_FORMAT'
  | 'IMAGE_DECODE_FAILED'
  | 'CANVAS_CONTEXT_UNAVAILABLE'
  | 'JPEG_ENCODING_FAILED'

export class PhotoNormalizationError extends Error {
  readonly code: PhotoNormalizationErrorCode

  constructor(code: PhotoNormalizationErrorCode, message: string) {
    super(message)
    this.name = 'PhotoNormalizationError'
    this.code = code
  }
}

export interface NormalizedPhoto {
  readonly normalizedBlob: Blob
  readonly thumbnailBlob: Blob
  readonly width: number
  readonly height: number
  readonly thumbnailWidth: number
  readonly thumbnailHeight: number
}

const JPEG_MAGIC_BYTES = [0xff, 0xd8, 0xff] as const
const PNG_MAGIC_BYTES = [0x89, 0x50, 0x4e, 0x47] as const

function beginsWith(bytes: Uint8Array, signature: readonly number[]): boolean {
  return signature.every((byte, index) => bytes[index] === byte)
}

async function validateImageMagicBytes(file: Blob): Promise<void> {
  let header: Uint8Array
  try {
    header = new Uint8Array(await file.slice(0, 8).arrayBuffer())
  } catch {
    throw new PhotoNormalizationError(
      'INVALID_IMAGE_FORMAT',
      'The selected file could not be read as a JPEG or PNG image.',
    )
  }

  if (!beginsWith(header, JPEG_MAGIC_BYTES) && !beginsWith(header, PNG_MAGIC_BYTES)) {
    throw new PhotoNormalizationError(
      'INVALID_IMAGE_FORMAT',
      'Only JPEG and PNG photos are supported.',
    )
  }
}

function fitWithinBounds(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number,
  maxHeight: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight)

  return {
    width: Math.max(1, Math.round(sourceWidth * scale)),
    height: Math.max(1, Math.round(sourceHeight * scale)),
  }
}

function get2dContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const context = canvas.getContext('2d')
  if (!context) {
    throw new PhotoNormalizationError(
      'CANVAS_CONTEXT_UNAVAILABLE',
      'The browser could not create a 2D canvas context.',
    )
  }

  return context
}

export function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(
              new PhotoNormalizationError(
                'JPEG_ENCODING_FAILED',
                'The browser could not encode the canvas as JPEG.',
              ),
            )
            return
          }

          resolve(blob)
        },
        'image/jpeg',
        quality,
      )
    } catch {
      reject(
        new PhotoNormalizationError(
          'JPEG_ENCODING_FAILED',
          'The browser could not encode the canvas as JPEG.',
        ),
      )
    }
  })
}

export function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0
  canvas.height = 0
}

interface RenderedThumbnail {
  readonly blob: Blob
  readonly width: number
  readonly height: number
}

async function renderThumbnail(
  bitmap: ImageBitmap,
  pageCount: number,
  canvas: HTMLCanvasElement,
): Promise<RenderedThumbnail> {
  const size = calculateThumbnailSize(bitmap.width, bitmap.height, pageCount)
  canvas.width = size.width
  canvas.height = size.height

  const context = get2dContext(canvas)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, size.width, size.height)

  return {
    blob: await canvasToJpegBlob(canvas, THUMBNAIL_JPEG_QUALITY),
    width: size.width,
    height: size.height,
  }
}

async function decodePhoto(file: Blob): Promise<ImageBitmap> {
  try {
    const bitmap = await createImageBitmap(file, {
      imageOrientation: 'from-image',
      resizeQuality: 'high',
    })
    if (bitmap.width <= 0 || bitmap.height <= 0) {
      bitmap.close()
      throw new Error('Invalid image dimensions.')
    }
    return bitmap
  } catch {
    throw new PhotoNormalizationError(
      'IMAGE_DECODE_FAILED',
      'The selected image could not be decoded.',
    )
  }
}

export async function createPhotoThumbnail(file: Blob, pageCount: number): Promise<Blob> {
  await validateImageMagicBytes(file)

  let bitmap: ImageBitmap | null = null
  let canvas: HTMLCanvasElement | null = null
  try {
    bitmap = await decodePhoto(file)
    canvas = document.createElement('canvas')
    const thumbnail = await renderThumbnail(bitmap, pageCount, canvas)
    return thumbnail.blob
  } finally {
    try {
      bitmap?.close()
    } finally {
      if (canvas) releaseCanvas(canvas)
    }
  }
}

export async function normalizePhoto(file: Blob, pageCount = 1): Promise<NormalizedPhoto> {
  await validateImageMagicBytes(file)

  let bitmap: ImageBitmap | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    bitmap = await decodePhoto(file)
    const normalizedSize = fitWithinBounds(
      bitmap.width,
      bitmap.height,
      PHOTO_MAX_EDGE,
      PHOTO_MAX_EDGE,
    )

    canvas = document.createElement('canvas')
    canvas.width = normalizedSize.width
    canvas.height = normalizedSize.height

    const imageContext = get2dContext(canvas)
    imageContext.imageSmoothingEnabled = true
    imageContext.imageSmoothingQuality = 'high'
    imageContext.drawImage(bitmap, 0, 0, normalizedSize.width, normalizedSize.height)

    const normalizedBlob = await canvasToJpegBlob(canvas, JPEG_QUALITY)
    const thumbnail = await renderThumbnail(bitmap, pageCount, canvas)

    return {
      normalizedBlob,
      thumbnailBlob: thumbnail.blob,
      width: normalizedSize.width,
      height: normalizedSize.height,
      thumbnailWidth: thumbnail.width,
      thumbnailHeight: thumbnail.height,
    }
  } finally {
    try {
      bitmap?.close()
    } finally {
      if (canvas) releaseCanvas(canvas)
    }
  }
}
