import { useCallback, useRef, useState } from 'react'
import { useDropzone } from 'react-dropzone'
import { MAX_PAGES } from '../../types/upload'
import { validateUploadSelection, type UploadMode } from '../../lib/media/uploadValidation'

export interface LeaseDropzoneProps {
  /** The mode already staged by the parent, if any. */
  readonly currentMode?: UploadMode | null
  /** Number of photos already staged when currentMode is 'images'. */
  readonly photoCount?: number
  /** Receives only new, valid files; existing staging remains parent-owned. */
  readonly onFilesAccepted: (mode: UploadMode, files: readonly File[]) => void
}

const FILE_PICKER_ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png'

export function LeaseDropzone({
  currentMode = null,
  photoCount = 0,
  onFilesAccepted,
}: LeaseDropzoneProps) {
  const [error, setError] = useState<{ readonly id: number; readonly message: string } | null>(null)
  const errorId = useRef(0)
  const atPhotoLimit = currentMode === 'images' && photoCount >= MAX_PAGES
  const isDisabled = atPhotoLimit
  const allowMultiple = currentMode !== 'pdf'

  const handleDrop = useCallback(
    (files: File[]) => {
      const result = validateUploadSelection(files, { currentMode, currentPhotoCount: photoCount })
      if (!result.valid) {
        errorId.current += 1
        setError({ id: errorId.current, message: result.error })
        return
      }

      setError(null)
      onFilesAccepted(result.mode, result.files)
    },
    [currentMode, onFilesAccepted, photoCount],
  )

  const { getInputProps, getRootProps, isDragActive } = useDropzone({
    disabled: isDisabled,
    multiple: allowMultiple,
    onDrop: handleDrop,
  })

  const uploadPrompt =
    currentMode === 'images'
      ? 'Add More Photos'
      : currentMode === 'pdf'
        ? 'PDF selected'
        : 'Choose a PDF or photos'

  return (
    <section aria-label="Lease document upload" className="space-y-3">
      <div
        {...getRootProps({
          'aria-describedby': 'lease-upload-limits',
          'aria-label': uploadPrompt,
          className: [
            'flex min-h-36 cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 py-6 text-center transition-colors',
            isDisabled
              ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-500'
              : isDragActive
                ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-600 hover:bg-emerald-50/50',
          ].join(' '),
          role: 'button',
        })}
      >
        <input
          {...getInputProps({
            accept: FILE_PICKER_ACCEPT,
            'aria-label': 'Choose lease PDF or JPG/PNG photos',
          })}
        />
        <span className="font-semibold">{uploadPrompt}</span>
        {atPhotoLimit ? (
          <span className="mt-1 text-sm">Photo limit reached (15 of 15).</span>
        ) : currentMode === 'images' ? (
          <span className="mt-1 text-sm">
            {photoCount} of {MAX_PAGES} photos selected
          </span>
        ) : currentMode === 'pdf' ? (
          <span className="mt-1 text-sm">
            Clear the current upload before selecting another file.
          </span>
        ) : (
          <span className="mt-1 text-sm">Drag and drop here, or tap to browse.</span>
        )}
      </div>

      <p id="lease-upload-limits" className="text-sm text-slate-600">
        Upload 1 PDF (up to 15 pages) or 1–15 JPG/PNG photos. Maximum upload size: 15 MB total.
      </p>

      {error && (
        <p
          className="error-arrival rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-900"
          key={error.id}
          role="alert"
        >
          {error.message}
        </p>
      )}
    </section>
  )
}
