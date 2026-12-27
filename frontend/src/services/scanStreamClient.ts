import { createParser } from 'eventsource-parser'
import { API_BASE_URL } from '../config/env'
import { normalizeHttpError, type NormalizedHttpError } from '../schemas/httpErrors'
import { ScanReportSchema, type ScanReport } from '../schemas/scanReport'
import {
  SseAnalyzingClausesEventSchema,
  SseErrorEventSchema,
  SseExtractingEventSchema,
  SseQueuedEventSchema,
  SseTriagingPagesEventSchema,
  SseValidatingEventSchema,
  SseVerifyingQuotesEventSchema,
  type SseAnalyzingClausesEvent,
  type SseErrorEvent,
  type SseExtractingEvent,
  type SseQueuedEvent,
  type SseTriagingPagesEvent,
  type SseValidatingEvent,
  type SseVerifyingQuotesEvent,
} from '../schemas/sseEvents'
import { buildScanFormData, type PreparedUploadPayload } from '../types/upload'

export const DEFAULT_RULEBOOK_ID = 'in_residential_11m_v1'

export class PreStreamHttpError extends Error {
  readonly status: number
  readonly normalizedError: NormalizedHttpError

  constructor(status: number, normalizedError: NormalizedHttpError) {
    super(normalizedError.message)
    this.name = 'PreStreamHttpError'
    this.status = status
    this.normalizedError = normalizedError
  }
}

export class SseScanError extends Error {
  readonly event: SseErrorEvent

  constructor(event: SseErrorEvent) {
    super(event.message)
    this.name = 'SseScanError'
    this.event = event
  }
}

export class SseProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SseProtocolError'
  }
}

export interface ScanStreamCallbacks {
  onQueued?: (event: SseQueuedEvent) => void
  onValidating?: (event: SseValidatingEvent) => void
  onExtracting?: (event: SseExtractingEvent) => void
  onTriagingPages?: (event: SseTriagingPagesEvent) => void
  onAnalyzingClauses?: (event: SseAnalyzingClausesEvent) => void
  onVerifyingQuotes?: (event: SseVerifyingQuotesEvent) => void
  onDone?: (report: ScanReport) => void
  onError?: (event: SseErrorEvent) => void
}

export interface StreamLeaseScanOptions extends ScanStreamCallbacks {
  preparedUpload: PreparedUploadPayload
  turnstileToken: string
  signal: AbortSignal
  rulebookId?: string
}

type TerminalEvent = { type: 'done'; report: ScanReport } | { type: 'error'; event: SseErrorEvent }

function parseEventData(data: string): unknown {
  try {
    return JSON.parse(data) as unknown
  } catch {
    throw new SseProtocolError('The scan service sent an invalid SSE JSON payload.')
  }
}

function createAbortError(): DOMException {
  return new DOMException('The scan request was aborted.', 'AbortError')
}

export async function streamLeaseScan({
  preparedUpload,
  turnstileToken,
  signal,
  rulebookId = DEFAULT_RULEBOOK_ID,
  onQueued,
  onValidating,
  onExtracting,
  onTriagingPages,
  onAnalyzingClauses,
  onVerifyingQuotes,
  onDone,
  onError,
}: StreamLeaseScanOptions): Promise<ScanReport> {
  const formData = buildScanFormData(preparedUpload)
  formData.append('turnstile_token', turnstileToken)
  formData.append('rulebook_id', rulebookId)

  const response = await fetch(`${API_BASE_URL}/api/scan`, {
    method: 'POST',
    body: formData,
    credentials: 'omit',
    signal,
  })

  if (!response.ok) {
    throw new PreStreamHttpError(response.status, await normalizeHttpError(response))
  }

  if (!response.body) {
    throw new SseProtocolError('The scan service returned an empty SSE response.')
  }

  const contentType = response.headers.get('Content-Type')
  if (contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'text/event-stream') {
    throw new SseProtocolError('The scan service returned an unexpected response type.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let terminalEvent: TerminalEvent | undefined

  const parser = createParser({
    onEvent: (message) => {
      if (terminalEvent) return

      const payload = parseEventData(message.data)
      switch (message.event) {
        case 'queued':
          onQueued?.(SseQueuedEventSchema.parse(payload))
          break
        case 'validating':
          onValidating?.(SseValidatingEventSchema.parse(payload))
          break
        case 'extracting':
          onExtracting?.(SseExtractingEventSchema.parse(payload))
          break
        case 'triaging_pages':
          onTriagingPages?.(SseTriagingPagesEventSchema.parse(payload))
          break
        case 'analyzing_clauses':
          onAnalyzingClauses?.(SseAnalyzingClausesEventSchema.parse(payload))
          break
        case 'verifying_quotes':
          onVerifyingQuotes?.(SseVerifyingQuotesEventSchema.parse(payload))
          break
        case 'done': {
          const report = ScanReportSchema.parse(payload)
          terminalEvent = { type: 'done', report }
          onDone?.(report)
          break
        }
        case 'error': {
          const event = SseErrorEventSchema.parse(payload)
          terminalEvent = { type: 'error', event }
          onError?.(event)
          break
        }
        default:
          throw new SseProtocolError('The scan service sent an unknown SSE event.')
      }
    },
  })

  try {
    while (!terminalEvent) {
      const { done, value } = await reader.read()
      if (done) {
        parser.feed(decoder.decode())
        break
      }
      parser.feed(decoder.decode(value, { stream: true }))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }

  if (!terminalEvent) {
    if (signal.aborted) throw createAbortError()
    throw new SseProtocolError('The scan stream ended before a terminal event.')
  }

  if (terminalEvent.type === 'error') {
    throw new SseScanError(terminalEvent.event)
  }

  return terminalEvent.report
}
