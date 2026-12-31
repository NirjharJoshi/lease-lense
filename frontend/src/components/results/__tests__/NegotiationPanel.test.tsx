// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScanReport } from '../../../schemas/scanReport'
import { NegotiationPanel } from '../NegotiationPanel'

type NegotiationEdit = ScanReport['negotiation_edits'][number]
type NegotiationPanelReport = Pick<ScanReport, 'negotiation_edits' | 'outreach_drafts'>

const softWhatsApp =
  'Hello, I reviewed the agreement and would appreciate discussing a few clauses so we can make the terms clear and fair for both of us.'
const firmWhatsApp =
  'I have reviewed the agreement. Before signing, I need the deposit and notice terms clarified in writing.'
const softEmailBody =
  'Thank you for sharing the agreement. Could we discuss a few terms and clarify the deposit return timeline before signing?'
const firmEmailBody =
  'Before I sign the agreement, please confirm the deposit return timeline and notice terms in writing.'

function makeEdit(overrides: Partial<NegotiationEdit> = {}): NegotiationEdit {
  return {
    finding_id: 'F01',
    priority_rank: 1,
    clause_category: 'deposit_refund_terms',
    original_clause: "The deposit may be withheld at the landlord's sole discretion.",
    suggested_clause:
      'The security deposit will be returned within 30 days, less any mutually documented deductions for damage beyond ordinary wear and tear.',
    short_rationale:
      'A clear return timeline and documented deductions make this clause easier to understand.',
    ...overrides,
  }
}

function makeReport(overrides: Partial<NegotiationPanelReport> = {}): NegotiationPanelReport {
  return {
    negotiation_edits: [makeEdit()],
    outreach_drafts: {
      whatsapp: { soft: softWhatsApp, firm: firmWhatsApp },
      email: {
        soft: {
          subject: 'Request to clarify lease terms',
          body: softEmailBody,
        },
        firm: {
          subject: 'Required lease term clarifications',
          body: firmEmailBody,
        },
      },
    },
    ...overrides,
  }
}

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const originalExecCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()

  if (originalClipboardDescriptor) {
    Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor)
  } else {
    Reflect.deleteProperty(navigator, 'clipboard')
  }

  if (originalExecCommandDescriptor) {
    Object.defineProperty(document, 'execCommand', originalExecCommandDescriptor)
  } else {
    Reflect.deleteProperty(document, 'execCommand')
  }
})

describe('NegotiationPanel', () => {
  it('switches accessible channel tabs and sorts redlines by priority', async () => {
    const user = userEvent.setup()
    render(
      <NegotiationPanel
        report={makeReport({
          negotiation_edits: [
            makeEdit({
              finding_id: 'F02',
              priority_rank: 2,
              clause_category: 'notice_period_asymmetry',
              original_clause: 'The tenant must give three months notice.',
            }),
            makeEdit({
              finding_id: 'F01',
              priority_rank: 1,
            }),
          ],
        })}
      />,
    )

    const whatsappTab = screen.getByRole('tab', { name: 'WhatsApp Message' })
    expect(screen.getByRole('tablist', { name: 'Negotiation channels' })).toBeTruthy()
    expect(whatsappTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name: 'WhatsApp Message' })).toBeTruthy()

    const emailTab = screen.getByRole('tab', { name: 'Formal Email' })
    await user.click(emailTab)
    expect(emailTab.getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name: 'Formal Email' })).toBeTruthy()
    expect(document.getElementById('negotiation-panel-whatsapp')?.hidden).toBe(true)

    const redlinesTab = screen.getByRole('tab', { name: 'Original → Suggested Redlines' })
    await user.click(redlinesTab)
    const redlineList = screen.getByRole('list', { name: 'Prioritized negotiation edits' })
    const redlineHeadings = within(redlineList).getAllByRole('heading')
    expect(redlineHeadings[0].textContent).toBe('Priority 1 · F01')
    expect(redlineHeadings[1].textContent).toBe('Priority 2 · F02')

    whatsappTab.focus()
    await user.keyboard('{ArrowRight}')
    expect(emailTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(emailTab)
  })

  it('scrolls and focuses the requested redline at the start of the viewport', async () => {
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      'scrollIntoView',
    )
    const scrollIntoView = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    })

    try {
      const report = makeReport()
      const view = render(<NegotiationPanel report={report} />)
      view.rerender(<NegotiationPanel focusFindingId="F01" report={report} />)

      const redlineHeading = await screen.findByRole('heading', { name: 'Priority 1 · F01' })
      await waitFor(() =>
        expect(scrollIntoView).toHaveBeenCalledWith({
          behavior: 'smooth',
          block: 'start',
        }),
      )
      expect(document.activeElement).toBe(redlineHeading)
      expect(
        redlineHeading.closest('article')?.classList.contains('negotiation-edit-target-highlight'),
      ).toBe(true)
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
      }
    }
  })

  it('switches WhatsApp and email drafts immediately between the canonical tones', async () => {
    const user = userEvent.setup()
    render(<NegotiationPanel report={makeReport()} />)

    expect(screen.getByText(softWhatsApp)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Firm / Professional' }))
    expect(screen.getByText(firmWhatsApp)).toBeTruthy()

    await user.click(screen.getByRole('tab', { name: 'Formal Email' }))
    expect(screen.getByText('Required lease term clarifications')).toBeTruthy()
    expect(screen.getByText(firmEmailBody)).toBeTruthy()
    expect(
      screen.getByRole('button', { name: 'Firm / Professional' }).getAttribute('aria-pressed'),
    ).toBe('true')
  })

  it('copies WhatsApp, email subject/body, and individual redlines with feedback', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    render(<NegotiationPanel report={makeReport()} />)

    await user.click(screen.getByRole('button', { name: 'Copy WhatsApp message' }))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(softWhatsApp))
    expect(screen.getByRole('button', { name: 'Copy WhatsApp message' }).textContent).toContain(
      'Copied',
    )
    expect(screen.getByRole('status').textContent).toBe('Copied to clipboard.')

    await user.click(screen.getByRole('tab', { name: 'Formal Email' }))
    await user.click(screen.getByRole('button', { name: 'Copy email subject' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith('Request to clarify lease terms'),
    )
    await user.click(screen.getByRole('button', { name: 'Copy email body' }))
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(softEmailBody))

    await user.click(screen.getByRole('tab', { name: 'Original → Suggested Redlines' }))
    await user.click(screen.getByRole('button', { name: 'Copy redline for F01' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith(
        `Original: ${makeEdit().original_clause}\nSuggested: ${makeEdit().suggested_clause}`,
      ),
    )
    expect(screen.getByRole('button', { name: 'Copy redline for F01' }).textContent).toContain(
      'Copied',
    )
  })

  it('uses the legacy copy fallback when the Clipboard API is unavailable', async () => {
    const user = userEvent.setup()
    const execCommand = vi.fn().mockReturnValue(true)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined })
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    render(<NegotiationPanel report={makeReport()} />)

    await user.click(screen.getByRole('button', { name: 'Copy WhatsApp message' }))

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByRole('status').textContent).toBe('Copied to clipboard.')
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('shows a graceful empty state without broken tabs when there are no negotiation edits', () => {
    render(
      <NegotiationPanel report={makeReport({ negotiation_edits: [], outreach_drafts: null })} />,
    )

    expect(screen.getByRole('status').textContent).toContain('No negotiation edits are available')
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tabpanel', { hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: /Copy/ })).toBeNull()
  })
})
