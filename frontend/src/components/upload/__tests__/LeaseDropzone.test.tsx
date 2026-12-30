import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LeaseDropzone } from '../LeaseDropzone'
import { MAX_TOTAL_BYTES } from '../../../types/upload'

afterEach(cleanup)

function getFileInput(): HTMLInputElement {
  const input = screen.getByLabelText('Choose lease PDF or JPG/PNG photos')
  if (!(input instanceof HTMLInputElement)) {
    throw new Error('Expected a file input.')
  }
  return input
}

describe('LeaseDropzone', () => {
  it('accepts a single PDF', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const file = new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' })
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), file)

    expect(onFilesAccepted).toHaveBeenCalledWith('pdf', [file])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('accepts multiple ordered JPG/PNG photos', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const photos = [
      new File(['page 1'], 'page-1.jpg', { type: 'image/jpeg' }),
      new File(['page 2'], 'page-2.png', { type: 'image/png' }),
    ]
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), photos)

    expect(onFilesAccepted).toHaveBeenCalledWith('images', photos)
  })

  it('rejects mixed PDF and photo selections', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const files = [
      new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' }),
      new File(['photo'], 'page.jpg', { type: 'image/jpeg' }),
    ]
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), files)

    expect(onFilesAccepted).not.toHaveBeenCalled()
    const firstAlert = screen.getByRole('alert')
    expect(firstAlert.textContent).toMatch(/cannot be mixed/i)
    expect(firstAlert.classList.contains('error-arrival')).toBe(true)

    await user.upload(getFileInput(), [
      new File(['%PDF-1.7'], 'another-lease.pdf', { type: 'application/pdf' }),
      new File(['photo'], 'another-page.jpg', { type: 'image/jpeg' }),
    ])
    expect(screen.getByRole('alert')).not.toBe(firstAlert)
  })

  it('rejects more than 15 photos', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const photos = Array.from(
      { length: 16 },
      (_, index) =>
        new File([`page ${index + 1}`], `page-${index + 1}.jpg`, { type: 'image/jpeg' }),
    )
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), photos)

    expect(onFilesAccepted).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/up to 15 photos/i)
  })

  it('rejects unsupported MIME types', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const file = new File(['animation'], 'lease.gif', { type: 'image/gif' })
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), file)

    expect(onFilesAccepted).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/unsupported file type/i)
  })

  it('rejects PDFs larger than 15 MB', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const file = new File([new Uint8Array(MAX_TOTAL_BYTES + 1)], 'large-lease.pdf', {
      type: 'application/pdf',
    })
    render(<LeaseDropzone onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), file)

    expect(onFilesAccepted).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toMatch(/larger than 15 MB/i)
  })

  it('keeps existing photo staging intact when an invalid mode is selected', async () => {
    const user = userEvent.setup({ applyAccept: false })
    const onFilesAccepted = vi.fn()
    const pdf = new File(['%PDF-1.7'], 'lease.pdf', { type: 'application/pdf' })
    render(<LeaseDropzone currentMode="images" photoCount={2} onFilesAccepted={onFilesAccepted} />)

    await user.upload(getFileInput(), pdf)

    expect(onFilesAccepted).not.toHaveBeenCalled()
    expect(screen.getByText('2 of 15 photos selected')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/cannot be added to Photo Mode/i)
  })
})
