import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PageThumbnailStrip } from '../PageThumbnailStrip'
import type { PageThumbnailItem } from '../PageThumbnailCard'

class MockIntersectionObserver implements IntersectionObserver {
  static instances: MockIntersectionObserver[] = []

  readonly root: Element | Document | null = null
  readonly rootMargin = '0px'
  readonly thresholds = [0]
  readonly observed = new Set<Element>()

  constructor(private readonly callback: IntersectionObserverCallback) {
    MockIntersectionObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  intersect(target: Element): void {
    this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this)
  }
}

const pdfPages: readonly PageThumbnailItem[] = [
  { id: 'pdf-page-2', pageNumber: 2, isRedacted: false },
  { id: 'pdf-page-1', pageNumber: 1, isRedacted: true },
]

function getObserverFor(target: Element): MockIntersectionObserver {
  const observer = MockIntersectionObserver.instances.find((instance) =>
    instance.observed.has(target),
  )
  if (!observer) throw new Error('Expected an IntersectionObserver for the page card.')
  return observer
}

beforeEach(() => {
  MockIntersectionObserver.instances = []
  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('PageThumbnailStrip', () => {
  it('orders PDF pages and requests thumbnails only when cards intersect', () => {
    const onRequestThumbnail = vi.fn()
    render(
      <PageThumbnailStrip
        mode="pdf"
        onOpenRedaction={vi.fn()}
        onRequestThumbnail={onRequestThumbnail}
        pages={pdfPages}
      />,
    )

    const cards = screen.getAllByRole('article')
    expect(cards.map((card) => card.getAttribute('aria-label'))).toEqual(['Page 1', 'Page 2'])
    expect(onRequestThumbnail).not.toHaveBeenCalled()
    expect(screen.getByRole('status', { name: 'Loading page preview for page 1' })).toBeTruthy()

    getObserverFor(cards[1]).intersect(cards[1])

    expect(onRequestThumbnail).toHaveBeenCalledTimes(1)
    expect(onRequestThumbnail).toHaveBeenCalledWith(2)
  })

  it('requests a given PDF thumbnail at most once after intersection', () => {
    const onRequestThumbnail = vi.fn()
    render(
      <PageThumbnailStrip
        mode="pdf"
        onOpenRedaction={vi.fn()}
        onRequestThumbnail={onRequestThumbnail}
        pages={[{ id: 'pdf-page-1', pageNumber: 1, isRedacted: false }]}
      />,
    )

    const card = screen.getByRole('article', { name: 'Page 1' })
    const observer = getObserverFor(card)
    observer.intersect(card)
    observer.intersect(card)

    expect(onRequestThumbnail).toHaveBeenCalledTimes(1)
    expect(onRequestThumbnail).toHaveBeenCalledWith(1)
  })

  it('replaces the loading skeleton when the owner supplies a thumbnail URL', () => {
    const props = {
      mode: 'pdf' as const,
      onOpenRedaction: vi.fn(),
      onRequestThumbnail: vi.fn(),
      pages: [{ id: 'pdf-page-1', pageNumber: 1, isRedacted: false }],
    }
    const { rerender } = render(<PageThumbnailStrip {...props} />)

    expect(screen.getByRole('status', { name: 'Loading page preview for page 1' })).toBeTruthy()

    rerender(
      <PageThumbnailStrip
        {...props}
        pages={[{ ...props.pages[0], thumbnailUrl: 'blob:page-one' }]}
      />,
    )

    expect(screen.getByRole('img', { name: 'Preview of page 1' }).getAttribute('src')).toBe(
      'blob:page-one',
    )
    expect(screen.queryByRole('status', { name: 'Loading page preview for page 1' })).toBeNull()
  })

  it('opens redaction from the rendered page area but not the page label', async () => {
    const user = userEvent.setup()
    const onOpenRedaction = vi.fn()
    render(
      <PageThumbnailStrip
        mode="pdf"
        onOpenRedaction={onOpenRedaction}
        onRequestThumbnail={vi.fn()}
        pages={pdfPages}
      />,
    )

    const pageTwo = screen.getByRole('article', { name: 'Page 2' })
    await user.click(within(pageTwo).getByText('Page 2'))
    expect(onOpenRedaction).not.toHaveBeenCalled()

    await user.click(
      within(pageTwo).getByRole('button', { name: 'Open page 2 to cover personal details' }),
    )
    expect(onOpenRedaction).toHaveBeenCalledExactlyOnceWith(2)
  })

  it('shows saved redaction badges and sends the exact one-based page number', async () => {
    const user = userEvent.setup()
    const onOpenRedaction = vi.fn()
    render(
      <PageThumbnailStrip
        mode="pdf"
        onOpenRedaction={onOpenRedaction}
        onRequestThumbnail={vi.fn()}
        pages={pdfPages}
      />,
    )

    expect(
      within(screen.getByRole('article', { name: 'Page 1' })).getByText('Personal details covered'),
    ).toBeTruthy()
    const pageTwo = screen.getByRole('article', { name: 'Page 2' })
    expect(within(pageTwo).queryByText('Personal details covered')).toBeNull()
    const pageLabel = within(pageTwo).getByText('Page 2')
    const hideDetailsButton = within(pageTwo).getByRole('button', {
      name: 'Cover personal details on page 2',
    })
    expect(hideDetailsButton.textContent).toContain('Cover details')
    expect(hideDetailsButton.textContent).not.toMatch(/blackout|redact/i)
    expect(pageLabel.parentElement).toBe(hideDetailsButton.parentElement)

    await user.click(hideDetailsButton)

    expect(onOpenRedaction).toHaveBeenCalledExactlyOnceWith(2)
  })

  it('shows photo remove and reorder controls using the current one-based order', async () => {
    const user = userEvent.setup()
    const onRemovePage = vi.fn()
    const onMovePage = vi.fn()
    render(
      <PageThumbnailStrip
        mode="images"
        onMovePage={onMovePage}
        onOpenRedaction={vi.fn()}
        onRemovePage={onRemovePage}
        onRequestThumbnail={vi.fn()}
        pages={[
          { id: 'photo-a', pageNumber: 8, isRedacted: false },
          { id: 'photo-b', pageNumber: 3, isRedacted: true },
        ]}
      />,
    )

    const firstCard = screen.getByRole('article', { name: 'Page 1' })
    const secondCard = screen.getByRole('article', { name: 'Page 2' })
    expect(screen.getAllByRole('article').map((card) => card.getAttribute('aria-label'))).toEqual([
      'Page 1',
      'Page 2',
    ])
    expect(within(secondCard).getByText('Personal details covered')).toBeTruthy()
    expect(
      (within(firstCard).getByRole('button', { name: 'Move page 1 up' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    await user.click(within(firstCard).getByRole('button', { name: 'Move page 1 down' }))
    await user.click(within(secondCard).getByRole('button', { name: 'Remove page 2' }))

    expect(onMovePage).toHaveBeenCalledExactlyOnceWith(1, 2)
    expect(onRemovePage).toHaveBeenCalledExactlyOnceWith(2)
  })
})
