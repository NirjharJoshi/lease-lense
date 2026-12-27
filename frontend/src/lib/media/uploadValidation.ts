import { MAX_PAGES, MAX_TOTAL_BYTES } from '../../types/upload'

export type UploadMode = 'pdf' | 'images'

export interface UploadValidationOptions {
  readonly currentMode?: UploadMode | null
  readonly currentPhotoCount?: number
}

export type UploadValidationResult =
  | {
      readonly valid: true
      readonly mode: UploadMode
      readonly files: readonly File[]
    }
  | {
      readonly valid: false
      readonly error: string
    }

type SupportedFileKind = UploadMode | 'image'

const MAX_PHOTO_COUNT = MAX_PAGES
const MAX_PDF_BYTES = MAX_TOTAL_BYTES

function getFileKind(file: File): SupportedFileKind | null {
  const extension = file.name.split('.').pop()?.toLowerCase()
  const extensionKind: SupportedFileKind | null =
    extension === 'pdf'
      ? 'pdf'
      : extension === 'jpg' || extension === 'jpeg' || extension === 'png'
        ? 'image'
        : null
  const mimeKind: SupportedFileKind | null =
    file.type === 'application/pdf'
      ? 'pdf'
      : file.type === 'image/jpeg' || file.type === 'image/png'
        ? 'image'
        : null

  if (file.type && !mimeKind) return null
  if (mimeKind && extensionKind && mimeKind !== extensionKind) return null

  return mimeKind ?? extensionKind
}

/** Validates a single user selection while accounting for already-staged pages. */
export function validateUploadSelection(
  files: readonly File[],
  options: UploadValidationOptions = {},
): UploadValidationResult {
  if (files.length === 0) {
    return { valid: false, error: 'Choose a PDF or at least one JPG/PNG photo.' }
  }

  const kinds = files.map(getFileKind)
  if (kinds.some((kind) => kind === null)) {
    return {
      valid: false,
      error: 'Unsupported file type. Choose a PDF or JPG/PNG photos.',
    }
  }

  const pdfFiles = files.filter((_, index) => kinds[index] === 'pdf')
  const imageFiles = files.filter((_, index) => kinds[index] === 'image')

  if (pdfFiles.length > 0 && imageFiles.length > 0) {
    return {
      valid: false,
      error: 'PDF and photo uploads cannot be mixed. Choose one upload mode.',
    }
  }

  if (pdfFiles.length > 0) {
    if (pdfFiles.length !== 1) {
      return { valid: false, error: 'Choose exactly one PDF file.' }
    }
    if (options.currentMode === 'images') {
      return {
        valid: false,
        error: 'A PDF cannot be added to Photo Mode. Clear the current upload to switch modes.',
      }
    }
    if (options.currentMode === 'pdf') {
      return {
        valid: false,
        error: 'A PDF is already selected. Clear the current upload before choosing another.',
      }
    }
    if (pdfFiles[0].size > MAX_PDF_BYTES) {
      return {
        valid: false,
        error: 'The PDF is larger than 15 MB. Choose a smaller PDF.',
      }
    }

    return { valid: true, mode: 'pdf', files: pdfFiles }
  }

  if (options.currentMode === 'pdf') {
    return {
      valid: false,
      error: 'Photos cannot be added to PDF Mode. Clear the current upload to switch modes.',
    }
  }

  const currentPhotoCount = Math.max(0, options.currentPhotoCount ?? 0)
  if (currentPhotoCount + imageFiles.length > MAX_PHOTO_COUNT) {
    return {
      valid: false,
      error: `You can upload up to ${MAX_PHOTO_COUNT} photos. Remove some photos or choose fewer.`,
    }
  }

  return { valid: true, mode: 'images', files: imageFiles }
}
