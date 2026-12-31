import * as pdfjsLib from 'pdfjs-dist'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { EDITOR_MAX_EDGE, MAX_PAGES, THUMBNAIL_JPEG_QUALITY } from '../../types/upload'
import { canvasToJpegBlob, releaseCanvas } from './photoNormalizer'
import { calculateThumbnailSize } from './thumbnailSizing'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export type PdfSessionErrorCode =
  | 'INVALID_PDF_FORMAT'
  | 'PDF_LOAD_FAILED'
  | 'PASSWORD_PROTECTED'
  | 'INVALID_PAGE_COUNT'
  | 'PAGE_OUT_OF_RANGE'
  | 'INVALID_RENDER_SIZE'
  | 'CANVAS_CONTEXT_UNAVAILABLE'
  | 'JPEG_ENCODING_FAILED'
  | 'SESSION_DESTROYED'

export class PdfSessionError extends Error {
  readonly code: PdfSessionErrorCode

  constructor(code: PdfSessionErrorCode, message: string) {
    super(message)
    this.name = 'PdfSessionError'
    this.code = code
  }
}

interface QueuedRender {
  readonly run: () => Promise<unknown>
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
}

const PDF_MAGIC_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d] as const

function hasPdfMagicBytes(header: Uint8Array): boolean {
  return PDF_MAGIC_BYTES.every((byte, index) => header[index] === byte)
}

function errorWithCode(error: unknown, name: string): boolean {
  return error instanceof Error && error.name === name
}

async function destroyLoadingTaskQuietly(task: ReturnType<typeof pdfjsLib.getDocument>) {
  try {
    await task.destroy()
  } catch {
    // Preserve the validation/load error; pdf.js may already have torn down the task.
  }
}

function toPdfSessionError(error: unknown): PdfSessionError {
  if (errorWithCode(error, 'PasswordException')) {
    return new PdfSessionError('PASSWORD_PROTECTED', 'Password-protected PDFs are not supported.')
  }

  return new PdfSessionError('PDF_LOAD_FAILED', 'The selected PDF could not be opened.')
}

export class PdfDocumentSession {
  readonly numPages: number

  private readonly pdfDoc: PDFDocumentProxy
  private readonly offscreenCanvas: HTMLCanvasElement
  private readonly renderQueue: QueuedRender[] = []
  private rendering = false
  private destroyed = false
  private activeRenderTask: ReturnType<PDFPageProxy['render']> | null = null
  private activeRenderCompletion: Promise<void> | null = null
  private resolveActiveRenderCompletion: (() => void) | null = null
  private destroyPromise: Promise<void> | null = null

  private constructor(pdfDoc: PDFDocumentProxy) {
    this.pdfDoc = pdfDoc
    this.numPages = pdfDoc.numPages
    this.offscreenCanvas = document.createElement('canvas')
  }

  static async open(file: Blob): Promise<PdfDocumentSession> {
    let header: Uint8Array
    try {
      header = new Uint8Array(await file.slice(0, PDF_MAGIC_BYTES.length).arrayBuffer())
    } catch {
      throw new PdfSessionError('INVALID_PDF_FORMAT', 'The selected file is not a readable PDF.')
    }

    if (!hasPdfMagicBytes(header)) {
      throw new PdfSessionError('INVALID_PDF_FORMAT', 'The selected file is not a valid PDF.')
    }

    let data: ArrayBuffer
    try {
      data = await file.arrayBuffer()
    } catch {
      throw new PdfSessionError('PDF_LOAD_FAILED', 'The selected PDF could not be read.')
    }

    let loadingTask: ReturnType<typeof pdfjsLib.getDocument>
    try {
      loadingTask = pdfjsLib.getDocument({ data })
    } catch {
      throw new PdfSessionError('PDF_LOAD_FAILED', 'The selected PDF could not be opened.')
    }

    let pdfDoc: PDFDocumentProxy
    try {
      pdfDoc = await loadingTask.promise
    } catch (error) {
      await destroyLoadingTaskQuietly(loadingTask)
      throw toPdfSessionError(error)
    }

    if (pdfDoc.numPages < 1 || pdfDoc.numPages > MAX_PAGES) {
      await destroyLoadingTaskQuietly(loadingTask)
      throw new PdfSessionError(
        'INVALID_PAGE_COUNT',
        `PDFs must contain between 1 and ${MAX_PAGES} pages.`,
      )
    }

    return new PdfDocumentSession(pdfDoc)
  }

  renderThumbnail(pageNum: number): Promise<Blob> {
    return this.enqueueRender(async () => {
      const page = await this.getPage(pageNum)
      if (this.destroyed) {
        page.cleanup()
        throw this.createDestroyedError()
      }
      try {
        const baseViewport = page.getViewport({ scale: 1 })
        const thumbnailSize = calculateThumbnailSize(
          baseViewport.width,
          baseViewport.height,
          this.numPages,
          true,
        )
        const viewport = page.getViewport({ scale: thumbnailSize.scale })
        this.offscreenCanvas.width = thumbnailSize.width
        this.offscreenCanvas.height = thumbnailSize.height

        await this.renderPage(page, this.offscreenCanvas, viewport)
        try {
          return await canvasToJpegBlob(this.offscreenCanvas, THUMBNAIL_JPEG_QUALITY)
        } catch {
          throw new PdfSessionError(
            'JPEG_ENCODING_FAILED',
            'The PDF page thumbnail could not be encoded.',
          )
        }
      } finally {
        try {
          page.cleanup()
        } finally {
          releaseCanvas(this.offscreenCanvas)
        }
      }
    })
  }

  renderFullPageToCanvas(
    pageNum: number,
    targetCanvas: HTMLCanvasElement,
    maxEdge = EDITOR_MAX_EDGE,
  ): Promise<void> {
    if (!Number.isFinite(maxEdge) || maxEdge <= 0) {
      return Promise.reject(
        new PdfSessionError('INVALID_RENDER_SIZE', 'The PDF page render size must be positive.'),
      )
    }

    return this.enqueueRender(async () => {
      const page = await this.getPage(pageNum)
      if (this.destroyed) {
        page.cleanup()
        throw this.createDestroyedError()
      }
      try {
        const baseViewport = page.getViewport({ scale: 1 })
        const renderEdge = Math.min(maxEdge, EDITOR_MAX_EDGE)
        const scale = renderEdge / Math.max(baseViewport.width, baseViewport.height)
        const viewport = page.getViewport({ scale })
        targetCanvas.width = Math.max(1, Math.round(viewport.width))
        targetCanvas.height = Math.max(1, Math.round(viewport.height))
        await this.renderPage(page, targetCanvas, viewport)
      } finally {
        page.cleanup()
      }
    })
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise

    this.destroyed = true
    const destroyedError = this.createDestroyedError()
    for (const queuedRender of this.renderQueue.splice(0)) {
      queuedRender.reject(destroyedError)
    }

    try {
      this.activeRenderTask?.cancel()
    } catch {
      // A render may have completed between task assignment and cancellation.
    }
    releaseCanvas(this.offscreenCanvas)

    const activeRenderCompletion = this.activeRenderCompletion
    this.destroyPromise = (async () => {
      await activeRenderCompletion
      await destroyLoadingTaskQuietly(this.pdfDoc.loadingTask)
    })()

    return this.destroyPromise
  }

  private enqueueRender<T>(run: () => Promise<T>): Promise<T> {
    if (this.destroyed) return Promise.reject(this.createDestroyedError())

    return new Promise<T>((resolve, reject) => {
      this.renderQueue.push({
        run,
        resolve: (value) => resolve(value as T),
        reject,
      })
      this.startNextRender()
    })
  }

  private startNextRender(): void {
    if (this.rendering || this.destroyed) return

    const queuedRender = this.renderQueue.shift()
    if (!queuedRender) return

    this.rendering = true
    this.activeRenderCompletion = new Promise<void>((resolve) => {
      this.resolveActiveRenderCompletion = resolve
    })

    void queuedRender
      .run()
      .then(queuedRender.resolve, queuedRender.reject)
      .finally(() => {
        this.activeRenderTask = null
        this.rendering = false
        this.resolveActiveRenderCompletion?.()
        this.resolveActiveRenderCompletion = null
        this.activeRenderCompletion = null
        this.startNextRender()
      })
  }

  private async getPage(pageNum: number): Promise<PDFPageProxy> {
    if (this.destroyed) throw this.createDestroyedError()
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > this.numPages) {
      throw new PdfSessionError(
        'PAGE_OUT_OF_RANGE',
        `Page number must be between 1 and ${this.numPages}.`,
      )
    }

    try {
      const page = await this.pdfDoc.getPage(pageNum)
      if (this.destroyed) {
        page.cleanup()
        throw this.createDestroyedError()
      }
      return page
    } catch {
      if (this.destroyed) throw this.createDestroyedError()
      throw new PdfSessionError('PDF_LOAD_FAILED', 'The requested PDF page could not be loaded.')
    }
  }

  private async renderPage(
    page: PDFPageProxy,
    canvas: HTMLCanvasElement,
    viewport: ReturnType<PDFPageProxy['getViewport']>,
  ): Promise<void> {
    if (!canvas.getContext('2d')) {
      throw new PdfSessionError(
        'CANVAS_CONTEXT_UNAVAILABLE',
        'The browser could not create a canvas context for the PDF page.',
      )
    }

    try {
      const renderTask = page.render({ canvas, viewport })
      this.activeRenderTask = renderTask
      await renderTask.promise
    } catch {
      if (this.destroyed) throw this.createDestroyedError()
      throw new PdfSessionError('PDF_LOAD_FAILED', 'The PDF page could not be rendered.')
    } finally {
      this.activeRenderTask = null
    }
  }

  private createDestroyedError(): PdfSessionError {
    return new PdfSessionError('SESSION_DESTROYED', 'The PDF document session has been closed.')
  }
}
