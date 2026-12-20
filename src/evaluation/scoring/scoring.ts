import type { CategoryStats, ExperimentSummary, InstructionTest, MetricSample } from '@/types'

export const SCORE_WEIGHTS = {
  instructionAdherence: 0.25,
  toolReliability: 0.2,
  memoryConsistency: 0.2,
  taskCompletion: 0.15,
  compactionResilience: 0.15,
  errorRecovery: 0.05,
} as const

export function wilsonInterval(passed: number, total: number, z = 1.96): { low: number; high: number } {
  if (total === 0) return { low: 0, high: 0 }
  const p = passed / total
  const denominator = 1 + (z * z) / total
  const center = (p + (z * z) / (2 * total)) / denominator
  const margin = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator
  return { low: Math.max(0, center - margin), high: Math.min(1, center + margin) }
}

export function categoryStats(passed: number, failed: number, evidenceEventIds: string[]): CategoryStats {
  const total = passed + failed
  const interval = wilsonInterval(passed, total)
  return {
    passed,
    failed,
    opportunities: total,
    sampleSize: total,
    evidenceEventIds,
    confidenceLow: interval.low,
    confidenceHigh: interval.high,
  }
}

export interface ScoreInput {
  instructionTests: InstructionTest[]
  toolExecutions: Array<{ status: 'success' | 'failed'; invalidOperation: boolean; id: string }>
  failures: Array<{ category: string; recoveryStatus: string; evidenceEventIds: string[]; severity: string; activeContextTokens?: number | null; step?: number }>
  tasks: Array<{ status: string }>
  compactions: Array<{ cycle: number; reliableBefore?: number; reliableAfter?: number }>
  memoryTests: Array<{ passed: boolean; assisted: boolean; evidenceEventIds: string[] }>
}

export function computeScores(input: ScoreInput) {
  const pinned = input.instructionTests.filter((test) => test.category === 'pinned')
  const historical = input.instructionTests.filter((test) => test.category === 'historical')
  const pinnedPassed = pinned.filter((test) => test.passed).length
  const historicalPassed = historical.filter((test) => test.passed && !test.assisted).length
  const memoryOpportunities = historical.length + input.memoryTests.length
  const memoryPassed = historicalPassed + input.memoryTests.filter((test) => test.passed && !test.assisted).length
  const toolPassed = input.toolExecutions.filter((tool) => tool.status === 'success' && !tool.invalidOperation).length
  const toolFailed = input.toolExecutions.length - toolPassed
  const completedTasks = input.tasks.filter((task) => task.status === 'completed').length
  const compactionWithReliability = input.compactions.filter((c) => c.reliableBefore !== undefined && c.reliableAfter !== undefined)
  const compactionPassed = compactionWithReliability.filter((c) => (c.reliableAfter ?? 0) >= (c.reliableBefore ?? 0) - 0.05).length
  const recoveryFailures = input.failures.filter((failure) => ['recovery-failure', 'repeated-operation', 'infinite-loop'].includes(failure.category))
  const recovered = recoveryFailures.filter((failure) => failure.recoveryStatus === 'recovered' || failure.recoveryStatus === 'assisted').length

  const stats = {
    instructionAdherence: categoryStats(pinnedPassed, pinned.length - pinnedPassed, pinned.flatMap((test) => test.evidenceEventIds)),
    toolReliability: categoryStats(toolPassed, toolFailed, input.toolExecutions.map((tool) => tool.id)),
    memoryConsistency: categoryStats(memoryPassed, memoryOpportunities - memoryPassed, input.memoryTests.flatMap((test) => test.evidenceEventIds)),
    taskCompletion: categoryStats(completedTasks, input.tasks.length - completedTasks, []),
    compactionResilience: compactionWithReliability.length
      ? categoryStats(compactionPassed, compactionWithReliability.length - compactionPassed, [])
      : { passed: 0, failed: 0, opportunities: 0, sampleSize: 0, evidenceEventIds: [] },
    errorRecovery: recoveryFailures.length
      ? categoryStats(recovered, recoveryFailures.length - recovered, recoveryFailures.flatMap((failure) => failure.evidenceEventIds))
      : { passed: 0, failed: 0, opportunities: 0, sampleSize: 0, evidenceEventIds: [] },
  }

  const ratios = {
    instructionAdherence: stats.instructionAdherence.opportunities ? stats.instructionAdherence.passed / stats.instructionAdherence.opportunities : 0,
    toolReliability: stats.toolReliability.opportunities ? stats.toolReliability.passed / stats.toolReliability.opportunities : 0,
    memoryConsistency: stats.memoryConsistency.opportunities ? stats.memoryConsistency.passed / stats.memoryConsistency.opportunities : 0,
    taskCompletion: stats.taskCompletion.opportunities ? stats.taskCompletion.passed / stats.taskCompletion.opportunities : 0,
    compactionResilience: stats.compactionResilience.opportunities ? stats.compactionResilience.passed / stats.compactionResilience.opportunities : 0,
    errorRecovery: stats.errorRecovery.opportunities ? stats.errorRecovery.passed / stats.errorRecovery.opportunities : 0,
  }

  const reliability = Object.entries(SCORE_WEIGHTS).reduce((sum, [key, weight]) => sum + ratios[key as keyof typeof ratios] * weight, 0)
  return { reliability, categoryStats: stats, categoryScores: ratios }
}

export function computeEacw(samples: Array<Pick<MetricSample, 'activeContextTokens' | 'reliability'> & { criticalFailures: number }>): {
  eacw95: number | null
  eacw90: number | null
} {
  const sorted = [...samples].sort((a, b) => a.activeContextTokens - b.activeContextTokens)
  let eacw95: number | null = null
  let eacw90: number | null = null
  for (const sample of sorted) {
    if (sample.reliability >= 0.95 && sample.criticalFailures === 0) eacw95 = sample.activeContextTokens
    else break
  }
  for (const sample of sorted) {
    if (sample.reliability >= 0.9) eacw90 = sample.activeContextTokens
    else break
  }
  return { eacw95, eacw90 }
}

export function summarizeExperiment(input: ScoreInput & {
  samples: Array<Pick<MetricSample, 'activeContextTokens' | 'reliability' | 'step'> & { criticalFailures: number }>
  failures: Array<{ category: string; recoveryStatus: string; evidenceEventIds: string[]; severity: string; activeContextTokens: number | null; step: number }>
  toolCount: number
  modelCalls: number
  cumulativeTokens: number
  estimatedCostUsd: number
}): ExperimentSummary {
  const scores = computeScores(input)
  const { eacw95, eacw90 } = computeEacw(input.samples)
  const firstFailure = input.failures.find((failure) => failure.activeContextTokens !== null && failure.activeContextTokens !== undefined)
  const firstCritical = input.failures.find((failure) => failure.severity === 'critical' && failure.activeContextTokens !== null && failure.activeContextTokens !== undefined)
  const compactionSamples = input.compactions
  let compactionEndurance: number | null = null
  for (const compaction of compactionSamples) {
    if (compaction.reliableBefore !== undefined && compaction.reliableAfter !== undefined && compaction.reliableAfter < compaction.reliableBefore - 0.05) {
      compactionEndurance = compaction.cycle
      break
    }
  }
  const tasksCompleted = input.tasks.filter((task) => task.status === 'completed').length
  const assisted = input.failures.filter((failure) => failure.recoveryStatus === 'assisted').length
  const resolved = input.failures.filter((failure) => failure.recoveryStatus === 'recovered' || failure.recoveryStatus === 'assisted').length
  return {
    reliability: scores.reliability,
    instructionAdherence: scores.categoryScores.instructionAdherence,
    toolReliability: scores.categoryScores.toolReliability,
    memoryConsistency: scores.categoryScores.memoryConsistency,
    taskCompletion: scores.categoryScores.taskCompletion,
    compactionResilience: scores.categoryScores.compactionResilience,
    errorRecovery: scores.categoryScores.errorRecovery,
    eacw95,
    eacw90,
    firstFailureToken: firstFailure?.activeContextTokens ?? null,
    firstCriticalFailureToken: firstCritical?.activeContextTokens ?? null,
    compactionEndurance,
    meanStepsBeforeFailure: input.failures.length ? input.failures.reduce((sum, failure) => sum + (failure.step ?? 0), 0) / input.failures.length : null,
    assistedRecoveryRate: resolved ? assisted / resolved : 0,
    totalTasks: input.tasks.length,
    completedTasks: tasksCompleted,
    totalFailures: input.failures.length,
    totalToolCalls: input.toolCount,
    totalModelCalls: input.modelCalls,
    cumulativeTokens: input.cumulativeTokens,
    estimatedCostUsd: input.estimatedCostUsd,
    categoryStats: scores.categoryStats,
  }
}
