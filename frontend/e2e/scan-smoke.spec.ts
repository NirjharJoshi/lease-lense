import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { ScanReportSchema, SESSION_STORAGE_REPORT_KEY } from '../src/schemas/scanReport'

const leaseFixturePath = fileURLToPath(
  new URL('../../backend/tests/fixtures/leases/lease_01_classic_traps.pdf', import.meta.url),
)

const REQUIRED_SCAN_EVENTS = [
  'validating',
  'extracting',
  'triaging_pages',
  'analyzing_clauses',
  'verifying_quotes',
  'done',
] as const

function parseSseFrames(source: string): Array<{ event: string; data: string }> {
  return source
    .split(/\r?\n\r?\n/)
    .map((frame) => {
      const event = frame.match(/^event:\s*(.+)$/m)?.[1]
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice('data:'.length).trim())
        .join('\n')
      return event && data ? { event, data } : null
    })
    .filter((frame): frame is { event: string; data: string } => frame !== null)
}

test('uploads a lease, covers personal details, reviews it, and clears the result', async ({
  page,
}) => {
  await page.addInitScript(() => {
    type ScanWindow = Window & {
      __leaseLenseScanFormFields?: string[]
      __leaseLenseScanSseBody?: string
    }
    const originalFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const requestUrl =
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const isScanRequest = requestUrl.endsWith('/api/scan')
      const observations = window as ScanWindow
      if (isScanRequest && init?.body instanceof FormData) {
        observations.__leaseLenseScanFormFields = Array.from(init.body.keys())
      }

      const response = await originalFetch(input, init)
      if (isScanRequest) {
        void response
          .clone()
          .text()
          .then((sseBody) => {
            observations.__leaseLenseScanSseBody = sseBody
          })
          .catch(() => {
            observations.__leaseLenseScanSseBody = ''
          })
      }
      return response
    }
  })

  const healthResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith('/api/health') && response.request().method() === 'GET',
  )
  await page.goto('/scan')
  const healthResponse = await healthResponsePromise
  expect(healthResponse.ok()).toBe(true)
  await expect(page.getByRole('heading', { name: 'Prepare your lease for review' })).toBeVisible()

  await page.getByLabel('Choose lease PDF or JPG/PNG photos').setInputFiles(leaseFixturePath)

  const thumbnail = page.getByRole('img', { name: 'Preview of page 1' })
  await expect(thumbnail).toBeVisible()
  await expect
    .poll(() =>
      thumbnail.evaluate((image) => {
        const img = image as HTMLImageElement
        return img.complete && img.naturalWidth > 0
      }),
    )
    .toBe(true)

  await page.getByRole('button', { name: 'Open page 1 to cover personal details' }).click()
  const editor = page.getByRole('dialog', { name: 'Cover personal details' })
  await expect(editor).toBeVisible()
  const drawingArea = editor.getByRole('application', { name: 'Area to draw a black box' })
  await expect(editor.getByLabel('Page 1 preview')).toBeVisible()
  const hideDetailsTool = editor.getByRole('button', { name: 'Cover details tool' })
  await hideDetailsTool.click()
  await expect(hideDetailsTool).toHaveAttribute('aria-pressed', 'true')

  const bounds = await drawingArea.boundingBox()
  expect(bounds).not.toBeNull()
  if (!bounds) throw new Error('The blackout drawing area is not visible.')
  await page.mouse.move(bounds.x + bounds.width * 0.15, bounds.y + bounds.height * 0.2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.38, {
    steps: 5,
  })
  await page.mouse.up()
  await expect(drawingArea.locator('rect[fill="#000000"]')).toHaveCount(1)
  await editor.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor.getByText('Changes saved for page 1.', { exact: true })).toBeVisible()
  await editor.getByRole('button', { name: 'Close editor' }).click()
  await expect(editor).toHaveCount(0)
  const firstPageCard = page.getByRole('article', { name: 'Page 1' })
  await expect(firstPageCard.getByText('Personal details covered', { exact: true })).toBeVisible()

  const scanRequestPromise = page.waitForRequest(
    (request) => request.url().endsWith('/api/scan') && request.method() === 'POST',
  )
  const scanResponsePromise = page.waitForResponse(
    (response) => response.url().endsWith('/api/scan') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: 'Review my lease' }).click()

  const scanRequest = await scanRequestPromise
  expect(scanRequest.method()).toBe('POST')
  expect(scanRequest.headers()['content-type']).toContain('multipart/form-data')
  const outgoingFormFields = await page.evaluate(
    () =>
      (window as Window & { __leaseLenseScanFormFields?: string[] }).__leaseLenseScanFormFields ??
      [],
  )
  expect(outgoingFormFields).toContain('override_page_1')

  const scanResponse = await scanResponsePromise
  expect(scanResponse.ok()).toBe(true)
  expect(scanResponse.headers()['content-type']).toContain('text/event-stream')
  const getCapturedSseBody = () =>
    page.evaluate(
      () => (window as Window & { __leaseLenseScanSseBody?: string }).__leaseLenseScanSseBody ?? '',
    )
  await expect.poll(getCapturedSseBody, { timeout: 15_000 }).toContain('event: done')
  const frames = parseSseFrames(await getCapturedSseBody())
  const eventNames = frames.map((frame) => frame.event)
  expect(eventNames).toEqual(expect.arrayContaining(REQUIRED_SCAN_EVENTS))
  for (let index = 1; index < REQUIRED_SCAN_EVENTS.length; index += 1) {
    expect(eventNames.indexOf(REQUIRED_SCAN_EVENTS[index])).toBeGreaterThan(
      eventNames.indexOf(REQUIRED_SCAN_EVENTS[index - 1]),
    )
  }
  expect(eventNames.at(-1)).toBe('done')

  const doneFrame = frames.find((frame) => frame.event === 'done')
  expect(doneFrame).toBeDefined()
  const apiReport = ScanReportSchema.parse(JSON.parse(doneFrame?.data ?? 'null'))
  expect(apiReport.page_summary.client_redacted_pages).toBe(1)
  const storedApiReport = await page.evaluate(
    (key) => sessionStorage.getItem(key),
    SESSION_STORAGE_REPORT_KEY,
  )
  expect(storedApiReport).not.toBeNull()
  expect(ScanReportSchema.parse(JSON.parse(storedApiReport ?? 'null')).scan_id).toBe(
    apiReport.scan_id,
  )

  await expect(page.getByRole('heading', { name: 'Your review results' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Your review results' })).toBeVisible()

  // The real mock scan intentionally returns a clean zero-finding report. Hydrate a separate
  // synthetic, schema-validated report to exercise result-card and negotiation rendering without
  // intercepting or replacing the real /api/scan request above.
  const renderReport = ScanReportSchema.parse({
    schema_version: '1.0.0',
    scan_id: '00000000-0000-4000-8000-000000000007',
    scanned_at: '2026-01-01T00:00:00Z',
    rulebook_id: 'in_residential_11m_v1',
    rulebook_version: '1.0.0',
    overall_confidence: 'medium',
    page_summary: {
      total_uploaded: 4,
      analyzed_lease_pages: 4,
      digital_text_pages: 3,
      vision_image_pages: 1,
      client_redacted_pages: 1,
      skipped_pages_count: 0,
    },
    skipped_pages: [],
    handwriting_warnings: [],
    findings: [
      {
        finding_id: 'F01',
        finding_type: 'red_flag',
        clause_category: 'deposit_refund_terms',
        severity: 'High',
        title: 'Deposit return timing is unclear',
        plain_english_impact:
          'The lease leaves the return deadline unclear, which could delay resolving the deposit.',
        source_ref: {
          page_number: 2,
          clause_label: 'Synthetic deposit section',
          verbatim_quote: 'SYNTHETIC SAMPLE: Deposit return details will be discussed later.',
        },
        quote_status: 'unverified',
        match_score: 64,
      },
      {
        finding_id: 'F02',
        finding_type: 'missing_clause',
        clause_category: 'notice_period_asymmetry',
        severity: 'Medium',
        title: 'Notice period parity is missing',
        plain_english_impact:
          'Without matching notice periods, the tenant may have less time to plan a move.',
        source_ref: { page_number: null, clause_label: null, verbatim_quote: null },
        quote_status: 'not_applicable',
        match_score: null,
      },
      {
        finding_id: 'F03',
        finding_type: 'red_flag',
        clause_category: 'rent_escalation',
        severity: 'Low',
        title: 'Rent review wording could be clearer',
        plain_english_impact:
          'A clearer review date would help both parties understand when a rent change may apply.',
        source_ref: {
          page_number: 1,
          clause_label: 'Synthetic rent section',
          verbatim_quote: 'SYNTHETIC SAMPLE: Rent may be reviewed after discussion.',
        },
        quote_status: 'visual_unverified',
        match_score: null,
      },
    ],
    negotiation_edits: [
      {
        finding_id: 'F01',
        priority_rank: 1,
        clause_category: 'deposit_refund_terms',
        original_clause: 'SYNTHETIC SAMPLE: Deposit return details will be discussed later.',
        suggested_clause:
          'The refundable deposit will be returned within 30 days, less documented deductions agreed by both parties.',
        short_rationale: 'Adds a clear return deadline and documents any permitted deductions.',
      },
      {
        finding_id: 'F03',
        priority_rank: 2,
        clause_category: 'rent_escalation',
        original_clause: 'SYNTHETIC SAMPLE: Rent may be reviewed after discussion.',
        suggested_clause:
          'Any rent revision will be discussed in writing at least 60 days before it takes effect.',
        short_rationale: 'Gives both parties advance notice and a written record of changes.',
      },
    ],
    outreach_drafts: {
      whatsapp: {
        soft: 'Hello, could we discuss a few lease details and clarify the deposit timeline together?',
        firm: 'Hello, please confirm the deposit timeline and proposed lease changes in writing before signing.',
      },
      email: {
        soft: {
          subject: 'A few lease details to clarify',
          body: 'Hello, I would appreciate discussing the deposit timeline and proposed lease wording together.',
        },
        firm: {
          subject: 'Please confirm the lease changes',
          body: 'Hello, please confirm the deposit timeline and proposed changes in writing before we proceed.',
        },
      },
    },
    pii_redactions_applied: 0,
    legal_disclaimer:
      'Informational review only, not legal advice. Verify flagged clauses against your original signed lease.',
  })

  await page.evaluate(({ key, report }) => sessionStorage.setItem(key, JSON.stringify(report)), {
    key: SESSION_STORAGE_REPORT_KEY,
    report: renderReport,
  })
  await page.reload()

  await expect(page.getByLabel('Priority: High')).toBeVisible()
  await expect(page.getByLabel('Priority: Medium')).toBeVisible()
  await expect(page.getByLabel('Priority: Low')).toBeVisible()
  await expect(
    page.getByLabel('How the wording was checked: Could not confirm this wording'),
  ).toBeVisible()
  await expect(page.getByLabel('How the wording was checked: not applicable')).toHaveCount(0)
  await expect(
    page.getByLabel('How the wording was checked: Check the original page'),
  ).toBeVisible()

  await page.getByRole('tab', { name: 'Suggested wording and messages' }).click()
  await expect(page.getByRole('tab', { name: 'WhatsApp message' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Email' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Suggested changes' })).toBeVisible()
  await expect(
    page.getByText(renderReport.outreach_drafts.whatsapp.soft, { exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'More direct' }).click()
  await expect(
    page.getByText(renderReport.outreach_drafts.whatsapp.firm, { exact: true }),
  ).toBeVisible()

  await page.getByRole('tab', { name: 'Email' }).click()
  await expect(
    page.getByText(renderReport.outreach_drafts.email.firm.subject, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByText(renderReport.outreach_drafts.email.firm.body, { exact: true }),
  ).toBeVisible()
  await page.getByRole('tab', { name: 'Suggested changes' }).click()
  await expect(page.getByRole('list', { name: 'Suggested changes' })).toBeVisible()
  const redlineList = page.getByRole('list', { name: 'Suggested changes' })
  await expect(
    redlineList.getByText(renderReport.negotiation_edits[0].original_clause, { exact: true }),
  ).toBeVisible()
  await expect(
    redlineList.getByText(renderReport.negotiation_edits[0].suggested_clause, { exact: true }),
  ).toBeVisible()

  await page.getByRole('button', { name: 'Clear Scan' }).click()
  await expect(page.getByRole('heading', { name: 'Prepare your lease for review' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Choose a PDF or photos' })).toBeVisible()
  expect(
    await page.evaluate((key) => sessionStorage.getItem(key), SESSION_STORAGE_REPORT_KEY),
  ).toBeNull()
  await expect(page.getByRole('region', { name: 'Lease review results' })).toHaveCount(0)
})

test('explains the product and opens the scan workspace', async ({ page }) => {
  await page.goto('/')

  await expect(
    page.getByRole('heading', { name: 'Know what to discuss before you sign.' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'From a dense document to a clearer conversation.' }),
  ).toBeVisible()
  const homePrivacySection = page.getByRole('region', {
    name: 'You decide when to start a review.',
  })
  await expect(homePrivacySection).toContainText('external AI service')
  await expect(homePrivacySection).toContainText(
    "Lease Lense can't guarantee how long those services keep your information.",
  )

  await page.getByRole('link', { name: 'Privacy & AI handling' }).click()
  await expect(
    page.getByRole('heading', { name: "Your lease review isn't saved by Lease Lense." }),
  ).toBeVisible()
  const privacyPage = page.locator('article')
  await expect(privacyPage).toContainText('external AI service')
  await expect(privacyPage).toContainText('privacy terms and account settings')
  await expect(privacyPage).not.toContainText(/OpenRouter|backend|server|AI model|provider/i)

  await page.goto('/')
  await page.getByRole('link', { name: 'Start a lease review' }).first().click()
  await expect(page).toHaveURL(/\/scan$/)
  await expect(page.getByRole('heading', { name: 'Prepare your lease for review' })).toBeVisible()
})
