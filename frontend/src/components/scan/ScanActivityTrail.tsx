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
  irrelevant_junk: 'not identified as a lease page',
  unreadable_blurry: 'too blurry or unreadable',
} as const

const ERROR_COPY: Record<ScanActivityErrorCode, string> = {
  QUEUE_TIMEOUT: 'The scanner could not start in time.',
  PDF_CORRUPT_OR_ENCRYPTED: 'The PDF could not be read.',
  NO_VALID_ENGLISH_LEASE_PAGES: 'No readable English lease pages were identified.',
  LLM_PROVIDER_UNAVAILABLE: 'The analysis service was unavailable.',
  ANALYSIS_SCHEMA_ERROR: 'The analysis could not be validated.',
  INTERNAL_ERROR: 'An unexpected scan error occurred.',
  INVALID_REQUEST: 'The scan request was not valid.',
  TURNSTILE_FAILED: 'The security check did not complete.',
  PAYLOAD_TOO_LARGE: 'The upload exceeded the size limit.',
  UNSUPPORTED_MEDIA_TYPE: 'The uploaded file type is not supported.',
  PAGE_LIMIT_EXCEEDED: 'The upload exceeded the page limit or contains a protected PDF.',
  RATE_LIMIT_EXCEEDED: 'The current scan limit was reached.',
  UNKNOWN_HTTP_ERROR: 'The scan request could not be completed.',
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
      return 'Preparing the scan'
    case 'queued':
      return 'Waiting for a scan slot'
    case 'validating':
      return 'Checking the upload'
    case 'extracting':
      return 'Preparing pages for review'
    case 'triaging_pages':
      return 'Reviewing each page'
    case 'analyzing_clauses':
      return 'Checking lease clauses'
    case 'verifying_quotes':
      return 'Checking quoted text'
    case 'completed':
      return 'Scan complete'
    case 'failed':
      return 'Scan stopped with an error'
    case 'cancelled':
      return 'Scan cancelled'
    case 'interrupted':
      return 'Scan interrupted'
  }
}

function eventDetails(event: ScanActivityEvent): string {
  switch (event.type) {
    case 'started':
      return 'Preparing a secure review of the uploaded lease.'
    case 'queued':
      return `Waiting up to ${event.wait_timeout_seconds} seconds for an available scanner.`
    case 'validating':
      return `${event.total_pages} ${event.total_pages === 1 ? 'page' : 'pages'} accepted for review.`
    case 'extracting':
      return `${event.pages_processed} pages prepared: ${event.text_pages} with extractable text and ${event.vision_pages} for visual review.`
    case 'triaging_pages':
      return `${event.valid_pages} kept for review; ${event.skipped_pages} skipped.`
    case 'analyzing_clauses':
      return 'Reviewing the lease for potential traps and missing safeguards.'
    case 'verifying_quotes':
      return 'Cross-checking quoted text against the extracted pages.'
    case 'completed':
      return `Review finished with ${event.findings_count} ${event.findings_count === 1 ? 'finding' : 'findings'}.`
    case 'failed':
      return ERROR_COPY[event.error_code]
    case 'cancelled':
      return 'The scan was stopped at your request. Its activity remains available until you clear it or start another scan.'
    case 'interrupted':
      return 'The page was refreshed while the scan was active. The scan did not resume; start a new scan to continue.'
  }
}

function statusCopy(activity: ScanActivityRecord): string {
  switch (activity.status) {
    case 'running':
      return 'In progress'
    case 'completed':
      return 'Completed'
    case 'failed':
      return 'Failed'
    case 'cancelled':
      return 'Cancelled'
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

  useEffect(() => {
    if (!open) return

    const activityShell = activityShellRef.current
    if (!activityShell || typeof activityShell.scrollIntoView !== 'function') return

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    activityShell.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'end',
    })
  }, [activity.events.length, open])

  return (
    <section
      aria-label="Scan activity history"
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
            <span className="scan-activity-summary-title">Scan activity</span>
            <span className={`scan-activity-status scan-activity-status-${activity.status}`}>
              {statusCopy(activity)}
            </span>
          </span>
          <ChevronDown aria-hidden="true" className="scan-activity-chevron" />
        </button>
        <div aria-hidden={!open} className="scan-activity-content" id="scan-activity-entries">
          <div className="scan-activity-content-inner">
            <ol aria-label="Scan process steps" className="scan-activity-list">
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
