import type { NormalizedHttpError } from '../../schemas/httpErrors'
import type { SseErrorEvent } from '../../schemas/sseEvents'

type ScanError = NormalizedHttpError | SseErrorEvent
type SkippedPage = NonNullable<SseErrorEvent['skipped_pages']>[number]

interface ScanErrorBannerProps {
  readonly error: ScanError
  readonly onRetry?: () => void
}

const HTTP_ERROR_COPY: Record<NormalizedHttpError['errorCode'], string> = {
  INVALID_REQUEST: 'Check your files. Choose one PDF or 1–15 JPG/PNG photos.',
  TURNSTILE_FAILED: 'The security check did not finish. Please try again.',
  PAYLOAD_TOO_LARGE: 'This upload is larger than 15 MB. Choose a smaller file or fewer pages.',
  UNSUPPORTED_MEDIA_TYPE: 'This file type is not supported. Choose a PDF, JPG, or PNG file.',
  PAGE_LIMIT_EXCEEDED:
    'This upload has too many pages, or the PDF is password-protected. Use an unlocked PDF with no more than 15 pages.',
  RATE_LIMIT_EXCEEDED: 'You have reached the review limit for now.',
  INTERNAL_ERROR: 'The review service is temporarily unavailable. Please try again later.',
  UNKNOWN_HTTP_ERROR: 'We could not complete your review. Please try again.',
}

const SSE_ERROR_COPY: Record<SseErrorEvent['error_code'], string> = {
  QUEUE_TIMEOUT: 'Your review could not start in time. Please try again.',
  PDF_CORRUPT_OR_ENCRYPTED:
    'We could not open this PDF. Check that it is not damaged or password-protected, then try again.',
  NO_VALID_ENGLISH_LEASE_PAGES:
    'We could not find readable English lease pages. Review the page previews or add clearer pages.',
  LLM_PROVIDER_UNAVAILABLE: 'The AI service is temporarily unavailable. Please try again shortly.',
  ANALYSIS_SCHEMA_ERROR: 'We could not complete your review this time. Please try again.',
  INTERNAL_ERROR: 'Something went wrong while reviewing your lease. Please try again.',
}

const SKIPPED_PAGE_REASON: Record<SkippedPage['reason'], string> = {
  non_english: 'Page is not in English',
  irrelevant_junk: 'Page does not appear to be part of a lease',
  unreadable_blurry: 'Page is too blurry or hard to read',
}

function isSseError(error: ScanError): error is SseErrorEvent {
  return 'error_code' in error
}

function formatRetryAfter(seconds: number): string {
  if (seconds <= 0) return 'You can try again now.'

  let remaining = Math.floor(seconds)
  const units = [
    { seconds: 86_400, label: 'day' },
    { seconds: 3_600, label: 'hour' },
    { seconds: 60, label: 'minute' },
    { seconds: 1, label: 'second' },
  ] as const
  const parts: string[] = []

  for (const unit of units) {
    const amount = Math.floor(remaining / unit.seconds)
    if (amount > 0) {
      parts.push(`${amount} ${unit.label}${amount === 1 ? '' : 's'}`)
      remaining %= unit.seconds
    }
    if (parts.length === 2) break
  }

  return `Please try again in ${parts.join(' and ')}.`
}

export function ScanErrorBanner({ error, onRetry }: ScanErrorBannerProps) {
  const isSse = isSseError(error)
  const errorCode = isSse ? error.error_code : error.errorCode
  const message = isSse ? SSE_ERROR_COPY[error.error_code] : HTTP_ERROR_COPY[error.errorCode]
  const retryAfterSeconds = isSse ? undefined : error.retryAfterSeconds
  const skippedPages =
    isSse && error.error_code === 'NO_VALID_ENGLISH_LEASE_PAGES' ? error.skipped_pages : null
  const showRetryButton = isSse && error.retryable && onRetry !== undefined

  return (
    <section
      aria-labelledby="scan-error-title"
      className="error-arrival space-y-3 rounded-xl border border-rose-300 bg-rose-50 p-4 text-rose-950 sm:p-5"
      key={`${errorCode}:${message}`}
      role="alert"
    >
      <div className="space-y-1">
        <h2 className="font-semibold" id="scan-error-title">
          We couldn’t finish your review
        </h2>
        <p className="text-sm leading-6">{message}</p>
        {errorCode === 'RATE_LIMIT_EXCEEDED' && (
          <p className="text-sm font-medium">
            {retryAfterSeconds === undefined
              ? 'Please try again later.'
              : formatRetryAfter(retryAfterSeconds)}
          </p>
        )}
      </div>

      {skippedPages && skippedPages.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Pages that could not be reviewed</h3>
          <ol className="list-inside list-disc space-y-1 text-sm" aria-label="Pages not included">
            {skippedPages.map((page) => (
              <li key={page.page_number}>
                <span className="font-medium">Page {page.page_number}:</span>{' '}
                {SKIPPED_PAGE_REASON[page.reason]}. {page.note}
              </li>
            ))}
          </ol>
        </div>
      )}

      {showRetryButton && (
        <button
          className="rounded-lg bg-rose-800 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-800"
          onClick={onRetry}
          type="button"
        >
          Try again
        </button>
      )}
    </section>
  )
}
