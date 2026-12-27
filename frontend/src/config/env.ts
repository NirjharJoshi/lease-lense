const DEFAULT_API_BASE_URL = 'http://localhost:8000'

export function normalizeApiBaseUrl(value: string | undefined): string {
  const trimmedValue = value?.trim()
  return (trimmedValue || DEFAULT_API_BASE_URL).replace(/\/+$/, '')
}

export const API_BASE_URL = normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL)
