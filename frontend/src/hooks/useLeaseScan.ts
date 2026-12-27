import { useCallback, useEffect, useRef, useState } from 'react'
import type { NormalizedHttpError } from '../schemas/httpErrors'
import type {
  SseAnalyzingClausesEvent,
  SseErrorEvent,
  SseExtractingEvent,
  SseQueuedEvent,
  SseTriagingPagesEvent,
  SseValidatingEvent,
  SseVerifyingQuotesEvent,
} from '../schemas/sseEvents'
import type { ScanReport } from '../schemas/scanReport'
import { PreStreamHttpError, SseScanError, streamLeaseScan } from '../services/scanStreamClient'
import { clearActiveReport, loadActiveReport, saveActiveReport } from '../services/reportStorage'
import type { PreparedUploadPayload } from '../types/upload'
import type { TurnstileShieldHandle } from '../components/security/TurnstileShield'

export type ScanProgressEvent =
  | SseQueuedEvent
  | SseValidatingEvent
  | SseExtractingEvent
  | SseTriagingPagesEvent
  | SseAnalyzingClausesEvent
  | SseVerifyingQuotesEvent

export type LeaseScanError = NormalizedHttpError | SseErrorEvent

export type LeaseScanState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'verifying_turnstile'
      readonly progress: null
    }
  | {
      readonly status: 'streaming'
      readonly progress: ScanProgressEvent | null
    }
  | {
      readonly status: 'results'
      readonly report: ScanReport
    }
  | {
      readonly status: 'error'
      readonly error: LeaseScanError
    }

export interface UseLeaseScanResult {
  readonly state: LeaseScanState
  readonly startScan: (
    preparedUpload: PreparedUploadPayload | null,
    turnstileShield: TurnstileShieldHandle | null,
  ) => Promise<void>
  readonly cancelScan: () => void
  readonly clearScan: (turnstileShield?: TurnstileShieldHandle | null) => void
}

const GENERIC_ERROR: NormalizedHttpError = {
  errorCode: 'UNKNOWN_HTTP_ERROR',
  message: 'The scan request could not be completed. Please try again.',
}

const TURNSTILE_ERROR: NormalizedHttpError = {
  errorCode: 'TURNSTILE_FAILED',
  message: 'The security check did not complete. Please try the scan again.',
}

function createAbortError(): DOMException {
  return new DOMException('The scan request was aborted.', 'AbortError')
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  )
}

function getInitialState(): LeaseScanState {
  try {
    const report = loadActiveReport()
    return report ? { status: 'results', report } : { status: 'idle' }
  } catch {
    return { status: 'idle' }
  }
}

function executeTokenWithAbort(
  turnstileShield: TurnstileShieldHandle,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) return Promise.reject(createAbortError())

  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(createAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const token = Promise.resolve().then(() => turnstileShield.executeToken())

  return Promise.race([token, aborted]).finally(() => {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  })
}

function normalizeFailure(error: unknown): LeaseScanError {
  if (error instanceof PreStreamHttpError) return error.normalizedError
  if (error instanceof SseScanError) return error.event
  if (error instanceof Error && error.message === 'TURNSTILE_CLIENT_ERROR') return TURNSTILE_ERROR
  return GENERIC_ERROR
}

export function useLeaseScan(): UseLeaseScanResult {
  const [state, setState] = useState<LeaseScanState>(getInitialState)
  const activeControllerRef = useRef<AbortController | null>(null)
  const requestIdRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestIdRef.current += 1
      activeControllerRef.current?.abort()
    }
  }, [])

  const startScan = useCallback(
    async (
      preparedUpload: PreparedUploadPayload | null,
      turnstileShield: TurnstileShieldHandle | null,
    ) => {
      if (!preparedUpload || !turnstileShield || activeControllerRef.current) return

      const requestId = ++requestIdRef.current
      const controller = new AbortController()
      activeControllerRef.current = controller
      setState({ status: 'verifying_turnstile', progress: null })

      const updateProgress = (progress: ScanProgressEvent) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) return
        setState({ status: 'streaming', progress })
      }

      try {
        const turnstileToken = await executeTokenWithAbort(turnstileShield, controller.signal)
        if (controller.signal.aborted) throw createAbortError()
        if (mountedRef.current && requestIdRef.current === requestId) {
          setState({ status: 'streaming', progress: null })
        }

        const report = await streamLeaseScan({
          preparedUpload,
          turnstileToken,
          signal: controller.signal,
          onQueued: updateProgress,
          onValidating: updateProgress,
          onExtracting: updateProgress,
          onTriagingPages: updateProgress,
          onAnalyzingClauses: updateProgress,
          onVerifyingQuotes: updateProgress,
        })

        if (controller.signal.aborted) throw createAbortError()
        try {
          saveActiveReport(report)
        } catch {
          // Keep a successful report available in memory when browser storage is unavailable.
        }
        if (mountedRef.current && requestIdRef.current === requestId) {
          setState({ status: 'results', report })
        }
      } catch (error) {
        if (!mountedRef.current || requestIdRef.current !== requestId) return
        if (controller.signal.aborted || isAbortError(error)) {
          setState({ status: 'idle' })
        } else {
          setState({ status: 'error', error: normalizeFailure(error) })
        }
      } finally {
        try {
          turnstileShield.reset()
        } catch {
          // A widget reset failure must not hide the scan result or error.
        }
        if (activeControllerRef.current === controller) activeControllerRef.current = null
      }
    },
    [],
  )

  const cancelScan = useCallback(() => {
    activeControllerRef.current?.abort()
  }, [])

  const clearScan = useCallback((turnstileShield?: TurnstileShieldHandle | null) => {
    requestIdRef.current += 1
    activeControllerRef.current?.abort()
    try {
      clearActiveReport()
    } catch {
      // React state is still cleared if browser storage is unavailable.
    }
    try {
      turnstileShield?.reset()
    } catch {
      // Clearing the report must not depend on the widget being available.
    }
    setState({ status: 'idle' })
  }, [])

  return { state, startScan, cancelScan, clearScan }
}
