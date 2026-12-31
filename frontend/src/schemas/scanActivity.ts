import { z } from 'zod'
import { HttpErrorCodeSchema } from './httpErrors'
import { SseErrorCodeSchema, SsePageDecisionSchema } from './sseEvents'

export const SCAN_ACTIVITY_STORAGE_KEY = 'rrs_scan_activity_v1'

export const ScanActivityStatusSchema = z.enum([
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
])

export const ScanActivityErrorCodeSchema = z.union([
  SseErrorCodeSchema,
  HttpErrorCodeSchema,
  z.literal('UNKNOWN_HTTP_ERROR'),
])

const OccurredAtSchema = z.iso.datetime({ offset: true, local: true })

export const ScanActivityEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('started'), occurred_at: OccurredAtSchema }),
  z.strictObject({
    type: z.literal('queued'),
    occurred_at: OccurredAtSchema,
    wait_timeout_seconds: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal('validating'),
    occurred_at: OccurredAtSchema,
    total_pages: z.number().int().min(1).max(15),
  }),
  z.strictObject({
    type: z.literal('extracting'),
    occurred_at: OccurredAtSchema,
    pages_processed: z.number().int().min(1).max(15),
    text_pages: z.number().int().min(0).max(15),
    vision_pages: z.number().int().min(0).max(15),
  }),
  z.strictObject({
    type: z.literal('triaging_pages'),
    occurred_at: OccurredAtSchema,
    valid_pages: z.number().int().min(0).max(15),
    skipped_pages: z.number().int().min(0).max(15),
    page_decisions: z.array(SsePageDecisionSchema).max(15),
  }),
  z.strictObject({ type: z.literal('analyzing_clauses'), occurred_at: OccurredAtSchema }),
  z.strictObject({ type: z.literal('verifying_quotes'), occurred_at: OccurredAtSchema }),
  z.strictObject({
    type: z.literal('completed'),
    occurred_at: OccurredAtSchema,
    findings_count: z.number().int().min(0).max(12),
  }),
  z.strictObject({
    type: z.literal('failed'),
    occurred_at: OccurredAtSchema,
    error_code: ScanActivityErrorCodeSchema,
    retryable: z.boolean(),
  }),
  z.strictObject({ type: z.literal('cancelled'), occurred_at: OccurredAtSchema }),
  z.strictObject({ type: z.literal('interrupted'), occurred_at: OccurredAtSchema }),
])

export const ScanActivityRecordSchema = z.strictObject({
  schema_version: z.literal('1.0.0'),
  status: ScanActivityStatusSchema,
  updated_at: OccurredAtSchema,
  events: z.array(ScanActivityEventSchema).max(32),
})

export type ScanActivityStatus = z.infer<typeof ScanActivityStatusSchema>
export type ScanActivityErrorCode = z.infer<typeof ScanActivityErrorCodeSchema>
export type ScanActivityEvent = z.infer<typeof ScanActivityEventSchema>
export type ScanActivityRecord = z.infer<typeof ScanActivityRecordSchema>
