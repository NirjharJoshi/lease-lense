import { describe, expect, it } from 'vitest'
import {
  buildScanFormData,
  calculatePreparedPayloadBytes,
  EDITOR_MAX_EDGE,
  JPEG_QUALITY,
  MAX_PAGES,
  MAX_TOTAL_BYTES,
  PHOTO_MAX_EDGE,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_MAX_EDGE,
  THUMBNAIL_RASTER_BUDGET_BYTES,
  type PreparedUploadPayload,
  type StagedPageItem,
} from '../upload'

const redaction = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } as const

describe('upload contracts', () => {
  it('exports the locked client preprocessing and upload limits', () => {
    expect(MAX_PAGES).toBe(15)
    expect(MAX_TOTAL_BYTES).toBe(15_728_640)
    expect(THUMBNAIL_MAX_EDGE).toBe(1200)
    expect(THUMBNAIL_RASTER_BUDGET_BYTES).toBe(24 * 1024 * 1024)
    expect(EDITOR_MAX_EDGE).toBe(1600)
    expect(PHOTO_MAX_EDGE).toBe(1800)
    expect(JPEG_QUALITY).toBe(0.85)
    expect(THUMBNAIL_JPEG_QUALITY).toBe(0.9)
  })

  it('builds PDF FormData with only redacted 1-based page overrides', () => {
    const pdf = new File(['pdf'], 'lease.pdf', { type: 'application/pdf' })
    const redactedPage = new File(['burned'], 'redacted.jpg', { type: 'image/jpeg' })
    const unusedUnredactedBlob = new File(['stale'], 'stale.jpg', { type: 'image/jpeg' })
    const pages: StagedPageItem[] = [
      {
        id: 'page-2',
        pageNumber: 2,
        redactions: [redaction],
        overrideBlob: redactedPage,
      },
      {
        id: 'page-1',
        pageNumber: 1,
        redactions: [],
        overrideBlob: unusedUnredactedBlob,
      },
    ]
    const payload: PreparedUploadPayload = { mode: 'pdf', file: pdf, pages }

    const formData = buildScanFormData(payload)
    const uploadedPdf = formData.get('file') as File
    const uploadedOverride = formData.get('override_page_2') as File

    expect(formData.get('upload_mode')).toBe('pdf')
    expect(uploadedPdf.name).toBe('lease.pdf')
    expect(uploadedOverride.name).toBe('redacted.jpg')
    expect(formData.has('override_page_1')).toBe(false)
    expect(formData.has('files')).toBe(false)
    expect([...formData.keys()]).toEqual(['upload_mode', 'file', 'override_page_2'])
    expect(calculatePreparedPayloadBytes(payload)).toBe(pdf.size + redactedPage.size)
  })

  it('builds ordered Photo Mode FormData without PDF fields', () => {
    const firstPhoto = new File(['first'], 'first.jpg', { type: 'image/jpeg' })
    const secondPhoto = new File(['second'], 'second.png', { type: 'image/png' })
    const payload: PreparedUploadPayload = {
      mode: 'images',
      files: [firstPhoto, secondPhoto],
    }

    const formData = buildScanFormData(payload)
    const uploadedPhotos = formData.getAll('files') as File[]

    expect(formData.get('upload_mode')).toBe('images')
    expect(uploadedPhotos.map((file) => file.name)).toEqual(['first.jpg', 'second.png'])
    expect(formData.has('file')).toBe(false)
    expect(formData.has('override_page_1')).toBe(false)
    expect(calculatePreparedPayloadBytes(payload)).toBe(firstPhoto.size + secondPhoto.size)
  })

  it('fails closed when a redacted PDF page has no flattened override blob', () => {
    const payload: PreparedUploadPayload = {
      mode: 'pdf',
      file: new File(['pdf'], 'lease.pdf', { type: 'application/pdf' }),
      pages: [{ id: 'page-1', pageNumber: 1, redactions: [redaction] }],
    }

    expect(() => buildScanFormData(payload)).toThrow(
      'Missing flattened redaction image for page 1.',
    )
  })
})
