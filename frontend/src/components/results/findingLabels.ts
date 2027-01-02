import type { ScanReport } from '../../schemas/scanReport'

type Finding = ScanReport['findings'][number]

export const CLAUSE_CATEGORY_LABELS: Record<Finding['clause_category'], string> = {
  lock_in_trap: 'Minimum stay and notice period',
  deposit_refund_terms: 'Deposit return',
  painting_repair_deductions: 'Repairs and deductions',
  notice_period_asymmetry: 'Notice period',
  rent_escalation: 'Rent increases',
  landlord_entry_privacy: 'Privacy and landlord entry',
  society_maintenance_passthrough: 'Maintenance charges',
  major_structural_repairs: 'Major repairs',
  subletting_guest_restrictions: 'Guests and subletting',
  unilateral_eviction_forfeiture: 'When the landlord can end the lease or keep money',
  fixture_inventory_gap: 'List of items included in the home',
  other_unfair_clause: 'Other term to review',
}
