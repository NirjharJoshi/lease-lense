import type { ScanReport } from '../../schemas/scanReport'

type ReportWarningsBannerProps = Pick<
  ScanReport,
  'overall_confidence' | 'handwriting_warnings' | 'skipped_pages'
>

type HandwritingWarning = ScanReport['handwriting_warnings'][number]
type SkippedPage = ScanReport['skipped_pages'][number]

const HANDWRITING_WARNING_LABEL: Record<HandwritingWarning['warning_type'], string> = {
  handwritten_margin_note: 'Handwritten note',
  strikethrough_edit: 'Crossed-out wording',
  pdf_annotation: 'Note added to the PDF',
}

const SKIPPED_PAGE_REASON: Record<SkippedPage['reason'], string> = {
  non_english: 'Page is not in English',
  irrelevant_junk: 'Page does not appear to be part of the lease',
  unreadable_blurry: 'Page is too blurry or unreadable',
}

export function ReportWarningsBanner({
  overall_confidence,
  handwriting_warnings,
  skipped_pages,
}: ReportWarningsBannerProps) {
  const hasWarnings = handwriting_warnings.length > 0 || skipped_pages.length > 0
  const hasLowConfidence = overall_confidence === 'low'

  if (!hasWarnings && !hasLowConfidence) return null

  return (
    <section
      aria-label="Page-level review warnings"
      aria-live="polite"
      className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950 sm:p-5"
      role="status"
    >
      <div className="space-y-1">
        <h2 className="font-semibold">Check these pages carefully</h2>
        {hasLowConfidence && (
          <p className="text-sm leading-6">
            This review may be less certain. Check the original lease pages before relying on it.
          </p>
        )}
        {handwriting_warnings.length > 0 && (
          <p className="text-sm leading-6">
            Handwriting or changes may be hard to read. Check the original pages carefully.
          </p>
        )}
      </div>

      {handwriting_warnings.length > 0 && (
        <ul aria-label="Handwriting and annotation warnings" className="space-y-2 text-sm">
          {handwriting_warnings.map((warning) => (
            <li
              className="rounded-lg border border-amber-200 bg-white/70 px-3 py-2"
              key={`${warning.page_number}-${warning.warning_type}`}
            >
              <span className="font-semibold">
                Page {warning.page_number}: {HANDWRITING_WARNING_LABEL[warning.warning_type]}.
              </span>{' '}
              {warning.note}
            </li>
          ))}
        </ul>
      )}

      {skipped_pages.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Pages not included in the review</h3>
          <ul aria-label="Skipped pages" className="space-y-2 text-sm">
            {skipped_pages.map((page) => (
              <li
                className="rounded-lg border border-amber-200 bg-white/70 px-3 py-2"
                key={page.page_number}
              >
                <span className="font-semibold">
                  Page {page.page_number}: {SKIPPED_PAGE_REASON[page.reason]}.
                </span>{' '}
                {page.note}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
