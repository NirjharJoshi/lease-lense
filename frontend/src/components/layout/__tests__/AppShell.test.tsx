import { StrictMode } from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../../App'

const healthResponse = {
  status: 'ok',
  service: 'rent-redflag-scanner-api',
  schema_version: '1.0.0',
  rulebook_id: 'in_residential_11m_v1',
  rulebook_version: '1.0.0',
  concurrency: {
    max_concurrent_scans: 2,
    active_scans: 0,
  },
}

const fetchMock = vi.fn()

function renderApp(initialEntry = '/') {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[initialEntry]}>
        <App />
      </MemoryRouter>
    </StrictMode>,
  )
}

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(healthResponse),
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('AppShell', () => {
  it('renders a responsive shell with the privacy badge and persistent disclaimer', () => {
    renderApp()

    const header = screen.getByRole('banner')
    expect(header).toBeTruthy()
    expect(header.firstElementChild?.className).toContain('flex-wrap')
    expect(header.firstElementChild?.className).toContain('px-4')
    expect(header.firstElementChild?.className).toContain('sm:px-6')
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toBeTruthy()
    expect(screen.getByText('Private by design')).toBeTruthy()
    expect(screen.getByRole('main')).toBeTruthy()
    expect(screen.getByText('Informational review, not legal advice.')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Footer navigation' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Prepare your lease for review' })).toBeTruthy()
  })

  it('silently dispatches one health request on initial mount', async () => {
    renderApp()

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/api/health',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        signal: expect.any(AbortSignal),
      }),
    )
    expect(screen.queryByText('Health check failed')).toBeNull()
  })

  it('navigates between the home and privacy views', async () => {
    const user = userEvent.setup()
    renderApp()

    await user.click(
      within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
        name: 'Privacy',
      }),
    )
    expect(
      await screen.findByRole('heading', { name: "Your scan isn't stored by Lease Lense." }),
    ).toBeTruthy()
    expect(screen.getByText(/Preparation happens in your browser/)).toBeTruthy()
    expect(screen.getByText(/processes each submission in memory/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Analysis uses OpenRouter' })).toBeTruthy()
    expect(screen.getByText(/does not send request-level Zero Data Retention/)).toBeTruthy()

    await user.click(
      within(screen.getByRole('navigation', { name: 'Primary navigation' })).getByRole('link', {
        name: 'Home',
      }),
    )
    expect(
      await screen.findByRole('heading', { name: 'Prepare your lease for review' }),
    ).toBeTruthy()
    expect(screen.getByText('Informational review, not legal advice.')).toBeTruthy()
  })

  it('keeps the warmup state available to the child route', () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    renderApp()

    expect(screen.getByRole('status').textContent).toContain('Waking up scanner...')
  })
})
