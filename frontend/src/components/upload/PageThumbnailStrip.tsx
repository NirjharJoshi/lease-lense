import type { UploadMode } from '../../lib/media/uploadValidation'
import { PageThumbnailCard, type PageThumbnailItem } from './PageThumbnailCard'

export interface PageThumbnailStripProps {
  readonly mode: UploadMode
  /** Staging-owned page metadata; order in this array is authoritative for photos. */
  readonly pages: readonly PageThumbnailItem[]
  /** Called only when a PDF card first intersects the viewport without a thumbnail. */
  readonly onRequestThumbnail: (pageNumber: number) => void
  readonly onOpenRedaction: (pageNumber: number) => void
  /** Photo Mode controls are intentionally delegated to the staging owner. */
  readonly onRemovePage?: (pageNumber: number) => void
  readonly onMovePage?: (pageNumber: number, targetPageNumber: number) => void
  /** Hide the strip heading when the scan page promotes it to the upload header. */
  readonly showHeading?: boolean
}

export function PageThumbnailStrip({
  mode,
  pages,
  onRequestThumbnail,
  onOpenRedaction,
  onRemovePage,
  onMovePage,
  showHeading = true,
}: PageThumbnailStripProps) {
  const orderedPages =
    mode === 'pdf'
      ? [...pages].sort((left, right) => left.pageNumber - right.pageNumber)
      : [...pages]

  return (
    <section aria-label="Staged page thumbnails" className="min-w-0 space-y-3">
      {showHeading && <h2 className="text-base font-semibold text-slate-900">Review pages</h2>}
      {orderedPages.length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-600">
          No pages staged.
        </p>
      ) : (
        <ol
          className={
            mode === 'pdf'
              ? 'grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4'
              : 'flex min-w-0 snap-x gap-3 overflow-x-auto pb-2 sm:grid sm:grid-flow-row sm:grid-cols-2 sm:overflow-visible md:grid-cols-3 lg:grid-cols-4'
          }
        >
          {orderedPages.map((page, index) => {
            const pageNumber = mode === 'pdf' ? page.pageNumber : index + 1
            return (
              <PageThumbnailCard
                key={page.id}
                canMoveDown={index < orderedPages.length - 1}
                canMoveUp={index > 0}
                mode={mode}
                onMovePage={onMovePage}
                onOpenRedaction={onOpenRedaction}
                onRemovePage={onRemovePage}
                onRequestThumbnail={mode === 'pdf' ? onRequestThumbnail : undefined}
                page={page}
                pageNumber={pageNumber}
              />
            )
          })}
        </ol>
      )}
    </section>
  )
}
