import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ScanReportSchema } from '../scanReport'
import { SseErrorCodeSchema, SseEventSchema } from '../sseEvents'

const goldenFixturesDirectory = resolve(process.cwd(), '..', 'contracts', 'golden')
const goldenReportFiles = [
  'zero_findings.json',
  'multi_findings.json',
  'skipped_pages.json',
  'handwriting_warnings.json',
] as const

function readGoldenReport(fileName: string): unknown {
  const json = readFileSync(resolve(goldenFixturesDirectory, fileName), 'utf8')
  return JSON.parse(json) as unknown
}

describe('ScanReport contract parity', () => {
  it.each(goldenReportFiles)('parses backend golden fixture %s', (fileName) => {
    expect(() => ScanReportSchema.parse(readGoldenReport(fileName))).not.toThrow()
  })

  it('accepts more than 99 findings with variable-width IDs', () => {
    const report = ScanReportSchema.parse(readGoldenReport('multi_findings.json'))
    const sampleFinding = report.findings[0]
    if (!sampleFinding) throw new Error('multi_findings.json must include a finding')
    const findings = Array.from({ length: 101 }, (_, index) => ({
      ...sampleFinding,
      finding_id: `F${String(index + 1).padStart(2, '0')}`,
    }))
    const negotiation_edits = report.negotiation_edits.map((edit) => ({
      ...edit,
      finding_id: 'F100',
    }))

    expect(ScanReportSchema.safeParse({ ...report, findings, negotiation_edits }).success).toBe(
      true,
    )
  })

  it('rejects unknown fields at the report and nested-object levels', () => {
    const report = readGoldenReport('multi_findings.json') as Record<string, unknown>
    const findings = report.findings as Array<Record<string, unknown>>

    expect(ScanReportSchema.safeParse({ ...report, unexpected_field: true }).success).toBe(false)
    expect(
      ScanReportSchema.safeParse({
        ...report,
        findings: findings.map((finding, index) =>
          index === 0 ? { ...finding, unexpected_field: true } : finding,
        ),
      }).success,
    ).toBe(false)
  })

  it.each(['verified', 'unverified', 'visual_unverified'] as const)(
    'rejects missing_clause findings with quote_status %s',
    (quoteStatus) => {
      const report = ScanReportSchema.parse(readGoldenReport('multi_findings.json'))
      const missingClause = report.findings.find(
        (finding) => finding.finding_type === 'missing_clause',
      )

      if (!missingClause) {
        throw new Error('multi_findings.json must include a missing_clause finding')
      }

      missingClause.quote_status = quoteStatus
      expect(ScanReportSchema.safeParse(report).success).toBe(false)
    },
  )

  it('rejects red_flag findings without a verbatim source quote', () => {
    const report = ScanReportSchema.parse(readGoldenReport('multi_findings.json'))
    const redFlag = report.findings.find((finding) => finding.finding_type === 'red_flag')

    if (!redFlag) {
      throw new Error('multi_findings.json must include a red_flag finding')
    }

    redFlag.source_ref.verbatim_quote = null
    expect(ScanReportSchema.safeParse(report).success).toBe(false)
  })
})

describe('SSE event contract parity', () => {
  const validEvents = [
    {
      name: 'queued',
      payload: {
        stage: 'queued',
        message: 'Waiting for an available scan slot.',
        wait_timeout_seconds: 20,
      },
    },
    {
      name: 'validating',
      payload: { stage: 'validating', message: 'Checking the upload.', total_pages: 2 },
    },
    {
      name: 'extracting',
      payload: {
        stage: 'extracting',
        message: 'Extracting page content.',
        pages_processed: 2,
        text_pages: 1,
        vision_pages: 1,
      },
    },
    {
      name: 'triaging_pages',
      payload: {
        stage: 'triaging_pages',
        message: 'Checking lease pages.',
        valid_pages: 1,
        skipped_pages: 1,
        page_decisions: [
          { page_number: 1, outcome: 'kept', reason: null },
          { page_number: 2, outcome: 'skipped', reason: 'unreadable_blurry' },
        ],
      },
    },
    {
      name: 'analyzing_clauses',
      payload: { stage: 'analyzing_clauses', message: 'Analyzing clauses.' },
    },
    {
      name: 'verifying_quotes',
      payload: { stage: 'verifying_quotes', message: 'Verifying quoted clauses.' },
    },
    { name: 'done', payload: readGoldenReport('zero_findings.json') },
    {
      name: 'error',
      payload: {
        error_code: 'QUEUE_TIMEOUT',
        message: 'The scan queue timed out.',
        retryable: true,
        skipped_pages: null,
      },
    },
  ]

  it.each(validEvents)('parses the $name event payload', ({ payload }) => {
    expect(() => SseEventSchema.parse(payload)).not.toThrow()
  })

  it('rejects unknown fields in an SSE payload', () => {
    expect(
      SseEventSchema.safeParse({
        stage: 'validating',
        message: 'Checking the upload.',
        total_pages: 2,
        unexpected_field: true,
      }).success,
    ).toBe(false)
  })

  it('rejects inconsistent triage totals and free-form skip reasons', () => {
    expect(
      SseEventSchema.safeParse({
        stage: 'triaging_pages',
        message: 'Checking lease pages.',
        valid_pages: 1,
        skipped_pages: 1,
        page_decisions: [
          { page_number: 1, outcome: 'kept', reason: null },
          { page_number: 2, outcome: 'skipped', reason: 'private model explanation' },
        ],
      }).success,
    ).toBe(false)
    expect(
      SseEventSchema.safeParse({
        stage: 'triaging_pages',
        message: 'Checking lease pages.',
        valid_pages: 2,
        skipped_pages: 0,
        page_decisions: [{ page_number: 1, outcome: 'kept', reason: null }],
      }).success,
    ).toBe(false)
  })

  it.each([
    'QUEUE_TIMEOUT',
    'PDF_CORRUPT_OR_ENCRYPTED',
    'NO_VALID_ENGLISH_LEASE_PAGES',
    'LLM_PROVIDER_UNAVAILABLE',
    'ANALYSIS_SCHEMA_ERROR',
    'INTERNAL_ERROR',
  ])('accepts terminal error code %s', (errorCode) => {
    expect(SseErrorCodeSchema.parse(errorCode)).toBe(errorCode)
  })

  it('rejects unknown terminal error codes', () => {
    expect(SseErrorCodeSchema.safeParse('UNKNOWN_ERROR').success).toBe(false)
  })
})
