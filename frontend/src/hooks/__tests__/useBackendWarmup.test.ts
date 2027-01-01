import { createElement, StrictMode } from 'react'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WarmupStatusBanner } from '../../components/WarmupStatusBanner'
import { useBackendWarmup } from '../useBackendWarmup'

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

const jsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    json: vi.fn().mockResolvedValue(body),
  }) as unknown as Response

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useBackendWarmup', () => {
  it('silently starts one non-blocking health request and becomes ready', async () => {
    fetchMock.mockResolvedValue(jsonResponse(healthResponse))

    const { result } = renderHook(() => useBackendWarmup(), { wrapper: StrictMode })

    expect(result.current.status).toBe('waking')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/api/health',
      expect.objectContaining({
        method: 'GET',
        credentials: 'omit',
        signal: expect.any(AbortSignal),
      }),
    )

    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(result.current.health).toEqual(healthResponse)
  })

  it('falls back to unavailable when the health request fails', async () => {
    fetchMock.mockRejectedValue(new TypeError('Network unavailable'))

    const { result } = renderHook(() => useBackendWarmup())

    await waitFor(() => expect(result.current.status).toBe('unavailable'))
    expect(result.current.health).toBeNull()
  })

  it('treats a malformed health response as unavailable', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'ok' }))

    const { result } = renderHook(() => useBackendWarmup())

    await waitFor(() => expect(result.current.status).toBe('unavailable'))
    expect(result.current.health).toBeNull()
  })

  it('aborts the in-flight request when unmounted', async () => {
    let requestSignal: AbortSignal | undefined
    fetchMock.mockImplementation((_url: string, options: RequestInit) => {
      requestSignal = options.signal as AbortSignal
      return new Promise((_resolve, reject) => {
        requestSignal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    })

    const { unmount } = renderHook(() => useBackendWarmup())

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect(requestSignal?.aborted).toBe(false)
    unmount()
    expect(requestSignal?.aborted).toBe(true)
  })

  it('retries on request and transitions back to ready', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Network unavailable'))
      .mockResolvedValueOnce(jsonResponse(healthResponse))

    const { result } = renderHook(() => useBackendWarmup())
    await waitFor(() => expect(result.current.status).toBe('unavailable'))

    act(() => result.current.retryWarmup())

    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.current.health).toEqual(healthResponse)
  })
})

describe('WarmupStatusBanner', () => {
  it('announces startup, offers a retry when unavailable, and hides once ready', async () => {
    const onRetry = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(createElement(WarmupStatusBanner, { onRetry, status: 'waking' }))

    expect(screen.getByRole('status').textContent).toContain('Starting the scanner')
    expect(screen.queryByRole('button', { name: 'Check connection' })).toBeNull()

    rerender(createElement(WarmupStatusBanner, { onRetry, status: 'unavailable' }))
    await user.click(screen.getByRole('button', { name: 'Check connection' }))
    expect(onRetry).toHaveBeenCalledOnce()

    rerender(createElement(WarmupStatusBanner, { onRetry, status: 'ready' }))
    expect(screen.queryByRole('status')).toBeNull()
  })
})
