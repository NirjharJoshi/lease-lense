import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TurnstileShieldHandle } from '../../components/security/TurnstileShield'
import { SCAN_ACTIVITY_STORAGE_KEY } from '../../schemas/scanActivity'
import type { ScanReport } from '../../schemas/scanReport'
import {
  appendScanProgress,
  cancelScanActivity,
  completeScanActivity,
  createScanActivityRecord,
  failScanActivity,
  saveActiveScanActivity,
} from '../../services/scanActivity'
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

    expect(result.current.state).toEqual({
      status: 'results',
      report: VALID_REPORT,
      activity: null,
    })
  })

  it('restores successful activity together with the active report', () => {
    const activity = completeScanActivity(createScanActivityRecord(), VALID_REPORT)
    window.sessionStorage.setItem('rrs_active_report_v1', JSON.stringify(VALID_REPORT))
    saveActiveScanActivity(activity)

    const { result } = renderHook(() => useLeaseScan())

    expect(result.current.state.status).toBe('results')
    if (result.current.state.status !== 'results') throw new Error('Expected saved results.')
    expect(result.current.state.activity).toEqual(activity)
  })

  it('restores failed and cancelled activity without losing the trail', () => {
    const failed = failScanActivity(createScanActivityRecord(), 'INTERNAL_ERROR', true)
    saveActiveScanActivity(failed)

    const failedHook = renderHook(() => useLeaseScan())
    expect(failedHook.result.current.state.status).toBe('error')
    if (failedHook.result.current.state.status !== 'error') throw new Error('Expected saved error.')
    expect(failedHook.result.current.state.activity.status).toBe('failed')
    failedHook.unmount()

    window.sessionStorage.clear()
    const cancelled = cancelScanActivity(createScanActivityRecord())
    saveActiveScanActivity(cancelled)

    const cancelledHook = renderHook(() => useLeaseScan())
    expect(cancelledHook.result.current.state.status).toBe('cancelled')
    if (cancelledHook.result.current.state.status !== 'cancelled') {
      throw new Error('Expected saved cancellation.')
    }
    expect(cancelledHook.result.current.state.activity.status).toBe('cancelled')
  })

  it('marks a persisted in-flight scan interrupted after refresh', () => {
    const running = appendScanProgress(createScanActivityRecord(), {
      stage: 'analyzing_clauses',
      message: 'Analyzing clauses.',
    })
    saveActiveScanActivity(running)

    const { result } = renderHook(() => useLeaseScan())

    expect(result.current.state.status).toBe('interrupted')
    if (result.current.state.status !== 'interrupted') throw new Error('Expected interruption.')
    expect(result.current.state.activity.status).toBe('interrupted')
    expect(
      JSON.parse(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY) ?? 'null').status,
    ).toBe('interrupted')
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
    expect(result.current.state.status).toBe('results')
    if (result.current.state.status !== 'results') throw new Error('Expected scan results.')
    expect(result.current.state.report).toEqual(VALID_REPORT)
    expect(result.current.state.activity?.status).toBe('completed')
    expect(JSON.parse(window.sessionStorage.getItem('rrs_active_report_v1') ?? 'null')).toEqual(
      VALID_REPORT,
    )
    expect(
      JSON.parse(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY) ?? 'null').status,
    ).toBe('completed')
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
      if (result.current.state.status !== 'error') throw new Error('Expected scan error.')
      expect(result.current.state.activity.status).toBe('failed')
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
    expect(result.current.state.status).toBe('cancelled')
    if (result.current.state.status !== 'cancelled') throw new Error('Expected cancelled scan.')
    expect(result.current.state.activity.status).toBe('cancelled')
    expect(
      JSON.parse(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY) ?? 'null').status,
    ).toBe('cancelled')
    expect(turnstile.reset).toHaveBeenCalledOnce()
  })

  it('clears persisted reports and React state and resets Turnstile', () => {
    window.sessionStorage.setItem('rrs_active_report_v1', JSON.stringify(VALID_REPORT))
    saveActiveScanActivity(createScanActivityRecord())
    const { result } = renderHook(() => useLeaseScan())
    const turnstile = makeTurnstileShield()

    act(() => result.current.clearScan(turnstile))

    expect(window.sessionStorage.getItem('rrs_active_report_v1')).toBeNull()
    expect(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY)).toBeNull()
    expect(result.current.state).toEqual({ status: 'idle', activity: null })
    expect(turnstile.reset).toHaveBeenCalledOnce()
  })
})
