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
  window.localStorage.removeItem('lease-lense-theme')
  document.documentElement.dataset.theme = 'light'
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({
    ok: true,
    json: vi.fn().mockResolvedValue(healthResponse),
  })
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  window.localStorage.removeItem('lease-lense-theme')
  document.documentElement.dataset.theme = 'light'
  vi.unstubAllGlobals()
})

describe('AppShell', () => {
  it('renders the document-led shell with landing page navigation', () => {
    renderApp()

    const header = screen.getByRole('banner')
    expect(header).toBeTruthy()
    expect(header.firstElementChild?.className).toContain('site-header-inner')
    const navigation = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(navigation).toBeTruthy()
    expect(within(navigation).getByRole('link', { name: 'Overview' })).toBeTruthy()
    expect(within(navigation).getByRole('link', { name: 'Scan a lease' })).toBeTruthy()
    expect(screen.getByRole('main')).toBeTruthy()
    expect(screen.getByText('Informational review only. Not legal advice.')).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Footer navigation' })).toBeTruthy()
    expect(
      screen.getByRole('heading', { name: 'Know what to discuss before you sign.' }),
    ).toBeTruthy()
  })

  it('switches between light and dark themes and remembers the selection', async () => {
    const user = userEvent.setup()
    const app = renderApp()

    expect(document.documentElement.dataset.theme).toBe('light')
    await user.click(screen.getByRole('button', { name: 'Switch to dark mode' }))

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(window.localStorage.getItem('lease-lense-theme')).toBe('dark')
    expect(
      screen.getByRole('button', { name: 'Switch to light mode' }).getAttribute('aria-pressed'),
    ).toBe('true')

    app.unmount()
    renderApp()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeTruthy()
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

  it('navigates between the overview, scan workspace, and privacy views', async () => {
    const user = userEvent.setup()
    renderApp()
    const navigation = screen.getByRole('navigation', { name: 'Primary navigation' })

    await user.click(within(navigation).getByRole('link', { name: 'Scan a lease' }))
    expect(
      await screen.findByRole('heading', { name: 'Prepare your lease for review' }),
    ).toBeTruthy()

    await user.click(within(navigation).getByRole('link', { name: 'Privacy' }))
    expect(
      await screen.findByRole('heading', { name: "Your scan isn't stored by Lease Lense." }),
    ).toBeTruthy()
    expect(screen.getByText(/Preparation happens in your browser/)).toBeTruthy()
    expect(screen.getByText(/processes each submission in memory/)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Analysis uses OpenRouter' })).toBeTruthy()
    expect(screen.getByText(/does not send request-level Zero Data Retention/)).toBeTruthy()

    await user.click(within(navigation).getByRole('link', { name: 'Overview' }))
    expect(
      await screen.findByRole('heading', { name: 'Know what to discuss before you sign.' }),
    ).toBeTruthy()
    expect(screen.getByText('Informational review only. Not legal advice.')).toBeTruthy()
  })

  it('keeps the warmup state available to the child route', () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    renderApp('/scan')

    expect(screen.getByRole('status').textContent).toContain('Starting the scanner')
  })

  it('shows the warmup notice only on the scan page', async () => {
    fetchMock.mockImplementation(() => new Promise(() => undefined))
    const user = userEvent.setup()
    renderApp()
    const navigation = screen.getByRole('navigation', { name: 'Primary navigation' })

    expect(screen.queryByRole('status')).toBeNull()

    await user.click(within(navigation).getByRole('link', { name: 'Scan a lease' }))
    await screen.findByRole('heading', { name: 'Prepare your lease for review' })
    expect(screen.getByRole('status').textContent).toContain('Starting the scanner')

    await user.click(within(navigation).getByRole('link', { name: 'Privacy' }))
    await screen.findByRole('heading', { name: "Your scan isn't stored by Lease Lense." })
    expect(screen.queryByRole('status')).toBeNull()

    await user.click(within(navigation).getByRole('link', { name: 'Overview' }))
    await screen.findByRole('heading', { name: 'Know what to discuss before you sign.' })
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('lets a user retry the health check after the scanner is unavailable', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Network unavailable')).mockResolvedValueOnce({
      ok: true,
      json: vi.fn().mockResolvedValue(healthResponse),
    })
    const user = userEvent.setup()
    renderApp('/scan')

    await user.click(await screen.findByRole('button', { name: 'Check connection' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})
