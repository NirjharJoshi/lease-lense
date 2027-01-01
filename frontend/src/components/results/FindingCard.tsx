import { AlertCircle, AlertTriangle, CheckCircle2, FileText, MessageSquareText } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'
import { CLAUSE_CATEGORY_LABELS } from './findingLabels'

type Finding = ScanReport['findings'][number]
type SeverityIcon = LucideIcon

interface FindingCardProps {
  readonly finding: Finding
  readonly hasSuggestedEdit: boolean
  readonly onReviewSuggestedEdit?: (findingId: string) => void
}

const SEVERITY_BADGE_STYLES: Record<Finding['severity'], string> = {
  High: 'severity-high',
  Medium: 'severity-medium',
  Low: 'severity-low',
}

const SEVERITY_ICONS: Record<Finding['severity'], SeverityIcon> = {
  High: AlertTriangle,
  Medium: AlertCircle,
  Low: CheckCircle2,
}

type QuoteStatus = Exclude<Finding['quote_status'], 'not_applicable'>

const QUOTE_STATUS_COPY: Record<QuoteStatus, { label: string; explanation: string }> = {
  verified: {
    label: 'Verified',
    explanation: 'Matched against extracted lease text.',
  },
  unverified: {
    label: 'Unverified',
    explanation: 'Could not be confirmed against extracted lease text.',
  },
  visual_unverified: {
    label: 'Visual unverified',
    explanation: 'Check this quote against the original page image.',
  },
}

export function FindingCard({
  finding,
  hasSuggestedEdit,
  onReviewSuggestedEdit,
}: FindingCardProps) {
  const quoteStatus =
    finding.finding_type === 'red_flag' && finding.quote_status !== 'not_applicable'
      ? QUOTE_STATUS_COPY[finding.quote_status]
      : null
  const SeverityIcon = SEVERITY_ICONS[finding.severity]
  const sourceReference = [
    finding.source_ref.page_number == null ? null : `Page ${finding.source_ref.page_number}`,
    finding.source_ref.clause_label ? `Clause ${finding.source_ref.clause_label}` : null,
  ]
    .filter((reference): reference is string => reference !== null)
    .join(', ')

  const QuoteStatusIcon = finding.quote_status === 'verified' ? CheckCircle2 : AlertCircle

  return (
    <article aria-labelledby={`${finding.finding_id}-title`} className="finding-card">
      <header className="finding-card-topline">
        <p className="finding-card-category">{CLAUSE_CATEGORY_LABELS[finding.clause_category]}</p>
        <span
          aria-label={`Severity: ${finding.severity}`}
          className={`severity-badge inline-flex shrink-0 items-center gap-1.5 border px-2.5 py-1 text-xs font-semibold ${SEVERITY_BADGE_STYLES[finding.severity]}`}
        >
          <SeverityIcon aria-hidden="true" className="size-3.5" />
          {finding.severity}
        </span>
      </header>

      {sourceReference && (
        <div className="finding-card-source">
          <FileText aria-hidden="true" className="size-4" />
          <span>{sourceReference}</span>
        </div>
      )}

      <h3 className="finding-card-title" id={`${finding.finding_id}-title`}>
        {finding.title}
      </h3>
      <p className="finding-card-copy">{finding.plain_english_impact}</p>

      {finding.source_ref.verbatim_quote ? (
        <figure className="evidence-quote">
          <figcaption className="finding-card-evidence-label">Lease wording</figcaption>
          <blockquote>{finding.source_ref.verbatim_quote}</blockquote>
        </figure>
      ) : finding.finding_type === 'missing_clause' ? (
        <p className="finding-card-no-quote">
          No verbatim quote is expected for a missing safeguard.
        </p>
      ) : null}

      {quoteStatus && (
        <div className="finding-card-status">
          <span
            aria-label={`Quote status: ${finding.quote_status}`}
            className={`finding-card-status-tag finding-card-status-${finding.quote_status}`}
          >
            <QuoteStatusIcon aria-hidden="true" className="size-4" />
            {quoteStatus.label}
          </span>
          <p>{quoteStatus.explanation}</p>
        </div>
      )}

      {hasSuggestedEdit && onReviewSuggestedEdit && (
        <button
          aria-label={`Review suggested edit for finding ${finding.finding_id}`}
          className="finding-card-action"
          onClick={() => onReviewSuggestedEdit(finding.finding_id)}
          type="button"
        >
          <span>Review suggested edit</span>
          <MessageSquareText aria-hidden="true" className="size-4" />
        </button>
      )}
    </article>
  )
}
