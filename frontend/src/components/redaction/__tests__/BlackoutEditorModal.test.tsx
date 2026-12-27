import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PdfDocumentSession } from '../../../lib/media/pdfSession'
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
      onSave={onSave}
      pageNumber={2}
      pdfSession={session}
      redactions={options.redactions}
    />,
  )

  return { ...view, onClose, onSave, renderFullPageToCanvas }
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

    const result = await burnRedactionsToJpeg(sourceCanvas, [{ x: 0.25, y: 0.2, w: 0.5, h: 0.5 }])

    expect(canvasContext.fillStyle).toBe('#000000')
    expect(fillRect).toHaveBeenCalledExactlyOnceWith(25, 8, 50, 20)
    expect(result.blob.type).toBe('image/jpeg')
    expect(result.thumbnailBlob.type).toBe('image/jpeg')
    expect(result).toMatchObject({ width: 100, height: 40 })
    expect(encodingCalls).toEqual([
      { width: 100, height: 40, type: 'image/jpeg', quality: 0.85 },
      { width: 100, height: 40, type: 'image/jpeg', quality: 0.72 },
    ])
    expect(canvasElements).toHaveLength(2)
    expect(canvasElements.every((canvas) => canvas.width === 0 && canvas.height === 0)).toBe(true)
  })

  it('rejects an editor canvas larger than the single-canvas guardrail', async () => {
    await expect(
      burnRedactionsToJpeg({ width: 1601, height: 800 } as HTMLCanvasElement, []),
    ).rejects.toMatchObject({ name: 'BlackoutEngineError', code: 'INVALID_CANVAS_SIZE' })
    expect(canvasElements).toHaveLength(0)
  })
})

describe('BlackoutEditorModal', () => {
  it('renders a PDF page on one canvas, draws normalized boxes, and supports Undo and Reset', async () => {
    const { onSave, renderFullPageToCanvas } = openPdfEditor()
    const dialog = screen.getByRole('dialog')
    const svg = within(dialog).getByRole('application')

    await waitFor(() =>
      expect(screen.getByLabelText('Page 2 redaction canvas')).toHaveProperty('width', 100),
    )
    expect(renderFullPageToCanvas).toHaveBeenCalledExactlyOnceWith(
      2,
      expect.any(HTMLCanvasElement),
      1600,
    )
    expect(dialog.querySelectorAll('canvas')).toHaveLength(1)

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
    await userClick(within(dialog).getByRole('button', { name: 'Save Redactions' }))

    await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'pdf', pageNumber: 2, redactions: [] }),
    )
    expect((screen.getByLabelText('Page 2 redaction canvas') as HTMLCanvasElement).width).toBe(0)
  })

  it('zeros the editor canvas even when saving fails', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('save failed')
    })
    openPdfEditor({ onSave })
    const canvas = (await screen.findByLabelText('Page 2 redaction canvas')) as HTMLCanvasElement
    await waitFor(() => expect(canvas.width).toBe(100))

    fireEvent.click(screen.getByRole('button', { name: 'Save Redactions' }))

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
