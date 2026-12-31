import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PdfDocumentSession } from '../../../lib/media/pdfSession'
import type { RedactionBox } from '../../../types/upload'
import {
  burnRedactionsToJpeg,
  normalizeRedactionBox,
  redactionBoxToPixelRect,
} from '../../../lib/media/blackoutEngine'
import type { BlackoutEditorSaveResult } from '../BlackoutEditorModal'
import { BlackoutEditorModal } from '../BlackoutEditorModal'

interface EncodingCall {
  readonly width: number
  readonly height: number
  readonly type: string | undefined
  readonly quality: number | undefined
}

let canvasElements: HTMLCanvasElement[]
let encodingCalls: EncodingCall[]
let drawImage: ReturnType<typeof vi.fn>
let fillRect: ReturnType<typeof vi.fn>
let canvasContext: CanvasRenderingContext2D

function makePdfSession() {
  const renderFullPageToCanvas = vi.fn(
    async (_pageNumber: number, canvas: HTMLCanvasElement, maxEdge?: number) => {
      expect(maxEdge).toBe(1600)
      canvas.width = 100
      canvas.height = 50
    },
  )
  return {
    session: { renderFullPageToCanvas } as unknown as PdfDocumentSession,
    renderFullPageToCanvas,
  }
}

function openPdfEditor(
  options: {
    readonly redactions?: readonly {
      readonly x: number
      readonly y: number
      readonly w: number
      readonly h: number
    }[]
    readonly pageNumbers?: readonly number[]
    readonly onNavigatePage?: (pageNumber: number) => void
    readonly onSave?: (result: BlackoutEditorSaveResult) => void | Promise<void>
    readonly onClose?: () => void
  } = {},
) {
  const { session, renderFullPageToCanvas } = makePdfSession()
  const onSave =
    options.onSave ?? vi.fn<(result: BlackoutEditorSaveResult) => void | Promise<void>>()
  const onClose = options.onClose ?? vi.fn<() => void>()
  const view = render(
    <BlackoutEditorModal
      isOpen
      mode="pdf"
      onClose={onClose}
      onNavigatePage={options.onNavigatePage}
      onSave={onSave}
      pageNumber={2}
      pageNumbers={options.pageNumbers}
      pdfSession={session}
      redactions={options.redactions}
    />,
  )

  return { ...view, onClose, onSave, renderFullPageToCanvas }
}

async function waitForEditorReady() {
  await waitFor(() => {
    const tool = screen.getByRole('button', { name: 'Hide details tool' }) as HTMLButtonElement
    expect(tool.disabled).toBe(false)
  })
}

function setEditorBounds(element: Element) {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      bottom: 70,
      height: 50,
      left: 10,
      right: 110,
      top: 20,
      width: 100,
      x: 10,
      y: 20,
      toJSON: () => ({}),
    }),
  })
}

function allowZoomForTest(stage: Element) {
  Object.defineProperty(stage, 'clientWidth', { configurable: true, value: 40 })
  Object.defineProperty(stage, 'clientHeight', { configurable: true, value: 20 })
  fireEvent(window, new Event('resize'))
}

beforeEach(() => {
  canvasElements = []
  encodingCalls = []
  drawImage = vi.fn()
  fillRect = vi.fn()
  canvasContext = {
    drawImage,
    fillRect,
    fillStyle: '#ffffff',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
  } as unknown as CanvasRenderingContext2D

  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    canvasElements.push(this)
    return canvasContext
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    type?: string,
    quality?: number,
  ) {
    encodingCalls.push({ width: this.width, height: this.height, type, quality })
    callback(new Blob(['jpeg'], { type: type ?? 'image/jpeg' }))
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('blackoutEngine', () => {
  it('normalizes reverse-direction drags and clamps normalized coordinates', () => {
    expect(normalizeRedactionBox({ x: 1.2, y: 0.8 }, { x: -0.4, y: 1.4 })).toEqual({
      x: 0,
      y: 0.8,
      w: 1,
      h: 0.19999999999999996,
    })
    expect(redactionBoxToPixelRect({ x: 0.9, y: 0.75, w: 0.5, h: 0.5 }, 100, 80)).toEqual({
      x: 90,
      y: 60,
      width: 10,
      height: 20,
    })
  })

  it('burns solid black pixel rectangles and emits full-size and thumbnail JPEG blobs', async () => {
    const sourceCanvas = { width: 100, height: 40 } as HTMLCanvasElement

    const result = await burnRedactionsToJpeg(
      sourceCanvas,
      [{ x: 0.25, y: 0.2, w: 0.5, h: 0.5 }],
      'pdf',
    )

    expect(canvasContext.fillStyle).toBe('#000000')
    expect(fillRect).toHaveBeenCalledExactlyOnceWith(25, 8, 50, 20)
    expect(result.blob.type).toBe('image/jpeg')
    expect(result.thumbnailBlob.type).toBe('image/jpeg')
    expect(result).toMatchObject({ width: 100, height: 40 })
    expect(encodingCalls).toEqual([
      { width: 100, height: 40, type: 'image/jpeg', quality: 0.85 },
      { width: 100, height: 40, type: 'image/jpeg', quality: 0.9 },
    ])
    expect(canvasElements).toHaveLength(2)
    expect(canvasElements.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true)
  })

  it('preserves full thumbnail width for saved PDF pages without redactions', async () => {
    const sourceCanvas = { width: 1200, height: 1600 } as HTMLCanvasElement

    await burnRedactionsToJpeg(sourceCanvas, [], 'pdf')
    expect(encodingCalls).toEqual([
      { width: 1200, height: 1600, type: 'image/jpeg', quality: 0.85 },
      { width: 240, height: 320, type: 'image/jpeg', quality: 0.9 },
    ])

    await burnRedactionsToJpeg(sourceCanvas, [], 'images')
    expect(encodingCalls.slice(2)).toEqual([
      { width: 1200, height: 1600, type: 'image/jpeg', quality: 0.85 },
      { width: 180, height: 240, type: 'image/jpeg', quality: 0.9 },
    ])
  })

  it('rejects an editor canvas larger than the single-canvas guardrail', async () => {
    await expect(
      burnRedactionsToJpeg({ width: 1601, height: 800 } as HTMLCanvasElement, [], 'pdf'),
    ).rejects.toMatchObject({ name: 'BlackoutEngineError', code: 'INVALID_CANVAS_SIZE' })
    expect(canvasElements).toHaveLength(0)
  })
})

describe('BlackoutEditorModal', () => {
  it('renders a PDF page on one canvas, draws normalized boxes, and supports Undo and Reset', async () => {
    const { onSave, renderFullPageToCanvas } = openPdfEditor()
    const dialog = screen.getByRole('dialog')
    const svg = within(dialog).getByRole('application')
    for (const name of ['Undo', 'Reset Page', 'Cancel', 'Save changes']) {
      expect(within(dialog).getByRole('button', { name }).querySelector('svg')).toBeTruthy()
    }

    await waitFor(() =>
      expect(screen.getByLabelText('Page 2 redaction canvas')).toHaveProperty('width', 100),
    )
    await waitForEditorReady()
    expect(renderFullPageToCanvas).toHaveBeenCalledExactlyOnceWith(
      2,
      expect.any(HTMLCanvasElement),
      1600,
    )
    expect(dialog.querySelectorAll('canvas')).toHaveLength(1)

    await userClick(within(dialog).getByRole('button', { name: 'Hide details tool' }))
    setEditorBounds(svg)
    fireEvent.pointerDown(svg, { button: 0, clientX: 20, clientY: 25, pointerId: 4 })
    fireEvent.pointerMove(svg, { button: 0, clientX: 80, clientY: 45, pointerId: 4 })
    fireEvent.pointerUp(svg, { button: 0, clientX: 80, clientY: 45, pointerId: 4 })
    expect(svg.querySelectorAll('rect')).toHaveLength(1)

    await userClick(within(dialog).getByRole('button', { name: 'Undo' }))
    expect(svg.querySelectorAll('rect')).toHaveLength(0)

    fireEvent.pointerDown(svg, { button: 0, clientX: 20, clientY: 25, pointerId: 5 })
    fireEvent.pointerUp(svg, { button: 0, clientX: 80, clientY: 45, pointerId: 5 })
    expect(svg.querySelectorAll('rect')).toHaveLength(1)

    await userClick(within(dialog).getByRole('button', { name: 'Reset Page' }))
    expect(svg.querySelectorAll('rect')).toHaveLength(0)
    await userClick(within(dialog).getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'pdf', pageNumber: 2, redactions: [] }),
    )
    expect((screen.getByLabelText('Page 2 redaction canvas') as HTMLCanvasElement).width).toBe(0)
  })

  it('zooms the page and locks background scrolling until the editor closes', async () => {
    const view = openPdfEditor()
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))
    await waitForEditorReady()

    expect(document.body.style.position).toBe('fixed')
    expect(document.documentElement.style.overflow).toBe('hidden')
    const dialog = screen.getByRole('dialog')
    allowZoomForTest(dialog.querySelector('.editor-canvas-stage') as HTMLDivElement)
    expect(
      (within(dialog).getByRole('button', { name: 'Zoom in' }) as HTMLButtonElement).disabled,
    ).toBe(false)
    await userClick(within(dialog).getByRole('button', { name: 'Zoom in' }))
    await waitFor(() =>
      expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('125%'),
    )
    expect(dialog.querySelector('.editor-canvas-stage')?.getAttribute('style')).toContain(
      'scale(1.25)',
    )
    await userClick(within(dialog).getByRole('button', { name: 'Zoom out' }))
    await waitFor(() =>
      expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('100%'),
    )

    view.unmount()
    expect(document.body.style.position).toBe('')
    expect(document.documentElement.style.overflow).toBe('')
  })

  it('zooms with the mouse wheel only while Hide details is inactive', async () => {
    const { unmount } = openPdfEditor()
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))
    await waitForEditorReady()

    const dialog = screen.getByRole('dialog')
    allowZoomForTest(dialog.querySelector('.editor-canvas-stage') as HTMLDivElement)
    const viewport = dialog.querySelector('#page-canvas-scroll-area') as HTMLDivElement

    fireEvent.wheel(viewport, { clientX: 60, clientY: 45, deltaY: -100 })
    await waitFor(() =>
      expect(
        Number(document.querySelector('.editor-zoom-value')?.textContent?.replace('%', '')),
      ).toBeGreaterThan(100),
    )

    fireEvent.wheel(viewport, { clientX: 60, clientY: 45, deltaY: 100 })
    await waitFor(() =>
      expect(
        Number(document.querySelector('.editor-zoom-value')?.textContent?.replace('%', '')),
      ).toBe(100),
    )

    await userClick(within(dialog).getByRole('button', { name: 'Hide details tool' }))
    fireEvent.wheel(viewport, { clientX: 60, clientY: 45, deltaY: -100 })
    expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('100%')
    unmount()
  })

  it('pans by default, supports pinch zoom, and draws only when Hide details is active', async () => {
    const { unmount } = openPdfEditor()
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))
    await waitForEditorReady()
    const drawingArea = screen.getByRole('application')
    allowZoomForTest(
      screen.getByRole('dialog').querySelector('.editor-canvas-stage') as HTMLDivElement,
    )
    setEditorBounds(drawingArea)

    fireEvent.pointerDown(drawingArea, {
      button: 0,
      clientX: 30,
      clientY: 30,
      pointerId: 10,
      pointerType: 'touch',
    })
    fireEvent.pointerMove(drawingArea, {
      button: 0,
      clientX: 50,
      clientY: 40,
      pointerId: 10,
      pointerType: 'touch',
    })
    fireEvent.pointerUp(drawingArea, {
      button: 0,
      clientX: 50,
      clientY: 40,
      pointerId: 10,
      pointerType: 'touch',
    })
    expect(drawingArea.querySelectorAll('rect')).toHaveLength(0)
    await waitFor(() =>
      expect(
        screen.getByLabelText('Page 2 redaction canvas').parentElement?.getAttribute('style'),
      ).toContain('translate3d(20px, 10px, 0)'),
    )

    fireEvent.pointerDown(drawingArea, {
      button: 0,
      clientX: 30,
      clientY: 35,
      pointerId: 11,
      pointerType: 'touch',
    })
    fireEvent.pointerDown(drawingArea, {
      button: 0,
      clientX: 70,
      clientY: 35,
      pointerId: 12,
      pointerType: 'touch',
    })
    fireEvent.pointerMove(drawingArea, {
      button: 0,
      clientX: 90,
      clientY: 35,
      pointerId: 12,
      pointerType: 'touch',
    })
    await waitFor(() =>
      expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('150%'),
    )
    fireEvent.pointerUp(drawingArea, {
      button: 0,
      clientX: 30,
      clientY: 35,
      pointerId: 11,
      pointerType: 'touch',
    })
    fireEvent.pointerUp(drawingArea, {
      button: 0,
      clientX: 90,
      clientY: 35,
      pointerId: 12,
      pointerType: 'touch',
    })

    await userClick(screen.getByRole('button', { name: 'Hide details tool' }))
    fireEvent.pointerDown(drawingArea, { button: 0, clientX: 20, clientY: 25, pointerId: 13 })
    fireEvent.pointerUp(drawingArea, { button: 0, clientX: 80, clientY: 45, pointerId: 13 })
    expect(drawingArea.querySelectorAll('rect')).toHaveLength(1)
    unmount()
  })

  it('supports desktop shortcuts for hide mode, zoom, page changes, undo, and close', async () => {
    const onNavigatePage = vi.fn()
    const { onClose } = openPdfEditor({ pageNumbers: [1, 2, 3], onNavigatePage })
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))
    await waitForEditorReady()
    allowZoomForTest(
      screen.getByRole('dialog').querySelector('.editor-canvas-stage') as HTMLDivElement,
    )

    const hideTool = screen.getByRole('button', { name: 'Hide details tool' })
    expect(hideTool.parentElement?.className).toContain('editor-page-tools')
    expect(hideTool.getAttribute('aria-pressed')).toBe('false')
    fireEvent.keyDown(document, { key: 'h' })
    expect(hideTool.getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(document, { key: 'h' })
    expect(hideTool.getAttribute('aria-pressed')).toBe('false')

    fireEvent.keyDown(document, { key: '=' })
    await waitFor(() =>
      expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('125%'),
    )
    fireEvent.keyDown(document, { key: '0' })
    await waitFor(() =>
      expect(document.querySelector('.editor-zoom-value')?.textContent).toBe('100%'),
    )
    fireEvent.keyDown(document, { key: 'ArrowLeft' })
    expect(onNavigatePage).toHaveBeenCalledExactlyOnceWith(1)
    fireEvent.keyDown(document, { key: 'z', ctrlKey: true })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps the canvas viewport visible with a loader while a PDF page renders', async () => {
    let finishNextPage: (() => void) | undefined
    const renderFullPageToCanvas = vi.fn(
      async (requestedPage: number, canvas: HTMLCanvasElement) => {
        if (requestedPage === 2) {
          await new Promise<void>((resolve) => {
            finishNextPage = resolve
          })
        }
        canvas.width = 100
        canvas.height = 50
      },
    )
    const session = { renderFullPageToCanvas } as unknown as PdfDocumentSession

    function PdfCarouselHarness() {
      const [pageNumber, setPageNumber] = useState(1)
      return (
        <BlackoutEditorModal
          isOpen
          mode="pdf"
          onClose={vi.fn()}
          onNavigatePage={setPageNumber}
          onSave={vi.fn()}
          pageNumber={pageNumber}
          pageNumbers={[1, 2]}
          pdfSession={session}
          redactions={[]}
        />
      )
    }

    render(<PdfCarouselHarness />)
    await waitForEditorReady()
    await userClick(screen.getByRole('button', { name: 'Next Page' }))

    const viewport = screen.getByRole('application').closest('#page-canvas-scroll-area')
    expect(viewport?.classList.contains('hidden')).toBe(false)
    expect(viewport?.getAttribute('aria-busy')).toBe('true')
    expect(within(viewport as HTMLElement).getByRole('status').textContent).toBe('Loading page…')

    expect(finishNextPage).toBeDefined()
    finishNextPage?.()
    await waitForEditorReady()
  })

  it('navigates PDF pages in place and saves edits before moving on', async () => {
    const { session, renderFullPageToCanvas } = makePdfSession()
    const onSave = vi.fn<(result: BlackoutEditorSaveResult) => void>()
    const onClose = vi.fn()

    function PdfCarouselHarness() {
      const [pageNumber, setPageNumber] = useState(1)
      const [savedRedactions, setSavedRedactions] = useState<
        Record<number, readonly RedactionBox[]>
      >({})

      const savePage = async (result: BlackoutEditorSaveResult) => {
        onSave(result)
        setSavedRedactions((current) => ({ ...current, [result.pageNumber]: result.redactions }))
      }

      return (
        <BlackoutEditorModal
          isOpen
          mode="pdf"
          onClose={onClose}
          onNavigatePage={setPageNumber}
          onSave={savePage}
          pageNumber={pageNumber}
          pageNumbers={[1, 2, 3]}
          pdfSession={session}
          redactions={savedRedactions[pageNumber]}
        />
      )
    }

    render(<PdfCarouselHarness />)
    const pageOneCanvas = (await screen.findByLabelText(
      'Page 1 redaction canvas',
    )) as HTMLCanvasElement
    await waitFor(() => expect(pageOneCanvas.width).toBe(100))
    await waitForEditorReady()
    expect(screen.getByLabelText('Page 1 of 3')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Previous Page' }) as HTMLButtonElement).disabled,
    ).toBe(true)

    const firstPageDrawing = screen.getByRole('application')
    await userClick(screen.getByRole('button', { name: 'Hide details tool' }))
    setEditorBounds(firstPageDrawing)
    fireEvent.pointerDown(firstPageDrawing, { button: 0, clientX: 20, clientY: 25, pointerId: 9 })
    fireEvent.pointerUp(firstPageDrawing, { button: 0, clientX: 80, clientY: 45, pointerId: 9 })

    await userClick(screen.getByRole('button', { name: 'Next Page' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Page 2 redaction canvas')).toHaveProperty('width', 100),
    )
    expect(onSave).toHaveBeenCalledOnce()
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ pageNumber: 1 })
    expect(screen.getByLabelText('Page 2 of 3')).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()

    await userClick(screen.getByRole('button', { name: 'Previous Page' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Page 1 redaction canvas')).toHaveProperty('width', 100),
    )
    await waitFor(() =>
      expect(screen.getByRole('application').querySelectorAll('rect')).toHaveLength(1),
    )

    await userClick(screen.getByRole('button', { name: 'Next Page' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Page 2 redaction canvas')).toHaveProperty('width', 100),
    )
    await userClick(screen.getByRole('button', { name: 'Next Page' }))
    await waitFor(() =>
      expect(screen.getByLabelText('Page 3 redaction canvas')).toHaveProperty('width', 100),
    )
    expect((screen.getByRole('button', { name: 'Next Page' }) as HTMLButtonElement).disabled).toBe(
      true,
    )

    await userClick(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Changes saved for page 3.')
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(renderFullPageToCanvas).toHaveBeenCalledTimes(5)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('zeros the editor canvas even when saving fails', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('save failed')
    })
    openPdfEditor({ onSave })
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await screen.findByRole('alert')
    expect(onSave).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('renders normalized photos at no more than 1600px and closes the bitmap', async () => {
    const close = vi.fn()
    const bitmap = { width: 2400, height: 1200, close } as unknown as ImageBitmap
    const createImageBitmapMock = vi.fn(async () => bitmap)
    vi.stubGlobal('createImageBitmap', createImageBitmapMock)
    const onClose = vi.fn()

    render(
      <BlackoutEditorModal
        isOpen
        mode="images"
        onClose={onClose}
        onSave={vi.fn()}
        pageNumber={1}
        sourceBlob={new Blob(['photo'], { type: 'image/jpeg' })}
      />,
    )

    const canvas = (await screen.findByLabelText('Page 1 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(1600))
    expect(canvas.height).toBe(800)
    expect(createImageBitmapMock).toHaveBeenCalledWith(expect.any(Blob), {
      imageOrientation: 'from-image',
      resizeQuality: 'high',
    })
    expect(close).toHaveBeenCalledOnce()
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1600, 800)

    await userClick(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })

  it('zeros the editor canvas when the modal unmounts', async () => {
    const { unmount } = openPdfEditor()
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))

    unmount()

    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
  })
})

async function userClick(button: HTMLElement) {
  fireEvent.click(button)
  await Promise.resolve()
}
