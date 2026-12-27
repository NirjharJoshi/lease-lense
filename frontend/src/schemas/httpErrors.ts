import { z } from 'zod'

export const HttpErrorCodeSchema = z.enum([
  'INVALID_REQUEST',
  'TURNSTILE_FAILED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'PAGE_LIMIT_EXCEEDED',
  'RATE_LIMIT_EXCEEDED',
])

export const HttpErrorSchema = z.strictObject({
  error_code: HttpErrorCodeSchema,
  message: z.string().min(1),
  retry_after_seconds: z.number().int().nonnegative().optional(),
})

export type HttpErrorCode = z.infer<typeof HttpErrorCodeSchema>
export type HttpError = z.infer<typeof HttpErrorSchema>

export type NormalizedHttpError = {
  errorCode: HttpErrorCode | 'INTERNAL_ERROR' | 'UNKNOWN_HTTP_ERROR'
  message: string
  retryAfterSeconds?: number
}

const FALLBACK_ERROR_BY_STATUS: Partial<Record<number, NormalizedHttpError>> = {
  400: {
    errorCode: 'INVALID_REQUEST',
    message: 'The scan request is invalid. Check the selected files and try again.',
  },
  403: {
    errorCode: 'TURNSTILE_FAILED',
    message: 'Security verification failed. Please try again.',
  },
  413: {
    errorCode: 'PAYLOAD_TOO_LARGE',
    message: 'The selected files exceed the 15 MB upload limit.',
  },
  415: {
    errorCode: 'UNSUPPORTED_MEDIA_TYPE',
    message: 'The selected file type is not supported.',
  },
  422: {
    errorCode: 'PAGE_LIMIT_EXCEEDED',
    message: 'The upload exceeds the 15-page limit or contains a protected PDF.',
  },
  429: {
    errorCode: 'RATE_LIMIT_EXCEEDED',
    message: 'The scan limit was reached. Please try again later.',
  },
}

const SERVER_ERROR_FALLBACK: NormalizedHttpError = {
  errorCode: 'INTERNAL_ERROR',
  message: 'The scan service is temporarily unavailable. Please try again later.',
}

const UNKNOWN_ERROR_FALLBACK: NormalizedHttpError = {
  errorCode: 'UNKNOWN_HTTP_ERROR',
  message: 'The scan request could not be completed. Please try again.',
}

export function parseRetryAfterHeader(value: string | null): number | undefined {
  const trimmedValue = value?.trim()
  if (!trimmedValue || !/^\d+$/.test(trimmedValue)) return undefined

  const seconds = Number(trimmedValue)
  return Number.isSafeInteger(seconds) ? seconds : undefined
}

export async function normalizeHttpError(response: Response): Promise<NormalizedHttpError> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = undefined
  }

  const parsed = HttpErrorSchema.safeParse(body)
  const retryAfterSeconds =
    parsed.success && parsed.data.retry_after_seconds !== undefined
      ? parsed.data.retry_after_seconds
      : response.status === 429
        ? parseRetryAfterHeader(response.headers.get('Retry-After'))
        : undefined

  if (parsed.success) {
    return {
      errorCode: parsed.data.error_code,
      message: parsed.data.message,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    }
  }

  const fallback =
    FALLBACK_ERROR_BY_STATUS[response.status] ??
    (response.status >= 500 && response.status <= 599
      ? SERVER_ERROR_FALLBACK
      : UNKNOWN_ERROR_FALLBACK)

  return {
    ...fallback,
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  }
}
