import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react'
import {
  ArrowLeft,
  ArrowRight,
  EyeOff,
  LoaderCircle,
  RotateCcw,
  Save,
  Scan,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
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
  readonly pageNumbers?: readonly number[]
  readonly thumbnailPageCount?: number
  readonly redactions?: readonly RedactionBox[]
  readonly onNavigatePage?: (pageNumber: number) => void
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

interface GesturePoint {
  readonly x: number
  readonly y: number
}

interface PanGesture {
  readonly pointerId: number
  readonly start: GesturePoint
  readonly panX: number
  readonly panY: number
}

interface PinchGesture {
  readonly startDistance: number
  readonly startZoom: number
  readonly worldX: number
  readonly worldY: number
}

interface EditorView {
  readonly zoom: number
  readonly panX: number
  readonly panY: number
}

interface EditorKeyboardActions {
  readonly close: () => void
  readonly canClose: boolean
  readonly undo: () => void
  readonly zoomIn: () => void
  readonly zoomOut: () => void
  readonly resetView: () => void
  readonly toggleHideTool: () => void
  readonly previousPage: (() => void) | null
  readonly nextPage: (() => void) | null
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
  if (error instanceof Error && error.name === 'PdfSessionError') {
    return 'We couldn’t open this PDF page. Close the editor and try again.'
  }
  return 'We couldn’t open this page. Check the photo and try again.'
}

function getEditorPoint(event: ReactPointerEvent<SVGSVGElement>) {
  const bounds = event.currentTarget.getBoundingClientRect()
  if (bounds.width <= 0 || bounds.height <= 0) return null
  return {
    x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
    y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
  }
}

function sameRedactions(left: readonly RedactionBox[], right: readonly RedactionBox[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (box, index) =>
        box.x === right[index]?.x &&
        box.y === right[index]?.y &&
        box.w === right[index]?.w &&
        box.h === right[index]?.h,
    )
  )
}

const MIN_ZOOM = 0.75
const MAX_ZOOM = 2.5
const ZOOM_STEP = 0.25

export function BlackoutEditorModal(props: BlackoutEditorModalProps) {
  const {
    isOpen,
    mode,
    pageNumber,
    pageNumbers,
    thumbnailPageCount,
    redactions,
    onNavigatePage,
    pdfSession,
    sourceBlob,
    onSave,
    onClose,
  } = props
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const activeRedactionsRef = useRef(redactions)
  activeRedactionsRef.current = redactions
  const savedBoxesRef = useRef<readonly RedactionBox[]>([...(redactions ?? [])])
  const activePointersRef = useRef(new Map<number, GesturePoint>())
  const activeDragRef = useRef<DragState | null>(null)
  const dragPointerRef = useRef<number | null>(null)
  const panGestureRef = useRef<PanGesture | null>(null)
  const pinchGestureRef = useRef<PinchGesture | null>(null)
  const pendingViewRef = useRef<EditorView | null>(null)
  const viewFrameRef = useRef<number | null>(null)
  const pendingDragRef = useRef<DragState | null>(null)
  const dragFrameRef = useRef<number | null>(null)
  const [boxes, setBoxes] = useState<readonly RedactionBox[]>([])
  const [drag, setDrag] = useState<DragState | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isPageReady, setIsPageReady] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [view, setView] = useState<EditorView>({ zoom: 1, panX: 0, panY: 0 })
  const viewRef = useRef(view)
  viewRef.current = view
  const [maxSharpZoom, setMaxSharpZoom] = useState(MAX_ZOOM)
  const [isHideToolActive, setIsHideToolActive] = useState(false)
  const hideToolRef = useRef(isHideToolActive)
  hideToolRef.current = isHideToolActive
  const [isPanning, setIsPanning] = useState(false)
  const [isInteracting, setIsInteracting] = useState(false)
  const [savedMessage, setSavedMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const keyboardActionsRef = useRef<EditorKeyboardActions>({
    close: () => undefined,
    canClose: false,
    undo: () => undefined,
    zoomIn: () => undefined,
    zoomOut: () => undefined,
    resetView: () => undefined,
    toggleHideTool: () => undefined,
    previousPage: null,
    nextPage: null,
  })
  const availablePageNumbers = pageNumbers?.length ? pageNumbers : [pageNumber]
  const currentPageIndex = availablePageNumbers.indexOf(pageNumber)
  const currentPagePosition = currentPageIndex < 0 ? 1 : currentPageIndex + 1
  const hasMultiplePages = availablePageNumbers.length > 1 && onNavigatePage !== undefined
  const previousPageNumber =
    currentPageIndex > 0 ? availablePageNumbers[currentPageIndex - 1] : null
  const nextPageNumber =
    currentPageIndex >= 0 && currentPageIndex < availablePageNumbers.length - 1
      ? availablePageNumbers[currentPageIndex + 1]
      : null

  const constrainView = (candidate: EditorView, zoomLimit = maxSharpZoom): EditorView => {
    const zoom = Math.max(MIN_ZOOM, Math.min(zoomLimit, candidate.zoom))
    const viewport = viewportRef.current
    const stage = stageRef.current
    if (!viewport || !stage || stage.clientWidth < 1 || stage.clientHeight < 1) {
      return { ...candidate, zoom }
    }

    const maxPanX = Math.max(0, (stage.clientWidth * zoom - viewport.clientWidth) / 2)
    const maxPanY = Math.max(0, (stage.clientHeight * zoom - viewport.clientHeight) / 2)
    return {
      zoom,
      panX: Math.min(maxPanX, Math.max(-maxPanX, candidate.panX)),
      panY: Math.min(maxPanY, Math.max(-maxPanY, candidate.panY)),
    }
  }

  const queueViewUpdate = (candidate: EditorView, zoomLimit = maxSharpZoom) => {
    const nextView = constrainView(candidate, zoomLimit)
    viewRef.current = nextView
    pendingViewRef.current = nextView
    if (viewFrameRef.current !== null) return

    const flush = () => {
      viewFrameRef.current = null
      const pending = pendingViewRef.current
      pendingViewRef.current = null
      if (pending) setView(pending)
    }
    if (typeof window.requestAnimationFrame === 'function') {
      viewFrameRef.current = window.requestAnimationFrame(flush)
    } else {
      flush()
    }
  }

  const queueDragUpdate = (nextDrag: DragState | null) => {
    activeDragRef.current = nextDrag
    pendingDragRef.current = nextDrag
    if (dragFrameRef.current !== null) return

    const flush = () => {
      dragFrameRef.current = null
      const pending = pendingDragRef.current
      pendingDragRef.current = null
      setDrag(pending)
    }
    if (typeof window.requestAnimationFrame === 'function') {
      dragFrameRef.current = window.requestAnimationFrame(flush)
    } else {
      flush()
    }
  }

  const cancelPendingDrag = () => {
    if (dragFrameRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(dragFrameRef.current)
    }
    dragFrameRef.current = null
    pendingDragRef.current = null
    activeDragRef.current = null
    setDrag(null)
  }

  const zoomAroundPoint = (requestedZoom: number, point?: GesturePoint) => {
    const viewport = viewportRef.current
    const current = viewRef.current
    const bounds = viewport?.getBoundingClientRect()
    const anchorX =
      point && bounds && viewport ? point.x - bounds.left - viewport.clientWidth / 2 : 0
    const anchorY =
      point && bounds && viewport ? point.y - bounds.top - viewport.clientHeight / 2 : 0
    const worldX = (anchorX - current.panX) / current.zoom
    const worldY = (anchorY - current.panY) / current.zoom
    const zoom = Math.max(MIN_ZOOM, Math.min(maxSharpZoom, requestedZoom))
    queueViewUpdate({
      zoom,
      panX: anchorX - worldX * zoom,
      panY: anchorY - worldY * zoom,
    })
  }

  const handleZoomIn = () =>
    zoomAroundPoint(Math.min(maxSharpZoom, viewRef.current.zoom + ZOOM_STEP))
  const handleZoomOut = () => zoomAroundPoint(Math.max(MIN_ZOOM, viewRef.current.zoom - ZOOM_STEP))
  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (hideToolRef.current || isBusy || !isPageReady || event.deltaY === 0) return

    const deltaMultiplier =
      event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1
    const deltaY = Math.max(-500, Math.min(500, event.deltaY * deltaMultiplier))
    if (deltaY === 0) return

    event.preventDefault()
    zoomAroundPoint(viewRef.current.zoom * Math.exp(-deltaY * 0.0015), {
      x: event.clientX,
      y: event.clientY,
    })
  }
  const handleResetView = () =>
    queueViewUpdate({ zoom: Math.min(1, maxSharpZoom), panX: 0, panY: 0 })

  useEffect(() => {
    if (!isOpen) return

    const body = document.body
    const root = document.documentElement
    const scrollY = window.scrollY
    const scrollbarWidth = Math.max(0, window.innerWidth - root.clientWidth)
    const previousBodyStyles = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
      paddingRight: body.style.paddingRight,
    }
    const previousRootOverflow = root.style.overflow

    body.style.position = 'fixed'
    body.style.top = `-${scrollY}px`
    body.style.left = '0'
    body.style.right = '0'
    body.style.width = '100%'
    body.style.overflow = 'hidden'
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`
    root.style.overflow = 'hidden'

    return () => {
      Object.assign(body.style, previousBodyStyles)
      root.style.overflow = previousRootOverflow
      if (scrollY > 0) window.scrollTo({ top: scrollY, behavior: 'instant' })
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return

    let cancelled = false
    const canvas = canvasRef.current
    const initialBoxes = [...(activeRedactionsRef.current ?? [])]
    savedBoxesRef.current = initialBoxes
    cancelPendingDrag()
    activePointersRef.current.clear()
    dragPointerRef.current = null
    panGestureRef.current = null
    pinchGestureRef.current = null
    setIsPanning(false)
    setIsInteracting(false)
    setMaxSharpZoom(MAX_ZOOM)
    const resetPan = { ...viewRef.current, panX: 0, panY: 0 }
    viewRef.current = resetPan
    pendingViewRef.current = null
    if (viewFrameRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(viewFrameRef.current)
    }
    viewFrameRef.current = null
    setView(resetPan)
    setBoxes(initialBoxes)
    setDrag(null)
    setSavedMessage(null)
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

  useEffect(() => {
    if (!isOpen || !isPageReady) return

    const updateSharpZoomLimit = () => {
      const canvas = canvasRef.current
      const viewport = viewportRef.current
      const stage = stageRef.current
      if (!canvas || !viewport || !stage || stage.clientWidth < 1 || stage.clientHeight < 1) return

      const deviceScale = Math.max(1, window.devicePixelRatio || 1)
      const pixelLimit = Math.min(
        canvas.width / (stage.clientWidth * deviceScale),
        canvas.height / (stage.clientHeight * deviceScale),
      )
      const limit = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pixelLimit))
      setMaxSharpZoom(limit)

      const current = viewRef.current
      if (current.zoom > limit) {
        const maxPanX = Math.max(0, (stage.clientWidth * limit - viewport.clientWidth) / 2)
        const maxPanY = Math.max(0, (stage.clientHeight * limit - viewport.clientHeight) / 2)
        const nextView = {
          zoom: limit,
          panX: Math.min(maxPanX, Math.max(-maxPanX, current.panX)),
          panY: Math.min(maxPanY, Math.max(-maxPanY, current.panY)),
        }
        viewRef.current = nextView
        pendingViewRef.current = null
        setView(nextView)
      }
    }

    updateSharpZoomLimit()
    window.addEventListener('resize', updateSharpZoomLimit)
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateSharpZoomLimit)
    if (observer && viewportRef.current) observer.observe(viewportRef.current)
    if (observer && stageRef.current) observer.observe(stageRef.current)

    return () => {
      window.removeEventListener('resize', updateSharpZoomLimit)
      observer?.disconnect()
    }
  }, [isOpen, isPageReady])

  useEffect(() => {
    if (!isOpen) return

    const handleKeyboardShortcut = (event: KeyboardEvent) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      ) {
        return
      }

      const actions = keyboardActionsRef.current
      if (event.key === 'Escape') {
        if (actions.canClose) {
          event.preventDefault()
          actions.close()
        }
        return
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        actions.undo()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        actions.zoomIn()
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        actions.zoomOut()
      } else if (event.key === '0') {
        event.preventDefault()
        actions.resetView()
      } else if (event.key.toLowerCase() === 'h') {
        event.preventDefault()
        actions.toggleHideTool()
      } else if (event.key === 'ArrowLeft' && actions.previousPage) {
        event.preventDefault()
        actions.previousPage()
      } else if (event.key === 'ArrowRight' && actions.nextPage) {
        event.preventDefault()
        actions.nextPage()
      }
    }

    document.addEventListener('keydown', handleKeyboardShortcut)
    return () => document.removeEventListener('keydown', handleKeyboardShortcut)
  }, [isOpen])

  useEffect(
    () => () => {
      if (viewFrameRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(viewFrameRef.current)
      }
      if (dragFrameRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(dragFrameRef.current)
      }
    },
    [],
  )

  if (!isOpen) return null

  const isBusy = isLoading || isSaving

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (isBusy || event.button !== 0) return
    event.preventDefault()
    const pointer = { x: event.clientX, y: event.clientY }
    const activePointers = activePointersRef.current
    activePointers.set(event.pointerId, pointer)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is an enhancement; pointer events still work without it.
    }

    if (activePointers.size >= 2) {
      const [first, second] = [...activePointers.values()].slice(-2)
      const viewport = viewportRef.current
      if (!viewport || !first || !second) return
      const bounds = viewport.getBoundingClientRect()
      const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
      const anchorX = midpoint.x - bounds.left - viewport.clientWidth / 2
      const anchorY = midpoint.y - bounds.top - viewport.clientHeight / 2
      const currentView = viewRef.current
      pinchGestureRef.current = {
        startDistance: Math.max(1, Math.hypot(second.x - first.x, second.y - first.y)),
        startZoom: currentView.zoom,
        worldX: (anchorX - currentView.panX) / currentView.zoom,
        worldY: (anchorY - currentView.panY) / currentView.zoom,
      }
      panGestureRef.current = null
      dragPointerRef.current = null
      cancelPendingDrag()
      setIsPanning(true)
      setIsInteracting(true)
      return
    }

    pinchGestureRef.current = null
    if (hideToolRef.current) {
      const point = getEditorPoint(event)
      if (!point) return
      dragPointerRef.current = event.pointerId
      panGestureRef.current = null
      queueDragUpdate({ pointerId: event.pointerId, start: point, end: point })
      setIsPanning(false)
    } else {
      dragPointerRef.current = null
      panGestureRef.current = {
        pointerId: event.pointerId,
        start: pointer,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      }
      setIsPanning(true)
    }
    setIsInteracting(true)
  }

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const activePointers = activePointersRef.current
    if (!activePointers.has(event.pointerId)) return
    event.preventDefault()
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    if (activePointers.size >= 2 && pinchGestureRef.current) {
      const [first, second] = [...activePointers.values()].slice(-2)
      const viewport = viewportRef.current
      const pinch = pinchGestureRef.current
      if (!viewport || !first || !second || !pinch) return
      const bounds = viewport.getBoundingClientRect()
      const midpoint = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
      const anchorX = midpoint.x - bounds.left - viewport.clientWidth / 2
      const anchorY = midpoint.y - bounds.top - viewport.clientHeight / 2
      const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y))
      const zoom = Math.max(
        MIN_ZOOM,
        Math.min(maxSharpZoom, pinch.startZoom * (distance / pinch.startDistance)),
      )
      queueViewUpdate({
        zoom,
        panX: anchorX - pinch.worldX * zoom,
        panY: anchorY - pinch.worldY * zoom,
      })
      return
    }

    if (dragPointerRef.current === event.pointerId) {
      const activeDrag = activeDragRef.current
      const point = getEditorPoint(event)
      if (activeDrag && point) queueDragUpdate({ ...activeDrag, end: point })
      return
    }

    const pan = panGestureRef.current
    if (pan?.pointerId === event.pointerId) {
      queueViewUpdate({
        ...viewRef.current,
        panX: pan.panX + event.clientX - pan.start.x,
        panY: pan.panY + event.clientY - pan.start.y,
      })
    }
  }

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const activePointers = activePointersRef.current
    if (!activePointers.has(event.pointerId)) return
    activePointers.set(event.pointerId, { x: event.clientX, y: event.clientY })

    const activeDrag = activeDragRef.current
    if (dragPointerRef.current === event.pointerId && activeDrag) {
      const point = getEditorPoint(event)
      if (point) {
        const nextBox = normalizeRedactionBox(activeDrag.start, point)
        if (nextBox.w > 0 && nextBox.h > 0) {
          setBoxes((current) => [...current, nextBox])
        }
      }
      cancelPendingDrag()
      dragPointerRef.current = null
    }

    activePointers.delete(event.pointerId)
    if (activePointers.size === 0) {
      panGestureRef.current = null
      pinchGestureRef.current = null
      setIsPanning(false)
      setIsInteracting(false)
      return
    }

    pinchGestureRef.current = null
    cancelPendingDrag()
    const remaining = [...activePointers.entries()][0]
    if (!remaining) return
    const [pointerId, point] = remaining
    if (!hideToolRef.current) {
      panGestureRef.current = {
        pointerId,
        start: point,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      }
      setIsPanning(true)
    } else {
      panGestureRef.current = null
      setIsPanning(false)
    }
    setIsInteracting(true)
  }

  const handlePointerCancel = () => {
    activePointersRef.current.clear()
    dragPointerRef.current = null
    panGestureRef.current = null
    pinchGestureRef.current = null
    cancelPendingDrag()
    setIsPanning(false)
    setIsInteracting(false)
  }

  const handleClose = () => {
    cancelPendingDrag()
    activePointersRef.current.clear()
    panGestureRef.current = null
    pinchGestureRef.current = null
    setIsPanning(false)
    setIsInteracting(false)
    const activeCanvas = canvasRef.current
    if (activeCanvas) {
      activeCanvas.width = 0
      activeCanvas.height = 0
    }
    onClose()
  }

  const saveCurrentPage = async (): Promise<boolean> => {
    const activeCanvas = canvasRef.current
    if (!activeCanvas || isBusy || activeCanvas.width < 1 || activeCanvas.height < 1) return false

    setIsSaving(true)
    setError(null)
    setSavedMessage(null)
    let saveSucceeded = false
    try {
      const burned = await burnRedactionsToJpeg(
        activeCanvas,
        boxes,
        thumbnailPageCount ?? availablePageNumbers.length,
      )
      await onSave({
        mode,
        pageNumber,
        redactions: [...boxes],
        flattenedBlob: burned.blob,
        thumbnailBlob: burned.thumbnailBlob,
      })
      savedBoxesRef.current = [...boxes]
      setSavedMessage(`Changes saved for page ${pageNumber}.`)
      saveSucceeded = true
      return true
    } catch {
      setIsPageReady(false)
      setError('Changes could not be saved. Close and reopen this page to try again.')
      return false
    } finally {
      if (!saveSucceeded) {
        activeCanvas.width = 0
        activeCanvas.height = 0
      }
      setIsSaving(false)
    }
  }

  const handleSave = async () => {
    const saved = await saveCurrentPage()
    if (saved && !hasMultiplePages) handleClose()
  }

  const handleNavigatePage = async (targetPageNumber: number) => {
    if (isBusy || !onNavigatePage) return
    if (!sameRedactions(boxes, savedBoxesRef.current)) {
      const saved = await saveCurrentPage()
      if (!saved) return
    }
    setSavedMessage(null)
    onNavigatePage(targetPageNumber)
  }

  const toggleHideTool = () =>
    setIsHideToolActive((current) => {
      const next = !current
      hideToolRef.current = next
      return next
    })

  keyboardActionsRef.current = {
    close: handleClose,
    canClose: !isSaving,
    undo: () => setBoxes((current) => current.slice(0, -1)),
    zoomIn: handleZoomIn,
    zoomOut: handleZoomOut,
    resetView: handleResetView,
    toggleHideTool,
    previousPage:
      !hasMultiplePages || previousPageNumber === null
        ? null
        : () => void handleNavigatePage(previousPageNumber),
    nextPage:
      !hasMultiplePages || nextPageNumber === null
        ? null
        : () => void handleNavigatePage(nextPageNumber),
  }

  const draftBox = drag ? normalizeRedactionBox(drag.start, drag.end) : null

  return (
    <div className="blackout-editor-backdrop">
      <section
        aria-labelledby="blackout-editor-title"
        aria-modal="true"
        className="blackout-editor-dialog"
        role="dialog"
      >
        <header className="editor-dialog-header">
          <div>
            <h2 id="blackout-editor-title">Cover personal details</h2>
            <p>
              {isHideToolActive
                ? 'Drag over the details you want to cover.'
                : 'Drag the page to move it. Choose Cover details, then draw a black box.'}
            </p>
          </div>
          <div className="editor-dialog-header-actions">
            <p
              aria-label={`Page ${currentPagePosition} of ${availablePageNumbers.length}`}
              aria-live="polite"
              className="editor-page-position"
            >
              <span className="editor-page-current">Page {currentPagePosition}</span>
              <span className="editor-page-total">of {availablePageNumbers.length}</span>
            </p>
            <button
              aria-label="Close editor"
              className="editor-close-button"
              disabled={isSaving}
              onClick={handleClose}
              type="button"
            >
              <X aria-hidden="true" size={18} />
            </button>
          </div>
        </header>

        <div className="editor-canvas-frame">
          <div className="editor-canvas-toolbar">
            <div className="editor-tool-controls">
              {hasMultiplePages && (
                <p className="editor-save-note">Changes save when you move to another page.</p>
              )}
            </div>
            <div aria-label="Zoom controls" className="editor-zoom-controls" role="group">
              <span className="editor-zoom-label">Zoom</span>
              <button
                aria-controls="page-canvas-scroll-area"
                aria-label="Zoom out"
                className="editor-zoom-button"
                disabled={!isPageReady || view.zoom <= MIN_ZOOM}
                onClick={handleZoomOut}
                type="button"
              >
                <ZoomOut aria-hidden="true" size={18} />
              </button>
              <output
                aria-live="polite"
                className="editor-zoom-value"
                title="Zoom is limited to the page’s available resolution for clearer text."
              >
                {Math.round(view.zoom * 100)}%
              </output>
              <button
                aria-controls="page-canvas-scroll-area"
                aria-label="Fit page"
                className="editor-zoom-button"
                disabled={
                  !isPageReady ||
                  (Math.abs(view.zoom - Math.min(1, maxSharpZoom)) < 0.001 &&
                    Math.abs(view.panX) < 1 &&
                    Math.abs(view.panY) < 1)
                }
                onClick={handleResetView}
                type="button"
              >
                <Scan aria-hidden="true" size={18} />
              </button>
              <button
                aria-controls="page-canvas-scroll-area"
                aria-label="Zoom in"
                className="editor-zoom-button"
                disabled={!isPageReady || view.zoom >= maxSharpZoom - 0.001}
                onClick={handleZoomIn}
                type="button"
              >
                <ZoomIn aria-hidden="true" size={18} />
              </button>
            </div>
          </div>
          <p className="editor-keyboard-hints">
            H toggles the cover tool · scroll to zoom · +/− zoom · 0 fit page
            {hasMultiplePages && ' · ←/→ pages'} · Ctrl/Cmd+Z undo · Esc close
          </p>

          <div
            aria-busy={isLoading}
            className={
              isPageReady || isLoading
                ? `editor-canvas-viewport${view.zoom > 1 || view.panX !== 0 || view.panY !== 0 ? ' is-zoomed' : ''}${isHideToolActive ? ' hide-tool-active' : ''}${isPanning ? ' is-panning' : ''}${isInteracting ? ' is-interacting' : ''}`
                : 'hidden'
            }
            id="page-canvas-scroll-area"
            onWheel={handleWheel}
            ref={viewportRef}
          >
            {isLoading && (
              <div className="editor-loading-overlay" role="status">
                <LoaderCircle aria-hidden="true" className="editor-loading-icon animate-spin" />
                <span>Loading page…</span>
              </div>
            )}
            {hasMultiplePages && (
              <button
                aria-label="Previous Page"
                className="editor-page-nav editor-page-nav-previous"
                disabled={isBusy || previousPageNumber === null}
                onClick={() => {
                  if (previousPageNumber !== null) void handleNavigatePage(previousPageNumber)
                }}
                type="button"
              >
                <ArrowLeft aria-hidden="true" size={16} />
                <span>Previous Page</span>
              </button>
            )}
            <div
              className="editor-canvas-stage"
              ref={stageRef}
              style={{
                transform: `translate3d(${view.panX}px, ${view.panY}px, 0) scale(${view.zoom})`,
                transition: isInteracting ? 'none' : undefined,
              }}
            >
              <canvas
                ref={canvasRef}
                aria-label={`Page ${pageNumber} preview`}
                className="block max-h-[65vh] max-w-full"
                style={{ height: 'auto', width: 'auto' }}
              />
              <svg
                aria-label="Area to draw a black box"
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
            {hasMultiplePages && (
              <button
                aria-label="Next Page"
                className="editor-page-nav editor-page-nav-next"
                disabled={isBusy || nextPageNumber === null}
                onClick={() => {
                  if (nextPageNumber !== null) void handleNavigatePage(nextPageNumber)
                }}
                type="button"
              >
                <span>Next Page</span>
                <ArrowRight aria-hidden="true" size={16} />
              </button>
            )}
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
        {savedMessage && (
          <p className="mt-3 text-sm font-medium text-emerald-800" role="status">
            {savedMessage}
          </p>
        )}

        <div className="editor-dialog-footer">
          <div className="editor-page-tools">
            <button
              aria-label="Cover details tool"
              aria-pressed={isHideToolActive}
              className={`editor-hide-tool${isHideToolActive ? ' is-active' : ''}`}
              disabled={!isPageReady || isBusy}
              onClick={toggleHideTool}
              type="button"
            >
              <EyeOff aria-hidden="true" size={16} />
              <span>Cover details</span>
              <kbd aria-hidden="true">H</kbd>
            </button>
            <button
              className="editor-secondary-button"
              disabled={isBusy || !isPageReady || boxes.length === 0}
              onClick={() => setBoxes((current) => current.slice(0, -1))}
              type="button"
            >
              <Undo2 aria-hidden="true" size={16} />
              Undo
            </button>
            <button
              className="editor-secondary-button"
              disabled={isBusy || !isPageReady}
              onClick={() => setBoxes([])}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={16} />
              Remove all covers
            </button>
          </div>
          <div className="editor-save-tools">
            <button
              className="editor-cancel-button"
              disabled={isSaving}
              onClick={handleClose}
              type="button"
            >
              <X aria-hidden="true" size={16} />
              Cancel
            </button>
            <button
              className="editor-save-button"
              disabled={isBusy || !isPageReady}
              onClick={() => void handleSave()}
              type="button"
            >
              <Save aria-hidden="true" size={16} />
              {isSaving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
