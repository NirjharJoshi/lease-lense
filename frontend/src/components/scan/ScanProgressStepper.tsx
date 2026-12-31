import { CircleStop } from 'lucide-react'
import type {
  SseAnalyzingClausesEvent,
  SseExtractingEvent,
  SseQueuedEvent,
  SseTriagingPagesEvent,
  SseValidatingEvent,
  SseVerifyingQuotesEvent,
} from '../../schemas/sseEvents'

export type ScanProgressEvent =
  | SseQueuedEvent
  | SseValidatingEvent
  | SseExtractingEvent
  | SseTriagingPagesEvent
  | SseAnalyzingClausesEvent
  | SseVerifyingQuotesEvent

interface ScanProgressStepperProps {
  readonly event: ScanProgressEvent | null
  readonly onCancel: () => void
}

const PROGRESS_STAGES = [
  { id: 'validating', label: 'Validating document' },
  { id: 'extracting', label: 'Extracting pages' },
  { id: 'triaging_pages', label: 'Filtering pages' },
  { id: 'analyzing_clauses', label: 'Analyzing clauses' },
  { id: 'verifying_quotes', label: 'Verifying quotes' },
] as const

type ProgressStage = (typeof PROGRESS_STAGES)[number]['id']

type IllustrationStage = ProgressStage | 'queued' | 'preparing'

function getProgressDetails(event: ScanProgressEvent | null): string {
  if (!event) return 'Preparing your secure lease review…'

  switch (event.stage) {
    case 'queued':
      return `The scanner is busy. Waiting up to ${event.wait_timeout_seconds} seconds for an available slot.`
    case 'validating':
      return `${event.message} ${event.total_pages} ${event.total_pages === 1 ? 'page' : 'pages'} found.`
    case 'extracting':
      return `${event.message} ${event.pages_processed} ${event.pages_processed === 1 ? 'page' : 'pages'} processed: ${event.text_pages} text, ${event.vision_pages} visual.`
    case 'triaging_pages':
      return `${event.message} ${event.valid_pages} valid and ${event.skipped_pages} skipped.`
    case 'analyzing_clauses':
    case 'verifying_quotes':
      return event.message
  }
}

function getCurrentStage(event: ScanProgressEvent | null): ProgressStage | null {
  if (!event || event.stage === 'queued') return null
  return event.stage
}

function getIllustrationStage(event: ScanProgressEvent | null): IllustrationStage {
  if (!event) return 'preparing'
  return event.stage
}

function LeaseLensIllustration({ stage }: { readonly stage: IllustrationStage }) {
  return (
    <div aria-hidden="true" className="lease-lens-art" data-stage={stage}>
      <svg
        className="lease-lens-illustration"
        viewBox="0 0 188 132"
        xmlns="http://www.w3.org/2000/svg"
      >
        <path className="lease-lens-sheet-shadow" d="M48 16h84l14 14v88H48z" />
        <path className="lease-lens-sheet" d="M38 8h84l14 14v88H38z" />
        <path className="lease-lens-fold" d="M122 8v15h14" />
        <path className="lease-lens-heading-line" d="M53 31h42" />
        <path
          className="lease-lens-clause-line"
          d="M53 43h58M53 54h48M53 70h58M53 81h42M53 97h58"
        />
        <path className="lease-lens-clause-line lease-lens-clause-line-short" d="M53 108h32" />
        <path className="lease-lens-focus-line" d="M49 70h66" />
        <path className="lease-lens-bookmark" d="M143 47h17v25l-8.5-5-8.5 5z" />
        <g className="lease-lens-focus">
          <circle className="lease-lens-ring" cx="82" cy="47" r="17" />
          <circle className="lease-lens-glint" cx="77" cy="42" r="3" />
          <path className="lease-lens-handle" d="m94 59 11 11" />
        </g>
        <path className="lease-lens-footnote" d="M145 91h13M145 99h10" />
      </svg>
    </div>
  )
}

export function ScanProgressStepper({ event, onCancel }: ScanProgressStepperProps) {
  const currentStage = getCurrentStage(event)
  const illustrationStage = getIllustrationStage(event)
  const currentIndex = PROGRESS_STAGES.findIndex((stage) => stage.id === currentStage)

  return (
    <section
      aria-label="Scan progress"
      className="scan-progress-panel"
      data-stage={illustrationStage}
    >
      <div className="scan-progress-main">
        <LeaseLensIllustration stage={illustrationStage} />
        <div className="scan-progress-copy">
          <div className="scan-progress-heading-row">
            <div>
              <p className="scan-progress-kicker">Lease Lense review</p>
              <h2>Scanning your lease</h2>
            </div>
            <button
              className="scan-control-button scan-control-button-danger scan-control-button-cancel"
              onClick={onCancel}
              type="button"
            >
              <CircleStop aria-hidden="true" className="size-4" />
              Cancel Scan
            </button>
          </div>
          <p aria-atomic="true" aria-live="polite" className="scan-progress-status" role="status">
            {getProgressDetails(event)}
          </p>
        </div>
      </div>

      <ol aria-label="Scan stages" className="scan-progress-stages">
        {PROGRESS_STAGES.map((stage, index) => {
          const isCurrent = stage.id === currentStage
          const isComplete = currentIndex >= 0 && index < currentIndex

          return (
            <li
              aria-current={isCurrent ? 'step' : undefined}
              className={`scan-progress-stage ${isCurrent ? 'is-current' : ''} ${isComplete ? 'is-complete' : ''}`}
              key={stage.id}
            >
              <span aria-hidden="true" className="scan-progress-stage-mark">
                {isComplete ? '✓' : index + 1}
              </span>
              <span>{stage.label}</span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
