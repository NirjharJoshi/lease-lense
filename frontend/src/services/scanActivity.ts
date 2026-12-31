import {
  ScanActivityRecordSchema,
  SCAN_ACTIVITY_STORAGE_KEY,
  type ScanActivityErrorCode,
  type ScanActivityEvent,
  type ScanActivityRecord,
} from '../schemas/scanActivity'
import type { ScanReport } from '../schemas/scanReport'
import type {
  SseAnalyzingClausesEvent,
  SseExtractingEvent,
  SseQueuedEvent,
  SseTriagingPagesEvent,
  SseValidatingEvent,
  SseVerifyingQuotesEvent,
} from '../schemas/sseEvents'

export type ScanProgressEvent =
  | SseQueuedEvent
  | SseValidatingEvent
  | SseExtractingEvent
  | SseTriagingPagesEvent
  | SseAnalyzingClausesEvent
  | SseVerifyingQuotesEvent

function now(): string {
  return new Date().toISOString()
}

function validateRecord(record: ScanActivityRecord): ScanActivityRecord {
  return ScanActivityRecordSchema.parse(record)
}

export function createScanActivityRecord(occurredAt = now()): ScanActivityRecord {
  return {
    schema_version: '1.0.0',
    status: 'running',
    updated_at: occurredAt,
    events: [{ type: 'started', occurred_at: occurredAt }],
  }
}

function mapProgressEvent(event: ScanProgressEvent, occurredAt: string): ScanActivityEvent {
  switch (event.stage) {
    case 'queued':
      return {
        type: 'queued',
        occurred_at: occurredAt,
        wait_timeout_seconds: event.wait_timeout_seconds,
      }
    case 'validating':
      return { type: 'validating', occurred_at: occurredAt, total_pages: event.total_pages }
    case 'extracting':
      return {
        type: 'extracting',
        occurred_at: occurredAt,
        pages_processed: event.pages_processed,
        text_pages: event.text_pages,
        vision_pages: event.vision_pages,
      }
    case 'triaging_pages':
      return {
        type: 'triaging_pages',
        occurred_at: occurredAt,
        valid_pages: event.valid_pages,
        skipped_pages: event.skipped_pages,
        page_decisions: event.page_decisions,
      }
    case 'analyzing_clauses':
      return { type: 'analyzing_clauses', occurred_at: occurredAt }
    case 'verifying_quotes':
      return { type: 'verifying_quotes', occurred_at: occurredAt }
  }
}

export function appendScanProgress(
  record: ScanActivityRecord,
  event: ScanProgressEvent,
  occurredAt = now(),
): ScanActivityRecord {
  return validateRecord({
    ...record,
    status: 'running',
    updated_at: occurredAt,
    events: [...record.events, mapProgressEvent(event, occurredAt)],
  })
}

export function completeScanActivity(
  record: ScanActivityRecord,
  report: ScanReport,
  occurredAt = now(),
): ScanActivityRecord {
  return validateRecord({
    ...record,
    status: 'completed',
    updated_at: occurredAt,
    events: [
      ...record.events,
      { type: 'completed', occurred_at: occurredAt, findings_count: report.findings.length },
    ],
  })
}

export function failScanActivity(
  record: ScanActivityRecord,
  errorCode: ScanActivityErrorCode,
  retryable: boolean,
  occurredAt = now(),
): ScanActivityRecord {
  return validateRecord({
    ...record,
    status: 'failed',
    updated_at: occurredAt,
    events: [
      ...record.events,
      { type: 'failed', occurred_at: occurredAt, error_code: errorCode, retryable },
    ],
  })
}

export function cancelScanActivity(
  record: ScanActivityRecord,
  occurredAt = now(),
): ScanActivityRecord {
  return validateRecord({
    ...record,
    status: 'cancelled',
    updated_at: occurredAt,
    events: [...record.events, { type: 'cancelled', occurred_at: occurredAt }],
  })
}

export function interruptScanActivity(
  record: ScanActivityRecord,
  occurredAt = now(),
): ScanActivityRecord {
  if (record.status !== 'running') return record
  return validateRecord({
    ...record,
    status: 'interrupted',
    updated_at: occurredAt,
    events: [...record.events, { type: 'interrupted', occurred_at: occurredAt }],
  })
}

export function saveActiveScanActivity(record: ScanActivityRecord): boolean {
  try {
    const validatedRecord = ScanActivityRecordSchema.parse(record)
    window.sessionStorage.setItem(SCAN_ACTIVITY_STORAGE_KEY, JSON.stringify(validatedRecord))
    return true
  } catch {
    return false
  }
}

export function loadActiveScanActivity(): ScanActivityRecord | null {
  try {
    const serializedRecord = window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY)
    if (serializedRecord === null) return null

    let payload: unknown
    try {
      payload = JSON.parse(serializedRecord) as unknown
    } catch {
      window.sessionStorage.removeItem(SCAN_ACTIVITY_STORAGE_KEY)
      return null
    }

    const result = ScanActivityRecordSchema.safeParse(payload)
    if (!result.success) {
      window.sessionStorage.removeItem(SCAN_ACTIVITY_STORAGE_KEY)
      return null
    }
    return result.data
  } catch {
    return null
  }
}

export function clearActiveScanActivity(): void {
  try {
    window.sessionStorage.removeItem(SCAN_ACTIVITY_STORAGE_KEY)
  } catch {
    // Activity persistence is best-effort; the in-memory scan state still clears.
  }
}
