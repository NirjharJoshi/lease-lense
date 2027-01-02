import { useEffect, useRef } from 'react'
import { ChevronDown, CircleCheck, CircleX, LoaderCircle, Trash2 } from 'lucide-react'
import type {
  ScanActivityErrorCode,
  ScanActivityEvent,
  ScanActivityRecord,
} from '../../schemas/scanActivity'

interface ScanActivityTrailProps {
  readonly activity: ScanActivityRecord
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onClear?: () => void
  readonly showClearButton?: boolean
}

type ActivityMark = 'complete' | 'active' | 'failed' | 'cancelled' | 'interrupted'

const SKIP_REASON_COPY = {
  non_english: 'not in English',
  irrelevant_junk: 'does not appear to be part of the lease',
  unreadable_blurry: 'too blurry or hard to read',
} as const

const ERROR_COPY: Record<ScanActivityErrorCode, string> = {
  QUEUE_TIMEOUT: 'Your review could not start in time. Please try again.',
  PDF_CORRUPT_OR_ENCRYPTED:
    'We could not open the PDF. Check that it is not damaged or password-protected.',
  NO_VALID_ENGLISH_LEASE_PAGES: 'We could not find readable English pages from your lease.',
  LLM_PROVIDER_UNAVAILABLE: 'The AI service is temporarily unavailable.',
  ANALYSIS_SCHEMA_ERROR: 'We could not finish reviewing your lease. Please try again.',
  INTERNAL_ERROR: 'Something went wrong while reviewing your lease.',
  INVALID_REQUEST: 'Please check your files and try again.',
  TURNSTILE_FAILED: 'The security check did not finish. Please try again.',
  PAYLOAD_TOO_LARGE: 'Your upload is larger than the size limit.',
  UNSUPPORTED_MEDIA_TYPE: 'This file type is not supported.',
  PAGE_LIMIT_EXCEEDED: 'Your upload has too many pages, or the PDF is password-protected.',
  RATE_LIMIT_EXCEEDED: 'You have reached the review limit for now.',
  UNKNOWN_HTTP_ERROR: 'We could not complete your review. Please try again.',
}

function isTerminalEvent(event: ScanActivityEvent): boolean {
  return (
    event.type === 'completed' ||
    event.type === 'failed' ||
    event.type === 'cancelled' ||
    event.type === 'interrupted'
  )
}

function getLastPhaseIndex(events: readonly ScanActivityEvent[]): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event && !isTerminalEvent(event)) return index
  }
  return -1
}

function getEventMark(
  activity: ScanActivityRecord,
  event: ScanActivityEvent,
  index: number,
  lastPhaseIndex: number,
): ActivityMark {
  if (event.type === 'completed') return 'complete'
  if (event.type === 'failed') return 'failed'
  if (event.type === 'cancelled') return 'cancelled'
  if (event.type === 'interrupted') return 'interrupted'
  if (activity.status === 'completed') return 'complete'
  if (index !== lastPhaseIndex) return 'complete'
  if (activity.status === 'failed') return 'failed'
  if (activity.status === 'cancelled') return 'cancelled'
  if (activity.status === 'interrupted') return 'interrupted'
  return 'active'
}

function eventTitle(event: ScanActivityEvent): string {
  switch (event.type) {
    case 'started':
      return 'Getting your lease ready'
    case 'queued':
      return 'Waiting to start'
    case 'validating':
      return 'Checking your file'
    case 'extracting':
      return 'Getting pages ready'
    case 'triaging_pages':
      return 'Checking each page'
    case 'analyzing_clauses':
      return 'Reviewing lease terms'
    case 'verifying_quotes':
      return 'Checking quoted wording'
    case 'completed':
      return 'Review complete'
    case 'failed':
      return 'Review could not be completed'
    case 'cancelled':
      return 'Review stopped'
    case 'interrupted':
      return 'Review interrupted'
  }
}

function eventDetails(event: ScanActivityEvent): string {
  switch (event.type) {
    case 'started':
      return 'Getting your lease ready for review.'
    case 'queued':
      return 'Your review is waiting to begin.'
    case 'validating':
      return `${event.total_pages} ${event.total_pages === 1 ? 'page' : 'pages'} ready for review.`
    case 'extracting':
      return `${event.pages_processed} pages prepared: ${event.text_pages} with readable text and ${event.vision_pages} checked as images.`
    case 'triaging_pages':
      return `Pages included: ${event.valid_pages}. Pages left out: ${event.skipped_pages}.`
    case 'analyzing_clauses':
      return 'Checking your lease for terms that may be unfair or protections that may be missing.'
    case 'verifying_quotes':
      return 'Reviewing each quote on the original page.'
    case 'completed':
      return event.findings_count === 0
        ? 'Review complete. No points to review were found.'
        : `Review complete. ${event.findings_count} ${event.findings_count === 1 ? 'point' : 'points'} to review.`
    case 'failed':
      return ERROR_COPY[event.error_code]
    case 'cancelled':
      return 'You stopped the review. Its activity stays here until you clear it or start another review.'
    case 'interrupted':
      return 'This page was refreshed while the review was running. It could not continue; start a new review to try again.'
  }
}

function statusCopy(activity: ScanActivityRecord): string {
  switch (activity.status) {
    case 'running':
      return 'In progress'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Could not finish'
    case 'cancelled':
      return 'Stopped'
    case 'interrupted':
      return 'Interrupted'
  }
}

function ActivityIcon({ mark }: { readonly mark: ActivityMark }) {
  if (mark === 'active') {
    return (
      <LoaderCircle aria-hidden="true" className="scan-activity-icon scan-activity-icon-active" />
    )
  }
  if (mark === 'complete') {
    return (
      <CircleCheck aria-hidden="true" className="scan-activity-icon scan-activity-icon-complete" />
    )
  }
  if (mark === 'failed') {
    return <CircleX aria-hidden="true" className="scan-activity-icon scan-activity-icon-failed" />
  }
  return <CircleX aria-hidden="true" className="scan-activity-icon scan-activity-icon-muted" />
}

function PageOutcomes({ event }: { readonly event: ScanActivityEvent }) {
  if (event.type !== 'triaging_pages' || event.page_decisions.length === 0) return null

  return (
    <ol aria-label="Page review outcomes" className="scan-activity-pages">
      {event.page_decisions.map((decision) => (
        <li key={decision.page_number}>
          <span className="scan-activity-page-number">Page {decision.page_number}</span>
          {decision.outcome === 'kept' ? (
            <span className="scan-activity-page-kept">Kept for review</span>
          ) : (
            <span className="scan-activity-page-skipped">
              Skipped: {decision.reason ? SKIP_REASON_COPY[decision.reason] : 'not available'}
            </span>
          )}
        </li>
      ))}
    </ol>
  )
}

export function ScanActivityTrail({
  activity,
  open,
  onOpenChange,
  onClear,
  showClearButton = false,
}: ScanActivityTrailProps) {
  const lastPhaseIndex = getLastPhaseIndex(activity.events)
  const activityShellRef = useRef<HTMLElement>(null)
  const wasOpenRef = useRef(false)
  const previousEventCountRef = useRef(activity.events.length)

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current
    const hasNewEvents = activity.events.length > previousEventCountRef.current
    wasOpenRef.current = open
    previousEventCountRef.current = activity.events.length

    if (!open || (!justOpened && !hasNewEvents)) return

    const activityShell = activityShellRef.current
    if (!activityShell || typeof activityShell.scrollIntoView !== 'function') return

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    activityShell.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: justOpened ? 'start' : 'end',
    })
  }, [activity.events.length, open])

  return (
    <section
      aria-label="Lease review activity"
      className="scan-activity-shell"
      ref={activityShellRef}
    >
      <div className="scan-activity-disclosure" data-open={open}>
        <button
          aria-controls="scan-activity-entries"
          aria-expanded={open}
          className="scan-activity-summary"
          onClick={() => onOpenChange(!open)}
          type="button"
        >
          <span className="scan-activity-summary-copy">
            <span className="scan-activity-summary-title">Review activity</span>
            <span className={`scan-activity-status scan-activity-status-${activity.status}`}>
              {statusCopy(activity)}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="scan-activity-chevron" />
        </button>
        <div aria-hidden={!open} className="scan-activity-content" id="scan-activity-entries">
          <div className="scan-activity-content-inner">
            <ol aria-label="Review progress steps" className="scan-activity-list">
              {activity.events.map((event, index) => {
                const mark = getEventMark(activity, event, index, lastPhaseIndex)
                const details = eventDetails(event)
                return (
                  <li
                    className={`scan-activity-item scan-activity-item-${mark}`}
                    key={`${event.type}-${index}`}
                  >
                    <ActivityIcon mark={mark} />
                    <div className="scan-activity-item-content">
                      <div className="scan-activity-item-heading">
                        <h3>{eventTitle(event)}</h3>
                        {mark === 'active' && (
                          <span className="scan-activity-live-label">In progress</span>
                        )}
                      </div>
                      <p>{details}</p>
                      <PageOutcomes event={event} />
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>
        </div>
      </div>
      {showClearButton && onClear && (
        <button
          className="scan-control-button scan-control-button-danger scan-activity-clear-button"
          onClick={onClear}
          type="button"
        >
          <Trash2 aria-hidden="true" className="size-4" />
          Clear Scan
        </button>
      )}
    </section>
  )
}
