import {
  JPEG_QUALITY,
  PHOTO_MAX_EDGE,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_MAX_WIDTH,
} from '../../types/upload'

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

export async function normalizePhoto(file: Blob): Promise<NormalizedPhoto> {
  await validateImageMagicBytes(file)

  let bitmap: ImageBitmap | null = null
  let canvas: HTMLCanvasElement | null = null

  try {
    try {
      bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
        resizeQuality: 'high',
      })
    } catch {
      throw new PhotoNormalizationError(
        'IMAGE_DECODE_FAILED',
        'The selected image could not be decoded.',
      )
    }

    if (bitmap.width <= 0 || bitmap.height <= 0) {
      throw new PhotoNormalizationError(
        'IMAGE_DECODE_FAILED',
        'The selected image has invalid dimensions.',
      )
    }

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

    const thumbnailSize = fitWithinBounds(
      bitmap.width,
      bitmap.height,
      THUMBNAIL_MAX_WIDTH,
      THUMBNAIL_MAX_WIDTH,
    )
    canvas.width = thumbnailSize.width
    canvas.height = thumbnailSize.height

    const thumbnailContext = get2dContext(canvas)
    thumbnailContext.imageSmoothingEnabled = true
    thumbnailContext.imageSmoothingQuality = 'high'
    thumbnailContext.drawImage(bitmap, 0, 0, thumbnailSize.width, thumbnailSize.height)

    const thumbnailBlob = await canvasToJpegBlob(canvas, THUMBNAIL_JPEG_QUALITY)

    return {
      normalizedBlob,
      thumbnailBlob,
      width: normalizedSize.width,
      height: normalizedSize.height,
      thumbnailWidth: thumbnailSize.width,
      thumbnailHeight: thumbnailSize.height,
    }
  } finally {
    try {
      bitmap?.close()
    } finally {
      if (canvas) releaseCanvas(canvas)
    }
  }
}
