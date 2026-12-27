import type { BackendWarmupStatus } from '../hooks/useBackendWarmup'

interface WarmupStatusPillProps {
  status: BackendWarmupStatus
}

export function WarmupStatusPill({ status }: WarmupStatusPillProps) {
  if (status !== 'waking') {
    return null
  }

  return (
    <span
      aria-live="polite"
      className="inline-flex items-center gap-2 rounded-full border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900"
      role="status"
    >
      <span
        aria-hidden="true"
        className="size-2 rounded-full bg-amber-500 motion-safe:animate-pulse"
      />
      Waking up scanner...
    </span>
  )
}
