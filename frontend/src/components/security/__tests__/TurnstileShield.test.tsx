import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TURNSTILE_SITE_KEY } from '../../../config/env'
import { TurnstileShield, type TurnstileShieldHandle } from '../TurnstileShield'

const { mockExecute, mockReset } = vi.hoisted(() => ({
  mockExecute: vi.fn(),
  mockReset: vi.fn(),
}))

type MockTurnstileProps = {
  siteKey: string
  options: { execution: string; appearance: string }
  onSuccess?: (token: string) => void
  onError?: (code: string) => void
  onExpire?: () => void
}

type MockTurnstileInstance = {
  execute: () => void
  reset: () => void
}

vi.mock('@marsidev/react-turnstile', async () => {
  const React = await import('react')

  return {
    Turnstile: React.forwardRef<MockTurnstileInstance, MockTurnstileProps>((props, ref) => {
      React.useImperativeHandle(ref, () => ({ execute: mockExecute, reset: mockReset }), [])

      return React.createElement(
        'div',
        {
          'data-testid': 'turnstile',
          'data-site-key': props.siteKey,
          'data-execution': props.options.execution,
          'data-appearance': props.options.appearance,
        },
        React.createElement(
          'button',
          { type: 'button', onClick: () => props.onSuccess?.('fresh-token') },
          'Resolve token',
        ),
        React.createElement(
          'button',
          { type: 'button', onClick: () => props.onError?.('mock error') },
          'Trigger error',
        ),
        React.createElement(
          'button',
          { type: 'button', onClick: () => props.onExpire?.() },
          'Expire token',
        ),
      )
    }),
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('TurnstileShield', () => {
  it('configures Turnstile for on-demand interaction-only execution', () => {
    render(<TurnstileShield ref={createRef<TurnstileShieldHandle>()} />)

    const widget = screen.getByTestId('turnstile')
    expect(widget.getAttribute('data-site-key')).toBe(TURNSTILE_SITE_KEY)
    expect(widget.getAttribute('data-execution')).toBe('execute')
    expect(widget.getAttribute('data-appearance')).toBe('interaction-only')
  })

  it('executes the widget and resolves with the successful token', async () => {
    const ref = createRef<TurnstileShieldHandle>()
    render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })

    expect(mockExecute).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Resolve token' }))
    await expect(tokenPromise).resolves.toBe('fresh-token')
  })

  it('rejects with TURNSTILE_CLIENT_ERROR when the widget reports an error', async () => {
    vi.useFakeTimers()
    const ref = createRef<TurnstileShieldHandle>()
    render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })
    const rejection = expect(tokenPromise).rejects.toThrow('TURNSTILE_CLIENT_ERROR')

    fireEvent.click(screen.getByRole('button', { name: 'Trigger error' }))
    await rejection
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rejects after 15 seconds and clears the timeout', async () => {
    vi.useFakeTimers()
    const ref = createRef<TurnstileShieldHandle>()
    render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })
    const rejection = expect(tokenPromise).rejects.toThrow('TURNSTILE_CLIENT_ERROR')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000)
    })

    await rejection
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resets on expiry and rejects any pending token request', async () => {
    vi.useFakeTimers()
    const ref = createRef<TurnstileShieldHandle>()
    render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })
    const rejection = expect(tokenPromise).rejects.toThrow('TURNSTILE_CLIENT_ERROR')

    fireEvent.click(screen.getByRole('button', { name: 'Expire token' }))

    await rejection
    expect(mockReset).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears pending work and safely resets when reset is called repeatedly', async () => {
    vi.useFakeTimers()
    const ref = createRef<TurnstileShieldHandle>()
    render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })
    const rejection = expect(tokenPromise).rejects.toThrow('TURNSTILE_CLIENT_ERROR')

    act(() => {
      ref.current!.reset()
      ref.current!.reset()
    })

    await rejection
    expect(mockReset).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up the pending timeout and rejects on unmount', async () => {
    vi.useFakeTimers()
    const ref = createRef<TurnstileShieldHandle>()
    const view = render(<TurnstileShield ref={ref} />)

    let tokenPromise!: Promise<string>
    act(() => {
      tokenPromise = ref.current!.executeToken()
    })
    const rejection = expect(tokenPromise).rejects.toThrow('TURNSTILE_CLIENT_ERROR')

    view.unmount()

    await rejection
    expect(vi.getTimerCount()).toBe(0)
  })
})
