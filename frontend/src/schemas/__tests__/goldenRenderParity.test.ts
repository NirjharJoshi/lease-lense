import { readdirSync, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { resolve } from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ScanResultsWorkspace } from '../../components/results/ScanResultsWorkspace'
import { loadActiveReport, saveActiveReport } from '../../services/reportStorage'
import { streamLeaseScan } from '../../services/scanStreamClient'
import { ScanReportSchema } from '../scanReport'
import type { SseQueuedEvent } from '../sseEvents'

const goldenFixturesDirectory = resolve(process.cwd(), '..', 'contracts', 'golden')
const goldenReportFiles = readdirSync(goldenFixturesDirectory)
  .filter((fileName) => fileName.endsWith('.json'))
  .sort()

function readGoldenReport(fileName: string): unknown {
  return JSON.parse(readFileSync(resolve(goldenFixturesDirectory, fileName), 'utf8')) as unknown
}

function eventFrame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

function chunkedSseResponse(report: unknown): Response {
  const queued: SseQueuedEvent = {
    stage: 'queued',
    message: 'Waiting for an available scan slot.',
    wait_timeout_seconds: 20,
  }
  const stream = [
    ': keepalive\n\n',
    eventFrame('queued', queued),
    eventFrame('validating', {
      stage: 'validating',
      message: 'Checking the upload.',
      total_pages: 1,
    }),
    eventFrame('extracting', {
      stage: 'extracting',
      message: 'Extracting page content.',
      pages_processed: 1,
      text_pages: 1,
      vision_pages: 0,
    }),
    eventFrame('triaging_pages', {
      stage: 'triaging_pages',
      message: 'Checking lease pages.',
      valid_pages: 1,
      skipped_pages: 0,
      page_decisions: [{ page_number: 1, outcome: 'kept', reason: null }],
    }),
    eventFrame('analyzing_clauses', {
      stage: 'analyzing_clauses',
      message: 'Analyzing clauses.',
    }),
    eventFrame('verifying_quotes', {
      stage: 'verifying_quotes',
      message: 'Verifying quoted clauses.',
    }),
    eventFrame('done', report),
  ].join('')
  const encoded = new TextEncoder().encode(stream)
  const chunks: Uint8Array[] = []
  for (let offset = 0; offset < encoded.length; offset += 17) {
    chunks.push(encoded.slice(offset, offset + 17))
  }

  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )
}

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  vi.unstubAllGlobals()
})

describe('golden report streaming and render parity', () => {
  it('discovers the four canonical report fixtures', () => {
    expect(goldenReportFiles).toEqual([
      'handwriting_warnings.json',
      'multi_findings.json',
      'skipped_pages.json',
      'zero_findings.json',
    ])
  })

  it.each(goldenReportFiles)('streams, stores, and renders %s', async (fileName) => {
    const fixture = readGoldenReport(fileName)
    const callbacks = vi.fn()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(chunkedSseResponse(fixture)))

    const streamedReport = await streamLeaseScan({
      preparedUpload: {
        mode: 'images',
        files: [new File(['synthetic image'], 'page.jpg', { type: 'image/jpeg' })],
      },
      turnstileToken: 'synthetic-turnstile-token',
      signal: new AbortController().signal,
      onQueued: callbacks,
    })

    expect(ScanReportSchema.parse(streamedReport)).toEqual(fixture)
    expect(callbacks).toHaveBeenCalledOnce()
    expect(saveActiveReport(streamedReport)).toBe(true)
    expect(loadActiveReport()).toEqual(streamedReport)

    render(
      createElement(ScanResultsWorkspace, {
        report: streamedReport,
        onClearScan: vi.fn(),
      }),
    )
    expect(screen.getByRole('heading', { name: 'Your scan results' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Download Report JSON' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear Scan' })).toBeTruthy()

    const renderedFindings = streamedReport.findings
    const severitySummary = screen.getByRole('region', { name: 'Findings by severity' })
    const redFlagCount = renderedFindings.filter(
      (finding) => finding.finding_type === 'red_flag',
    ).length
    const missingClauseCount = renderedFindings.filter(
      (finding) => finding.finding_type === 'missing_clause',
    ).length
    expect(severitySummary).toBeTruthy()
    expect(
      screen.getByRole('listitem', { name: `Potentially unfair clauses: ${redFlagCount}` }),
    ).toBeTruthy()
    expect(
      screen.getByRole('listitem', { name: `Missing safeguards: ${missingClauseCount}` }),
    ).toBeTruthy()
    for (const severity of ['High', 'Medium', 'Low'] as const) {
      const count = renderedFindings.filter((finding) => finding.severity === severity).length
      expect(screen.getByRole('listitem', { name: `${severity} severity: ${count}` })).toBeTruthy()
    }
    expect(screen.getByRole('region', { name: 'Findings by lease topic' })).toBeTruthy()
    if (fileName === 'multi_findings.json') {
      expect(screen.getByRole('listitem', { name: 'Deposit refund: 1' })).toBeTruthy()
      expect(screen.getByRole('listitem', { name: 'Major repairs: 1' })).toBeTruthy()
    }
    if (renderedFindings.length === 0) {
      expect(screen.getByText('No topics flagged')).toBeTruthy()
    }
  })
})
