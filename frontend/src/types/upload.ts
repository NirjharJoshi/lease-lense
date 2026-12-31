export const MAX_PAGES = 15
export const MAX_TOTAL_BYTES = 15_728_640
export const THUMBNAIL_MAX_EDGE = 1200
export const THUMBNAIL_RASTER_BUDGET_BYTES = 24 * 1024 * 1024
export const EDITOR_MAX_EDGE = 1600
export const PHOTO_MAX_EDGE = 1800
export const JPEG_QUALITY = 0.85
export const THUMBNAIL_JPEG_QUALITY = 0.9

/** Coordinates are normalized to the inclusive 0.0–1.0 range. */
export interface RedactionBox {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** Lightweight staged-page metadata; the thumbnail URL is caller-owned. */
export interface StagedPageItem {
  /** Stable client-side identifier. */
  readonly id: string
  /** One-based source page number. */
  readonly pageNumber: number
  readonly thumbnailUrl?: string
  readonly redactions: readonly RedactionBox[]
  /** Flattened JPEG override, present only after a PDF page is redacted. */
  readonly overrideBlob?: Blob
}

/** Upload data deliberately excludes Turnstile and SSE transport fields. */
export type PreparedUploadPayload =
  | {
      readonly mode: 'pdf'
      readonly file: File
      readonly pages: readonly StagedPageItem[]
    }
  | {
      readonly mode: 'images'
      /** Prepared image blobs in the intended page order. */
      readonly files: readonly Blob[]
    }

interface PdfOverride {
  readonly pageNumber: number
  readonly blob: Blob
}

function getPdfOverrides(pages: readonly StagedPageItem[]): PdfOverride[] {
  const seenPageNumbers = new Set<number>()
  const overrides: PdfOverride[] = []

  for (const page of pages) {
    if (page.redactions.length === 0) continue

    if (!Number.isInteger(page.pageNumber) || page.pageNumber < 1 || page.pageNumber > MAX_PAGES) {
      throw new RangeError('Redacted PDF page number must be between 1 and 15.')
    }

    if (seenPageNumbers.has(page.pageNumber)) {
      throw new RangeError('A redacted PDF page number can only appear once.')
    }
    seenPageNumbers.add(page.pageNumber)

    if (!page.overrideBlob) {
      throw new Error(`Missing flattened redaction image for page ${page.pageNumber}.`)
    }

    overrides.push({ pageNumber: page.pageNumber, blob: page.overrideBlob })
  }

  return overrides.sort((left, right) => left.pageNumber - right.pageNumber)
}

function getBlobFilename(blob: Blob, fallback: string): string {
  if ('name' in blob && typeof blob.name === 'string' && blob.name.length > 0) {
    return blob.name
  }

  return fallback
}

export function calculatePreparedPayloadBytes(payload: PreparedUploadPayload): number {
  if (payload.mode === 'images') {
    return payload.files.reduce((total, file) => total + file.size, 0)
  }

  return (
    payload.file.size +
    getPdfOverrides(payload.pages).reduce((total, override) => total + override.blob.size, 0)
  )
}

export function buildScanFormData(payload: PreparedUploadPayload): FormData {
  const formData = new FormData()

  if (payload.mode === 'pdf') {
    formData.append('upload_mode', 'pdf')
    formData.append('file', payload.file, payload.file.name)

    for (const { pageNumber, blob } of getPdfOverrides(payload.pages)) {
      formData.append(
        `override_page_${pageNumber}`,
        blob,
        getBlobFilename(blob, `override_page_${pageNumber}.jpg`),
      )
    }

    return formData
  }

  formData.append('upload_mode', 'images')
  payload.files.forEach((file, index) => {
    formData.append('files', file, getBlobFilename(file, `page-${index + 1}.jpg`))
  })

  return formData
}
