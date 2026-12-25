import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import App from './App'

describe('App', () => {
  it('renders the initial app heading', () => {
    render(<App />)

    expect(
      screen.getByRole('heading', { name: 'Know what to discuss before you sign.' }),
    ).toBeTruthy()
  })
})
