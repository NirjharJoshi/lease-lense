import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUploadStaging } from '../useUploadStaging'

const {
  mockOpenPdf,
  mockRenderThumbnail,
  mockDestroyPdf,
  mockNormalizePhoto,
  mockCreatePhotoThumbnail,
} = vi.hoisted(() => ({
  mockOpenPdf: vi.fn(),
  mockRenderThumbnail: vi.fn(),
  mockDestroyPdf: vi.fn(),
  mockNormalizePhoto: vi.fn(),
  mockCreatePhotoThumbnail: vi.fn(),
}))

vi.mock('../../lib/media/pdfSession', () => ({
  PdfDocumentSession: { open: mockOpenPdf },
  PdfSessionError: class PdfSessionError extends Error {},
}))

vi.mock('../../lib/media/photoNormalizer', () => ({
  createPhotoThumbnail: mockCreatePhotoThumbnail,
  normalizePhoto: mockNormalizePhoto,
  PhotoNormalizationError: class PhotoNormalizationError extends Error {},
}))

const pdfSession = {
  numPages: 2,
  renderThumbnail: mockRenderThumbnail,
  destroy: mockDestroyPdf,
}

let createObjectUrl: ReturnType<typeof vi.fn>
let revokeObjectUrl: ReturnType<typeof vi.fn>
let originalCreateObjectUrl: PropertyDescriptor | undefined
let originalRevokeObjectUrl: PropertyDescriptor | undefined

function setObjectUrlMocks() {
  originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  let sequence = 0
  createObjectUrl = vi.fn(() => `blob:staging-${++sequence}`)
  revokeObjectUrl = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: createObjectUrl,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: revokeObjectUrl,
  })
}

function restoreObjectUrlMocks() {
  if (originalCreateObjectUrl) {
    Object.defineProperty(URL, 'createObjectURL', originalCreateObjectUrl)
  } else {
    Reflect.deleteProperty(URL, 'createObjectURL')
  }
  if (originalRevokeObjectUrl) {
    Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectUrl)
  } else {
    Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  setObjectUrlMocks()
  mockOpenPdf.mockResolvedValue(pdfSession)
  mockRenderThumbnail.mockResolvedValue(new Blob(['thumbnail'], { type: 'image/jpeg' }))
  mockDestroyPdf.mockResolvedValue(undefined)
  mockCreatePhotoThumbnail.mockResolvedValue(new Blob(['thumbnail'], { type: 'image/jpeg' }))
  mockNormalizePhoto.mockImplementation(async () => ({
    normalizedBlob: new Blob(['normalized-photo'], { type: 'image/jpeg' }),
    thumbnailBlob: new Blob(['thumbnail'], { type: 'image/jpeg' }),
    width: 1200,
    height: 900,
    thumbnailWidth: 240,
    thumbnailHeight: 180,
  }))
})

afterEach(() => {
  cleanup()
  restoreObjectUrlMocks()
})

describe('useUploadStaging', () => {
  it('opens a PDF, lazily creates a tracked thumbnail URL, and clears the PDF session', async () => {
    const { result } = renderHook(() => useUploadStaging())
    const file = new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' })

    act(() => result.current.onFilesAccepted('pdf', [file]))
    await waitFor(() => expect(result.current.preparedPayload?.mode).toBe('pdf'))
    expect(result.current.pages).toHaveLength(2)
    expect(result.current.pages[0].thumbnailUrl).toBeUndefined()

    act(() => result.current.requestThumbnail(1))
    await waitFor(() => expect(result.current.pages[0].thumbnailUrl).toBe('blob:staging-1'))
    expect(mockRenderThumbnail).toHaveBeenCalledWith(1)
    expect(createObjectUrl).toHaveBeenCalledTimes(1)

    await act(async () => result.current.clearStaging())
    expect(result.current.preparedPayload).toBeNull()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:staging-1')
    expect(mockDestroyPdf).toHaveBeenCalledOnce()
  })

  it('restores the original PDF thumbnail when all saved redactions are undone', async () => {
    const initialThumbnail = new Blob(['initial thumbnail'], { type: 'image/jpeg' })
    const redactedThumbnail = new Blob(['redacted thumbnail'], { type: 'image/jpeg' })
    const restoredThumbnail = new Blob(['restored PDF thumbnail'], { type: 'image/jpeg' })
    mockRenderThumbnail.mockResolvedValueOnce(initialThumbnail)
    const { result } = renderHook(() => useUploadStaging())
    const file = new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' })

    act(() => result.current.onFilesAccepted('pdf', [file]))
    await waitFor(() => expect(result.current.mode).toBe('pdf'))
    act(() => result.current.requestThumbnail(1))
    await waitFor(() => expect(result.current.pages[0].thumbnailUrl).toBe('blob:staging-1'))

    await act(async () =>
      result.current.saveRedaction({
        mode: 'pdf',
        pageNumber: 1,
        redactions: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4 }],
        flattenedBlob: new Blob(['redacted override'], { type: 'image/jpeg' }),
        thumbnailBlob: redactedThumbnail,
      }),
    )
    expect(result.current.pages[0]).toMatchObject({
      isRedacted: true,
      thumbnailUrl: 'blob:staging-2',
    })

    mockRenderThumbnail.mockResolvedValueOnce(restoredThumbnail)
    await act(async () =>
      result.current.saveRedaction({
        mode: 'pdf',
        pageNumber: 1,
        redactions: [],
        flattenedBlob: new Blob(['unused clean override'], { type: 'image/jpeg' }),
        thumbnailBlob: new Blob(['editor thumbnail'], { type: 'image/jpeg' }),
      }),
    )

    expect(mockRenderThumbnail).toHaveBeenNthCalledWith(2, 1)
    expect(createObjectUrl).toHaveBeenLastCalledWith(restoredThumbnail)
    expect(result.current.pages[0]).toMatchObject({
      isRedacted: false,
      redactions: [],
      thumbnailUrl: 'blob:staging-3',
    })
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:staging-2')
  })

  it('uses normalized photo blobs and rejects a prepared payload over 15 MB', async () => {
    const { result } = renderHook(() => useUploadStaging())
    const file = new File(['raw'], 'page.jpg', { type: 'image/jpeg' })
    const oversizedBlob = new Blob([new Uint8Array(15_728_641)], { type: 'image/jpeg' })
    mockNormalizePhoto.mockResolvedValueOnce({
      normalizedBlob: oversizedBlob,
      thumbnailBlob: new Blob(['thumbnail'], { type: 'image/jpeg' }),
      width: 1800,
      height: 1200,
      thumbnailWidth: 240,
      thumbnailHeight: 160,
    })

    act(() => result.current.onFilesAccepted('images', [file]))
    await waitFor(() => expect(result.current.error).toMatch(/larger than 15 MB/i))
    expect(result.current.mode).toBeNull()
    expect(result.current.preparedPayload).toBeNull()
    expect(createObjectUrl).not.toHaveBeenCalled()
  })

  it('reallocates the thumbnail budget when more photos are added', async () => {
    const { result } = renderHook(() => useUploadStaging())
    const firstPhoto = new File(['first'], 'first.jpg', { type: 'image/jpeg' })
    const secondPhoto = new File(['second'], 'second.jpg', { type: 'image/jpeg' })

    act(() => result.current.onFilesAccepted('images', [firstPhoto]))
    await waitFor(() => expect(result.current.mode).toBe('images'))
    const originalSourceBlob =
      result.current.pages[0]?.mode === 'images' ? result.current.pages[0].sourceBlob : undefined

    act(() => result.current.onFilesAccepted('images', [secondPhoto]))
    await waitFor(() => expect(result.current.pages).toHaveLength(2))

    expect(mockNormalizePhoto).toHaveBeenNthCalledWith(1, firstPhoto, 1)
    expect(mockNormalizePhoto).toHaveBeenNthCalledWith(2, secondPhoto, 2)
    expect(mockCreatePhotoThumbnail).toHaveBeenCalledWith(originalSourceBlob, 2)
    expect(result.current.thumbnailBudgetPageCount).toBe(2)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:staging-1')
  })

  it('does not expose an empty Photo Mode payload after removing the final page', async () => {
    const { result } = renderHook(() => useUploadStaging())
    const file = new File(['raw'], 'page.jpg', { type: 'image/jpeg' })

    act(() => result.current.onFilesAccepted('images', [file]))
    await waitFor(() => expect(result.current.mode).toBe('images'))
    expect(result.current.preparedPayload?.mode).toBe('images')

    act(() => result.current.removePage(1))
    expect(result.current.pages).toHaveLength(0)
    expect(result.current.preparedPayload).toBeNull()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:staging-1')
  })

  it('revokes tracked thumbnail URLs and destroys the PDF session on unmount', async () => {
    const { result, unmount } = renderHook(() => useUploadStaging())
    const file = new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' })

    act(() => result.current.onFilesAccepted('pdf', [file]))
    await waitFor(() => expect(result.current.mode).toBe('pdf'))
    act(() => result.current.requestThumbnail(1))
    await waitFor(() => expect(result.current.pages[0].thumbnailUrl).toBe('blob:staging-1'))

    unmount()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:staging-1')
    expect(mockDestroyPdf).toHaveBeenCalledOnce()
  })
})
