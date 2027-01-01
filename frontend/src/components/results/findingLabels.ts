import type { ScanReport } from '../../schemas/scanReport'

type Finding = ScanReport['findings'][number]

export const CLAUSE_CATEGORY_LABELS: Record<Finding['clause_category'], string> = {
  lock_in_trap: 'Lock-in period',
  deposit_refund_terms: 'Deposit refund',
  painting_repair_deductions: 'Repairs and deductions',
  notice_period_asymmetry: 'Notice period',
  rent_escalation: 'Rent increases',
  landlord_entry_privacy: 'Privacy and landlord entry',
  society_maintenance_passthrough: 'Maintenance charges',
  major_structural_repairs: 'Major repairs',
  subletting_guest_restrictions: 'Guests and subletting',
  unilateral_eviction_forfeiture: 'Eviction and forfeiture',
  fixture_inventory_gap: 'Fixture inventory',
  other_unfair_clause: 'Other clause',
}
