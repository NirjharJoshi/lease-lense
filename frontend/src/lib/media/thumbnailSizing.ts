import { MAX_PAGES, THUMBNAIL_MAX_EDGE, THUMBNAIL_RASTER_BUDGET_BYTES } from '../../types/upload'

const RGBA_BYTES_PER_PIXEL = 4

export interface ThumbnailSize {
  readonly width: number
  readonly height: number
  readonly scale: number
}

/**
 * Fits a thumbnail inside both a per-image edge cap and a shared decoded-pixel
 * budget. PDF pages may be upscaled because they are vector-rendered; photos
 * stay at or below their decoded source resolution.
 */
export function calculateThumbnailSize(
  sourceWidth: number,
  sourceHeight: number,
  pageCount: number,
  allowUpscaling = false,
): ThumbnailSize {
  if (
    !Number.isFinite(sourceWidth) ||
    !Number.isFinite(sourceHeight) ||
    sourceWidth <= 0 ||
    sourceHeight <= 0
  ) {
    throw new RangeError('Thumbnail source dimensions must be positive and finite.')
  }

  const requestedPageCount = Number.isFinite(pageCount) ? Math.floor(pageCount) : 1
  const safePageCount = Math.min(MAX_PAGES, Math.max(1, requestedPageCount))
  const pixelsPerThumbnail = THUMBNAIL_RASTER_BUDGET_BYTES / (RGBA_BYTES_PER_PIXEL * safePageCount)
  const pixelBudgetScale = Math.sqrt(pixelsPerThumbnail / (sourceWidth * sourceHeight))
  const edgeScale = THUMBNAIL_MAX_EDGE / Math.max(sourceWidth, sourceHeight)
  const sourceScale = allowUpscaling ? Number.POSITIVE_INFINITY : 1
  const scale = Math.min(edgeScale, pixelBudgetScale, sourceScale)

  return {
    width: Math.max(1, Math.floor(sourceWidth * scale)),
    height: Math.max(1, Math.floor(sourceHeight * scale)),
    scale,
  }
}
