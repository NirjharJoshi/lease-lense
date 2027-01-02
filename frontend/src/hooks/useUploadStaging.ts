import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BlackoutEditorSaveResult } from '../components/redaction/BlackoutEditorModal'
import type { PageThumbnailItem } from '../components/upload/PageThumbnailCard'
import { PdfDocumentSession, PdfSessionError } from '../lib/media/pdfSession'
import {
  createPhotoThumbnail,
  normalizePhoto,
  PhotoNormalizationError,
} from '../lib/media/photoNormalizer'
import type { UploadMode } from '../lib/media/uploadValidation'
import { calculatePreparedPayloadBytes, MAX_PAGES, MAX_TOTAL_BYTES } from '../types/upload'
import type { PreparedUploadPayload, RedactionBox, StagedPageItem } from '../types/upload'

export type StagedUploadPage = PageThumbnailItem & {
  readonly redactions: readonly RedactionBox[]
} & (
    | {
        readonly mode: 'pdf'
        readonly overrideBlob?: Blob
      }
    | {
        readonly mode: 'images'
        readonly sourceBlob: Blob
      }
  )

export interface UseUploadStagingResult {
  readonly mode: UploadMode | null
  readonly pages: readonly StagedUploadPage[]
  readonly pdfSession: PdfDocumentSession | null
  readonly thumbnailBudgetPageCount: number
  readonly isProcessing: boolean
  readonly error: string | null
  readonly preparedPayload: PreparedUploadPayload | null
  readonly payloadBytes: number
  readonly onFilesAccepted: (mode: UploadMode, files: readonly File[]) => void
  readonly requestThumbnail: (pageNumber: number) => void
  readonly saveRedaction: (result: BlackoutEditorSaveResult) => Promise<void>
  readonly removePage: (pageNumber: number) => void
  readonly movePage: (pageNumber: number, targetPageNumber: number) => void
  readonly clearStaging: () => Promise<void>
}

function getSafeErrorMessage(error: unknown): string {
  if (error instanceof PdfSessionError) {
    if (error.code === 'PASSWORD_PROTECTED') {
      return 'Password-protected PDFs are not supported. Remove the password and try again.'
    }
    if (error.code === 'INVALID_PDF_FORMAT') {
      return 'This file does not appear to be a readable PDF.'
    }
    if (error.code === 'INVALID_PAGE_COUNT') {
      return `PDFs must have between 1 and ${MAX_PAGES} pages.`
    }
    return 'We could not open this PDF. Check that it is not damaged, then try again.'
  }

  if (error instanceof PhotoNormalizationError) {
    return 'We could not prepare this photo. Try another JPG or PNG photo.'
  }

  if (
    error instanceof Error &&
    (error.message.startsWith('Your PDF is larger than') ||
      error.message.startsWith('These photos are larger than'))
  ) {
    return error.message
  }

  return 'We could not prepare your pages. Check the files and try again.'
}

function getPreparedPayload(
  mode: UploadMode | null,
  pdfFile: File | null,
  pages: readonly StagedUploadPage[],
): PreparedUploadPayload | null {
  if (mode === 'pdf' && pdfFile) {
    const pdfPages: StagedPageItem[] = pages.map((page) => {
      if (page.mode !== 'pdf') throw new Error('PDF staging contains a photo page.')
      return {
        id: page.id,
        pageNumber: page.pageNumber,
        thumbnailUrl: page.thumbnailUrl,
        redactions: page.redactions,
        overrideBlob: page.overrideBlob,
      }
    })
    return { mode: 'pdf', file: pdfFile, pages: pdfPages }
  }

  if (mode === 'images' && pages.length > 0) {
    const files = pages.map((page) => {
      if (page.mode !== 'images') throw new Error('Photo staging contains a PDF page.')
      return page.sourceBlob
    })
    return { mode: 'images', files }
  }

  return null
}

function pageId(mode: UploadMode, pageNumber: number, sequence: number): string {
  return `${mode}-page-${pageNumber}-${sequence}`
}

function renumberPhotoPages(pages: readonly StagedUploadPage[]): StagedUploadPage[] {
  return pages.map((page, index) => ({ ...page, pageNumber: index + 1 }))
}

export function useUploadStaging(): UseUploadStagingResult {
  const [mode, setMode] = useState<UploadMode | null>(null)
  const [pages, setPages] = useState<readonly StagedUploadPage[]>([])
  const [pdfSession, setPdfSession] = useState<PdfDocumentSession | null>(null)
  const [thumbnailBudgetPageCount, setThumbnailBudgetPageCount] = useState(0)
  const [pdfFile, setPdfFile] = useState<File | null>(null)
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const modeRef = useRef<UploadMode | null>(null)
  const pagesRef = useRef<readonly StagedUploadPage[]>([])
  const pdfSessionRef = useRef<PdfDocumentSession | null>(null)
  const pdfFileRef = useRef<File | null>(null)
  const objectUrlsRef = useRef(new Set<string>())
  const pendingThumbnailPagesRef = useRef(new Set<string>())
  const thumbnailBudgetPageCountRef = useRef(0)
  const generationRef = useRef(0)
  const mountedRef = useRef(false)
  const processingRef = useRef(false)
  const sequenceRef = useRef(0)

  const replacePages = useCallback((nextPages: readonly StagedUploadPage[]) => {
    pagesRef.current = nextPages
    setPages(nextPages)
  }, [])

  const createObjectUrl = useCallback((blob: Blob) => {
    const objectUrl = URL.createObjectURL(blob)
    objectUrlsRef.current.add(objectUrl)
    return objectUrl
  }, [])

  const revokeObjectUrl = useCallback((objectUrl: string | undefined) => {
    if (!objectUrl || !objectUrlsRef.current.delete(objectUrl)) return
    URL.revokeObjectURL(objectUrl)
  }, [])

  const revokeAllObjectUrls = useCallback(() => {
    for (const objectUrl of objectUrlsRef.current) URL.revokeObjectURL(objectUrl)
    objectUrlsRef.current.clear()
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      generationRef.current += 1
      processingRef.current = false
      pendingThumbnailPagesRef.current.clear()
      revokeAllObjectUrls()
      const activeSession = pdfSessionRef.current
      pdfSessionRef.current = null
      pdfFileRef.current = null
      if (activeSession) void activeSession.destroy().catch(() => undefined)
    }
  }, [revokeAllObjectUrls])

  const clearStaging = useCallback(async () => {
    generationRef.current += 1
    processingRef.current = false
    pendingThumbnailPagesRef.current.clear()
    modeRef.current = null
    pagesRef.current = []
    thumbnailBudgetPageCountRef.current = 0
    pdfFileRef.current = null
    const activeSession = pdfSessionRef.current
    pdfSessionRef.current = null
    revokeAllObjectUrls()

    setMode(null)
    setPages([])
    setThumbnailBudgetPageCount(0)
    setPdfFile(null)
    setPdfSession(null)
    setIsProcessing(false)
    setError(null)

    if (activeSession) {
      try {
        await activeSession.destroy()
      } catch {
        // A destroyed or partially loaded PDF session needs no further UI action.
      }
    }
  }, [revokeAllObjectUrls])

  const onFilesAccepted = useCallback(
    (acceptedMode: UploadMode, files: readonly File[]) => {
      if (processingRef.current || files.length === 0) return

      const generation = generationRef.current
      processingRef.current = true
      setIsProcessing(true)
      setError(null)

      const prepare = async () => {
        try {
          if (acceptedMode === 'pdf') {
            const file = files[0]
            if (!file || modeRef.current !== null) return
            if (file.size > MAX_TOTAL_BYTES) {
              throw new Error(
                'Your PDF is larger than 15 MB. Clear the upload or choose a smaller file.',
              )
            }

            const session = await PdfDocumentSession.open(file)
            if (!mountedRef.current || generation !== generationRef.current) {
              await session.destroy()
              return
            }

            const pdfPages: StagedUploadPage[] = Array.from(
              { length: session.numPages },
              (_, index) => ({
                id: pageId('pdf', index + 1, ++sequenceRef.current),
                pageNumber: index + 1,
                isRedacted: false,
                redactions: [],
                mode: 'pdf' as const,
              }),
            )
            modeRef.current = 'pdf'
            pdfSessionRef.current = session
            pdfFileRef.current = file
            thumbnailBudgetPageCountRef.current = session.numPages
            replacePages(pdfPages)
            setMode('pdf')
            setThumbnailBudgetPageCount(session.numPages)
            setPdfFile(file)
            setPdfSession(session)
            return
          }

          if (modeRef.current === 'pdf') return
          const currentPages = pagesRef.current
          const incomingPageCount = currentPages.length + files.length
          const budgetPageCount = Math.max(thumbnailBudgetPageCountRef.current, incomingPageCount)
          const normalizedPhotos = []
          for (const file of files) {
            normalizedPhotos.push(await normalizePhoto(file, budgetPageCount))
          }
          if (!mountedRef.current || generation !== generationRef.current) return

          const projectedBytes =
            currentPages.reduce(
              (total, page) => total + (page.mode === 'images' ? page.sourceBlob.size : 0),
              0,
            ) + normalizedPhotos.reduce((total, photo) => total + photo.normalizedBlob.size, 0)
          if (projectedBytes > MAX_TOTAL_BYTES) {
            throw new Error(
              'These photos are larger than 15 MB combined. Remove pages or choose smaller photos.',
            )
          }

          const refreshedThumbnails = new Map<string, Blob>()
          if (budgetPageCount > thumbnailBudgetPageCountRef.current) {
            for (const page of currentPages) {
              if (page.mode === 'images') {
                refreshedThumbnails.set(
                  page.id,
                  await createPhotoThumbnail(page.sourceBlob, budgetPageCount),
                )
              }
            }
          }

          const createdObjectUrls: string[] = []
          let nextPages: StagedUploadPage[]
          try {
            const refreshedPages = currentPages.map((page) => {
              const thumbnailBlob = refreshedThumbnails.get(page.id)
              if (!thumbnailBlob) return page
              const thumbnailUrl = createObjectUrl(thumbnailBlob)
              createdObjectUrls.push(thumbnailUrl)
              return { ...page, thumbnailUrl }
            })
            const addedPages = normalizedPhotos.map((photo, index) => {
              const pageNumber = currentPages.length + index + 1
              const thumbnailUrl = createObjectUrl(photo.thumbnailBlob)
              createdObjectUrls.push(thumbnailUrl)
              return {
                id: pageId('images', pageNumber, ++sequenceRef.current),
                pageNumber,
                thumbnailUrl,
                isRedacted: false,
                redactions: [],
                mode: 'images' as const,
                sourceBlob: photo.normalizedBlob,
              }
            })
            nextPages = [...refreshedPages, ...addedPages]
          } catch (urlError) {
            for (const objectUrl of createdObjectUrls) revokeObjectUrl(objectUrl)
            throw urlError
          }

          if (!mountedRef.current || generation !== generationRef.current) {
            for (const objectUrl of createdObjectUrls) revokeObjectUrl(objectUrl)
            return
          }

          const replacedPageIds = new Set(refreshedThumbnails.keys())
          modeRef.current = 'images'
          thumbnailBudgetPageCountRef.current = budgetPageCount
          replacePages(nextPages)
          for (const page of currentPages) {
            if (replacedPageIds.has(page.id)) revokeObjectUrl(page.thumbnailUrl)
          }
          setMode('images')
          setThumbnailBudgetPageCount(budgetPageCount)
        } catch (prepareError) {
          if (mountedRef.current && generation === generationRef.current) {
            setError(getSafeErrorMessage(prepareError))
          }
        } finally {
          if (generation === generationRef.current) {
            processingRef.current = false
            if (mountedRef.current) setIsProcessing(false)
          }
        }
      }

      void prepare()
    },
    [createObjectUrl, replacePages, revokeObjectUrl],
  )

  const requestThumbnail = useCallback(
    (pageNumber: number) => {
      const activeSession = pdfSessionRef.current
      const generation = generationRef.current
      const requestKey = `${generation}:${pageNumber}`
      if (
        modeRef.current !== 'pdf' ||
        !activeSession ||
        !Number.isInteger(pageNumber) ||
        pageNumber < 1 ||
        pendingThumbnailPagesRef.current.has(requestKey) ||
        pagesRef.current.find((page) => page.mode === 'pdf' && page.pageNumber === pageNumber)
          ?.thumbnailUrl
      ) {
        return
      }

      pendingThumbnailPagesRef.current.add(requestKey)
      void activeSession
        .renderThumbnail(pageNumber)
        .then((thumbnailBlob) => {
          if (
            !mountedRef.current ||
            generation !== generationRef.current ||
            pdfSessionRef.current !== activeSession
          ) {
            return
          }
          const page = pagesRef.current.find(
            (candidate) => candidate.mode === 'pdf' && candidate.pageNumber === pageNumber,
          )
          if (!page || page.thumbnailUrl) return

          const thumbnailUrl = createObjectUrl(thumbnailBlob)
          replacePages(
            pagesRef.current.map((candidate) =>
              candidate.id === page.id ? { ...candidate, thumbnailUrl } : candidate,
            ),
          )
        })
        .catch((thumbnailError: unknown) => {
          if (mountedRef.current && generation === generationRef.current) {
            setError(getSafeErrorMessage(thumbnailError))
          }
        })
        .finally(() => pendingThumbnailPagesRef.current.delete(requestKey))
    },
    [createObjectUrl, replacePages],
  )

  const saveRedaction = useCallback(
    async (result: BlackoutEditorSaveResult) => {
      const currentMode = modeRef.current
      if (currentMode !== result.mode)
        throw new Error('The upload mode changed before redaction was saved.')

      const currentPages = pagesRef.current
      const pageIndex = currentPages.findIndex((page) => page.pageNumber === result.pageNumber)
      if (pageIndex < 0) throw new Error('The selected page is no longer staged.')
      const currentPage = currentPages[pageIndex]

      let replacement: StagedUploadPage
      if (currentMode === 'pdf' && currentPage.mode === 'pdf' && result.mode === 'pdf') {
        replacement = {
          ...currentPage,
          redactions: result.redactions,
          isRedacted: result.redactions.length > 0,
          ...(result.redactions.length > 0
            ? { overrideBlob: result.flattenedBlob }
            : { overrideBlob: undefined }),
        }
      } else if (
        currentMode === 'images' &&
        currentPage.mode === 'images' &&
        result.mode === 'images'
      ) {
        replacement = {
          ...currentPage,
          redactions: result.redactions,
          isRedacted: result.redactions.length > 0,
          sourceBlob: result.flattenedBlob,
        }
      } else {
        throw new Error('The selected page does not match the active upload mode.')
      }

      const proposedPages = currentPages.map((page, index) =>
        index === pageIndex ? replacement : page,
      )
      const proposedPayload = getPreparedPayload(currentMode, pdfFileRef.current, proposedPages)
      if (!proposedPayload || calculatePreparedPayloadBytes(proposedPayload) > MAX_TOTAL_BYTES) {
        const sizeError = new Error(
          'The prepared upload would exceed 15 MB. Reset this page or clear the upload before saving.',
        )
        setError(sizeError.message)
        throw sizeError
      }

      let thumbnailBlob = result.thumbnailBlob
      if (
        currentMode === 'pdf' &&
        currentPage.mode === 'pdf' &&
        currentPage.isRedacted &&
        result.redactions.length === 0
      ) {
        const activeSession = pdfSessionRef.current
        if (!activeSession) throw new Error('The PDF session is unavailable.')
        const generation = generationRef.current
        thumbnailBlob = await activeSession.renderThumbnail(result.pageNumber)
        if (
          !mountedRef.current ||
          generation !== generationRef.current ||
          pdfSessionRef.current !== activeSession
        ) {
          throw new Error('The PDF page changed before its thumbnail could be restored.')
        }
      }

      let thumbnailUrl: string
      try {
        thumbnailUrl = createObjectUrl(thumbnailBlob)
      } catch {
        const urlError = new Error('The page thumbnail could not be updated. Please try again.')
        setError(urlError.message)
        throw urlError
      }

      const previousThumbnailUrl = currentPage.thumbnailUrl
      replacePages(
        proposedPages.map((page, index) =>
          index === pageIndex ? { ...page, thumbnailUrl } : page,
        ),
      )
      revokeObjectUrl(previousThumbnailUrl)
      setError(null)
    },
    [createObjectUrl, replacePages, revokeObjectUrl],
  )

  const removePage = useCallback(
    (pageNumber: number) => {
      if (modeRef.current !== 'images') return
      const currentPages = pagesRef.current
      const removed = currentPages[pageNumber - 1]
      if (!removed || removed.mode !== 'images') return
      revokeObjectUrl(removed.thumbnailUrl)
      replacePages(renumberPhotoPages(currentPages.filter((_, index) => index !== pageNumber - 1)))
      setError(null)
    },
    [replacePages, revokeObjectUrl],
  )

  const movePage = useCallback(
    (pageNumber: number, targetPageNumber: number) => {
      if (modeRef.current !== 'images') return
      const currentPages = [...pagesRef.current]
      const from = pageNumber - 1
      const to = targetPageNumber - 1
      if (
        from < 0 ||
        to < 0 ||
        from >= currentPages.length ||
        to >= currentPages.length ||
        from === to
      ) {
        return
      }
      const [movedPage] = currentPages.splice(from, 1)
      currentPages.splice(to, 0, movedPage)
      replacePages(renumberPhotoPages(currentPages))
    },
    [replacePages],
  )

  const preparedPayload = useMemo(
    () => getPreparedPayload(mode, pdfFile, pages),
    [mode, pages, pdfFile],
  )
  const payloadBytes = useMemo(
    () => (preparedPayload ? calculatePreparedPayloadBytes(preparedPayload) : 0),
    [preparedPayload],
  )

  return {
    mode,
    pages,
    pdfSession,
    thumbnailBudgetPageCount,
    isProcessing,
    error,
    preparedPayload,
    payloadBytes,
    onFilesAccepted,
    requestThumbnail,
    saveRedaction,
    removePage,
    movePage,
    clearStaging,
  }
}
