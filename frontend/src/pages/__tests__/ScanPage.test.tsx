import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScanPage } from '../ScanPage'
import type { BackendWarmupStatus } from '../../hooks/useBackendWarmup'
import type { PreparedUploadPayload } from '../../types/upload'

const {
  mockOpenPdf,
  mockRenderThumbnail,
  mockDestroyPdf,
  mockNormalizePhoto,
  mockCreatePhotoThumbnail,
  mockTurnstileExecute,
  mockTurnstileReset,
  mockStreamLeaseScan,
} = vi.hoisted(() => ({
  mockOpenPdf: vi.fn(),
  mockRenderThumbnail: vi.fn(),
  mockDestroyPdf: vi.fn(),
  mockNormalizePhoto: vi.fn(),
  mockCreatePhotoThumbnail: vi.fn(),
  mockTurnstileExecute: vi.fn(),
  mockTurnstileReset: vi.fn(),
  mockStreamLeaseScan: vi.fn(),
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

vi.mock('../../components/security/TurnstileShield', async () => {
  const React = await import('react')
  return {
    TurnstileShield: React.forwardRef(function MockTurnstileShield(_props, ref) {
      React.useImperativeHandle(ref, () => ({
        executeToken: mockTurnstileExecute,
        reset: mockTurnstileReset,
      }))
      return React.createElement('div', { 'data-testid': 'turnstile-shield' })
    }),
  }
})

vi.mock('../../services/scanStreamClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/scanStreamClient')>()
  return { ...actual, streamLeaseScan: mockStreamLeaseScan }
})

vi.mock('../../components/redaction/BlackoutEditorModal', () => ({
  BlackoutEditorModal: (props: {
    readonly isOpen: boolean
    readonly mode: 'pdf' | 'images'
    readonly pageNumber: number
    readonly onSave: (result: {
      readonly mode: 'pdf' | 'images'
      readonly pageNumber: number
      readonly redactions: readonly {
        readonly x: number
        readonly y: number
        readonly w: number
        readonly h: number
      }[]
      readonly flattenedBlob: Blob
      readonly thumbnailBlob: Blob
    }) => void | Promise<void>
  }) =>
    props.isOpen ? (
      <button
        onClick={() =>
          void props.onSave({
            mode: props.mode,
            pageNumber: props.pageNumber,
            redactions: [{ x: 0.1, y: 0.2, w: 0.25, h: 0.15 }],
            flattenedBlob: new Blob(['black-pixels'], { type: 'image/jpeg' }),
            thumbnailBlob: new Blob(['redacted-thumbnail'], { type: 'image/jpeg' }),
          })
        }
        type="button"
      >
        Save fixture redaction
      </button>
    ) : null,
}))

const pdfSession = {
  numPages: 2,
  renderThumbnail: mockRenderThumbnail,
  destroy: mockDestroyPdf,
}

const VALID_REPORT = {
  schema_version: '1.0.0',
  scan_id: '123e4567-e89b-12d3-a456-426614174000',
  scanned_at: '2025-01-01T00:00:00Z',
  overall_confidence: 'high',
  page_summary: {
    total_uploaded: 1,
    analyzed_lease_pages: 1,
    digital_text_pages: 1,
    vision_image_pages: 0,
    client_redacted_pages: 0,
    skipped_pages_count: 0,
  },
  skipped_pages: [],
  handwriting_warnings: [],
  findings: [],
  negotiation_edits: [],
  outreach_drafts: null,
  pii_redactions_applied: 0,
  legal_disclaimer: 'Informational review only, not legal advice.',
} as const

let createObjectUrl: ReturnType<typeof vi.fn>
let revokeObjectUrl: ReturnType<typeof vi.fn>
let scrollIntoView: ReturnType<typeof vi.fn>
let originalCreateObjectUrl: PropertyDescriptor | undefined
let originalRevokeObjectUrl: PropertyDescriptor | undefined
let originalScrollIntoView: PropertyDescriptor | undefined
function setBrowserMocks() {
  originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  let sequence = 0
  createObjectUrl = vi.fn(() => `blob:scan-page-${++sequence}`)
  revokeObjectUrl = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectUrl })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectUrl })
  originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  scrollIntoView = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  })

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root: Element | Document | null = null
    readonly rootMargin = '0px'
    readonly thresholds = [0]

    constructor(private readonly callback: IntersectionObserverCallback) {}

    observe(target: Element): void {
      const bounds = target.getBoundingClientRect()
      this.callback(
        [
          {
            boundingClientRect: bounds,
            intersectionRatio: 1,
            intersectionRect: bounds,
            isIntersecting: true,
            rootBounds: null,
            target,
            time: performance.now(),
          },
        ],
        this,
      )
    }

    disconnect(): void {}
    unobserve(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
}

function restoreBrowserMocks() {
  vi.unstubAllGlobals()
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
  if (originalScrollIntoView) {
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  }
}

function TestOutlet({ status }: { readonly status: BackendWarmupStatus }) {
  return <Outlet context={{ status, health: null, retryWarmup: vi.fn() }} />
}

function renderScanPage(
  props: {
    readonly onReadyToScan?: (payload: PreparedUploadPayload) => void
    readonly backendStatus?: BackendWarmupStatus
  } = {},
) {
  const { backendStatus = 'ready', ...scanPageProps } = props

  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route element={<TestOutlet status={backendStatus} />}>
          <Route index element={<ScanPage {...scanPageProps} />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

function getFileInput(): HTMLInputElement {
  const input = screen.getByLabelText('Choose lease PDF or JPG/PNG photos')
  if (!(input instanceof HTMLInputElement)) throw new Error('Expected a file input.')
  return input
}

function getLatestPayload(onReadyToScan: ReturnType<typeof vi.fn>): PreparedUploadPayload {
  const latest = onReadyToScan.mock.lastCall?.[0] as PreparedUploadPayload | undefined
  if (!latest) throw new Error('Expected a prepared upload payload.')
  return latest
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  setBrowserMocks()
  mockOpenPdf.mockResolvedValue(pdfSession)
  mockRenderThumbnail.mockResolvedValue(new Blob(['pdf-thumbnail'], { type: 'image/jpeg' }))
  mockDestroyPdf.mockResolvedValue(undefined)
  mockTurnstileExecute.mockResolvedValue('fresh-turnstile-token')
  mockStreamLeaseScan.mockResolvedValue(VALID_REPORT)
  mockCreatePhotoThumbnail.mockResolvedValue(new Blob(['photo-thumbnail'], { type: 'image/jpeg' }))
  mockNormalizePhoto.mockImplementation(async () => ({
    normalizedBlob: new Blob(['normalized-photo'], { type: 'image/jpeg' }),
    thumbnailBlob: new Blob(['photo-thumbnail'], { type: 'image/jpeg' }),
    width: 1200,
    height: 900,
    thumbnailWidth: 240,
    thumbnailHeight: 180,
  }))
})

afterEach(() => {
  cleanup()
  restoreBrowserMocks()
})

describe('ScanPage upload workspace', () => {
  it('keeps scanning disabled and explains the wait while the backend is waking', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderScanPage({ backendStatus: 'waking' })

    await user.upload(getFileInput(), new File(['photo'], 'page.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText('Preview of page 1')

    const scanButton = screen.getByRole('button', { name: 'Review my lease' })
    expect((scanButton as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Your review is getting ready/)).toBeTruthy()
    expect(scanButton.getAttribute('aria-describedby')).toBe('scan-backend-wait-note')
    expect(mockTurnstileExecute).not.toHaveBeenCalled()
  })

  it('stages a PDF, lazily renders its thumbnail, and sends only the redacted page override', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onReadyToScan = vi.fn()
    renderScanPage({ onReadyToScan })

    await user.upload(
      getFileInput(),
      new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' }),
    )
    await screen.findByAltText('Preview of page 1')
    expect(mockRenderThumbnail).toHaveBeenCalledWith(1)
    expect(screen.queryByRole('region', { name: 'Lease upload' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Upload your lease' })).toBeNull()
    expect(screen.queryByText(/Choose one PDF or up to 15 JPG\/PNG photos/)).toBeNull()
    const reviewHeading = screen.getByRole('heading', { name: 'Review pages' })
    expect(reviewHeading.className).toContain('text-lg')
    expect(reviewHeading.className).toContain('text-slate-950')
    expect(screen.getAllByRole('heading', { name: 'Review pages' })).toHaveLength(1)
    const pageList = screen
      .getByRole('region', { name: 'Uploaded lease pages' })
      .querySelector('ol')
    expect(pageList?.classList.contains('grid-cols-1')).toBe(true)
    expect(pageList?.classList.contains('overflow-x-auto')).toBe(false)
    expect(screen.getByRole('button', { name: 'Clear upload' })).toBeTruthy()

    const pageOne = screen.getByRole('article', { name: 'Page 1' })
    await user.click(
      within(pageOne).getByRole('button', { name: 'Cover personal details on page 1' }),
    )
    await user.click(screen.getByRole('button', { name: 'Save fixture redaction' }))

    await waitFor(() => {
      const payload = getLatestPayload(onReadyToScan)
      expect(payload.mode).toBe('pdf')
      if (payload.mode !== 'pdf') throw new Error('Expected PDF mode.')
      expect(
        payload.pages.filter((page) => page.overrideBlob).map((page) => page.pageNumber),
      ).toEqual([1])
    })
    expect(screen.getByText(/Upload size:/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review my lease' })).toBeTruthy()
  })

  it('shows preparation and privacy details in an accessible dismissible popover', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderScanPage()

    const infoButton = screen.getByRole('button', { name: 'Privacy details' })
    expect(infoButton.getAttribute('aria-expanded')).toBe('false')
    await user.click(infoButton)
    expect(infoButton.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('region', { name: 'How your lease is handled' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Read full privacy details' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Review my lease' })).toBeTruthy()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'How your lease is handled' })).toBeNull()
    expect(infoButton.getAttribute('aria-expanded')).toBe('false')

    await user.click(infoButton)
    await user.click(screen.getByRole('heading', { name: 'Prepare your lease for review' }))
    expect(screen.queryByRole('region', { name: 'How your lease is handled' })).toBeNull()
  })

  it('replaces the normalized photo blob after blackout redaction', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onReadyToScan = vi.fn()
    renderScanPage({ onReadyToScan })

    await user.upload(getFileInput(), new File(['raw-photo'], 'page.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText('Preview of page 1')
    expect(screen.getByRole('button', { name: 'Add More Photos' })).toBeTruthy()
    const initialPayload = getLatestPayload(onReadyToScan)
    if (initialPayload.mode !== 'images') throw new Error('Expected Photo Mode.')
    const normalizedBlob = initialPayload.files[0]

    const pageOne = screen.getByRole('article', { name: 'Page 1' })
    await user.click(
      within(pageOne).getByRole('button', { name: 'Cover personal details on page 1' }),
    )
    await user.click(screen.getByRole('button', { name: 'Save fixture redaction' }))

    await waitFor(async () => {
      const payload = getLatestPayload(onReadyToScan)
      expect(payload.mode).toBe('images')
      if (payload.mode !== 'images') throw new Error('Expected Photo Mode.')
      expect(payload.files[0]).not.toBe(normalizedBlob)
      expect(payload.files[0].size).toBe(new Blob(['black-pixels']).size)
    })
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:scan-page-1')
  })

  it('revokes every generated thumbnail URL and destroys the PDF session on clear and unmount', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const { unmount } = renderScanPage()
    await user.upload(
      getFileInput(),
      new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' }),
    )
    await screen.findByAltText('Preview of page 1')
    expect(screen.queryByRole('region', { name: 'Lease upload' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Clear upload' }))
    await waitFor(() => expect(mockDestroyPdf).toHaveBeenCalledTimes(1))
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:scan-page-1')
    expect(screen.queryByRole('heading', { name: 'Review pages' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Lease upload' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Upload your lease' })).toBeTruthy()
    expect(screen.getByText(/Choose one PDF or up to 15 JPG\/PNG photos/)).toBeTruthy()

    await user.upload(
      getFileInput(),
      new File(['%PDF-1.7'], 'lease-again.pdf', { type: 'application/pdf' }),
    )
    await screen.findByAltText('Preview of page 1')
    unmount()

    expect(mockDestroyPdf).toHaveBeenCalledTimes(2)
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:scan-page-2')
  })

  it('submits a prepared lease, renders the results workspace, and persists the report', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderScanPage()

    await user.upload(getFileInput(), new File(['photo'], 'page.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText('Preview of page 1')
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))

    await screen.findByRole('heading', { name: 'Your review results' })
    expect(mockTurnstileExecute).toHaveBeenCalledOnce()
    expect(mockStreamLeaseScan).toHaveBeenCalledWith(
      expect.objectContaining({ turnstileToken: 'fresh-turnstile-token' }),
    )
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
    expect(window.sessionStorage.getItem('rrs_active_report_v1')).not.toBeNull()
    expect(window.sessionStorage.getItem('rrs_scan_activity_v1')).not.toBeNull()
    const activityRegion = screen.getByRole('region', { name: 'Lease review activity' })
    const activityToggle = within(activityRegion).getByRole('button', { name: /Review activity/ })
    expect(activityToggle.getAttribute('aria-expanded')).toBe('false')
    await waitFor(
      () => {
        expect(activityToggle.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(
          screen.getByRole('heading', { name: 'Points to review' }),
        )
      },
      { timeout: 2_000 },
    )
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    expect(screen.getByRole('button', { name: 'Download Report JSON' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear Scan' })).toBeTruthy()
  })

  it('cancels the active SSE scan and resets Turnstile after the stream exits', async () => {
    const user = userEvent.setup({ applyAccept: false })
    mockStreamLeaseScan.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted.', 'AbortError')))
        }),
    )
    renderScanPage()

    await user.upload(getFileInput(), new File(['photo'], 'page.jpg', { type: 'image/jpeg' }))
    await screen.findByAltText('Preview of page 1')
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))
    await waitFor(() => expect(mockStreamLeaseScan).toHaveBeenCalledOnce())
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    const liveActivityToggle = screen.getByRole('button', { name: /Review activity/ })
    expect(liveActivityToggle.getAttribute('aria-expanded')).toBe('true')

    const options = mockStreamLeaseScan.mock.calls[0]?.[0] as { signal: AbortSignal }
    await user.click(screen.getByRole('button', { name: 'Cancel review' }))

    await waitFor(() => expect(options.signal.aborted).toBe(true))
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Lease review progress' })).toBeNull(),
    )
    const cancelledActivityToggle = screen.getByRole('button', { name: /Review activity/ })
    expect(cancelledActivityToggle.getAttribute('aria-expanded')).toBe('true')
    expect(JSON.parse(window.sessionStorage.getItem('rrs_scan_activity_v1') ?? 'null').status).toBe(
      'cancelled',
    )
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Review my lease' })).toBeTruthy()
  })

  it('hydrates a saved report and clears storage, upload resources, state, and Turnstile together', async () => {
    const user = userEvent.setup({ applyAccept: false })
    window.sessionStorage.setItem('rrs_active_report_v1', JSON.stringify(VALID_REPORT))
    renderScanPage()

    await screen.findByRole('heading', { name: 'Your review results' })
    await user.upload(
      getFileInput(),
      new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' }),
    )
    await screen.findByAltText('Preview of page 1')
    await user.click(screen.getByRole('button', { name: 'Clear Scan' }))

    await waitFor(() => expect(mockDestroyPdf).toHaveBeenCalledOnce())
    expect(window.sessionStorage.getItem('rrs_active_report_v1')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Your review results' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Review pages' })).toBeNull()
    expect(revokeObjectUrl).toHaveBeenCalledWith('blob:scan-page-1')
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
  })
})
