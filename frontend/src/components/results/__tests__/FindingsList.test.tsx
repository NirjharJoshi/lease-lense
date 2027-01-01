// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScanReport } from '../../../schemas/scanReport'
import { FindingsList } from '../FindingsList'

type Finding = ScanReport['findings'][number]

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    finding_id: 'F01',
    finding_type: 'red_flag',
    clause_category: 'lock_in_trap',
    severity: 'High',
    title: 'Unusually long lock-in period',
    plain_english_impact:
      'You may have to keep paying rent even if you need to move before this period ends.',
    source_ref: {
      page_number: 2,
      clause_label: '4.1',
      verbatim_quote: 'The tenant shall remain for the full term of eleven months.',
    },
    quote_status: 'verified',
    ...overrides,
  }
}

function makeReport(overrides: Partial<ScanReport> = {}): ScanReport {
  return {
    schema_version: '1.0.0',
    scan_id: '7b8c6d5e-4f3a-4b2c-9d8e-1f2a3b4c5d6e',
    scanned_at: '2026-12-27T10:00:00Z',
    rulebook_id: 'in_residential_11m_v1',
    rulebook_version: '1.0.0',
    overall_confidence: 'high',
    page_summary: {
      total_uploaded: 3,
      analyzed_lease_pages: 3,
      digital_text_pages: 3,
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
    legal_disclaimer:
      'Informational review only, not legal advice. Verify flagged clauses against your original signed agreement.',
    ...overrides,
  }
}

afterEach(cleanup)

describe('FindingsList', () => {
  it('groups findings and renders severity, missing-clause, quote, and quote-status details', () => {
    render(
      <FindingsList
        report={makeReport({
          findings: [
            makeFinding(),
            makeFinding({
              finding_id: 'F02',
              severity: 'Medium',
              title: 'Rent increase is unclear',
              quote_status: 'unverified',
              source_ref: {
                page_number: 3,
                clause_label: '6',
                verbatim_quote: "Rent may be revised at the owner's discretion.",
              },
            }),
            makeFinding({
              finding_id: 'F03',
              severity: 'Low',
              title: 'Review handwritten change',
              quote_status: 'visual_unverified',
              source_ref: {
                page_number: 3,
                clause_label: '7',
                verbatim_quote: 'The tenant shall pay additional charges.',
              },
            }),
            makeFinding({
              finding_id: 'F04',
              finding_type: 'missing_clause',
              clause_category: 'fixture_inventory_gap',
              severity: 'Medium',
              title: 'Fixture inventory is missing',
              plain_english_impact:
                'Without an inventory, it may be difficult to agree on the condition of fixtures at move-out.',
              source_ref: { page_number: null, clause_label: null, verbatim_quote: null },
              quote_status: 'not_applicable',
            }),
          ],
        })}
      />,
    )

    expect(screen.getByRole('heading', { name: '3 potentially unfair clauses' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Missing safeguards' })).toBeTruthy()
    expect(screen.getByLabelText('Severity: High')).toBeTruthy()
    expect(screen.getAllByLabelText('Severity: Medium')).toHaveLength(2)
    expect(screen.getByLabelText('Severity: Low')).toBeTruthy()
    expect(screen.queryByText('Red flag', { selector: 'span' })).toBeNull()
    expect(screen.queryByText('Missing safeguard', { selector: 'span' })).toBeNull()
    expect(screen.getAllByText('Lock-in period')).toHaveLength(3)
    expect(screen.getByText('Fixture inventory')).toBeTruthy()
    expect(
      screen.getByText('The tenant shall remain for the full term of eleven months.'),
    ).toBeTruthy()
    expect(screen.getAllByText('Lease wording')).toHaveLength(3)
    expect(screen.getByText('Page 2, Clause 4.1')).toBeTruthy()
    expect(screen.getByText('No verbatim quote is expected for a missing safeguard.')).toBeTruthy()

    expect(screen.getByLabelText('Quote status: verified')).toBeTruthy()
    expect(screen.getByLabelText('Quote status: unverified')).toBeTruthy()
    expect(screen.getByLabelText('Quote status: visual_unverified')).toBeTruthy()
    expect(screen.queryByLabelText('Quote status: not_applicable')).toBeNull()
    expect(screen.queryByText('Not applicable')).toBeNull()
    expect(screen.getByText('Matched against extracted lease text.')).toBeTruthy()
    expect(screen.getByText('Could not be confirmed against extracted lease text.')).toBeTruthy()
    expect(screen.getByText('Check this quote against the original page image.')).toBeTruthy()
  })

  it('routes a suggested-edit action to its finding', async () => {
    const user = userEvent.setup()
    const onReviewSuggestedEdit = vi.fn()
    render(
      <FindingsList
        onReviewSuggestedEdit={onReviewSuggestedEdit}
        report={makeReport({
          findings: [
            makeFinding(),
            makeFinding({ finding_id: 'F02', title: 'Rent increase is unclear' }),
          ],
          negotiation_edits: [
            {
              finding_id: 'F01',
              priority_rank: 1,
              clause_category: 'lock_in_trap',
              original_clause: 'The tenant shall remain for the full term of eleven months.',
              suggested_clause: 'Either party may end the tenancy with 30 days’ written notice.',
              short_rationale: 'This gives both parties a clear and balanced exit process.',
            },
          ],
        })}
      />,
    )

    expect(screen.getAllByText('Review suggested edit')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Review suggested edit for finding F01' }))
    expect(onReviewSuggestedEdit).toHaveBeenCalledWith('F01')
  })

  it('shows a calibrated clean-lease state with zero findings', () => {
    render(<FindingsList report={makeReport()} />)

    expect(screen.getByText('No red flags or missing safeguards were identified')).toBeTruthy()
    expect(
      screen.getByText(/This is an informational review and may not capture every issue/),
    ).toBeTruthy()
    expect(screen.queryByRole('list', { name: 'Red flag findings' })).toBeNull()
  })
})
