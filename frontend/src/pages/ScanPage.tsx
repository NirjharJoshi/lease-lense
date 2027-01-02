import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Info, LoaderCircle, Trash2, X } from 'lucide-react'
import { Link, useOutletContext } from 'react-router-dom'
import {
  BlackoutEditorModal,
  type BlackoutEditorSaveResult,
} from '../components/redaction/BlackoutEditorModal'
import { ScanActivityTrail } from '../components/scan/ScanActivityTrail'
import { ScanErrorBanner } from '../components/scan/ScanErrorBanner'
import { ScanProgressStepper } from '../components/scan/ScanProgressStepper'
import { TurnstileShield, type TurnstileShieldHandle } from '../components/security/TurnstileShield'
import { ScanResultsWorkspace } from '../components/results/ScanResultsWorkspace'
import { LeaseDropzone } from '../components/upload/LeaseDropzone'
import { PageThumbnailStrip } from '../components/upload/PageThumbnailStrip'
import type { ScanActivityStatus } from '../schemas/scanActivity'
import { useLeaseScan } from '../hooks/useLeaseScan'
import { useUploadStaging } from '../hooks/useUploadStaging'
import type { BackendWarmupState } from '../hooks/useBackendWarmup'
import type { PreparedUploadPayload } from '../types/upload'

export interface ScanSubmissionSlotProps {
  readonly preparedPayload: PreparedUploadPayload | null
  readonly clearStaging: () => Promise<void>
  readonly onReadyToScan: (payload: PreparedUploadPayload) => void
}

export interface ScanPageProps {
  /** F07 can render Turnstile and scan controls here without owning media state. */
  readonly renderSubmitSlot?: (props: ScanSubmissionSlotProps) => ReactNode
  /** Notifies the future scan workspace whenever a payload becomes ready. */
  readonly onReadyToScan?: (payload: PreparedUploadPayload) => void
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function PreparationInfoPopover() {
  const [isOpen, setIsOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!isOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setIsOpen(false)
      }
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setIsOpen(false)
      triggerRef.current?.focus()
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  const closePopover = () => {
    setIsOpen(false)
    triggerRef.current?.focus()
  }

  return (
    <div className="prep-info" ref={containerRef}>
      <button
        aria-controls="preparation-info-panel"
        aria-expanded={isOpen}
        className="prep-info-trigger"
        onClick={() => setIsOpen((open) => !open)}
        ref={triggerRef}
        type="button"
      >
        <Info aria-hidden="true" className="size-4" />
        <span>Privacy details</span>
      </button>
      <div
        aria-labelledby="preparation-info-title"
        className="prep-info-popover"
        hidden={!isOpen}
        id="preparation-info-panel"
        role="region"
      >
        <div className="prep-info-heading">
          <h3 id="preparation-info-title">How your lease is handled</h3>
          <button
            aria-label="Close privacy details"
            className="prep-info-close"
            onClick={closePopover}
            type="button"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        <p>
          Photos are prepared in your browser. Any black boxes you add are included on the pages
          sent for review. PDF pages you leave unchanged are sent as they are.
        </p>
        <p>
          When you start a review, the lease pages you submit are sent to Lease Lense and an
          external AI service. The AI service and the model it uses follow their own privacy
          policies and account settings. Lease Lense can’t guarantee how long they keep your
          information. You can’t choose another AI service or set your own privacy options yet.
        </p>
        <Link className="prep-info-link" to="/privacy">
          Read full privacy details
        </Link>
      </div>
    </div>
  )
}

export function ScanPage({ renderSubmitSlot, onReadyToScan }: ScanPageProps) {
  const { status } = useOutletContext<BackendWarmupState>()
  const staging = useUploadStaging()
  const leaseScan = useLeaseScan()
  const turnstileRef = useRef<TurnstileShieldHandle>(null)
  const scanProgressRef = useRef<HTMLDivElement>(null)
  const previousActivityStatusRef = useRef<ScanActivityStatus | null>(null)
  const focusResultsAfterCollapseRef = useRef(false)
  const [activePageNumber, setActivePageNumber] = useState<number | null>(null)
  const [activityDisclosureOpen, setActivityDisclosureOpen] = useState(false)
  const activePage = staging.pages.find((page) => page.pageNumber === activePageNumber)
  const activityStatus = leaseScan.state.activity?.status ?? null
  const activityIsOpen =
    activityStatus !== null && activityStatus !== 'completed' ? true : activityDisclosureOpen
  const isScanning =
    leaseScan.state.status === 'verifying_turnstile' || leaseScan.state.status === 'streaming'

  useEffect(() => {
    if (!isScanning) return
    const progressTarget = scanProgressRef.current
    if (!progressTarget || typeof progressTarget.scrollIntoView !== 'function') return

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    progressTarget.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    })
  }, [isScanning])

  useEffect(() => {
    const previousStatus = previousActivityStatusRef.current
    previousActivityStatusRef.current = activityStatus

    if (activityStatus === null) {
      focusResultsAfterCollapseRef.current = false
      setActivityDisclosureOpen(false)
      return
    }
    if (activityStatus !== 'completed') {
      focusResultsAfterCollapseRef.current = false
      setActivityDisclosureOpen(true)
      return
    }
    if (previousStatus !== 'running') {
      focusResultsAfterCollapseRef.current = false
      setActivityDisclosureOpen(false)
      return
    }

    focusResultsAfterCollapseRef.current = true
    setActivityDisclosureOpen(false)
  }, [activityStatus])

  useLayoutEffect(() => {
    if (activityDisclosureOpen || !focusResultsAfterCollapseRef.current) return

    focusResultsAfterCollapseRef.current = false
    const resultsHeading = document.getElementById('scan-results-title')
    const findingsHeading = document.getElementById('findings-list-title')
    if (!(resultsHeading instanceof HTMLElement) || !(findingsHeading instanceof HTMLElement)) {
      return
    }

    const prefersReducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    findingsHeading.focus({ preventScroll: true })
    resultsHeading.scrollIntoView?.({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    })
  }, [activityDisclosureOpen])

  useEffect(() => {
    if (staging.preparedPayload) onReadyToScan?.(staging.preparedPayload)
  }, [onReadyToScan, staging.preparedPayload])

  const handleRedactionSave = (result: BlackoutEditorSaveResult) => staging.saveRedaction(result)
  const handleScan = () => {
    previousActivityStatusRef.current = 'running'
    setActivityDisclosureOpen(true)
    void leaseScan.startScan(staging.preparedPayload, turnstileRef.current)
  }
  const handleActivityOpenChange = (open: boolean) => {
    if (activityStatus !== null && activityStatus !== 'completed') {
      setActivityDisclosureOpen(true)
      return
    }
    setActivityDisclosureOpen(open)
  }
  const handleClearScan = () => {
    setActivePageNumber(null)
    leaseScan.clearScan(turnstileRef.current)
    void staging.clearStaging()
  }

  const builtInSubmissionSlot = (
    <div className="space-y-3">
      <TurnstileShield ref={turnstileRef} />
      {status !== 'ready' && (
        <p className="scan-backend-wait-note" id="scan-backend-wait-note">
          {status === 'waking' ? (
            <>
              <LoaderCircle
                aria-hidden="true"
                className="size-4 shrink-0 motion-safe:animate-spin"
              />
              <span>
                Your review is getting ready. This button will be available when it’s ready.
              </span>
            </>
          ) : (
            <span>The review service isn’t ready yet. You can start when it’s available.</span>
          )}
        </p>
      )}
      <button
        aria-describedby={status !== 'ready' ? 'scan-backend-wait-note' : undefined}
        className="w-full rounded-lg bg-emerald-800 px-4 py-3 text-sm font-semibold text-white hover:bg-emerald-900 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
        disabled={
          status !== 'ready' || !staging.preparedPayload || staging.isProcessing || isScanning
        }
        onClick={handleScan}
        type="button"
      >
        Review my lease
      </button>
    </div>
  )
  const submissionSlot = renderSubmitSlot
    ? renderSubmitSlot({
        preparedPayload: staging.preparedPayload,
        clearStaging: staging.clearStaging,
        onReadyToScan: (payload) => onReadyToScan?.(payload),
      })
    : builtInSubmissionSlot

  return (
    <section aria-labelledby="scan-page-title" className="scan-page space-y-8">
      <div className="space-y-3">
        <p className="page-kicker">Lease review</p>
        <h1 id="scan-page-title" className="scan-page-title">
          Prepare your lease for review
        </h1>
        <p className="max-w-2xl text-base leading-7 text-slate-600">
          Upload an English residential lease, review each page, and use a solid black box to cover
          personal details before your lease is sent for review.
        </p>
      </div>

      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.7fr)]">
        <div className="upload-panel min-w-0 space-y-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">
                {staging.mode === 'pdf' ? 'Review pages' : 'Upload your lease'}
              </h2>
              {staging.mode !== 'pdf' && (
                <p className="mt-1 text-sm text-slate-600">
                  Choose one PDF or up to 15 JPG/PNG photos. Page preparation stays in your browser.
                </p>
              )}
            </div>
            {staging.mode && (
              <button
                className="scan-control-button scan-control-button-danger"
                onClick={() => {
                  setActivePageNumber(null)
                  void staging.clearStaging()
                }}
                type="button"
              >
                <Trash2 aria-hidden="true" className="size-4" />
                Clear upload
              </button>
            )}
          </div>

          {staging.mode !== 'pdf' && (
            <LeaseDropzone
              currentMode={staging.mode}
              onFilesAccepted={staging.onFilesAccepted}
              photoCount={staging.mode === 'images' ? staging.pages.length : 0}
            />
          )}

          {staging.isProcessing && (
            <p className="text-sm text-slate-600" role="status">
              Getting your pages ready…
            </p>
          )}
          {staging.error && (
            <p
              className="error-arrival rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
              key={staging.error}
              role="alert"
            >
              {staging.error}
            </p>
          )}

          {staging.mode && (
            <PageThumbnailStrip
              mode={staging.mode}
              onMovePage={staging.movePage}
              onOpenRedaction={setActivePageNumber}
              onRemovePage={staging.removePage}
              onRequestThumbnail={staging.requestThumbnail}
              pages={staging.pages}
              showHeading={staging.mode !== 'pdf'}
            />
          )}
        </div>

        <aside className="prep-panel h-fit rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 sm:p-6">
          <div className="prep-panel-heading">
            <h2 className="font-semibold text-emerald-950">Before you start your review</h2>
            <PreparationInfoPopover />
          </div>
          <p className="mt-2 text-sm leading-6 text-emerald-950/80">
            Review your pages and use a solid black box to cover any personal details you don’t want
            included.
          </p>
          {staging.mode && (
            <p
              aria-live="polite"
              className="mt-4 rounded-lg bg-white/80 px-3 py-2 text-sm text-slate-700"
            >
              Upload size: <strong>{formatBytes(staging.payloadBytes)}</strong> of 15 MB
            </p>
          )}
          {submissionSlot && <div className="mt-5">{submissionSlot}</div>}
        </aside>
      </div>

      {isScanning && (
        <div className="scan-progress-scroll-target" ref={scanProgressRef}>
          <ScanProgressStepper
            event={leaseScan.state.status === 'streaming' ? leaseScan.state.progress : null}
            onCancel={leaseScan.cancelScan}
          />
          {leaseScan.state.activity && (
            <ScanActivityTrail
              activity={leaseScan.state.activity}
              onOpenChange={handleActivityOpenChange}
              open={activityIsOpen}
            />
          )}
        </div>
      )}
      {leaseScan.state.status === 'error' && (
        <>
          <ScanErrorBanner error={leaseScan.state.error} onRetry={handleScan} />
          <ScanActivityTrail
            activity={leaseScan.state.activity}
            onClear={handleClearScan}
            onOpenChange={handleActivityOpenChange}
            open={activityIsOpen}
            showClearButton
          />
        </>
      )}
      {(leaseScan.state.status === 'cancelled' || leaseScan.state.status === 'interrupted') && (
        <ScanActivityTrail
          activity={leaseScan.state.activity}
          onClear={handleClearScan}
          onOpenChange={handleActivityOpenChange}
          open={activityIsOpen}
          showClearButton
        />
      )}
      {leaseScan.state.status === 'results' && (
        <>
          {leaseScan.state.activity && (
            <ScanActivityTrail
              activity={leaseScan.state.activity}
              onOpenChange={handleActivityOpenChange}
              open={activityIsOpen}
            />
          )}
          <ScanResultsWorkspace report={leaseScan.state.report} onClearScan={handleClearScan} />
        </>
      )}

      {activePage?.mode === 'pdf' && staging.pdfSession && (
        <BlackoutEditorModal
          isOpen
          mode="pdf"
          onClose={() => setActivePageNumber(null)}
          onSave={handleRedactionSave}
          pageNumber={activePage.pageNumber}
          pageNumbers={staging.pages.map((page) => page.pageNumber)}
          onNavigatePage={setActivePageNumber}
          pdfSession={staging.pdfSession}
          redactions={activePage.redactions}
        />
      )}
      {activePage?.mode === 'images' && (
        <BlackoutEditorModal
          isOpen
          mode="images"
          onClose={() => setActivePageNumber(null)}
          onSave={handleRedactionSave}
          pageNumber={activePage.pageNumber}
          redactions={activePage.redactions}
          sourceBlob={activePage.sourceBlob}
          thumbnailPageCount={staging.thumbnailBudgetPageCount}
        />
      )}
    </section>
  )
}
