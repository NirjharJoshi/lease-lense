// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ScanActivityEventSchema,
  ScanActivityRecordSchema,
  SCAN_ACTIVITY_STORAGE_KEY,
} from '../../schemas/scanActivity'
import {
  appendScanProgress,
  cancelScanActivity,
  completeScanActivity,
  createScanActivityRecord,
  failScanActivity,
  interruptScanActivity,
  loadActiveScanActivity,
  saveActiveScanActivity,
} from '../scanActivity'

const TEST_TIME = '2026-12-31T12:00:00.000Z'
const VALID_REPORT = {
  schema_version: '1.0.0' as const,
  scan_id: '123e4567-e89b-12d3-a456-426614174000',
  scanned_at: '2025-01-01T00:00:00Z',
  rulebook_id: 'in_residential_11m_v1',
  rulebook_version: '1.0.0',
  overall_confidence: 'high' as const,
  page_summary: {
    total_uploaded: 2,
    analyzed_lease_pages: 1,
    digital_text_pages: 1,
    vision_image_pages: 0,
    client_redacted_pages: 0,
    skipped_pages_count: 1,
  },
  skipped_pages: [],
  handwriting_warnings: [],
  findings: [],
  negotiation_edits: [],
  outreach_drafts: null,
  pii_redactions_applied: 0,
  legal_disclaimer: 'Informational review only, not legal advice.',
}

beforeEach(() => window.sessionStorage.clear())
afterEach(() => {
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('scan activity storage', () => {
  it('accepts completed events with more than twelve findings', () => {
    expect(
      ScanActivityEventSchema.parse({
        type: 'completed',
        occurred_at: TEST_TIME,
        findings_count: 101,
      }),
    ).toEqual({ type: 'completed', occurred_at: TEST_TIME, findings_count: 101 })
  })

  it('stores only curated progress facts and page dispositions', () => {
    const started = createScanActivityRecord(TEST_TIME)
    const triage = appendScanProgress(
      started,
      {
        stage: 'triaging_pages',
        message: 'This free-form event message is deliberately not stored.',
        valid_pages: 1,
        skipped_pages: 1,
        page_decisions: [
          { page_number: 1, outcome: 'kept', reason: null },
          { page_number: 2, outcome: 'skipped', reason: 'unreadable_blurry' },
        ],
      },
      TEST_TIME,
    )

    expect(triage.events[1]).toEqual({
      type: 'triaging_pages',
      occurred_at: TEST_TIME,
      valid_pages: 1,
      skipped_pages: 1,
      page_decisions: [
        { page_number: 1, outcome: 'kept', reason: null },
        { page_number: 2, outcome: 'skipped', reason: 'unreadable_blurry' },
      ],
    })
    expect(JSON.stringify(triage)).not.toContain('free-form')
    expect(JSON.stringify(triage)).not.toContain('verbatim_quote')
  })

  it.each([
    [
      'completed',
      (record: ReturnType<typeof createScanActivityRecord>) =>
        completeScanActivity(record, VALID_REPORT, TEST_TIME),
    ],
    [
      'failed',
      (record: ReturnType<typeof createScanActivityRecord>) =>
        failScanActivity(record, 'INTERNAL_ERROR', true, TEST_TIME),
    ],
    [
      'cancelled',
      (record: ReturnType<typeof createScanActivityRecord>) =>
        cancelScanActivity(record, TEST_TIME),
    ],
  ] as const)('round-trips a %s trail', (_status, finish) => {
    const record = finish(createScanActivityRecord(TEST_TIME))

    expect(saveActiveScanActivity(record)).toBe(true)
    expect(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY)).toBe(JSON.stringify(record))
    expect(loadActiveScanActivity()).toEqual(record)
  })

  it('marks an active persisted scan as interrupted after reload', () => {
    const running = appendScanProgress(
      createScanActivityRecord(TEST_TIME),
      { stage: 'analyzing_clauses', message: 'Analyzing clauses.' },
      TEST_TIME,
    )
    saveActiveScanActivity(running)

    const interrupted = interruptScanActivity(running, TEST_TIME)

    expect(interrupted.status).toBe('interrupted')
    expect(interrupted.events.at(-1)).toEqual({ type: 'interrupted', occurred_at: TEST_TIME })
    expect(interruptScanActivity(interrupted, TEST_TIME)).toEqual(interrupted)
  })

  it.each(['{not-json', JSON.stringify({ schema_version: '9.0.0' })])(
    'removes malformed or outdated activity from storage: %s',
    (serialized) => {
      window.sessionStorage.setItem(SCAN_ACTIVITY_STORAGE_KEY, serialized)

      expect(loadActiveScanActivity()).toBeNull()
      expect(window.sessionStorage.getItem(SCAN_ACTIVITY_STORAGE_KEY)).toBeNull()
    },
  )

  it('rejects persisted activity containing arbitrary message fields', () => {
    const record = createScanActivityRecord(TEST_TIME)
    const invalid = {
      ...record,
      events: [{ ...record.events[0], private_text: 'not allowed' }],
    }

    expect(ScanActivityRecordSchema.safeParse(invalid).success).toBe(false)
  })

  it('fails closed to in-memory history when sessionStorage writes are blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage blocked.', 'SecurityError')
    })

    expect(saveActiveScanActivity(createScanActivityRecord(TEST_TIME))).toBe(false)
  })
})
