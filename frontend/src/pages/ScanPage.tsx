import { useEffect, useState, type ReactNode } from 'react'
import { useOutletContext } from 'react-router-dom'
import {
  BlackoutEditorModal,
  type BlackoutEditorSaveResult,
} from '../components/redaction/BlackoutEditorModal'
import { WarmupStatusPill } from '../components/WarmupStatusPill'
import { LeaseDropzone } from '../components/upload/LeaseDropzone'
import { PageThumbnailStrip } from '../components/upload/PageThumbnailStrip'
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

export function ScanPage({ renderSubmitSlot, onReadyToScan }: ScanPageProps) {
  const { status } = useOutletContext<BackendWarmupState>()
  const staging = useUploadStaging()
  const [activePageNumber, setActivePageNumber] = useState<number | null>(null)
  const activePage = staging.pages.find((page) => page.pageNumber === activePageNumber)

  useEffect(() => {
    if (staging.preparedPayload) onReadyToScan?.(staging.preparedPayload)
  }, [onReadyToScan, staging.preparedPayload])

  const handleRedactionSave = (result: BlackoutEditorSaveResult) =>
    staging.saveRedaction(result)

  const submissionSlot = renderSubmitSlot?.({
    preparedPayload: staging.preparedPayload,
    clearStaging: staging.clearStaging,
    onReadyToScan: (payload) => onReadyToScan?.(payload),
  })

  return (
    <section aria-labelledby="scan-page-title" className="space-y-8">
      <div className="space-y-3">
        <WarmupStatusPill status={status} />
        <p className="text-sm font-semibold uppercase tracking-[0.14em] text-emerald-800">
          Rent agreement review
        </p>
        <h1 id="scan-page-title" className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">
          Prepare your lease for review
        </h1>
        <p className="max-w-2xl text-base leading-7 text-slate-600">
          Upload an English residential lease, review each page, and optionally cover private
          details with solid black redaction before anything is sent for analysis.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.7fr)]">
        <div className="space-y-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-950">Upload your lease</h2>
              <p className="mt-1 text-sm text-slate-600">
                Choose one PDF or up to 15 JPG/PNG photos. Preparation stays in your browser.
              </p>
            </div>
            {staging.mode && (
              <button
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                onClick={() => {
                  setActivePageNumber(null)
                  void staging.clearStaging()
                }}
                type="button"
              >
                Clear Upload
              </button>
            )}
          </div>

          <LeaseDropzone
            currentMode={staging.mode}
            onFilesAccepted={staging.onFilesAccepted}
            photoCount={staging.mode === 'images' ? staging.pages.length : 0}
          />

          {staging.isProcessing && (
            <p className="text-sm text-slate-600" role="status">
              Preparing pages in this browser…
            </p>
          )}
          {staging.error && (
            <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900" role="alert">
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
            />
          )}
        </div>

        <aside className="h-fit rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4 sm:p-6">
          <h2 className="font-semibold text-emerald-950">On-device preparation</h2>
          <p className="mt-2 text-sm leading-6 text-emerald-950/80">
            Photos are normalized locally, and PDF pages are rendered only as needed. Redactions
            are burned into the prepared image before upload; untouched PDF pages remain in the
            original document.
          </p>
          {staging.mode && (
            <p aria-live="polite" className="mt-4 rounded-lg bg-white/80 px-3 py-2 text-sm text-slate-700">
              Prepared upload: <strong>{formatBytes(staging.payloadBytes)}</strong> / 15 MB
            </p>
          )}
          {submissionSlot && <div className="mt-5">{submissionSlot}</div>}
        </aside>
      </div>

      {activePage?.mode === 'pdf' && staging.pdfSession && (
        <BlackoutEditorModal
          isOpen
          mode="pdf"
          onClose={() => setActivePageNumber(null)}
          onSave={handleRedactionSave}
          pageNumber={activePage.pageNumber}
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
        />
      )}
    </section>
  )
}
