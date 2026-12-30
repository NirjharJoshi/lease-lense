import { Download, Trash2 } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'
import { exportReportJson } from '../../services/reportStorage'
import { FindingsList } from './FindingsList'
import { NegotiationPanel } from './NegotiationPanel'

interface ScanResultsWorkspaceProps {
  readonly report: ScanReport
  readonly onClearScan: () => void
}

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

export function ScanResultsWorkspace({ report, onClearScan }: ScanResultsWorkspaceProps) {
  const findingLabel = report.findings.length === 1 ? 'finding' : 'findings'
  const pageLabel =
    report.page_summary.analyzed_lease_pages === 1 ? 'page reviewed' : 'pages reviewed'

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

      <div aria-label="Review summary" className="report-overview">
        <p className="report-overview-count">
          {report.findings.length}
          <span>{findingLabel}</span>
        </p>
        <p className="report-overview-meta">
          {report.page_summary.analyzed_lease_pages} {pageLabel}
        </p>
        <p className="report-overview-meta">
          Confidence: <strong>{capitalize(report.overall_confidence)}</strong>
        </p>
      </div>

      <FindingsList report={report} />
      <NegotiationPanel report={report} />
    </section>
  )
}
