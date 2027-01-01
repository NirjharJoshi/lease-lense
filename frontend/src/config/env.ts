import { z } from 'zod'

const DEFAULT_API_BASE_URL = 'http://localhost:8000'
const DEFAULT_DEV_TURNSTILE_SITE_KEY = '1x00000000000000000000AA'
const TurnstileSiteKeySchema = z.string().trim().min(1)

export function normalizeApiBaseUrl(
  value: string | undefined,
  isDevelopment = import.meta.env.DEV,
): string {
  const trimmedValue = value?.trim()
  if (trimmedValue) return trimmedValue.replace(/\/+$/, '')
  if (isDevelopment) return DEFAULT_API_BASE_URL
  throw new Error('VITE_API_BASE_URL must be configured for production builds')
}

export function normalizeTurnstileSiteKey(
  value: string | undefined,
  isDevelopment = import.meta.env.DEV,
): string {
  const trimmedValue = value?.trim()
  const siteKey = trimmedValue || (isDevelopment ? DEFAULT_DEV_TURNSTILE_SITE_KEY : undefined)
  return TurnstileSiteKeySchema.parse(siteKey)
}

export const API_BASE_URL = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL)
export const TURNSTILE_SITE_KEY = normalizeTurnstileSiteKey(import.meta.env.VITE_TURNSTILE_SITE_KEY)
