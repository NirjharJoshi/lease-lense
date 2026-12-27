import { Download, Trash2 } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'
import { exportReportJson } from '../../services/reportStorage'
import { FindingsList } from './FindingsList'
import { NegotiationPanel } from './NegotiationPanel'

interface ScanResultsWorkspaceProps {
  readonly report: ScanReport
  readonly onClearScan: () => void
}

export function ScanResultsWorkspace({ report, onClearScan }: ScanResultsWorkspaceProps) {
  return (
    <section aria-label="Scan results workspace" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm font-semibold uppercase tracking-[0.14em] text-emerald-800">
            Agreement review complete
          </p>
          <h2 className="text-2xl font-semibold tracking-tight text-slate-950">
            Your scan results
          </h2>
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

      <FindingsList report={report} />
      <NegotiationPanel report={report} />
    </section>
  )
}
