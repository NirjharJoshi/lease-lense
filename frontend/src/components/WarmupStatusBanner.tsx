import { LoaderCircle } from 'lucide-react'
import type { BackendWarmupStatus } from '../hooks/useBackendWarmup'

interface WarmupStatusBannerProps {
  status: BackendWarmupStatus
  onRetry: () => void
}

export function WarmupStatusBanner({ status, onRetry }: WarmupStatusBannerProps) {
  if (status === 'ready') {
    return null
  }

  const isWaking = status === 'waking'

  return (
    <div
      aria-live="polite"
      className={`backend-warmup-banner${isWaking ? ' is-waking' : ' is-unavailable'}`}
      role="status"
    >
      <LoaderCircle
        aria-hidden="true"
        className={`backend-warmup-indicator${isWaking ? ' motion-safe:animate-spin' : ''}`}
      />
      <div className="backend-warmup-copy">
        <strong>{isWaking ? 'Starting the scanner' : 'The scanner is not connected yet'}</strong>
        <p>
          {isWaking
            ? 'This can take a little while when the scanner has not been used recently. You can prepare your lease while it starts.'
            : 'Scanning will be available as soon as the connection is ready. Check again in a moment.'}
        </p>
      </div>
      {!isWaking && (
        <button className="backend-warmup-retry" onClick={onRetry} type="button">
          Check connection
        </button>
      )}
    </div>
  )
}
