// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NormalizedHttpError } from '../../../schemas/httpErrors'
import type { SseErrorEvent } from '../../../schemas/sseEvents'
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

    expect(screen.getByRole('status').textContent).toContain('up to 20 seconds')

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'validating', message: 'Checking document.', total_pages: 6 }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('6 pages found')
    expect(
      screen.getByText('Validating document').closest('li')?.getAttribute('aria-current'),
    ).toBe('step')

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
    expect(screen.getByRole('status').textContent).toContain('2 text, 1 visual')
    expect(screen.getByText('Extracting pages').closest('li')?.getAttribute('aria-current')).toBe(
      'step',
    )

    view.rerender(
      <ScanProgressStepper
        event={{
          stage: 'triaging_pages',
          message: 'Filtering pages.',
          valid_pages: 2,
          skipped_pages: 1,
        }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('2 valid and 1 skipped')
    expect(screen.getByText('Filtering pages').closest('li')?.getAttribute('aria-current')).toBe(
      'step',
    )

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'analyzing_clauses', message: 'Scanning clauses.' }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('Scanning clauses.')
    expect(screen.getByText('Analyzing clauses').closest('li')?.getAttribute('aria-current')).toBe(
      'step',
    )

    view.rerender(
      <ScanProgressStepper
        event={{ stage: 'verifying_quotes', message: 'Checking quoted clauses.' }}
        onCancel={onCancel}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe('Checking quoted clauses.')
    expect(screen.getByText('Verifying quotes').closest('li')?.getAttribute('aria-current')).toBe(
      'step',
    )
  })

  it('calls onCancel when Cancel Scan is clicked', () => {
    const onCancel = vi.fn()
    render(<ScanProgressStepper event={null} onCancel={onCancel} />)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Scan' }))

    expect(onCancel).toHaveBeenCalledOnce()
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

    const skippedPages = screen.getByRole('list', { name: 'Skipped pages' })
    expect(skippedPages.textContent).toContain('Page 1: Page is not in English.')
    expect(skippedPages.textContent).toContain('Page 2: Page is too blurry or unreadable.')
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
