import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { GlobalWorkerOptions } from 'pdfjs-dist'
import { PdfDocumentSession, PdfSessionError } from '../pdfSession'

const pdfjsMocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: '' },
}))

vi.mock('pdfjs-dist', () => pdfjsMocks)
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({
  default: '/assets/pdf.worker.min.mjs',
}))

interface Deferred<T> {
  readonly promise: Promise<T>
  readonly resolve: (value: T) => void
  readonly reject: (reason: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function pdfBlob(bytes = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]): Blob {
  const blob = new Blob([Uint8Array.from(bytes)])
  const data = Uint8Array.from(bytes).buffer as ArrayBuffer
  Object.defineProperty(blob, 'slice', {
    value: () => ({ arrayBuffer: async () => data.slice(0, 5) }),
  })
  Object.defineProperty(blob, 'arrayBuffer', { value: async () => data })
  return blob
}

function makePage(
  width: number,
  height: number,
  renderPromise: Promise<void> = Promise.resolve(),
  cancel: () => void = () => undefined,
) {
  const cleanup = vi.fn()
  const render = vi.fn(() => ({ promise: renderPromise, cancel }))
  const page = {
    cleanup,
    getViewport: vi.fn(({ scale }: { scale: number }) => ({
      width: width * scale,
      height: height * scale,
    })),
    render,
  } as unknown as PDFPageProxy
  return { page, cleanup, render }
}

function makeDocument(numPages: number, pages: PDFPageProxy[] = []) {
  const destroy = vi.fn(async () => undefined)
  const getPage = vi.fn(async (pageNumber: number) => pages[pageNumber - 1])
  const document = {
    numPages,
    getPage,
    loadingTask: { destroy },
  } as unknown as PDFDocumentProxy
  const task = { promise: Promise.resolve(document), destroy }
  return { document, getPage, destroy, task }
}

interface EncodingCall {
  readonly width: number
  readonly height: number
  readonly type: string | undefined
  readonly quality: number | undefined
}

function makeCanvas() {
  const context = {} as CanvasRenderingContext2D
  const encodingCalls: EncodingCall[] = []
  const canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => context),
    toBlob: vi.fn((callback: BlobCallback, type?: string, quality?: number) => {
      encodingCalls.push({ width: canvas.width, height: canvas.height, type, quality })
      callback(new Blob(['jpeg'], { type: type ?? 'image/jpeg' }))
    }),
  } as unknown as HTMLCanvasElement
  return { canvas, encodingCalls }
}

async function openSession(numPages: number, pages: PDFPageProxy[] = []) {
  const pdf = makeDocument(numPages, pages)
  pdfjsMocks.getDocument.mockReturnValue(pdf.task)
  const session = await PdfDocumentSession.open(pdfBlob())
  return { ...pdf, session }
}

beforeEach(() => {
  pdfjsMocks.getDocument.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('PdfDocumentSession', () => {
  it('configures pdf.js to use the locally bundled worker', async () => {
    const pdf = makeDocument(1)
    pdfjsMocks.getDocument.mockReturnValue(pdf.task)

    const session = await PdfDocumentSession.open(pdfBlob())

    expect(GlobalWorkerOptions.workerSrc).toBe('/assets/pdf.worker.min.mjs')
    expect(GlobalWorkerOptions.workerSrc).not.toMatch(/^https?:\/\//)
    await session.destroy()
  })

  it('checks PDF magic bytes before invoking pdf.js', async () => {
    await expect(
      PdfDocumentSession.open(pdfBlob([0x6e, 0x6f, 0x74, 0x20, 0x61])),
    ).rejects.toMatchObject({
      name: 'PdfSessionError',
      code: 'INVALID_PDF_FORMAT',
    })
    expect(pdfjsMocks.getDocument).not.toHaveBeenCalled()
  })

  it.each([0, 16])('destroys and rejects a PDF with %i pages', async (numPages) => {
    const pdf = makeDocument(numPages)
    pdfjsMocks.getDocument.mockReturnValue(pdf.task)

    await expect(PdfDocumentSession.open(pdfBlob())).rejects.toMatchObject({
      name: 'PdfSessionError',
      code: 'INVALID_PAGE_COUNT',
    })
    expect(pdf.destroy).toHaveBeenCalledOnce()
  })

  it('destroys and reports password-protected PDFs with a typed error', async () => {
    const destroy = vi.fn(async () => undefined)
    const passwordError = Object.assign(new Error('password required'), {
      name: 'PasswordException',
    })
    pdfjsMocks.getDocument.mockImplementation(() => ({
      promise: Promise.reject(passwordError),
      destroy,
    }))

    const opening = PdfDocumentSession.open(pdfBlob())

    await expect(opening).rejects.toBeInstanceOf(PdfSessionError)
    await expect(opening).rejects.toMatchObject({ code: 'PASSWORD_PROTECTED' })
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('serializes thumbnails on one canvas, scales to 240px, encodes JPEG, and cleans up', async () => {
    const firstRender = deferred<void>()
    const first = makePage(612, 792, firstRender.promise)
    const second = makePage(120, 180)
    const { canvas, encodingCalls } = makeCanvas()
    vi.spyOn(document, 'createElement').mockReturnValue(canvas)
    const { getPage, session } = await openSession(2, [first.page, second.page])

    const firstThumbnail = session.renderThumbnail(1)
    const secondThumbnail = session.renderThumbnail(2)
    await vi.waitFor(() => expect(first.render).toHaveBeenCalledOnce())

    expect(getPage).toHaveBeenCalledTimes(1)
    expect(first.render).toHaveBeenCalledWith({
      canvas,
      viewport: expect.objectContaining({ width: 240, height: expect.closeTo(310.588, 2) }),
    })

    firstRender.resolve()
    const [firstBlob, secondBlob] = await Promise.all([firstThumbnail, secondThumbnail])

    expect(firstBlob.type).toBe('image/jpeg')
    expect(secondBlob.type).toBe('image/jpeg')
    expect(getPage).toHaveBeenNthCalledWith(2, 2)
    expect(second.render).toHaveBeenCalledOnce()
    expect(encodingCalls).toEqual([
      { width: 240, height: 311, type: 'image/jpeg', quality: 0.72 },
      { width: 120, height: 180, type: 'image/jpeg', quality: 0.72 },
    ])
    expect(first.cleanup).toHaveBeenCalledOnce()
    expect(second.cleanup).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
    await session.destroy()
  })

  it('renders the active full page within the default 1600px edge and cleans up on failure', async () => {
    const successfulPage = makePage(2400, 1800)
    const failedRender = deferred<void>()
    const failedPage = makePage(1000, 600, failedRender.promise)
    const { canvas: offscreenCanvas } = makeCanvas()
    vi.spyOn(document, 'createElement').mockReturnValue(offscreenCanvas)
    const { session } = await openSession(2, [successfulPage.page, failedPage.page])
    const { canvas: targetCanvas } = makeCanvas()

    await session.renderFullPageToCanvas(1, targetCanvas)

    expect(targetCanvas.width).toBe(1600)
    expect(targetCanvas.height).toBe(1200)
    expect(successfulPage.render).toHaveBeenCalledWith({
      canvas: targetCanvas,
      viewport: expect.objectContaining({ width: 1600, height: 1200 }),
    })
    expect(successfulPage.cleanup).toHaveBeenCalledOnce()

    const failedFullPage = session.renderFullPageToCanvas(2, targetCanvas)
    await vi.waitFor(() => expect(failedPage.render).toHaveBeenCalledOnce())
    failedRender.reject(new Error('synthetic render failure'))

    await expect(failedFullPage).rejects.toMatchObject({
      name: 'PdfSessionError',
      code: 'PDF_LOAD_FAILED',
    })
    expect(failedPage.cleanup).toHaveBeenCalledOnce()
    await session.destroy()
  })

  it('renders small PDF pages at editor resolution for sharper zoom without exceeding 1600px', async () => {
    const page = makePage(612, 792)
    const { canvas: offscreenCanvas } = makeCanvas()
    vi.spyOn(document, 'createElement').mockReturnValue(offscreenCanvas)
    const { session } = await openSession(1, [page.page])
    const { canvas } = makeCanvas()

    await session.renderFullPageToCanvas(1, canvas, 2400)

    expect(canvas.width).toBe(1236)
    expect(canvas.height).toBe(1600)
    expect(page.render).toHaveBeenCalledWith({
      canvas,
      viewport: expect.objectContaining({ width: expect.closeTo(1236.364, 2), height: 1600 }),
    })
    await session.destroy()
  })

  it('cancels queued work, clears the shared canvas, and destroys the document', async () => {
    const activeRender = deferred<void>()
    const cancel = vi.fn(() => activeRender.reject(new Error('render cancelled')))
    const page = makePage(612, 792, activeRender.promise, cancel)
    const { canvas } = makeCanvas()
    vi.spyOn(document, 'createElement').mockReturnValue(canvas)
    const { getPage, destroy, session } = await openSession(1, [page.page])

    const activeThumbnail = session.renderThumbnail(1)
    await vi.waitFor(() => expect(page.render).toHaveBeenCalledOnce())
    const queuedThumbnail = session.renderThumbnail(1)
    const teardown = session.destroy()

    await expect(queuedThumbnail).rejects.toMatchObject({ code: 'SESSION_DESTROYED' })
    expect(cancel).toHaveBeenCalledOnce()
    expect(canvas.width).toBe(0)
    expect(canvas.height).toBe(0)
    expect(getPage).toHaveBeenCalledOnce()

    await expect(activeThumbnail).rejects.toMatchObject({ code: 'SESSION_DESTROYED' })
    await teardown
    expect(page.cleanup).toHaveBeenCalledOnce()
    expect(destroy).toHaveBeenCalledOnce()
    await expect(session.renderThumbnail(1)).rejects.toMatchObject({ code: 'SESSION_DESTROYED' })
  })

  it('rejects out-of-range pages and invalid full-page render sizes', async () => {
    const page = makePage(612, 792)
    const { canvas: offscreenCanvas } = makeCanvas()
    vi.spyOn(document, 'createElement').mockReturnValue(offscreenCanvas)
    const { getPage, session } = await openSession(1, [page.page])
    const { canvas: targetCanvas } = makeCanvas()

    await expect(session.renderThumbnail(2)).rejects.toMatchObject({
      code: 'PAGE_OUT_OF_RANGE',
    })
    await expect(session.renderFullPageToCanvas(1, targetCanvas, 0)).rejects.toMatchObject({
      code: 'INVALID_RENDER_SIZE',
    })
    expect(getPage).not.toHaveBeenCalled()
    await session.destroy()
  })
})
