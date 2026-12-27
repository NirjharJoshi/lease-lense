import {
  ScanReportSchema,
  SESSION_STORAGE_REPORT_KEY,
  type ScanReport,
} from '../schemas/scanReport'

export const ACTIVE_REPORT_STORAGE_KEY = SESSION_STORAGE_REPORT_KEY

function isQuotaExceededError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED')
  )
}

export function saveActiveReport(report: ScanReport): boolean {
  const validatedReport = ScanReportSchema.parse(report)

  try {
    window.sessionStorage.setItem(ACTIVE_REPORT_STORAGE_KEY, JSON.stringify(validatedReport))
    return true
  } catch (error) {
    if (isQuotaExceededError(error)) return false
    throw error
  }
}

export function loadActiveReport(): ScanReport | null {
  const serializedReport = window.sessionStorage.getItem(ACTIVE_REPORT_STORAGE_KEY)
  if (serializedReport === null) return null

  let payload: unknown
  try {
    payload = JSON.parse(serializedReport) as unknown
  } catch {
    window.sessionStorage.removeItem(ACTIVE_REPORT_STORAGE_KEY)
    return null
  }

  const result = ScanReportSchema.safeParse(payload)
  if (!result.success) {
    window.sessionStorage.removeItem(ACTIVE_REPORT_STORAGE_KEY)
    return null
  }

  return result.data
}

export function clearActiveReport(): void {
  window.sessionStorage.removeItem(ACTIVE_REPORT_STORAGE_KEY)
}

export function exportReportJson(report: ScanReport): void {
  const validatedReport = ScanReportSchema.parse(report)
  const blob = new Blob([JSON.stringify(validatedReport, null, 2)], {
    type: 'application/json',
  })
  const objectUrl = URL.createObjectURL(blob)
  let anchor: HTMLAnchorElement | undefined

  try {
    anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = `rent-scan-${validatedReport.scan_id.slice(0, 8)}.json`
    document.body.appendChild(anchor)
    anchor.click()
  } finally {
    try {
      anchor?.remove()
    } finally {
      URL.revokeObjectURL(objectUrl)
    }
  }
}
