import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScanPage } from '../ScanPage'
import { ScanReportSchema } from '../../schemas/scanReport'

const { mockNormalizePhoto, mockCreatePhotoThumbnail, mockTurnstileExecute, mockTurnstileReset } =
  vi.hoisted(() => ({
    mockNormalizePhoto: vi.fn(),
    mockCreatePhotoThumbnail: vi.fn(),
    mockTurnstileExecute: vi.fn(),
    mockTurnstileReset: vi.fn(),
  }))

vi.mock('../../lib/media/pdfSession', () => ({
  PdfDocumentSession: { open: vi.fn() },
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

const goldenFixturesDirectory = resolve(process.cwd(), '..', 'contracts', 'golden')
type UserEvent = ReturnType<typeof userEvent.setup>

function readGoldenReport(fileName: string): unknown {
  return JSON.parse(readFileSync(resolve(goldenFixturesDirectory, fileName), 'utf8')) as unknown
}

function eventFrame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function responseFromSseText(text: string): Response {
  const encoded = new TextEncoder().encode(text)
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded)
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )
}

interface ControlledSseResponse {
  readonly response: Response
  push(text: string): void
  close(): void
}

function createControlledSseResponse(signal?: AbortSignal | null): ControlledSseResponse {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(streamController) {
        controller = streamController
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )
  const rejectOnAbort = () => {
    try {
      controller.error(new DOMException('The scan request was aborted.', 'AbortError'))
    } catch {
      // The stream may already have closed after a terminal event.
    }
  }
  signal?.addEventListener('abort', rejectOnAbort, { once: true })

  return {
    response,
    push(text) {
      const encoded = new TextEncoder().encode(text)
      const midpoint = Math.max(1, Math.floor(encoded.length / 2))
      controller.enqueue(encoded.slice(0, midpoint))
      if (midpoint < encoded.length) controller.enqueue(encoded.slice(midpoint))
    },
    close() {
      controller.close()
      signal?.removeEventListener('abort', rejectOnAbort)
    },
  }
}

function TestOutlet() {
  return <Outlet context={{ status: 'ready' }} />
}

function renderScanPage() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route element={<TestOutlet />}>
          <Route index element={<ScanPage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

async function stageSyntheticPhoto(user: UserEvent): Promise<void> {
  const input = screen.getByLabelText('Choose lease PDF or JPG/PNG photos')
  if (!(input instanceof HTMLInputElement)) throw new Error('Expected a file input.')
  await user.upload(input, new File(['synthetic lease page'], 'page.jpg', { type: 'image/jpeg' }))
  await screen.findByAltText('Preview of page 1')
}

const progressEvents = [
  {
    event: 'validating',
    payload: { stage: 'validating', message: 'Checking the upload.', total_pages: 1 },
    visibleText: 'Checking your file. 1 page ready for review.',
  },
  {
    event: 'extracting',
    payload: {
      stage: 'extracting',
      message: 'Extracting page content.',
      pages_processed: 1,
      text_pages: 1,
      vision_pages: 0,
    },
    visibleText: 'Getting 1 page ready for review.',
  },
  {
    event: 'triaging_pages',
    payload: {
      stage: 'triaging_pages',
      message: 'Checking lease pages.',
      valid_pages: 1,
      skipped_pages: 0,
      page_decisions: [{ page_number: 1, outcome: 'kept', reason: null }],
    },
    visibleText: '1 page will be reviewed; 0 will not be included.',
  },
  {
    event: 'analyzing_clauses',
    payload: { stage: 'analyzing_clauses', message: 'Analyzing clauses.' },
    visibleText: 'Reviewing lease terms for points to discuss.',
  },
  {
    event: 'verifying_quotes',
    payload: { stage: 'verifying_quotes', message: 'Verifying quoted clauses.' },
    visibleText: 'Checking quoted wording against the original pages.',
  },
] as const

let originalCreateObjectUrl: PropertyDescriptor | undefined
let originalRevokeObjectUrl: PropertyDescriptor | undefined
let createdObjectUrls: string[]
let revokedObjectUrls: string[]
let objectUrlSequence: number

function setBrowserMocks(): void {
  originalCreateObjectUrl = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  originalRevokeObjectUrl = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  createdObjectUrls = []
  revokedObjectUrls = []
  objectUrlSequence = 0
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => {
      const url = `blob:scan-workspace-${++objectUrlSequence}`
      createdObjectUrls.push(url)
      return url
    }),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn((url: string) => revokedObjectUrls.push(url)),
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

function restoreBrowserMocks(): void {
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
  window.sessionStorage.clear()
  setBrowserMocks()
  mockTurnstileExecute.mockResolvedValue('fresh-turnstile-token')
  mockTurnstileReset.mockImplementation(() => undefined)
  mockCreatePhotoThumbnail.mockResolvedValue(
    new Blob(['synthetic thumbnail'], { type: 'image/jpeg' }),
  )
  mockNormalizePhoto.mockImplementation(async () => ({
    normalizedBlob: new Blob(['normalized synthetic lease page'], { type: 'image/jpeg' }),
    thumbnailBlob: new Blob(['synthetic thumbnail'], { type: 'image/jpeg' }),
    width: 1200,
    height: 900,
    thumbnailWidth: 240,
    thumbnailHeight: 180,
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  restoreBrowserMocks()
  vi.restoreAllMocks()
})

describe('Scan workspace integration', () => {
  it('streams progress, persists a golden report, downloads it, and clears all scan resources', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const report = ScanReportSchema.parse(readGoldenReport('multi_findings.json'))
    let controlledStream: ControlledSseResponse | undefined
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      controlledStream = createControlledSseResponse(init?.signal)
      return controlledStream.response
    })
    vi.stubGlobal('fetch', fetchMock)
    const downloadedFiles: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedFiles.push(this.download)
    })

    renderScanPage()
    await stageSyntheticPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(mockTurnstileExecute).toHaveBeenCalledOnce()

    if (!controlledStream) throw new Error('Expected the mocked SSE response to be created.')
    act(() => {
      controlledStream?.push(
        `: keepalive\n\n${eventFrame('queued', {
          stage: 'queued',
          message: 'Waiting for an available scan slot.',
          wait_timeout_seconds: 20,
        })}`,
      )
    })
    await screen.findByText('Your review will start soon. There may be a short wait.')

    for (const progress of progressEvents) {
      act(() => controlledStream?.push(eventFrame(progress.event, progress.payload)))
      await screen.findByText(progress.visibleText)
    }

    const savedActivityDuringScan = JSON.parse(
      window.sessionStorage.getItem('rrs_scan_activity_v1') ?? 'null',
    )
    expect(savedActivityDuringScan.status).toBe('running')
    expect(
      savedActivityDuringScan.events.find(
        (event: { type: string }) => event.type === 'triaging_pages',
      ).page_decisions,
    ).toEqual([{ page_number: 1, outcome: 'kept', reason: null }])

    act(() => {
      controlledStream?.push(eventFrame('done', report))
      controlledStream?.close()
    })
    await screen.findByRole('heading', { name: 'Your review results' })
    expect(JSON.parse(window.sessionStorage.getItem('rrs_active_report_v1') ?? 'null')).toEqual(
      report,
    )
    expect(JSON.parse(window.sessionStorage.getItem('rrs_scan_activity_v1') ?? 'null').status).toBe(
      'completed',
    )
    expect(mockTurnstileReset).toHaveBeenCalledOnce()

    await user.click(screen.getByRole('button', { name: 'Download Report JSON' }))
    expect(downloadedFiles).toEqual([`rent-scan-${report.scan_id.slice(0, 8)}.json`])

    await user.click(screen.getByRole('button', { name: 'Clear Scan' }))
    await waitFor(() => expect(window.sessionStorage.getItem('rrs_active_report_v1')).toBeNull())
    expect(window.sessionStorage.getItem('rrs_scan_activity_v1')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Your review results' })).toBeNull()
    expect(screen.queryByAltText('Page 1 thumbnail')).toBeNull()
    expect(mockTurnstileReset).toHaveBeenCalledTimes(2)
    expect(new Set(revokedObjectUrls)).toEqual(new Set(createdObjectUrls))
  })

  it('cancels an active stream, aborts fetch, and resets Turnstile', async () => {
    const user = userEvent.setup({ applyAccept: false })
    let controlledStream: ControlledSseResponse | undefined
    let requestSignal: AbortSignal | null | undefined
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
      requestSignal = init?.signal
      controlledStream = createControlledSseResponse(requestSignal)
      return controlledStream.response
    })
    vi.stubGlobal('fetch', fetchMock)

    renderScanPage()
    await stageSyntheticPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())

    if (!controlledStream) throw new Error('Expected the mocked SSE response to be created.')
    act(() => {
      controlledStream?.push(
        eventFrame('queued', {
          stage: 'queued',
          message: 'Waiting for an available scan slot.',
          wait_timeout_seconds: 20,
        }),
      )
    })
    await screen.findByRole('button', { name: 'Cancel review' })
    await user.click(screen.getByRole('button', { name: 'Cancel review' }))

    await waitFor(() => expect(requestSignal?.aborted).toBe(true))
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Lease review progress' })).toBeNull(),
    )
    expect(screen.getByRole('button', { name: 'Review my lease' })).toBeTruthy()
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
  })

  it('shows the pre-stream 429 rate-limit error banner', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({ error_code: 'RATE_LIMIT_EXCEEDED', message: 'Too many scans.' }),
        {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '45' },
        },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderScanPage()
    await stageSyntheticPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))

    const rateLimitAlert = await screen.findByRole('alert')
    expect(rateLimitAlert.textContent).toContain('You have reached the review limit for now.')
    expect(screen.getByText('Please try again in 45 seconds.')).toBeTruthy()
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
  })

  it('renders skipped-page details from NO_VALID_ENGLISH_LEASE_PAGES', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const skippedPages = [
      {
        page_number: 1,
        reason: 'irrelevant_junk',
        note: 'This synthetic page is a utility bill, not a lease.',
      },
    ]
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      responseFromSseText(
        `: keepalive\n\n${eventFrame('error', {
          error_code: 'NO_VALID_ENGLISH_LEASE_PAGES',
          message: 'No readable lease pages were found.',
          retryable: false,
          skipped_pages: skippedPages,
        })}`,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    renderScanPage()
    await stageSyntheticPhoto(user)
    await user.click(screen.getByRole('button', { name: 'Review my lease' }))

    expect(
      await screen.findByText(
        'We could not find readable English lease pages. Review the page previews or add clearer pages.',
      ),
    ).toBeTruthy()
    const skippedPage = within(screen.getByRole('list', { name: 'Pages not included' })).getByRole(
      'listitem',
    )
    expect(skippedPage.textContent).toContain('Page does not appear to be part of a lease.')
    expect(skippedPage.textContent).toContain(skippedPages[0]?.note)
    expect(mockTurnstileReset).toHaveBeenCalledOnce()
  })
})
