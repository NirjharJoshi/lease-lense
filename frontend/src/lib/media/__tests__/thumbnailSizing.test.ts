import { describe, expect, it } from 'vitest'
import { THUMBNAIL_RASTER_BUDGET_BYTES } from '../../../types/upload'
import { calculateThumbnailSize } from '../thumbnailSizing'

describe('calculateThumbnailSize', () => {
  it('shares the decoded-pixel budget across the staged page count', () => {
    const onePage = calculateThumbnailSize(612, 792, 1, true)
    const fifteenPages = calculateThumbnailSize(612, 792, 15, true)

    expect(Math.max(onePage.width, onePage.height)).toBe(1200)
    expect(fifteenPages.width).toBeLessThan(onePage.width)
    expect(fifteenPages.height).toBeLessThan(onePage.height)
    expect(fifteenPages.width * fifteenPages.height * 4 * 15).toBeLessThanOrEqual(
      THUMBNAIL_RASTER_BUDGET_BYTES,
    )
  })

  it('never upscales photos and caps thumbnails at the configured edge', () => {
    expect(calculateThumbnailSize(100, 60, 1)).toMatchObject({ width: 100, height: 60 })
    expect(Math.max(...Object.values(calculateThumbnailSize(4000, 2000, 1)).slice(0, 2))).toBe(1200)
  })

  it('clamps an invalid page count to one and rejects invalid source dimensions', () => {
    expect(calculateThumbnailSize(100, 50, 0)).toMatchObject({ width: 100, height: 50 })
    expect(() => calculateThumbnailSize(0, 50, 1)).toThrow(RangeError)
  })
})
