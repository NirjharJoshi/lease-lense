import { useCallback, useEffect, useRef, useState } from 'react'
import { getHealth, type HealthResponse } from '../services/healthApi'

export type BackendWarmupStatus = 'waking' | 'ready' | 'unavailable'

export interface BackendWarmupState {
  status: BackendWarmupStatus
  health: HealthResponse | null
  retryWarmup: () => void
}

export function useBackendWarmup(): BackendWarmupState {
  const [status, setStatus] = useState<BackendWarmupStatus>('waking')
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const controllerRef = useRef<AbortController | null>(null)

  const runWarmup = useCallback((controller: AbortController) => {
    setStatus('waking')
    setHealth(null)

    void getHealth(controller.signal).then(
      (response) => {
        if (!controller.signal.aborted) {
          setHealth(response)
          setStatus('ready')
        }
      },
      () => {
        if (!controller.signal.aborted) {
          setHealth(null)
          setStatus('unavailable')
        }
      },
    )
  }, [])

  const retryWarmup = useCallback(() => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    runWarmup(controller)
  }, [runWarmup])

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller

    // Defer the initial fetch so React StrictMode's discarded effect is aborted
    // before it can dispatch a redundant request.
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        runWarmup(controller)
      }
    })

    return () => {
      controllerRef.current?.abort()
      controllerRef.current = null
    }
  }, [runWarmup])

  return { status, health, retryWarmup }
}
