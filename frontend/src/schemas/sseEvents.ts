import { z } from 'zod'
import { ScanReportSchema, SkipReasonSchema, SkippedPageSchema } from './scanReport'

export const SseErrorCodeSchema = z.enum([
  'QUEUE_TIMEOUT',
  'PDF_CORRUPT_OR_ENCRYPTED',
  'NO_VALID_ENGLISH_LEASE_PAGES',
  'LLM_PROVIDER_UNAVAILABLE',
  'ANALYSIS_SCHEMA_ERROR',
  'INTERNAL_ERROR',
])

export const SseQueuedEventSchema = z.strictObject({
  stage: z.literal('queued'),
  message: z.string().min(1),
  wait_timeout_seconds: z.number().int().positive(),
})

export const SseValidatingEventSchema = z.strictObject({
  stage: z.literal('validating'),
  message: z.string().min(1),
  total_pages: z.number().int().min(1).max(15),
})

export const SseExtractingEventSchema = z.strictObject({
  stage: z.literal('extracting'),
  message: z.string().min(1),
  pages_processed: z.number().int().min(1).max(15),
  text_pages: z.number().int().min(0).max(15),
  vision_pages: z.number().int().min(0).max(15),
})

export const SsePageDecisionSchema = z
  .strictObject({
    page_number: z.number().int().min(1).max(15),
    outcome: z.enum(['kept', 'skipped']),
    reason: SkipReasonSchema.nullable(),
  })
  .superRefine((decision, context) => {
    if (decision.outcome === 'kept' && decision.reason !== null) {
      context.addIssue({ code: 'custom', message: 'Kept pages cannot have a skip reason.' })
    }
    if (decision.outcome === 'skipped' && decision.reason === null) {
      context.addIssue({ code: 'custom', message: 'Skipped pages need a fixed reason.' })
    }
  })

export const SseTriagingPagesEventSchema = z
  .strictObject({
    stage: z.literal('triaging_pages'),
    message: z.string().min(1),
    valid_pages: z.number().int().min(0).max(15),
    skipped_pages: z.number().int().min(0).max(15),
    page_decisions: z.array(SsePageDecisionSchema).max(15),
  })
  .superRefine((event, context) => {
    const pageNumbers = event.page_decisions.map((decision) => decision.page_number)
    if (new Set(pageNumbers).size !== pageNumbers.length) {
      context.addIssue({ code: 'custom', message: 'Page decisions must be unique.' })
    }
    if (
      event.page_decisions.filter((decision) => decision.outcome === 'kept').length !==
      event.valid_pages
    ) {
      context.addIssue({ code: 'custom', message: 'Kept page count does not match valid_pages.' })
    }
    if (
      event.page_decisions.filter((decision) => decision.outcome === 'skipped').length !==
      event.skipped_pages
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Skipped page count does not match skipped_pages.',
      })
    }
  })

export const SseAnalyzingClausesEventSchema = z.strictObject({
  stage: z.literal('analyzing_clauses'),
  message: z.string().min(1),
})

export const SseVerifyingQuotesEventSchema = z.strictObject({
  stage: z.literal('verifying_quotes'),
  message: z.string().min(1),
})

// The terminal done payload is the canonical ScanReport contract.
export const SseDoneEventSchema = ScanReportSchema

export const SseErrorEventSchema = z.strictObject({
  error_code: SseErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  skipped_pages: z.array(SkippedPageSchema).nullable().default(null),
})

export const SseEventSchema = z.union([
  SseQueuedEventSchema,
  SseValidatingEventSchema,
  SseExtractingEventSchema,
  SseTriagingPagesEventSchema,
  SseAnalyzingClausesEventSchema,
  SseVerifyingQuotesEventSchema,
  SseDoneEventSchema,
  SseErrorEventSchema,
])

export type SseErrorCode = z.infer<typeof SseErrorCodeSchema>
export type SseQueuedEvent = z.infer<typeof SseQueuedEventSchema>
export type SseValidatingEvent = z.infer<typeof SseValidatingEventSchema>
export type SseExtractingEvent = z.infer<typeof SseExtractingEventSchema>
export type SsePageDecision = z.infer<typeof SsePageDecisionSchema>
export type SseTriagingPagesEvent = z.infer<typeof SseTriagingPagesEventSchema>
export type SseAnalyzingClausesEvent = z.infer<typeof SseAnalyzingClausesEventSchema>
export type SseVerifyingQuotesEvent = z.infer<typeof SseVerifyingQuotesEventSchema>
export type SseDoneEvent = z.infer<typeof SseDoneEventSchema>
export type SseErrorEvent = z.infer<typeof SseErrorEventSchema>
export type SseEvent = z.infer<typeof SseEventSchema>
