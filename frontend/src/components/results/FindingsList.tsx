import type { ScanReport } from '../../schemas/scanReport'
import { FindingCard } from './FindingCard'
import { ReportWarningsBanner } from './ReportWarningsBanner'

interface FindingsListProps {
  readonly report: Pick<
    ScanReport,
    | 'overall_confidence'
    | 'handwriting_warnings'
    | 'skipped_pages'
    | 'findings'
    | 'legal_disclaimer'
  >
}

export function FindingsList({ report }: FindingsListProps) {
  const redFlags = report.findings.filter((finding) => finding.finding_type === 'red_flag')
  const missingClauses = report.findings.filter(
    (finding) => finding.finding_type === 'missing_clause',
  )

  return (
    <section aria-labelledby="findings-list-title" className="space-y-5">
      <h2
        className="editorial-title text-2xl text-slate-950"
        id="findings-list-title"
        tabIndex={-1}
      >
        What to review
      </h2>

      <ReportWarningsBanner
        handwriting_warnings={report.handwriting_warnings}
        overall_confidence={report.overall_confidence}
        skipped_pages={report.skipped_pages}
      />

      {report.findings.length === 0 ? (
        <div
          className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 sm:p-5"
          role="status"
        >
          <h3 className="font-semibold text-emerald-950">
            No red flags or missing safeguards were identified
          </h3>
          <p className="mt-1 text-sm leading-6 text-emerald-950/80">
            This is an informational review and may not capture every issue. Check the original
            agreement carefully.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {redFlags.length > 0 && (
            <section aria-labelledby="red-flag-findings-title" className="space-y-3">
              <h3 className="text-lg font-semibold text-slate-950" id="red-flag-findings-title">
                {redFlags.length === 1
                  ? 'One potentially unfair clause'
                  : `${redFlags.length} potentially unfair clauses`}
              </h3>
              <ul aria-label="Red flag findings" className="space-y-3">
                {redFlags.map((finding) => (
                  <li key={finding.finding_id}>
                    <FindingCard finding={finding} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {missingClauses.length > 0 && (
            <section aria-labelledby="missing-clause-findings-title" className="space-y-3">
              <h3
                className="text-lg font-semibold text-slate-950"
                id="missing-clause-findings-title"
              >
                Missing safeguards
              </h3>
              <ul aria-label="Missing safeguard findings" className="space-y-3">
                {missingClauses.map((finding) => (
                  <li key={finding.finding_id}>
                    <FindingCard finding={finding} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      <aside
        aria-label="Legal disclaimer"
        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600"
      >
        {report.legal_disclaimer}
      </aside>
    </section>
  )
}
