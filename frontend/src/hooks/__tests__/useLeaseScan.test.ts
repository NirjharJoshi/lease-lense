import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnstileShieldHandle } from '../../components/security/TurnstileShield'
import type { ScanReport } from '../../schemas/scanReport'
import { PreStreamHttpError, SseScanError } from '../../services/scanStreamClient'
import type { PreparedUploadPayload } from '../../types/upload'
import { useLeaseScan } from '../useLeaseScan'

const { mockStreamLeaseScan } = vi.hoisted(() => ({ mockStreamLeaseScan: vi.fn() }))

vi.mock('../../services/scanStreamClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/scanStreamClient')>()
  return { ...actual, streamLeaseScan: mockStreamLeaseScan }
})

const VALID_REPORT: ScanReport = {
  schema_version: '1.0.0',
  scan_id: '123e4567-e89b-12d3-a456-426614174000',
  scanned_at: '2025-01-01T00:00:00Z',
  rulebook_id: 'in_residential_11m_v1',
  rulebook_version: '1.0.0',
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
}

const PREPARED_UPLOAD: PreparedUploadPayload = {
  mode: 'images',
  files: [new Blob(['prepared image'], { type: 'image/jpeg' })],
}

function makeTurnstileShield(
  executeToken: TurnstileShieldHandle['executeToken'] = vi.fn().mockResolvedValue('fresh-token'),
): TurnstileShieldHandle {
  return { executeToken, reset: vi.fn() }
}

beforeEach(() => {
  window.sessionStorage.clear()
  mockStreamLeaseScan.mockReset()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useLeaseScan', () => {
  it('hydrates a valid active report from sessionStorage on mount', () => {
    window.sessionStorage.setItem('rrs_active_report_v1', JSON.stringify(VALID_REPORT))

    const { result } = renderHook(() => useLeaseScan())

    expect(result.current.state).toEqual({ status: 'results', report: VALID_REPORT })
  })

  it('acquires a token, streams the scan, persists the report, and resets Turnstile', async () => {
    mockStreamLeaseScan.mockResolvedValue(VALID_REPORT)
    const turnstile = makeTurnstileShield()
    const { result } = renderHook(() => useLeaseScan())

    await act(async () => {
      await result.current.startScan(PREPARED_UPLOAD, turnstile)
    })

    expect(turnstile.executeToken).toHaveBeenCalledOnce()
    expect(mockStreamLeaseScan).toHaveBeenCalledWith(
      expect.objectContaining({ preparedUpload: PREPARED_UPLOAD, turnstileToken: 'fresh-token' }),
    )
    expect(result.current.state).toEqual({ status: 'results', report: VALID_REPORT })
    expect(JSON.parse(window.sessionStorage.getItem('rrs_active_report_v1') ?? 'null')).toEqual(
      VALID_REPORT,
    )
    expect(turnstile.reset).toHaveBeenCalledOnce()
  })

  it.each([
    {
      label: 'HTTP error',
      executeToken: vi.fn().mockResolvedValue('fresh-token'),
      streamFailure: () =>
        new PreStreamHttpError(403, {
          errorCode: 'TURNSTILE_FAILED',
          message: 'Security verification failed.',
        }),
      shouldStartStream: true,
    },
    {
      label: 'SSE error',
      executeToken: vi.fn().mockResolvedValue('fresh-token'),
      streamFailure: () =>
        new SseScanError({
          error_code: 'INTERNAL_ERROR',
          message: 'Scan failed.',
          retryable: true,
          skipped_pages: null,
        }),
      shouldStartStream: true,
    },
    {
      label: 'Turnstile error',
      executeToken: vi.fn().mockRejectedValue(new Error('TURNSTILE_CLIENT_ERROR')),
      streamFailure: () => new Error('Stream should not start.'),
      shouldStartStream: false,
    },
  ])(
    'resets Turnstile in finally after a $label',
    async ({ executeToken, streamFailure, shouldStartStream }) => {
      mockStreamLeaseScan.mockRejectedValue(streamFailure())
      const turnstile = makeTurnstileShield(executeToken)
      const { result } = renderHook(() => useLeaseScan())

      await act(async () => {
        await result.current.startScan(PREPARED_UPLOAD, turnstile)
      })

      expect(result.current.state.status).toBe('error')
      expect(turnstile.reset).toHaveBeenCalledOnce()
      expect(mockStreamLeaseScan).toHaveBeenCalledTimes(shouldStartStream ? 1 : 0)
    },
  )

  it('aborts the active stream on Cancel Scan and resets Turnstile', async () => {
    mockStreamLeaseScan.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted.', 'AbortError')))
        }),
    )
    const turnstile = makeTurnstileShield()
    const { result } = renderHook(() => useLeaseScan())
    let scanPromise!: Promise<void>

    act(() => {
      scanPromise = result.current.startScan(PREPARED_UPLOAD, turnstile)
    })
    await waitFor(() => expect(mockStreamLeaseScan).toHaveBeenCalledOnce())
    const { signal } = mockStreamLeaseScan.mock.calls[0]?.[0] as { signal: AbortSignal }

    act(() => result.current.cancelScan())
    await act(async () => scanPromise)

    expect(signal.aborted).toBe(true)
    expect(result.current.state).toEqual({ status: 'idle' })
    expect(turnstile.reset).toHaveBeenCalledOnce()
  })

  it('clears persisted reports and React state and resets Turnstile', () => {
    window.sessionStorage.setItem('rrs_active_report_v1', JSON.stringify(VALID_REPORT))
    const { result } = renderHook(() => useLeaseScan())
    const turnstile = makeTurnstileShield()

    act(() => result.current.clearScan(turnstile))

    expect(window.sessionStorage.getItem('rrs_active_report_v1')).toBeNull()
    expect(result.current.state).toEqual({ status: 'idle' })
    expect(turnstile.reset).toHaveBeenCalledOnce()
  })
})
