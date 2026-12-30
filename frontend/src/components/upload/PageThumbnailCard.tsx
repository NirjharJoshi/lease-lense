import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react'
import { useEffect, useRef } from 'react'

export interface PageThumbnailItem {
  /** Stable key supplied by the staging owner. */
  readonly id: string
  /** One-based PDF page number; photo order is represented by the pages array. */
  readonly pageNumber: number
  /** Caller-owned object URL. */
  readonly thumbnailUrl?: string
  /** True only after a blackout override has been saved. */
  readonly isRedacted: boolean
}

export interface PageThumbnailCardProps {
  readonly page: PageThumbnailItem
  readonly pageNumber: number
  readonly mode: 'pdf' | 'images'
  readonly onRequestThumbnail?: (pageNumber: number) => void
  readonly onOpenRedaction: (pageNumber: number) => void
  readonly onRemovePage?: (pageNumber: number) => void
  readonly onMovePage?: (pageNumber: number, targetPageNumber: number) => void
  readonly canMoveUp: boolean
  readonly canMoveDown: boolean
}

export function PageThumbnailCard({
  page,
  pageNumber,
  mode,
  onRequestThumbnail,
  onOpenRedaction,
  onRemovePage,
  onMovePage,
  canMoveUp,
  canMoveDown,
}: PageThumbnailCardProps) {
  const cardRef = useRef<HTMLElement | null>(null)
  const requestedRef = useRef(false)

  useEffect(() => {
    if (mode !== 'pdf' || page.thumbnailUrl || !onRequestThumbnail) return
    if (typeof IntersectionObserver === 'undefined') return

    const card = cardRef.current
    if (!card) return

    const observer = new IntersectionObserver((entries) => {
      if (requestedRef.current || !entries.some((entry) => entry.isIntersecting)) return
      requestedRef.current = true
      onRequestThumbnail(page.pageNumber)
    })

    observer.observe(card)
    return () => observer.disconnect()
  }, [mode, onRequestThumbnail, page.pageNumber, page.thumbnailUrl])

  return (
    <li className={mode === 'pdf' ? 'min-w-0' : 'min-w-52 snap-start sm:min-w-0'}>
      <article
        ref={cardRef}
        aria-label={`Page ${pageNumber}`}
        className="h-full overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
      >
        <div className="relative flex aspect-[4/3] items-center justify-center overflow-hidden bg-slate-100">
          {page.thumbnailUrl ? (
            <img
              alt={`Page ${pageNumber} thumbnail`}
              className="h-full w-full object-contain"
              src={page.thumbnailUrl}
            />
          ) : (
            <div
              aria-label={`Loading thumbnail for page ${pageNumber}`}
              className="h-full w-full animate-pulse bg-slate-200"
              role="status"
            />
          )}
          {page.isRedacted && (
            <span className="absolute left-2 top-2 rounded-full bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white">
              Redacted
            </span>
          )}
        </div>

        <div className="space-y-3 p-3">
          <p className="text-sm font-semibold text-slate-900">Page {pageNumber}</p>
          <button
            className="w-full rounded-lg bg-slate-900 px-3 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"
            onClick={() => onOpenRedaction(pageNumber)}
            type="button"
          >
            Blackout / Redact
          </button>

          {mode === 'images' && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex gap-1">
                <button
                  aria-label={`Move page ${pageNumber} up`}
                  className="rounded-md border border-slate-300 p-2 text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={!canMoveUp}
                  onClick={() => onMovePage?.(pageNumber, pageNumber - 1)}
                  type="button"
                >
                  <ArrowUp aria-hidden="true" size={16} />
                </button>
                <button
                  aria-label={`Move page ${pageNumber} down`}
                  className="rounded-md border border-slate-300 p-2 text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  disabled={!canMoveDown}
                  onClick={() => onMovePage?.(pageNumber, pageNumber + 1)}
                  type="button"
                >
                  <ArrowDown aria-hidden="true" size={16} />
                </button>
              </div>
              <button
                aria-label={`Remove page ${pageNumber}`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-2 text-sm text-slate-700 hover:bg-slate-100"
                onClick={() => onRemovePage?.(pageNumber)}
                type="button"
              >
                <Trash2 aria-hidden="true" size={16} />
                Remove
              </button>
            </div>
          )}
        </div>
      </article>
    </li>
  )
}
