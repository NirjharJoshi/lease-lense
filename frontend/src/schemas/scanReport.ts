import { z } from 'zod'

export const SESSION_STORAGE_REPORT_KEY = 'rrs_active_report_v1'

export const SeveritySchema = z.enum(['High', 'Medium', 'Low'])
export const FindingTypeSchema = z.enum(['red_flag', 'missing_clause'])
export const QuoteStatusSchema = z.enum([
  'verified',
  'unverified',
  'visual_unverified',
  'not_applicable',
])
export const ClauseCategorySchema = z.enum([
  'lock_in_trap',
  'deposit_refund_terms',
  'painting_repair_deductions',
  'notice_period_asymmetry',
  'rent_escalation',
  'landlord_entry_privacy',
  'society_maintenance_passthrough',
  'major_structural_repairs',
  'subletting_guest_restrictions',
  'unilateral_eviction_forfeiture',
  'fixture_inventory_gap',
  'other_unfair_clause',
])
export const SkipReasonSchema = z.enum(['non_english', 'irrelevant_junk', 'unreadable_blurry'])

export const SkippedPageSchema = z.strictObject({
  page_number: z.number().int().min(1).max(15),
  reason: SkipReasonSchema,
  note: z.string().min(1).max(160),
})

export const HandwritingWarningSchema = z.strictObject({
  page_number: z.number().int().min(1).max(15),
  warning_type: z.enum(['handwritten_margin_note', 'strikethrough_edit', 'pdf_annotation']),
  note: z.string().min(1).max(200),
})

export const SourceReferenceSchema = z.strictObject({
  page_number: z.number().int().min(1).max(15).nullable().optional(),
  clause_label: z.string().max(64).nullable().optional(),
  verbatim_quote: z.string().max(600).nullable().optional(),
})

export const FindingSchema = z
  .strictObject({
    finding_id: z.string().regex(/^F\d{2}$/),
    finding_type: FindingTypeSchema,
    clause_category: ClauseCategorySchema,
    severity: SeveritySchema,
    title: z.string().min(5).max(110),
    plain_english_impact: z.string().min(15).max(450),
    source_ref: SourceReferenceSchema,
    quote_status: QuoteStatusSchema,
    match_score: z.number().int().min(0).max(100).nullable().optional(),
  })
  .superRefine((finding, context) => {
    if (finding.finding_type === 'missing_clause') {
      if (finding.quote_status !== 'not_applicable') {
        context.addIssue({
          code: 'custom',
          message: "missing_clause must use quote_status='not_applicable'",
          path: ['quote_status'],
        })
      }
    } else if (finding.source_ref.page_number == null || !finding.source_ref.verbatim_quote) {
      context.addIssue({
        code: 'custom',
        message: 'red_flag requires page_number and verbatim_quote',
        path: ['source_ref'],
      })
    }
  })

export const NegotiationEditSchema = z.strictObject({
  finding_id: z.string().regex(/^F\d{2}$/),
  priority_rank: z.number().int().min(1).max(4),
  clause_category: ClauseCategorySchema,
  original_clause: z.string().min(3).max(600),
  suggested_clause: z.string().min(15).max(700),
  short_rationale: z.string().min(10).max(240),
})

export const EmailDraftSchema = z.strictObject({
  subject: z.string().min(5).max(140),
  body: z.string().min(30).max(2500),
})

export const ToneDraftPairSchema = z.strictObject({
  soft: z.string().min(30).max(1800),
  firm: z.string().min(30).max(1800),
})

export const EmailTonePairSchema = z.strictObject({
  soft: EmailDraftSchema,
  firm: EmailDraftSchema,
})

export const OutreachDraftsSchema = z.strictObject({
  whatsapp: ToneDraftPairSchema,
  email: EmailTonePairSchema,
})

export const PageSummarySchema = z.strictObject({
  total_uploaded: z.number().int().min(1).max(15),
  analyzed_lease_pages: z.number().int().min(1).max(15),
  digital_text_pages: z.number().int().min(0).max(15),
  vision_image_pages: z.number().int().min(0).max(15),
  client_redacted_pages: z.number().int().min(0).max(15),
  skipped_pages_count: z.number().int().min(0).max(14),
})

export const ScanReportSchema = z.strictObject({
  schema_version: z.literal('1.0.0').default('1.0.0'),
  scan_id: z.guid(),
  scanned_at: z.iso.datetime({ offset: true, local: true }),
  rulebook_id: z.string().default('in_residential_11m_v1'),
  rulebook_version: z.string().default('1.0.0'),
  overall_confidence: z.enum(['high', 'medium', 'low']),
  page_summary: PageSummarySchema,
  skipped_pages: z.array(SkippedPageSchema).default([]),
  handwriting_warnings: z.array(HandwritingWarningSchema).default([]),
  findings: z.array(FindingSchema).max(12).default([]),
  negotiation_edits: z.array(NegotiationEditSchema).max(4).default([]),
  outreach_drafts: OutreachDraftsSchema.nullable().default(null),
  pii_redactions_applied: z.number().int().min(0),
  legal_disclaimer: z
    .string()
    .default(
      'Informational review only, not legal advice. Verify flagged clauses against your original signed agreement and consult a qualified advocate for binding legal guidance.',
    ),
})

export type ScanReport = z.infer<typeof ScanReportSchema>
