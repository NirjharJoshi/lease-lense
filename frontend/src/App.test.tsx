import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import App from './App'

vi.mock('./components/security/TurnstileShield', () => ({
  TurnstileShield: () => null,
}))

describe('App', () => {
  it('renders the initial app heading', () => {
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    )

    expect(
      screen.getByRole('heading', { name: 'Know what to discuss before you sign.' }),
    ).toBeTruthy()
  })
})
