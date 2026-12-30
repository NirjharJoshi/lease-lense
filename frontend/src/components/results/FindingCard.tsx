import { AlertCircle, AlertTriangle, CheckCircle2 } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'

type Finding = ScanReport['findings'][number]
type SeverityIcon = LucideIcon

interface FindingCardProps {
  readonly finding: Finding
}

const SEVERITY_STYLES: Record<Finding['severity'], string> = {
  High: 'finding-card-high',
  Medium: 'finding-card-medium',
  Low: 'finding-card-low',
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

const QUOTE_STATUS_COPY: Record<Finding['quote_status'], { label: string; explanation: string }> = {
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
  not_applicable: {
    label: 'Not applicable',
    explanation: 'A verbatim quote does not apply to a missing-clause finding.',
  },
}

function formatCategory(category: Finding['clause_category']): string {
  return category
    .split('_')
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(' ')
}

export function FindingCard({ finding }: FindingCardProps) {
  const quoteStatus = QUOTE_STATUS_COPY[finding.quote_status]
  const SeverityIcon = SEVERITY_ICONS[finding.severity]
  const sourceReference = [
    finding.source_ref.page_number == null ? null : `Page ${finding.source_ref.page_number}`,
    finding.source_ref.clause_label ? `Clause ${finding.source_ref.clause_label}` : null,
  ]
    .filter((reference): reference is string => reference !== null)
    .join(' / ')

  return (
    <article
      aria-labelledby={`${finding.finding_id}-title`}
      className={`finding-card space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5 ${SEVERITY_STYLES[finding.severity]}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          aria-label={`Severity: ${finding.severity}`}
          className={`severity-badge inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${SEVERITY_BADGE_STYLES[finding.severity]}`}
        >
          <SeverityIcon aria-hidden="true" className="size-3.5" />
          {finding.severity}
        </span>
        <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
          {finding.finding_type === 'red_flag' ? 'Red flag' : 'Missing safeguard'}
        </span>
        <span className="text-xs text-slate-600">
          Category: {formatCategory(finding.clause_category)}
        </span>
      </div>

      <div className="space-y-2">
        <h3 className="text-base font-semibold text-slate-950" id={`${finding.finding_id}-title`}>
          {finding.title}
        </h3>
        <p className="text-sm leading-6 text-slate-700">{finding.plain_english_impact}</p>
      </div>

      {finding.source_ref.verbatim_quote ? (
        <figure className="evidence-quote space-y-2 rounded-lg border-l-4 bg-slate-50 px-4 py-3">
          <blockquote className="text-sm leading-6 text-slate-800">
            {finding.source_ref.verbatim_quote}
          </blockquote>
          {sourceReference && (
            <figcaption className="font-mono text-xs font-medium text-slate-600">
              {sourceReference}
            </figcaption>
          )}
        </figure>
      ) : finding.finding_type === 'missing_clause' ? (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-sm leading-6 text-slate-700">
          No verbatim quote is expected for a missing safeguard.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-slate-100 pt-3">
        <span
          aria-label={`Quote status: ${finding.quote_status}`}
          className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800"
        >
          {quoteStatus.label}
        </span>
        <p className="text-xs leading-5 text-slate-600">{quoteStatus.explanation}</p>
      </div>
    </article>
  )
}
