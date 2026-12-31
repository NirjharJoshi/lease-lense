// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScanReport } from '../../schemas/scanReport'
import {
  ACTIVE_REPORT_STORAGE_KEY,
  clearActiveReport,
  exportReportJson,
  loadActiveReport,
  saveActiveReport,
} from '../reportStorage'

function makeReport(): ScanReport {
  return {
    schema_version: '1.0.0',
    scan_id: '123e4567-e89b-12d3-a456-426614174000',
    scanned_at: '2025-01-01T00:00:00Z',
    rulebook_id: 'in_residential_11m_v1',
    rulebook_version: '1.0.0',
    overall_confidence: 'high',
    page_summary: {
      total_uploaded: 1,
      analyzed_lease_pages: 1,
      digital_text_pages: 1,
      vision_image_pages: 0,
      client_redacted_pages: 0,
      skipped_pages_count: 0,
    },
    skipped_pages: [],
    handwriting_warnings: [],
    findings: [],
    negotiation_edits: [],
    outreach_drafts: null,
    pii_redactions_applied: 0,
    legal_disclaimer: 'Informational review only; not legal advice.',
  }
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})

describe('active report storage', () => {
  it('saves and loads a schema-valid report from sessionStorage', () => {
    const report = makeReport()

    expect(ACTIVE_REPORT_STORAGE_KEY).toBe('rrs_active_report_v1')
    expect(saveActiveReport(report)).toBe(true)
    expect(window.sessionStorage.getItem(ACTIVE_REPORT_STORAGE_KEY)).toBe(JSON.stringify(report))
    expect(loadActiveReport()).toEqual(report)
  })

  it.each([
    ['malformed JSON', '{not-json'],
    ['schema-mismatched JSON', JSON.stringify({ schema_version: '2.0.0' })],
  ])('removes %s from sessionStorage and returns null', (_description, storedValue) => {
    window.sessionStorage.setItem(ACTIVE_REPORT_STORAGE_KEY, storedValue)

    expect(loadActiveReport()).toBeNull()
    expect(window.sessionStorage.getItem(ACTIVE_REPORT_STORAGE_KEY)).toBeNull()
  })

  it('returns null when no active report is stored', () => {
    expect(loadActiveReport()).toBeNull()
  })

  it('clears the active report from sessionStorage', () => {
    window.sessionStorage.setItem(ACTIVE_REPORT_STORAGE_KEY, JSON.stringify(makeReport()))

    clearActiveReport()

    expect(window.sessionStorage.getItem(ACTIVE_REPORT_STORAGE_KEY)).toBeNull()
  })

  it('handles QuotaExceededError without throwing when saving', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is full.', 'QuotaExceededError')
    })

    expect(saveActiveReport(makeReport())).toBe(false)
  })
})

describe('exportReportJson', () => {
  it('downloads validated JSON with a short scan ID filename and revokes the ObjectURL', async () => {
    const createObjectURL = vi
      .fn<typeof URL.createObjectURL>()
      .mockReturnValue('blob:report-export')
    const revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })

    let filename: string | undefined
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      filename = this.download
    })

    exportReportJson(makeReport())

    expect(filename).toBe('rent-scan-123e4567.json')
    expect(createObjectURL).toHaveBeenCalledOnce()
    const blob = createObjectURL.mock.calls[0]?.[0] as Blob
    expect(blob).toBeInstanceOf(Blob)
    const exportedText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.addEventListener('load', () => resolve(String(reader.result)), { once: true })
      reader.addEventListener('error', () => reject(reader.error), { once: true })
      reader.readAsText(blob)
    })
    expect(exportedText).toBe(JSON.stringify(makeReport(), null, 2))
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:report-export')
    expect(document.querySelector('a[download]')).toBeNull()
  })

  it('revokes the ObjectURL even when the browser download click fails', () => {
    const createObjectURL = vi
      .fn<typeof URL.createObjectURL>()
      .mockReturnValue('blob:report-export')
    const revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>()
    vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw new Error('Download blocked.')
    })

    expect(() => exportReportJson(makeReport())).toThrow('Download blocked.')
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:report-export')
  })
})
