import { z } from 'zod'
import { API_BASE_URL } from '../config/env'

const concurrencySchema = z
  .object({
    max_concurrent_scans: z.number().int().positive(),
    active_scans: z.number().int().nonnegative(),
  })
  .strict()

export const healthResponseSchema = z
  .object({
    status: z.literal('ok'),
    service: z.literal('rent-redflag-scanner-api'),
    schema_version: z.string().min(1),
    rulebook_id: z.string().min(1),
    rulebook_version: z.string().min(1),
    concurrency: concurrencySchema,
  })
  .strict()

export type HealthResponse = z.infer<typeof healthResponseSchema>

export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const response = await fetch(`${API_BASE_URL}/api/health`, {
    method: 'GET',
    credentials: 'omit',
    signal,
  })

  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`)
  }

  const body: unknown = await response.json()
  return healthResponseSchema.parse(body)
}
