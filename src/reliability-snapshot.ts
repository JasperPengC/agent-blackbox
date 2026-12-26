import type { ReliabilityReport } from './reliability.ts'
import { toReliabilitySnapshot as projectSnapshot } from '../web/reliability-comparison.js'
import type { ReliabilitySnapshot } from '../web/reliability-comparison.js'

export { compareReliabilitySnapshots, parseReliabilitySnapshot } from '../web/reliability-comparison.js'
export type { ReliabilitySnapshot, ReliabilitySnapshotPattern, ReliabilitySnapshotCoverage, ReliabilityComparison, ReliabilityComparisonPattern, ReliabilityChange } from '../web/reliability-comparison.js'

export function toReliabilitySnapshot(report: ReliabilityReport): ReliabilitySnapshot {
  return projectSnapshot(report)
}
