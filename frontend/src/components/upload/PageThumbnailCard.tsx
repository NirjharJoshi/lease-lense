import { ArrowDown, ArrowUp, EyeOff, Trash2 } from 'lucide-react'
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
      <article ref={cardRef} aria-label={`Page ${pageNumber}`} className="page-thumbnail-card">
        <div
          className={`page-thumbnail-preview${mode === 'pdf' ? ' page-thumbnail-preview-pdf' : ''}`}
        >
          <button
            aria-label={`Open page ${pageNumber} to cover personal details`}
            className="page-thumbnail-open"
            onClick={() => onOpenRedaction(pageNumber)}
            type="button"
          >
            {page.thumbnailUrl ? (
              <img
                alt={`Preview of page ${pageNumber}`}
                className="page-thumbnail-image"
                src={page.thumbnailUrl}
              />
            ) : (
              <span
                aria-label={`Loading page preview for page ${pageNumber}`}
                className="page-thumbnail-placeholder animate-pulse"
                role="status"
              />
            )}
          </button>
          {page.isRedacted && (
            <span className="page-thumbnail-badge">Personal details covered</span>
          )}
          <div className="page-thumbnail-overlay">
            <span className="page-thumbnail-number">Page {pageNumber}</span>
            <button
              aria-label={`Cover personal details on page ${pageNumber}`}
              className="page-thumbnail-action"
              onClick={() => onOpenRedaction(pageNumber)}
              type="button"
            >
              <EyeOff aria-hidden="true" size={16} />
              <span>Cover details</span>
            </button>
          </div>
        </div>

        {mode === 'images' && (
          <div className="page-thumbnail-controls">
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
      </article>
    </li>
  )
}
