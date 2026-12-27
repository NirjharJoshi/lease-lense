import type {
  SseAnalyzingClausesEvent,
  SseExtractingEvent,
  SseQueuedEvent,
  SseTriagingPagesEvent,
  SseValidatingEvent,
  SseVerifyingQuotesEvent,
} from '../../schemas/sseEvents'

type ScanProgressEvent =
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

function getProgressDetails(event: ScanProgressEvent | null): string {
  if (!event) return 'Preparing your scan…'

  switch (event.stage) {
    case 'queued':
      return `The scanner is busy. Waiting up to ${event.wait_timeout_seconds} seconds for an available slot.`
    case 'validating':
      return `${event.message} ${event.total_pages} ${event.total_pages === 1 ? 'page' : 'pages'} found.`
    case 'extracting':
      return `${event.message} ${event.pages_processed} pages processed: ${event.text_pages} text, ${event.vision_pages} visual.`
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

export function ScanProgressStepper({ event, onCancel }: ScanProgressStepperProps) {
  const currentStage = getCurrentStage(event)
  const currentIndex = PROGRESS_STAGES.findIndex((stage) => stage.id === currentStage)

  return (
    <section
      aria-label="Scan progress"
      className="space-y-5 rounded-2xl border border-sky-200 bg-white p-4 shadow-sm sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="text-lg font-semibold text-slate-950">Scanning your lease</h2>
          <p
            aria-atomic="true"
            aria-live="polite"
            className="text-sm leading-6 text-slate-700"
            role="status"
          >
            {getProgressDetails(event)}
          </p>
        </div>
        <button
          className="shrink-0 rounded-lg border border-rose-300 px-3 py-2 text-sm font-semibold text-rose-800 hover:bg-rose-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700"
          onClick={onCancel}
          type="button"
        >
          Cancel Scan
        </button>
      </div>

      <ol aria-label="Scan stages" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {PROGRESS_STAGES.map((stage, index) => {
          const isCurrent = stage.id === currentStage
          const isComplete = currentIndex >= 0 && index < currentIndex

          return (
            <li
              aria-current={isCurrent ? 'step' : undefined}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${
                isCurrent
                  ? 'border-sky-300 bg-sky-50 font-semibold text-sky-950'
                  : isComplete
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
              key={stage.id}
            >
              <span
                aria-hidden="true"
                className={`flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                  isCurrent
                    ? 'bg-sky-700 text-white'
                    : isComplete
                      ? 'bg-emerald-700 text-white'
                      : 'bg-slate-200 text-slate-700'
                }`}
              >
                {isComplete ? '✓' : index + 1}
              </span>
              {stage.label}
            </li>
          )
        })}
      </ol>
    </section>
  )
}
