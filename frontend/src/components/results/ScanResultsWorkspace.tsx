import { Download, Trash2 } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'
import { exportReportJson } from '../../services/reportStorage'
import { FindingsList } from './FindingsList'
import { NegotiationPanel } from './NegotiationPanel'

interface ScanResultsWorkspaceProps {
  readonly report: ScanReport
  readonly onClearScan: () => void
}

type Finding = ScanReport['findings'][number]

const SEVERITIES = ['High', 'Medium', 'Low'] as const satisfies readonly Finding['severity'][]

const FINDING_TYPES = [
  { type: 'red_flag', label: 'Potentially unfair clauses' },
  { type: 'missing_clause', label: 'Missing safeguards' },
] as const satisfies readonly { type: Finding['finding_type']; label: string }[]

const CATEGORY_LABELS: Record<Finding['clause_category'], string> = {
  lock_in_trap: 'Lock-in period',
  deposit_refund_terms: 'Deposit refund',
  painting_repair_deductions: 'Repairs and deductions',
  notice_period_asymmetry: 'Notice period',
  rent_escalation: 'Rent increases',
  landlord_entry_privacy: 'Privacy and landlord entry',
  society_maintenance_passthrough: 'Maintenance charges',
  major_structural_repairs: 'Major repairs',
  subletting_guest_restrictions: 'Guests and subletting',
  unilateral_eviction_forfeiture: 'Eviction and forfeiture',
  fixture_inventory_gap: 'Fixture inventory',
  other_unfair_clause: 'Other clause',
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

export function ScanResultsWorkspace({ report, onClearScan }: ScanResultsWorkspaceProps) {
  const findingLabel = report.findings.length === 1 ? 'finding' : 'findings'
  const pageLabel =
    report.page_summary.analyzed_lease_pages === 1 ? 'page reviewed' : 'pages reviewed'
  const severityCounts = report.findings.reduce<Record<Finding['severity'], number>>(
    (counts, finding) => {
      counts[finding.severity] += 1
      return counts
    },
    { High: 0, Medium: 0, Low: 0 },
  )
  const findingTypeCounts = {
    red_flag: report.findings.filter((finding) => finding.finding_type === 'red_flag').length,
    missing_clause: report.findings.filter((finding) => finding.finding_type === 'missing_clause')
      .length,
  }
  const topicCounts = new Map<string, number>()
  for (const finding of report.findings) {
    const topic = CATEGORY_LABELS[finding.clause_category]
    topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1)
  }
  const topicBreakdown = [...topicCounts.entries()].sort(
    ([leftLabel, leftCount], [rightLabel, rightCount]) =>
      rightCount - leftCount || leftLabel.localeCompare(rightLabel),
  )

  return (
    <section aria-label="Scan results workspace" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-emerald-800">Agreement review complete</p>
          <h2 className="editorial-title text-2xl text-slate-950">Your scan results</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            onClick={() => exportReportJson(report)}
            type="button"
          >
            <Download aria-hidden="true" className="size-4" />
            Download Report JSON
          </button>
          <button
            className="inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-semibold text-rose-800 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700"
            onClick={onClearScan}
            type="button"
          >
            <Trash2 aria-hidden="true" className="size-4" />
            Clear Scan
          </button>
        </div>
      </div>

      <section aria-label="Review summary" className="report-overview">
        <div className="report-overview-header">
          <p className="report-overview-count">
            {report.findings.length}
            <span>{findingLabel}</span>
          </p>
          <div className="report-overview-context">
            <p className="report-overview-meta">
              {report.page_summary.analyzed_lease_pages} {pageLabel}
            </p>
            <p className="report-overview-meta">
              Confidence: <strong>{capitalize(report.overall_confidence)}</strong>
            </p>
          </div>
        </div>

        <div className="report-breakdown-grid">
          <section aria-label="Findings by severity" className="report-breakdown-group">
            <h3 className="report-breakdown-title">Severity</h3>
            <ul className="report-breakdown-list">
              {SEVERITIES.map((severity) => {
                const count = severityCounts[severity]
                const severityClass = severity.toLowerCase()
                return (
                  <li
                    aria-label={`${severity} severity: ${count}`}
                    className="report-breakdown-row"
                    key={severity}
                  >
                    <span
                      aria-hidden="true"
                      className={`report-severity-mark report-severity-mark-${severityClass}`}
                    />
                    <span>{severity}</span>
                    <strong>{count}</strong>
                  </li>
                )
              })}
            </ul>
          </section>

          <section aria-label="Findings by type" className="report-breakdown-group">
            <h3 className="report-breakdown-title">Finding type</h3>
            <ul className="report-breakdown-list">
              {FINDING_TYPES.map(({ type, label }) => {
                const count = findingTypeCounts[type]
                return (
                  <li aria-label={`${label}: ${count}`} className="report-breakdown-row" key={type}>
                    <span>{label}</span>
                    <strong>{count}</strong>
                  </li>
                )
              })}
            </ul>
          </section>

          <section aria-label="Findings by lease topic" className="report-breakdown-group">
            <h3 className="report-breakdown-title">Lease topics</h3>
            {topicBreakdown.length > 0 ? (
              <ul className="report-topic-list">
                {topicBreakdown.map(([topic, count]) => (
                  <li aria-label={`${topic}: ${count}`} className="report-topic" key={topic}>
                    <span>{topic}</span>
                    <strong>{count}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="report-breakdown-empty">No topics flagged</p>
            )}
          </section>
        </div>
      </section>

      <FindingsList report={report} />
      <NegotiationPanel report={report} />
    </section>
  )
}
