import { useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { Download, FileText, MessageSquareText, Trash2 } from 'lucide-react'
import type { ScanReport } from '../../schemas/scanReport'
import { exportReportJson } from '../../services/reportStorage'
import { FindingsList } from './FindingsList'
import { NegotiationPanel } from './NegotiationPanel'
import { ReportWarningsBanner } from './ReportWarningsBanner'
import { CLAUSE_CATEGORY_LABELS } from './findingLabels'

interface ScanResultsWorkspaceProps {
  readonly report: ScanReport
  readonly onClearScan: () => void
}

type Finding = ScanReport['findings'][number]

const SEVERITIES = ['High', 'Medium', 'Low'] as const satisfies readonly Finding['severity'][]

const FINDING_TYPES = [
  { type: 'red_flag', label: 'Potentially unfair terms' },
  { type: 'missing_clause', label: 'Protections that may be missing' },
] as const satisfies readonly { type: Finding['finding_type']; label: string }[]

const RESULT_TAB_IDS = ['review', 'negotiation'] as const

type ResultTabId = (typeof RESULT_TAB_IDS)[number]

function capitalize(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`
}

export function ScanResultsWorkspace({ report, onClearScan }: ScanResultsWorkspaceProps) {
  const [activeResultTab, setActiveResultTab] = useState<ResultTabId>('review')
  const [focusFindingId, setFocusFindingId] = useState<string | null>(null)
  const resultTabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const findingLabel = report.findings.length === 1 ? 'point to review' : 'points to review'
  const negotiationEditLabel =
    report.negotiation_edits.length === 0
      ? 'No edits'
      : `${report.negotiation_edits.length} ${
          report.negotiation_edits.length === 1 ? 'suggested edit' : 'suggested edits'
        }`

  function activateResultTab(tab: ResultTabId) {
    setActiveResultTab(tab)
    if (tab === 'review') setFocusFindingId(null)
  }

  function handleResultTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex: number | null = null

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % RESULT_TAB_IDS.length
    if (event.key === 'ArrowLeft')
      nextIndex = (currentIndex - 1 + RESULT_TAB_IDS.length) % RESULT_TAB_IDS.length
    if (event.key === 'Home') nextIndex = 0
    if (event.key === 'End') nextIndex = RESULT_TAB_IDS.length - 1

    if (nextIndex !== null) {
      event.preventDefault()
      const nextTab = RESULT_TAB_IDS[nextIndex]
      activateResultTab(nextTab)
      resultTabRefs.current[nextIndex]?.focus()
    }
  }

  function reviewSuggestedEdit(findingId: string) {
    setFocusFindingId(findingId)
    setActiveResultTab('negotiation')
  }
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
    const topic = CLAUSE_CATEGORY_LABELS[finding.clause_category]
    topicCounts.set(topic, (topicCounts.get(topic) ?? 0) + 1)
  }
  const topicBreakdown = [...topicCounts.entries()].sort(
    ([leftLabel, leftCount], [rightLabel, rightCount]) =>
      rightCount - leftCount || leftLabel.localeCompare(rightLabel),
  )

  return (
    <section aria-label="Lease review results" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <p className="text-sm font-semibold text-emerald-800">Lease review complete</p>
          <h2
            className="editorial-title text-2xl text-slate-950"
            id="scan-results-title"
            tabIndex={-1}
          >
            Your review results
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
            className="scan-control-button scan-control-button-danger"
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
              How clear the review is: <strong>{capitalize(report.overall_confidence)}</strong>
            </p>
          </div>
        </div>

        <div className="report-breakdown-grid">
          <section aria-label="Points by priority" className="report-breakdown-group">
            <h3 className="report-breakdown-title">Priority</h3>
            <ul className="report-breakdown-list">
              {SEVERITIES.map((severity) => {
                const count = severityCounts[severity]
                const severityClass = severity.toLowerCase()
                return (
                  <li
                    aria-label={`${severity} priority: ${count}`}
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

          <section aria-label="Points by type" className="report-breakdown-group">
            <h3 className="report-breakdown-title">What we found</h3>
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

          <section aria-label="Points by lease topic" className="report-breakdown-group">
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
              <p className="report-breakdown-empty">No topics to review</p>
            )}
          </section>
        </div>
      </section>

      <ReportWarningsBanner
        handwriting_warnings={report.handwriting_warnings}
        overall_confidence={report.overall_confidence}
        skipped_pages={report.skipped_pages}
      />

      <div aria-label="Lease review sections" className="results-section-tabs" role="tablist">
        {RESULT_TAB_IDS.map((tab, index) => {
          const isActive = activeResultTab === tab
          const tabId = `results-tab-${tab}`
          const countLabel =
            tab === 'review' ? `${report.findings.length} ${findingLabel}` : negotiationEditLabel

          return (
            <button
              aria-controls={`results-panel-${tab}`}
              aria-selected={isActive}
              className="results-section-tab"
              id={tabId}
              key={tab}
              onClick={() => activateResultTab(tab)}
              onKeyDown={(event) => handleResultTabKeyDown(event, index)}
              ref={(element) => {
                resultTabRefs.current[index] = element
              }}
              role="tab"
              tabIndex={isActive ? 0 : -1}
              type="button"
            >
              <span className="results-section-tab-label">
                {tab === 'review' ? (
                  <FileText aria-hidden="true" className="size-4" />
                ) : (
                  <MessageSquareText aria-hidden="true" className="size-4" />
                )}
                <span>
                  {tab === 'review' ? 'What to review' : 'Suggested wording and messages'}
                </span>
              </span>
              <span className="results-section-tab-count">{countLabel}</span>
            </button>
          )
        })}
      </div>

      <div
        aria-labelledby="results-tab-review"
        className="results-section-panel"
        hidden={activeResultTab !== 'review'}
        id="results-panel-review"
        role="tabpanel"
        tabIndex={0}
      >
        <FindingsList report={report} onReviewSuggestedEdit={reviewSuggestedEdit} />
      </div>
      <div
        aria-labelledby="results-tab-negotiation"
        className="results-section-panel"
        hidden={activeResultTab !== 'negotiation'}
        id="results-panel-negotiation"
        role="tabpanel"
        tabIndex={0}
      >
        <NegotiationPanel report={report} focusFindingId={focusFindingId} />
      </div>

      <aside
        aria-label="Legal disclaimer"
        className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600"
      >
        {report.legal_disclaimer}
      </aside>
    </section>
  )
}
