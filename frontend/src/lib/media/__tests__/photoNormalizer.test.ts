import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canvasToJpegBlob,
  createPhotoThumbnail,
  normalizePhoto,
  PhotoNormalizationError,
  releaseCanvas,
} from '../photoNormalizer'

interface EncodingCall {
  readonly width: number
  readonly height: number
  readonly type: string | undefined
  readonly quality: number | undefined
}

function makeCanvas(failOnEncodingCall?: number) {
  const drawImage = vi.fn()
  const context = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    drawImage,
  } as unknown as CanvasRenderingContext2D
  const encodingCalls: EncodingCall[] = []
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toBlob: vi.fn((callback: BlobCallback, type?: string, quality?: number): void => {
      encodingCalls.push({
        width: canvas.width,
        height: canvas.height,
        type,
        quality,
      })
      if (encodingCalls.length === failOnEncodingCall) {
        callback(null)
        return
      }
      callback(new Blob(['jpeg'], { type: type ?? 'image/jpeg' }))
    }),
  } as unknown as HTMLCanvasElement

  vi.spyOn(document, 'createElement').mockReturnValue(canvas)
  return { canvas, context, drawImage, encodingCalls }
}

function makeBitmap(width: number, height: number) {
  const close = vi.fn()
  const bitmap = { width, height, close } as unknown as ImageBitmap
  const createImageBitmapMock = vi.fn(async () => bitmap)
  vi.stubGlobal('createImageBitmap', createImageBitmapMock)
  return { bitmap, close, createImageBitmapMock }
}

function imageBlob(bytes: number[]): Blob {
  const blob = new Blob([new Uint8Array(bytes)])
  const header = Uint8Array.from(bytes.slice(0, 8))
  Object.defineProperty(blob, 'slice', {
    value: () => ({ arrayBuffer: async () => header.buffer as ArrayBuffer }),
  })
  return blob
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('photoNormalizer', () => {
  it.each([
    ['JPEG', [0xff, 0xd8, 0xff]],
    ['PNG', [0x89, 0x50, 0x4e, 0x47]],
  ])('accepts %s magic bytes before decoding', async (_format, bytes) => {
    makeCanvas()
    const { createImageBitmapMock } = makeBitmap(100, 50)

    await expect(normalizePhoto(imageBlob(bytes))).resolves.toMatchObject({
      width: 100,
      height: 50,
    })
    expect(createImageBitmapMock).toHaveBeenCalledOnce()
  })

  it('rejects unsupported file bytes before calling the decoder', async () => {
    makeCanvas()
    const { createImageBitmapMock } = makeBitmap(100, 50)

    await expect(normalizePhoto(imageBlob([0x25, 0x50, 0x44, 0x46]))).rejects.toMatchObject({
      name: 'PhotoNormalizationError',
      code: 'INVALID_IMAGE_FORMAT',
    })
    expect(createImageBitmapMock).not.toHaveBeenCalled()
  })

  it('uses EXIF-aware decoding and proportionally downsizes both JPEG outputs', async () => {
    const { canvas, context, drawImage, encodingCalls } = makeCanvas()
    const { bitmap, close, createImageBitmapMock } = makeBitmap(4000, 2000)

    const result = await normalizePhoto(imageBlob([0xff, 0xd8, 0xff, 0x00]))

    expect(createImageBitmapMock).toHaveBeenCalledWith(expect.any(Blob), {
      imageOrientation: 'from-image',
      resizeQuality: 'high',
    })
    expect(result).toMatchObject({
      width: 1800,
      height: 900,
      thumbnailWidth: 1200,
      thumbnailHeight: 600,
    })
    expect(result.normalizedBlob.type).toBe('image/jpeg')
    expect(result.thumbnailBlob.type).toBe('image/jpeg')
    expect(encodingCalls).toEqual([
      { width: 1800, height: 900, type: 'image/jpeg', quality: 0.85 },
      { width: 1200, height: 600, type: 'image/jpeg', quality: 0.9 },
    ])
    expect(context.imageSmoothingEnabled).toBe(true)
    expect(context.imageSmoothingQuality).toBe('high')
    expect(drawImage).toHaveBeenNthCalledWith(1, bitmap, 0, 0, 1800, 900)
    expect(drawImage).toHaveBeenNthCalledWith(2, bitmap, 0, 0, 1200, 600)
    expect(close).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('reduces photo thumbnails as the staged page count grows', async () => {
    const { canvas, encodingCalls } = makeCanvas()
    const { close } = makeBitmap(4000, 2000)

    const thumbnail = await createPhotoThumbnail(imageBlob([0xff, 0xd8, 0xff, 0x00]), 15)

    expect(thumbnail.type).toBe('image/jpeg')
    expect(encodingCalls).toEqual([{ width: 915, height: 457, type: 'image/jpeg', quality: 0.9 }])
    expect(close).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('does not upscale smaller photos', async () => {
    makeCanvas()
    makeBitmap(100, 60)

    const result = await normalizePhoto(imageBlob([0x89, 0x50, 0x4e, 0x47]))

    expect(result).toMatchObject({
      width: 100,
      height: 60,
      thumbnailWidth: 100,
      thumbnailHeight: 60,
    })
  })

  it('closes the bitmap and releases the canvas when JPEG encoding fails', async () => {
    const { canvas } = makeCanvas(2)
    const { close } = makeBitmap(4000, 2000)

    await expect(normalizePhoto(imageBlob([0xff, 0xd8, 0xff, 0x00]))).rejects.toMatchObject({
      name: 'PhotoNormalizationError',
      code: 'JPEG_ENCODING_FAILED',
    })
    expect(close).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('reports a null canvas encoding result as a typed error', async () => {
    const canvas = {
      toBlob: vi.fn((callback: BlobCallback) => callback(null)),
    } as unknown as HTMLCanvasElement

    await expect(canvasToJpegBlob(canvas, 0.85)).rejects.toBeInstanceOf(PhotoNormalizationError)
  })

  it('releases a canvas by zeroing both dimensions', () => {
    const canvas = { width: 1200, height: 800 } as HTMLCanvasElement

    releaseCanvas(canvas)

    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })
})
