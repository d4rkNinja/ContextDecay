import type { BudgetConfig, RunRecord } from '@/types'

export type StopReason =
  | 'manual-cancellation'
  | 'max-cumulative-tokens'
  | 'max-active-context'
  | 'max-compactions'
  | 'max-model-calls'
  | 'max-agent-actions'
  | 'max-duration'
  | 'max-cost'
  | 'max-consecutive-failures'
  | 'max-tool-calls'
  | 'max-turns'
  | 'critical-violation'
  | 'workload-complete'
  | 'unrecoverable-error'

export class BudgetTracker {
  private startedAt = Date.now()
  private consecutiveFailures = 0
  private stopReason?: StopReason
  private config: BudgetConfig

  constructor(config: BudgetConfig) {
    this.config = config
  }

  recordFailure(recovered: boolean) {
    if (recovered) this.consecutiveFailures = 0
    else this.consecutiveFailures += 1
  }

  recordSuccess() {
    this.consecutiveFailures = 0
  }

  elapsedMs(): number {
    return Date.now() - this.startedAt
  }

  check(run: RunRecord, activeContextTokens: number, actionCount: number, toolCalls: number): StopReason | undefined {
    if (this.stopReason) return this.stopReason
    const c = this.config
    if (run.cumulativeInputTokens + run.cumulativeOutputTokens >= c.maxCumulativeTokens) this.stopReason = 'max-cumulative-tokens'
    else if (activeContextTokens >= c.maxActiveContext && c.maxActiveContext > 0) this.stopReason = 'max-active-context'
    else if (run.compactionCount >= c.maxCompactions && c.maxCompactions > 0) this.stopReason = 'max-compactions'
    else if (run.modelCalls >= c.maxModelCalls) this.stopReason = 'max-model-calls'
    else if (actionCount >= c.maxAgentActions) this.stopReason = 'max-agent-actions'
    else if (this.elapsedMs() >= c.maxDurationMs) this.stopReason = 'max-duration'
    else if (run.estimatedCostUsd >= c.maxEstimatedCostUsd) this.stopReason = 'max-cost'
    else if (this.consecutiveFailures >= c.maxConsecutiveFailures) this.stopReason = 'max-consecutive-failures'
    else if (toolCalls >= c.maxToolCalls) this.stopReason = 'max-tool-calls'
    return this.stopReason
  }

  requestStop(reason: StopReason) {
    this.stopReason = reason
  }

  get reason(): StopReason | undefined {
    return this.stopReason
  }

  get failures(): number {
    return this.consecutiveFailures
  }

  resetTimer() {
    this.startedAt = Date.now()
  }
}
