import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { EDITOR_MAX_EDGE, PHOTO_MAX_EDGE, type RedactionBox } from '../../types/upload'
import { burnRedactionsToJpeg, normalizeRedactionBox } from '../../lib/media/blackoutEngine'
import type { PdfDocumentSession } from '../../lib/media/pdfSession'

export interface BlackoutEditorSaveResult {
  readonly mode: 'pdf' | 'images'
  readonly pageNumber: number
  readonly redactions: readonly RedactionBox[]
  readonly flattenedBlob: Blob
  readonly thumbnailBlob: Blob
}

interface CommonBlackoutEditorProps {
  readonly isOpen: boolean
  readonly pageNumber: number
  readonly redactions?: readonly RedactionBox[]
  readonly onSave: (result: BlackoutEditorSaveResult) => void | Promise<void>
  readonly onClose: () => void
}

export type BlackoutEditorModalProps = CommonBlackoutEditorProps &
  (
    | {
        readonly mode: 'pdf'
        readonly pdfSession: PdfDocumentSession
        readonly sourceBlob?: never
      }
    | {
        readonly mode: 'images'
        /** The original normalized photo; saved redactions are supplied separately. */
        readonly sourceBlob: Blob
        readonly pdfSession?: never
      }
  )

interface DragState {
  readonly pointerId: number
  readonly start: { readonly x: number; readonly y: number }
  readonly end: { readonly x: number; readonly y: number }
}

function fitPhotoWithinEditor(width: number, height: number) {
  const maxEdge = Math.min(PHOTO_MAX_EDGE, EDITOR_MAX_EDGE)
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

async function renderPhoto(sourceBlob: Blob, canvas: HTMLCanvasElement): Promise<void> {
  let bitmap: ImageBitmap | null = null
  try {
    bitmap = await createImageBitmap(sourceBlob, {
      imageOrientation: 'from-image',
      resizeQuality: 'high',
    })
    if (bitmap.width < 1 || bitmap.height < 1) {
      throw new Error('Invalid photo dimensions.')
    }

    const size = fitPhotoWithinEditor(bitmap.width, bitmap.height)
    canvas.width = size.width
    canvas.height = size.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('The browser could not create the photo editor canvas.')
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, size.width, size.height)
  } finally {
    bitmap?.close()
  }
}

async function renderSource(
  mode: BlackoutEditorModalProps['mode'],
  pageNumber: number,
  pdfSession: PdfDocumentSession | undefined,
  sourceBlob: Blob | undefined,
  canvas: HTMLCanvasElement,
): Promise<void> {
  if (mode === 'pdf') {
    if (!pdfSession) throw new Error('The PDF editor session is unavailable.')
    await pdfSession.renderFullPageToCanvas(pageNumber, canvas, EDITOR_MAX_EDGE)
    return
  }

  if (!sourceBlob) throw new Error('The photo source is unavailable.')
  await renderPhoto(sourceBlob, canvas)
}

function getPageRenderError(error: unknown): string {
  if (error instanceof Error && error.name === 'PdfSessionError') return error.message
  return 'This page could not be opened for redaction. Close the editor and try again.'
}

function getEditorPoint(event: ReactPointerEvent<SVGSVGElement>) {
  const bounds = event.currentTarget.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0) return null
  return {
    x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
  }
}

export function BlackoutEditorModal(props: BlackoutEditorModalProps) {
  const { isOpen, mode, pageNumber, redactions, pdfSession, sourceBlob, onSave, onClose } = props
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const activeRedactionsRef = useRef(redactions)
  activeRedactionsRef.current = redactions
  const activePointerRef = useRef<number | null>(null)
  const [boxes, setBoxes] = useState<readonly RedactionBox[]>([])
  const [drag, setDrag] = useState<DragState | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isPageReady, setIsPageReady] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return

    let cancelled = false
    const canvas = canvasRef.current
    setBoxes([...(activeRedactionsRef.current ?? [])])
    setDrag(null)
    setError(null)
    setIsLoading(true)
    setIsPageReady(false)

    if (!canvas) {
      setIsLoading(false)
      setError('The page canvas is unavailable.')
      return
    }

    const loadPage = async () => {
      try {
        await renderSource(mode, pageNumber, pdfSession, sourceBlob, canvas)
        if (!cancelled) setIsPageReady(true)
      } catch (renderError) {
        canvas.width = 0
        canvas.height = 0
        if (!cancelled) setError(getPageRenderError(renderError))
      } finally {
        if (cancelled) {
          canvas.width = 0
          canvas.height = 0
        } else {
          setIsLoading(false)
        }
      }
    }

    void loadPage()
    return () => {
      cancelled = true
      canvas.width = 0
      canvas.height = 0
    }
  }, [isOpen, mode, pageNumber, pdfSession, sourceBlob])

  if (!isOpen) return null

  const isBusy = isLoading || isSaving

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (isBusy || event.button !== 0) return
    const point = getEditorPoint(event)
    if (!point) return
    event.preventDefault()
    activePointerRef.current = event.pointerId
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is an enhancement; pointer events still work without it.
    }
    setDrag({ pointerId: event.pointerId, start: point, end: point })
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!drag || activePointerRef.current !== event.pointerId) return
    const point = getEditorPoint(event)
    if (point) setDrag({ ...drag, end: point })
  }

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!drag || activePointerRef.current !== event.pointerId) return
    const point = getEditorPoint(event)
    if (point) {
      const nextBox = normalizeRedactionBox(drag.start, point)
      if (nextBox.w > 0 && nextBox.h > 0) {
        setBoxes((current) => [...current, nextBox])
      }
    }
    activePointerRef.current = null
    setDrag(null)
  }

  const handlePointerCancel = () => {
    activePointerRef.current = null
    setDrag(null)
  }

  const handleClose = () => {
    const activeCanvas = canvasRef.current
    if (activeCanvas) {
      activeCanvas.width = 0
      activeCanvas.height = 0
    }
    onClose()
  }

  const handleSave = async () => {
    const activeCanvas = canvasRef.current
    if (!activeCanvas || isBusy || activeCanvas.width < 1 || activeCanvas.height < 1) return

    setIsSaving(true)
    setError(null)
    try {
      const burned = await burnRedactionsToJpeg(activeCanvas, boxes)
      await onSave({
        mode,
        pageNumber,
        redactions: [...boxes],
        flattenedBlob: burned.blob,
        thumbnailBlob: burned.thumbnailBlob,
      })
      handleClose()
    } catch {
      setIsPageReady(false)
      setError('The redacted page could not be saved. Close and reopen the page to retry.')
    } finally {
      activeCanvas.width = 0
      activeCanvas.height = 0
      setIsSaving(false)
    }
  }

  const draftBox = drag ? normalizeRedactionBox(drag.start, drag.end) : null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <section
        aria-labelledby="blackout-editor-title"
        aria-modal="true"
        className="max-h-full w-full max-w-3xl overflow-y-auto rounded-2xl bg-white p-4 shadow-2xl sm:p-6"
        role="dialog"
      >
        <header className="flex items-start justify-between gap-4">
          <div>
            <h2 id="blackout-editor-title" className="text-lg font-semibold text-slate-950">
              Blackout redaction · Page {pageNumber}
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Drag over private details to cover them with solid black rectangles.
            </p>
          </div>
          <button
            aria-label="Close redaction editor"
            className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100"
            disabled={isSaving}
            onClick={handleClose}
            type="button"
          >
            Close
          </button>
        </header>

        <div className="mt-4 flex min-h-48 items-center justify-center rounded-xl bg-slate-100 p-3">
          {isLoading && (
            <p className="text-sm text-slate-600" role="status">
              Loading page…
            </p>
          )}
          <div className={!isPageReady ? 'hidden' : 'relative mx-auto max-w-full'}>
            <canvas
              ref={canvasRef}
              aria-label={`Page ${pageNumber} redaction canvas`}
              className="block max-h-[65vh] max-w-full"
              style={{ height: 'auto', width: 'auto' }}
            />
            <svg
              aria-label="Redaction drawing area"
              className="absolute inset-0 h-full w-full touch-none"
              onPointerCancel={handlePointerCancel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              preserveAspectRatio="none"
              role="application"
              viewBox="0 0 1 1"
            >
              {boxes.map((box, index) => (
                <rect
                  key={`${box.x}-${box.y}-${box.w}-${box.h}-${index}`}
                  fill="#000000"
                  height={box.h}
                  pointerEvents="none"
                  width={box.w}
                  x={box.x}
                  y={box.y}
                />
              ))}
              {draftBox && draftBox.w > 0 && draftBox.h > 0 && (
                <rect
                  fill="#000000"
                  height={draftBox.h}
                  opacity="0.75"
                  pointerEvents="none"
                  width={draftBox.w}
                  x={draftBox.x}
                  y={draftBox.y}
                />
              )}
            </svg>
          </div>
        </div>

        {error && (
          <p
            className="error-arrival mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
            key={error}
            role="alert"
          >
            {error}
          </p>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              disabled={isBusy || !isPageReady || boxes.length === 0}
              onClick={() => setBoxes((current) => current.slice(0, -1))}
              type="button"
            >
              Undo
            </button>
            <button
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              disabled={isBusy || !isPageReady}
              onClick={() => setBoxes([])}
              type="button"
            >
              Reset Page
            </button>
          </div>
          <div className="flex gap-2">
            <button
              className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              disabled={isSaving}
              onClick={handleClose}
              type="button"
            >
              Cancel
            </button>
            <button
              className="rounded-lg bg-slate-950 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={isBusy || !isPageReady}
              onClick={() => void handleSave()}
              type="button"
            >
              {isSaving ? 'Saving…' : 'Save Redactions'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
