import type { ParseIssue } from './ndjson.ts'
import type { Event } from './schema.ts'

export type Diagnostics = {
  /** 原生适配器未计量丢弃/降级行，不能推断为零。 */
  skippedLines: number | null
  salvagedLines: number | null
  rawEvents: number
  truncatedEvents: number
  issues: ParseIssue[]
}

export function createDiagnostics(measured = true): Diagnostics {
  return { skippedLines: measured ? 0 : null, salvagedLines: measured ? 0 : null, rawEvents: 0, truncatedEvents: 0, issues: [] }
}

export function countRawEvents(diagnostics: Diagnostics, events: Event[]): void {
  for (const event of events) {
    if (event.kind !== 'raw') continue
    diagnostics.rawEvents++
    if (event.data['truncated'] === true) diagnostics.truncatedEvents++
  }
}

/** 缓存不能把缺失诊断猜成零；未知行计量必须保持 null。 */
export function validDiagnostics(value: unknown): value is Diagnostics {
  if (typeof value !== 'object' || value === null) return false
  const d = value as Diagnostics
  const count = (v: unknown): boolean => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
  return (
    (d.skippedLines === null || count(d.skippedLines)) &&
    (d.salvagedLines === null || count(d.salvagedLines)) &&
    count(d.rawEvents) && count(d.truncatedEvents) &&
    Array.isArray(d.issues) && d.issues.length <= 20 &&
    d.issues.every((issue) => issue !== null && typeof issue === 'object' && count(issue.line) && issue.line > 0 && typeof issue.error === 'string')
  )
}
