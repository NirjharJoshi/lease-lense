import { describe, expect, it } from 'vitest'
import { HttpErrorSchema, normalizeHttpError, parseRetryAfterHeader } from '../httpErrors'

const HTTP_ERROR_CODES = [
  'INVALID_REQUEST',
  'TURNSTILE_FAILED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'PAGE_LIMIT_EXCEEDED',
  'RATE_LIMIT_EXCEEDED',
] as const

describe('pre-stream HTTP error contract', () => {
  it('parses each documented pre-stream error code and rejects unknown fields', () => {
    for (const errorCode of HTTP_ERROR_CODES) {
      expect(
        HttpErrorSchema.safeParse({
          error_code: errorCode,
          message: 'A safe error message.',
        }).success,
      ).toBe(true)
    }

    expect(
      HttpErrorSchema.safeParse({
        error_code: 'INVALID_REQUEST',
        message: 'Invalid request.',
        debug: 'internal detail',
      }).success,
    ).toBe(false)
  })

  it('uses the Retry-After header when a 429 payload omits retry_after_seconds', async () => {
    const response = new Response(
      JSON.stringify({
        error_code: 'RATE_LIMIT_EXCEEDED',
        message: 'Daily scan limit reached.',
      }),
      {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '72' },
      },
    )

    await expect(normalizeHttpError(response)).resolves.toEqual({
      errorCode: 'RATE_LIMIT_EXCEEDED',
      message: 'Daily scan limit reached.',
      retryAfterSeconds: 72,
    })
  })

  it('accepts only safe integer delta-seconds in Retry-After', () => {
    expect(parseRetryAfterHeader('0')).toBe(0)
    expect(parseRetryAfterHeader(' 72 ')).toBe(72)
    expect(parseRetryAfterHeader('Wed, 21 Oct 2015 07:28:00 GMT')).toBeUndefined()
    expect(parseRetryAfterHeader('')).toBeUndefined()
    expect(parseRetryAfterHeader('9007199254740992')).toBeUndefined()
  })

  it('returns safe generic text for a non-JSON 5xx proxy response', async () => {
    const response = new Response('<html>Upstream secret diagnostic</html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    })

    const error = await normalizeHttpError(response)

    expect(error).toEqual({
      errorCode: 'INTERNAL_ERROR',
      message: 'The scan service is temporarily unavailable. Please try again later.',
    })
    expect(error.message).not.toContain('Upstream')
    expect(error.message).not.toContain('diagnostic')
  })
})
