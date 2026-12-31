import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_BASE_URL } from '../../config/env'
import { DEFAULT_RULEBOOK_ID, PreStreamHttpError, streamLeaseScan } from '../scanStreamClient'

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
  legal_disclaimer: 'Informational review only; not legal advice.',
} as const

function eventFrame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function responseFromChunks(
  chunks: readonly Uint8Array[],
  status = 200,
  headers?: HeadersInit,
): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })

  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/event-stream', ...headers },
  })
}

function responseFromText(text: string): Response {
  return responseFromChunks([new TextEncoder().encode(text)])
}

function stubFetch(response: Response) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function makeUpload() {
  return {
    mode: 'images' as const,
    files: [new File(['photo'], 'page-1.jpg', { type: 'image/jpeg' })],
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('streamLeaseScan', () => {
  it('posts prepared multipart data and dispatches all progress and done events', async () => {
    const queued = {
      stage: 'queued',
      message: 'Préparation is complete.',
      wait_timeout_seconds: 20,
    }
    const frames = [
      ': keepalive\n\n',
      eventFrame('queued', queued),
      eventFrame('validating', {
        stage: 'validating',
        message: 'Checking pages.',
        total_pages: 1,
      }),
      eventFrame('extracting', {
        stage: 'extracting',
        message: 'Reading pages.',
        pages_processed: 1,
        text_pages: 1,
        vision_pages: 0,
      }),
      eventFrame('triaging_pages', {
        stage: 'triaging_pages',
        message: 'Filtering pages.',
        valid_pages: 1,
        skipped_pages: 0,
        page_decisions: [{ page_number: 1, outcome: 'kept', reason: null }],
      }),
      eventFrame('analyzing_clauses', {
        stage: 'analyzing_clauses',
        message: 'Analyzing clauses.',
      }),
      eventFrame('verifying_quotes', {
        stage: 'verifying_quotes',
        message: 'Verifying quotes.',
      }),
      eventFrame('done', VALID_REPORT),
    ]
    const encoded = new TextEncoder().encode(frames.join(''))
    const utf8LeadByte = encoded.indexOf(0xc3)
    const response = responseFromChunks([
      encoded.slice(0, utf8LeadByte + 1),
      encoded.slice(utf8LeadByte + 1),
    ])
    const fetchMock = stubFetch(response)
    const controller = new AbortController()
    const stages: string[] = []
    const onDone = vi.fn()

    const report = await streamLeaseScan({
      preparedUpload: makeUpload(),
      turnstileToken: 'fresh-token',
      signal: controller.signal,
      onQueued: (event) => {
        stages.push(event.stage)
        expect(event.message).toBe(queued.message)
      },
      onValidating: (event) => stages.push(event.stage),
      onExtracting: (event) => stages.push(event.stage),
      onTriagingPages: (event) => stages.push(event.stage),
      onAnalyzingClauses: (event) => stages.push(event.stage),
      onVerifyingQuotes: (event) => stages.push(event.stage),
      onDone,
    })

    expect(stages).toEqual([
      'queued',
      'validating',
      'extracting',
      'triaging_pages',
      'analyzing_clauses',
      'verifying_quotes',
    ])
    expect(onDone).toHaveBeenCalledWith(report)
    expect(report.scan_id).toBe(VALID_REPORT.scan_id)

    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe(`${API_BASE_URL}/api/scan`)
    expect(init?.method).toBe('POST')
    expect(init?.credentials).toBe('omit')
    expect(init?.signal).toBe(controller.signal)

    const formData = init?.body as FormData
    expect(formData.get('upload_mode')).toBe('images')
    expect(formData.getAll('files')).toHaveLength(1)
    expect(formData.get('turnstile_token')).toBe('fresh-token')
    expect(formData.get('rulebook_id')).toBe(DEFAULT_RULEBOOK_ID)
  })

  it.each([
    [403, 'TURNSTILE_FAILED'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [422, 'PAGE_LIMIT_EXCEEDED'],
    [429, 'RATE_LIMIT_EXCEEDED'],
  ] as const)('normalizes pre-stream HTTP %i errors', async (status, errorCode) => {
    const headers = status === 429 ? { 'Retry-After': '48' } : undefined
    const response = new Response(
      JSON.stringify({ error_code: errorCode, message: 'Request rejected.' }),
      { status, headers },
    )
    stubFetch(response)

    const scan = streamLeaseScan({
      preparedUpload: makeUpload(),
      turnstileToken: 'fresh-token',
      signal: new AbortController().signal,
    })

    await expect(scan).rejects.toMatchObject({
      name: 'PreStreamHttpError',
      status,
      normalizedError: {
        errorCode,
        ...(status === 429 ? { retryAfterSeconds: 48 } : {}),
      },
    })
  })

  it('uses a safe typed error for non-JSON 5xx proxy responses', async () => {
    stubFetch(
      new Response('<html>private upstream diagnostic</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    )

    const scan = streamLeaseScan({
      preparedUpload: makeUpload(),
      turnstileToken: 'fresh-token',
      signal: new AbortController().signal,
    })

    await expect(scan).rejects.toBeInstanceOf(PreStreamHttpError)
    await expect(scan).rejects.toMatchObject({
      status: 502,
      normalizedError: {
        errorCode: 'INTERNAL_ERROR',
        message: 'The scan service is temporarily unavailable. Please try again later.',
      },
    })
  })

  it('rejects an invalid done report before invoking onDone', async () => {
    stubFetch(responseFromText(eventFrame('done', { scan_id: 'not-a-uuid' })))
    const onDone = vi.fn()

    await expect(
      streamLeaseScan({
        preparedUpload: makeUpload(),
        turnstileToken: 'fresh-token',
        signal: new AbortController().signal,
        onDone,
      }),
    ).rejects.toMatchObject({ name: 'ZodError' })

    expect(onDone).not.toHaveBeenCalled()
  })

  it('validates terminal errors including skipped pages and dispatches onError', async () => {
    const terminalError = {
      error_code: 'NO_VALID_ENGLISH_LEASE_PAGES',
      message: 'No valid lease pages were found.',
      retryable: false,
      skipped_pages: [{ page_number: 1, reason: 'irrelevant_junk', note: 'Not a lease page.' }],
    }
    stubFetch(responseFromText(eventFrame('error', terminalError)))
    const onError = vi.fn()

    await expect(
      streamLeaseScan({
        preparedUpload: makeUpload(),
        turnstileToken: 'fresh-token',
        signal: new AbortController().signal,
        onError,
      }),
    ).rejects.toMatchObject({ name: 'SseScanError', event: terminalError })

    expect(onError).toHaveBeenCalledWith(terminalError)
  })

  it('propagates AbortError on mid-stream cancellation without emitting an SSE error', async () => {
    const controller = new AbortController()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(
          encoder.encode(
            eventFrame('queued', {
              stage: 'queued',
              message: 'Waiting for a scan slot.',
              wait_timeout_seconds: 20,
            }),
          ),
        )
        controller.signal.addEventListener(
          'abort',
          () => streamController.error(new DOMException('Aborted.', 'AbortError')),
          { once: true },
        )
      },
    })
    stubFetch(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const onError = vi.fn()

    const scan = streamLeaseScan({
      preparedUpload: makeUpload(),
      turnstileToken: 'fresh-token',
      signal: controller.signal,
      onQueued: () => controller.abort(),
      onError,
    })

    await expect(scan).rejects.toMatchObject({ name: 'AbortError' })
    expect(onError).not.toHaveBeenCalled()
  })
})
