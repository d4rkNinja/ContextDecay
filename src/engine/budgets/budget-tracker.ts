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
    // Every limit treats 0 as unlimited so an endurance run can be configured
    // without artificial caps.
    if (c.maxCumulativeTokens > 0 && run.cumulativeInputTokens + run.cumulativeOutputTokens >= c.maxCumulativeTokens) this.stopReason = 'max-cumulative-tokens'
    else if (c.maxActiveContext > 0 && activeContextTokens >= c.maxActiveContext) this.stopReason = 'max-active-context'
    else if (c.maxCompactions > 0 && run.compactionCount >= c.maxCompactions) this.stopReason = 'max-compactions'
    else if (c.maxModelCalls > 0 && run.modelCalls >= c.maxModelCalls) this.stopReason = 'max-model-calls'
    else if (c.maxAgentActions > 0 && actionCount >= c.maxAgentActions) this.stopReason = 'max-agent-actions'
    else if (c.maxDurationMs > 0 && this.elapsedMs() >= c.maxDurationMs) this.stopReason = 'max-duration'
    else if (c.maxEstimatedCostUsd > 0 && run.estimatedCostUsd >= c.maxEstimatedCostUsd) this.stopReason = 'max-cost'
    else if (c.maxConsecutiveFailures > 0 && this.consecutiveFailures >= c.maxConsecutiveFailures) this.stopReason = 'max-consecutive-failures'
    else if (c.maxToolCalls > 0 && toolCalls >= c.maxToolCalls) this.stopReason = 'max-tool-calls'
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
