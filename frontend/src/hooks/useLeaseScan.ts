import { useCallback, useEffect, useRef, useState } from 'react'
import { HttpErrorCodeSchema } from '../schemas/httpErrors'
import type { NormalizedHttpError } from '../schemas/httpErrors'
import type { ScanActivityRecord } from '../schemas/scanActivity'
import { SseErrorCodeSchema, type SseErrorEvent } from '../schemas/sseEvents'
import type { ScanReport } from '../schemas/scanReport'
import {
  cancelScanActivity,
  clearActiveScanActivity,
  completeScanActivity,
  createScanActivityRecord,
  failScanActivity,
  interruptScanActivity,
  loadActiveScanActivity,
  saveActiveScanActivity,
  appendScanProgress,
  type ScanProgressEvent,
} from '../services/scanActivity'
import { clearActiveReport, loadActiveReport, saveActiveReport } from '../services/reportStorage'
import { PreStreamHttpError, SseScanError, streamLeaseScan } from '../services/scanStreamClient'
import type { PreparedUploadPayload } from '../types/upload'
import type { TurnstileShieldHandle } from '../components/security/TurnstileShield'

export type LeaseScanError = NormalizedHttpError | SseErrorEvent

export type LeaseScanState =
  | { readonly status: 'idle'; readonly activity: null }
  | {
      readonly status: 'verifying_turnstile'
      readonly activity: ScanActivityRecord
    }
  | {
      readonly status: 'streaming'
      readonly progress: ScanProgressEvent | null
      readonly activity: ScanActivityRecord
    }
  | {
      readonly status: 'results'
      readonly report: ScanReport
      readonly activity: ScanActivityRecord | null
    }
  | {
      readonly status: 'error'
      readonly error: LeaseScanError
      readonly activity: ScanActivityRecord
    }
  | { readonly status: 'cancelled'; readonly activity: ScanActivityRecord }
  | { readonly status: 'interrupted'; readonly activity: ScanActivityRecord }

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

function getFailedActivity(
  activity: ScanActivityRecord,
): Extract<ScanActivityRecord['events'][number], { type: 'failed' }> | null {
  for (const event of activity.events) {
    if (event.type === 'failed') return event
  }
  return null
}

function restoreFailure(activity: ScanActivityRecord): LeaseScanError {
  const failedEvent = getFailedActivity(activity)
  if (!failedEvent) return GENERIC_ERROR

  const sseErrorCode = SseErrorCodeSchema.safeParse(failedEvent.error_code)
  if (sseErrorCode.success) {
    return {
      error_code: sseErrorCode.data,
      message: 'The scan did not complete.',
      retryable: failedEvent.retryable,
      skipped_pages: null,
    }
  }
  const httpErrorCode = HttpErrorCodeSchema.safeParse(failedEvent.error_code)
  if (httpErrorCode.success) {
    return {
      errorCode: httpErrorCode.data,
      message: 'The scan request could not be completed. Please try again.',
    }
  }
  if (failedEvent.error_code === 'UNKNOWN_HTTP_ERROR') {
    return {
      errorCode: 'UNKNOWN_HTTP_ERROR',
      message: 'The scan request could not be completed. Please try again.',
    }
  }
  return GENERIC_ERROR
}

function getInitialState(): LeaseScanState {
  try {
    const report = loadActiveReport()
    const savedActivity = loadActiveScanActivity()
    const activity =
      savedActivity?.status === 'running' ? interruptScanActivity(savedActivity) : savedActivity

    if (activity && activity !== savedActivity) saveActiveScanActivity(activity)
    if (activity?.status === 'failed') {
      return { status: 'error', error: restoreFailure(activity), activity }
    }
    if (activity?.status === 'cancelled') return { status: 'cancelled', activity }
    if (activity?.status === 'interrupted') return { status: 'interrupted', activity }
    if (report) {
      return {
        status: 'results',
        report,
        activity: activity?.status === 'completed' ? activity : null,
      }
    }
  } catch {
    // Keep the app usable when browser storage is unavailable or malformed.
  }
  return { status: 'idle', activity: null }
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

function failureDetails(error: unknown): {
  readonly errorCode: Parameters<typeof failScanActivity>[1]
  readonly retryable: boolean
} {
  if (error instanceof SseScanError) {
    return { errorCode: error.event.error_code, retryable: error.event.retryable }
  }
  if (error instanceof PreStreamHttpError) {
    return { errorCode: error.normalizedError.errorCode, retryable: false }
  }
  if (error instanceof Error && error.message === 'TURNSTILE_CLIENT_ERROR') {
    return { errorCode: 'TURNSTILE_FAILED', retryable: false }
  }
  return { errorCode: 'UNKNOWN_HTTP_ERROR', retryable: false }
}

export function useLeaseScan(): UseLeaseScanResult {
  const [state, setState] = useState<LeaseScanState>(getInitialState)
  const activeControllerRef = useRef<AbortController | null>(null)
  const activityRef = useRef<ScanActivityRecord | null>(state.activity)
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
      const activity = createScanActivityRecord()
      activeControllerRef.current = controller
      activityRef.current = activity
      try {
        clearActiveReport()
      } catch {
        // The in-memory scan state remains authoritative when storage is unavailable.
      }
      saveActiveScanActivity(activity)
      setState({ status: 'verifying_turnstile', activity })

      const updateProgress = (progress: ScanProgressEvent) => {
        if (!mountedRef.current || requestIdRef.current !== requestId) return
        const currentActivity = activityRef.current ?? createScanActivityRecord()
        const nextActivity = appendScanProgress(currentActivity, progress)
        activityRef.current = nextActivity
        saveActiveScanActivity(nextActivity)
        setState({ status: 'streaming', progress, activity: nextActivity })
      }

      try {
        const turnstileToken = await executeTokenWithAbort(turnstileShield, controller.signal)
        if (controller.signal.aborted) throw createAbortError()
        if (mountedRef.current && requestIdRef.current === requestId) {
          setState({
            status: 'streaming',
            progress: null,
            activity: activityRef.current ?? activity,
          })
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
        const completedActivity = completeScanActivity(activityRef.current ?? activity, report)
        activityRef.current = completedActivity
        saveActiveScanActivity(completedActivity)
        if (mountedRef.current && requestIdRef.current === requestId) {
          setState({ status: 'results', report, activity: completedActivity })
        }
      } catch (error) {
        if (!mountedRef.current || requestIdRef.current !== requestId) return
        if (controller.signal.aborted || isAbortError(error)) {
          const cancelledActivity = cancelScanActivity(activityRef.current ?? activity)
          activityRef.current = cancelledActivity
          saveActiveScanActivity(cancelledActivity)
          setState({ status: 'cancelled', activity: cancelledActivity })
        } else {
          const details = failureDetails(error)
          const failedActivity = failScanActivity(
            activityRef.current ?? activity,
            details.errorCode,
            details.retryable,
          )
          activityRef.current = failedActivity
          saveActiveScanActivity(failedActivity)
          setState({ status: 'error', error: normalizeFailure(error), activity: failedActivity })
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
    clearActiveScanActivity()
    activityRef.current = null
    try {
      turnstileShield?.reset()
    } catch {
      // Clearing the report must not depend on the widget being available.
    }
    setState({ status: 'idle', activity: null })
  }, [])

  return { state, startScan, cancelScan, clearScan }
}
