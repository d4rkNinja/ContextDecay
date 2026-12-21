import type { RunRecord } from '@/types'

export interface UsageDelta {
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  totalTokens: number
}

export interface AgentUsage {
  agentId: string
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  requests: number
}

export class TokenTracker {
  private cumulativeInput = 0
  private cumulativeOutput = 0
  private cachedInput = 0
  private reasoning = 0
  private modelCalls = 0
  private estimatedCostUsd = 0
  private activeContext = 0
  private activeContextEstimated = true
  private perAgent = new Map<string, AgentUsage>()
  private pricePerMillionInput: number
  private pricePerMillionCachedInput: number
  private pricePerMillionOutput: number

  constructor(options: { inputPricePerMillion?: number; cachedInputPricePerMillion?: number; outputPricePerMillion?: number } = {}) {
    this.pricePerMillionInput = options.inputPricePerMillion ?? 0
    // Cached reads bill at the cached rate (10% of the input price by
    // default), not the full uncached price. Billing every input token at
    // the full rate overstates multi-turn cost by 5x-10x once the prefix
    // cache is warm.
    this.pricePerMillionCachedInput = options.cachedInputPricePerMillion ?? this.pricePerMillionInput * 0.1
    this.pricePerMillionOutput = options.outputPricePerMillion ?? 0
  }

  recordUsage(agentId: string, delta: UsageDelta) {
    this.cumulativeInput += delta.inputTokens
    this.cumulativeOutput += delta.outputTokens
    this.cachedInput += delta.cachedInputTokens
    this.reasoning += delta.reasoningTokens
    this.modelCalls += 1
    const cached = Math.min(Math.max(0, delta.cachedInputTokens), Math.max(0, delta.inputTokens))
    const uncached = Math.max(0, delta.inputTokens) - cached
    this.estimatedCostUsd += (uncached / 1_000_000) * this.pricePerMillionInput
    this.estimatedCostUsd += (cached / 1_000_000) * this.pricePerMillionCachedInput
    this.estimatedCostUsd += (delta.outputTokens / 1_000_000) * this.pricePerMillionOutput
    const agent = this.perAgent.get(agentId) ?? {
      agentId,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      requests: 0,
    }
    agent.inputTokens += delta.inputTokens
    agent.outputTokens += delta.outputTokens
    agent.cachedInputTokens += delta.cachedInputTokens
    agent.reasoningTokens += delta.reasoningTokens
    agent.requests += 1
    this.perAgent.set(agentId, agent)
  }

  setActiveContext(tokens: number, estimated: boolean) {
    this.activeContext = tokens
    this.activeContextEstimated = estimated
  }

  snapshot() {
    return {
      cumulativeInput: this.cumulativeInput,
      cumulativeOutput: this.cumulativeOutput,
      cumulativeTotal: this.cumulativeInput + this.cumulativeOutput,
      cachedInput: this.cachedInput,
      reasoning: this.reasoning,
      modelCalls: this.modelCalls,
      estimatedCostUsd: this.estimatedCostUsd,
      activeContext: this.activeContext,
      activeContextEstimated: this.activeContextEstimated,
      perAgent: [...this.perAgent.values()],
    }
  }

  applyToRun(run: RunRecord) {
    run.cumulativeInputTokens = this.cumulativeInput
    run.cumulativeOutputTokens = this.cumulativeOutput
    run.cachedInputTokens = this.cachedInput
    run.reasoningTokens = this.reasoning
    run.modelCalls = this.modelCalls
    run.estimatedCostUsd = this.estimatedCostUsd
  }

  restore(run: RunRecord) {
    this.cumulativeInput = run.cumulativeInputTokens
    this.cumulativeOutput = run.cumulativeOutputTokens
    this.cachedInput = run.cachedInputTokens
    this.reasoning = run.reasoningTokens
    this.modelCalls = run.modelCalls
    this.estimatedCostUsd = run.estimatedCostUsd
  }
}
