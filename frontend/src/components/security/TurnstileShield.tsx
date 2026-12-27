import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react'
import { TURNSTILE_SITE_KEY } from '../../config/env'

const EXECUTE_TIMEOUT_MS = 15_000

export interface TurnstileShieldHandle {
  executeToken(): Promise<string>
  reset(): void
}

type PendingRequest = {
  resolve: (token: string) => void
  reject: (error: Error) => void
  timeoutId: ReturnType<typeof setTimeout>
}

type PendingSettlement = { type: 'success'; token: string } | { type: 'error'; error: Error }

function clientError(): Error {
  return new Error('TURNSTILE_CLIENT_ERROR')
}

export const TurnstileShield = forwardRef<TurnstileShieldHandle>(
  function TurnstileShield(_props, ref) {
    const turnstileRef = useRef<TurnstileInstance | undefined>(undefined)
    const pendingRequestRef = useRef<PendingRequest | null>(null)

    const settlePendingRequest = useCallback((settlement: PendingSettlement) => {
      const pendingRequest = pendingRequestRef.current
      if (!pendingRequest) return

      pendingRequestRef.current = null
      clearTimeout(pendingRequest.timeoutId)

      if (settlement.type === 'success') {
        pendingRequest.resolve(settlement.token)
      } else {
        pendingRequest.reject(settlement.error)
      }
    }, [])

    const reset = useCallback(() => {
      settlePendingRequest({ type: 'error', error: clientError() })
      turnstileRef.current?.reset()
    }, [settlePendingRequest])

    const executeToken = useCallback(() => {
      if (!turnstileRef.current || pendingRequestRef.current) {
        return Promise.reject(clientError())
      }

      return new Promise<string>((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          settlePendingRequest({ type: 'error', error: clientError() })
        }, EXECUTE_TIMEOUT_MS)
        pendingRequestRef.current = { resolve, reject, timeoutId }

        try {
          turnstileRef.current?.execute()
        } catch {
          settlePendingRequest({ type: 'error', error: clientError() })
        }
      })
    }, [settlePendingRequest])

    const handleSuccess = useCallback(
      (token: string) => settlePendingRequest({ type: 'success', token }),
      [settlePendingRequest],
    )

    const handleError = useCallback(
      () => settlePendingRequest({ type: 'error', error: clientError() }),
      [settlePendingRequest],
    )

    useImperativeHandle(ref, () => ({ executeToken, reset }), [executeToken, reset])

    useEffect(
      () => () => settlePendingRequest({ type: 'error', error: clientError() }),
      [settlePendingRequest],
    )

    return (
      <Turnstile
        ref={turnstileRef}
        siteKey={TURNSTILE_SITE_KEY}
        options={{ execution: 'execute', appearance: 'interaction-only' }}
        onSuccess={handleSuccess}
        onError={handleError}
        onExpire={reset}
      />
    )
  },
)
