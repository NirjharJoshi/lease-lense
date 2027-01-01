import { describe, expect, it } from 'vitest'
import { normalizeApiBaseUrl, normalizeTurnstileSiteKey } from '../env'

describe('API URL environment configuration', () => {
  it('trims the configured URL and removes trailing slashes', () => {
    expect(normalizeApiBaseUrl('  https://api.example.test///  ')).toBe('https://api.example.test')
  })

  it('uses the local backend URL when unset in development', () => {
    expect(normalizeApiBaseUrl(undefined, true)).toBe('http://localhost:8000')
  })

  it('requires an environment URL in production', () => {
    expect(() => normalizeApiBaseUrl(undefined, false)).toThrow(/VITE_API_BASE_URL/)
  })
})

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
