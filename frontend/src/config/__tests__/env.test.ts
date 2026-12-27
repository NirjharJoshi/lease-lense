import { describe, expect, it } from 'vitest'
import { normalizeTurnstileSiteKey } from '../env'

describe('Turnstile environment configuration', () => {
  it('trims and exposes a configured site key', () => {
    expect(normalizeTurnstileSiteKey('  site-key  ', false)).toBe('site-key')
  })

  it('uses Cloudflare’s always-pass test key in development when unset', () => {
    expect(normalizeTurnstileSiteKey(undefined, true)).toBe('1x00000000000000000000AA')
  })

  it('rejects a missing or blank production site key', () => {
    expect(() => normalizeTurnstileSiteKey(undefined, false)).toThrow()
    expect(() => normalizeTurnstileSiteKey('   ', false)).toThrow()
  })
})
