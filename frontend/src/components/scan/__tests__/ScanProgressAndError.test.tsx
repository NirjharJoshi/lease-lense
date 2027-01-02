// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedHttpError } from '../../../schemas/httpErrors'
import type { SseErrorEvent } from '../../../schemas/sseEvents'
import type { ScanActivityRecord } from '../../../schemas/scanActivity'
import { ScanActivityTrail } from '../ScanActivityTrail'
import { ScanErrorBanner } from '../ScanErrorBanner'
import { ScanProgressStepper } from '../ScanProgressStepper'

afterEach(cleanup)

describe('ScanProgressStepper', () => {
  it('announces live stage transitions and displays the stage-specific progress', () => {
    const onCancel = vi.fn()
    const view = render(
      <ScanProgressStepper
        event={{ stage: 'queued', message: 'Waiting for a scanner.', wait_timeout_seconds: 20 }}
        onCancel={onCancel}
      />,
    )

    expect(screen.getByRole('status').textContent).toContain('Your review will start soon')

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'validating', message: 'Checking document.', total_pages: 6 }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('6 pages ready for review')
    expect(screen.getByText('Checking your file').closest('li')?.getAttribute('aria-current')).toBe(
      'step',
    )

    view.rerender(
      <ScanProgressStepper
        event={{
          stage: 'extracting',
          message: 'Reading pages.',
          pages_processed: 3,
          text_pages: 2,
          vision_pages: 1,
        }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('Getting 3 pages ready for review')
    expect(
      screen.getByText('Getting pages ready').closest('li')?.getAttribute('aria-current'),
    ).toBe('step')

    view.rerender(
      <ScanProgressStepper
        event={{
          stage: 'triaging_pages',
          message: 'Filtering pages.',
          valid_pages: 2,
          skipped_pages: 1,
          page_decisions: [
            { page_number: 1, outcome: 'kept', reason: null },
            { page_number: 2, outcome: 'kept', reason: null },
            { page_number: 3, outcome: 'skipped', reason: 'unreadable_blurry' },
          ],
        }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain(
      '2 pages will be reviewed; 1 will not be included',
    )
    expect(
      screen.getByText('Checking lease pages').closest('li')?.getAttribute('aria-current'),
    ).toBe('step')

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'analyzing_clauses', message: 'Scanning clauses.' }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Reviewing lease terms for points to discuss.',
    )
    expect(
      screen.getByText('Reviewing lease terms').closest('li')?.getAttribute('aria-current'),
    ).toBe('step')

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'verifying_quotes', message: 'Checking quoted clauses.' }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Checking quoted wording against the original pages.',
    )
    expect(
      screen.getByText('Checking quoted wording').closest('li')?.getAttribute('aria-current'),
    ).toBe('step')
  })

  it('calls onCancel when Cancel review is clicked', () => {
    const onCancel = vi.fn()
    render(<ScanProgressStepper event={null} onCancel={onCancel} />)

    const cancelButton = screen.getByRole('button', { name: 'Cancel review' })
    expect(cancelButton.classList.contains('scan-control-button-danger')).toBe(true)
    fireEvent.click(cancelButton)

    expect(onCancel).toHaveBeenCalledOnce()
  })
})

describe('ScanActivityTrail', () => {
  it('scrolls the trail into view when opened and follows new events', () => {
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
      const startedAt = '2026-12-31T12:00:00.000Z'
      const initialActivity: ScanActivityRecord = {
        schema_version: '1.0.0',
        status: 'running',
        updated_at: startedAt,
        events: [{ type: 'started', occurred_at: startedAt }],
      }
      const view = render(
        <ScanActivityTrail activity={initialActivity} onOpenChange={vi.fn()} open={false} />,
      )
      expect(scrollIntoView).not.toHaveBeenCalled()

      view.rerender(<ScanActivityTrail activity={initialActivity} onOpenChange={vi.fn()} open />)
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })

      scrollIntoView.mockClear()
      view.rerender(
        <ScanActivityTrail
          activity={{
            ...initialActivity,
            updated_at: '2026-12-31T12:00:01.000Z',
            events: [
              ...initialActivity.events,
              {
                type: 'queued',
                occurred_at: '2026-12-31T12:00:01.000Z',
                wait_timeout_seconds: 20,
              },
            ],
          }}
          onOpenChange={vi.fn()}
          open
        />,
      )
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'end' })
    } finally {
      if (originalScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', originalScrollIntoView)
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
      }
    }
  })

  it('shows a failed trail and exposes every safe page outcome when expanded', () => {
    const activity: ScanActivityRecord = {
      schema_version: '1.0.0',
      status: 'failed',
      updated_at: '2026-12-31T12:00:00.000Z',
      events: [
        { type: 'started', occurred_at: '2026-12-31T12:00:00.000Z' },
        {
          type: 'triaging_pages',
          occurred_at: '2026-12-31T12:00:01.000Z',
          valid_pages: 1,
          skipped_pages: 1,
          page_decisions: [
            { page_number: 1, outcome: 'kept', reason: null },
            { page_number: 2, outcome: 'skipped', reason: 'unreadable_blurry' },
          ],
        },
        {
          type: 'failed',
          occurred_at: '2026-12-31T12:00:02.000Z',
          error_code: 'INTERNAL_ERROR',
          retryable: true,
        },
      ],
    }
    const onClear = vi.fn()
    const onOpenChange = vi.fn()
    render(
      <ScanActivityTrail
        activity={activity}
        onClear={onClear}
        onOpenChange={onOpenChange}
        open
        showClearButton
      />,
    )

    const activityToggle = screen.getByRole('button', { name: /Review activity/ })
    expect(activityToggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Could not finish')).toBeTruthy()
    expect(screen.getByText('Page 1')).toBeTruthy()
    expect(screen.getByText('Kept for review')).toBeTruthy()
    expect(screen.getByText('Page 2')).toBeTruthy()
    expect(screen.getByText('Skipped: too blurry or hard to read')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Clear Scan' })).toBeTruthy()
  })
})

describe('ScanErrorBanner', () => {
  it('formats Retry-After guidance for a pre-stream rate-limit error', () => {
    const error: NormalizedHttpError = {
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Daily scan limit reached.',
      retryAfterSeconds: 90,
    }
    render(<ScanErrorBanner error={error} />)

    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Please try again in 1 minute and 30 seconds.')
    expect(alert.classList.contains('error-arrival')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('explains skipped pages for NO_VALID_ENGLISH_LEASE_PAGES without offering a retry', () => {
    const error: SseErrorEvent = {
      error_code: 'NO_VALID_ENGLISH_LEASE_PAGES',
      message: 'No valid pages.',
      retryable: false,
      skipped_pages: [
        { page_number: 1, reason: 'non_english', note: 'The page is not in English.' },
        { page_number: 2, reason: 'unreadable_blurry', note: 'The text could not be read.' },
        {
          page_number: 3,
          reason: 'irrelevant_junk',
          note: 'The page does not appear to be a lease.',
        },
      ],
    }
    render(<ScanErrorBanner error={error} onRetry={vi.fn()} />)

    const skippedPages = screen.getByRole('list', { name: 'Pages not included' })
    expect(skippedPages.textContent).toContain('Page 1: Page is not in English.')
    expect(skippedPages.textContent).toContain('Page 2: Page is too blurry or hard to read.')
    expect(skippedPages.textContent).toContain(
      'Page 3: Page does not appear to be part of a lease.',
    )
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('offers retry only for a retryable terminal SSE error', () => {
    const onRetry = vi.fn()
    const error: SseErrorEvent = {
      error_code: 'QUEUE_TIMEOUT',
      message: 'Queue timed out.',
      retryable: true,
      skipped_pages: null,
    }
    render(<ScanErrorBanner error={error} onRetry={onRetry} />)

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))

    expect(onRetry).toHaveBeenCalledOnce()
  })
})
