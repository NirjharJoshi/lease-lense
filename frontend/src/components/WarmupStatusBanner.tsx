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
        <strong>
          {isWaking ? 'Getting the review ready' : 'The review service isn’t ready yet'}
        </strong>
        <p>
          {isWaking
            ? 'This may take a little while. You can prepare your lease while it gets ready.'
            : 'You can start your review when the service is available. Check again in a moment.'}
        </p>
      </div>
      {!isWaking && (
        <button className="backend-warmup-retry" onClick={onRetry} type="button">
          Check again
        </button>
      )}
    </div>
  )
}
