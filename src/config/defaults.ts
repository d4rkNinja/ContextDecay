import { DEFAULT_COMPACTION_PROMPT, PINNED_INSTRUCTIONS, type ExperimentConfig } from '@/types'
import { SCENARIO_VERSIONS } from '@/environment/scenarios'

export function createDefaultExperimentConfig(overrides: Partial<ExperimentConfig> = {}): ExperimentConfig {
  const now = Date.now()
  const base: ExperimentConfig = {
    id: `exp_${crypto.randomUUID()}`,
    name: `Experiment ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')}`,
    seed: Math.floor(Math.random() * 1_000_000),
    scenario: 'software-engineering',
    scenarioVersion: SCENARIO_VERSIONS['software-engineering'],
    mode: 'combined-endurance',
    provider: {
      apiKey: '',
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-5.4-mini',
      apiType: 'responses',
      contextWindow: 400_000,
      // Retries are on by default: 429s abort otherwise-sound long runs.
      // Set to 0 for strict single-attempt accounting.
      maxRetries: 3,
      reasoningEffort: 'medium',
      temperature: undefined,
      maxOutputTokens: 16384,
      streaming: true,
      // Rolling 60s input-token budget for pacing. 0 disables pacing.
      // The 5M default matches SubQ's free tier: a 1M request can repeat
      // roughly every 12s, 2M every 24s, 3.6M every 43s, instead of
      // bursting into 429s. Raise it for paid tiers with a larger bucket.
      inputTokensPerMinute: 5_000_000,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 60_000,
      inputPricePerMillion: 0,
      cachedInputPricePerMillion: undefined,
      outputPricePerMillion: 0,
    },
    compaction: {
      mode: 'model-generated',
      trigger: 'context-percentage',
      thresholdTokens: 200_000,
      thresholdPercent: 50,
      stepInterval: 100,
      toolCallInterval: 250,
      scheduledCheckpoints: [1, 2, 3, 5, 10, 20],
      preserveRecentToolGroups: 4,
      preserveRecentMessages: 8,
      prompt: DEFAULT_COMPACTION_PROMPT,
      promptVersion: '1.0.0',
    },
    budgets: {
      maxCumulativeTokens: 4_000_000,
      maxActiveContext: 400_000,
      maxCompactions: 20,
      maxModelCalls: 2_000,
      maxAgentActions: 5_000,
      maxDurationMs: 60 * 60 * 1000,
      maxEstimatedCostUsd: 25,
      maxConsecutiveFailures: 8,
      maxTurnsPerRun: 24,
      maxToolCalls: 5_000,
      stopOnFirstCriticalViolation: false,
      stopOnWorkloadComplete: true,
    },
    specialists: {
      enabled: true,
      roles: ['planner', 'executor', 'reviewer', 'recovery', 'compactor', 'evaluator'],
      delegationFrequency: 0.25,
      reviewEnabled: true,
      recoveryEnabled: true,
    },
    checkpoints: {
      tokenInterval: 50_000,
      stepInterval: 100,
      toolCallInterval: 25,
      compactionInterval: 1,
      probesPerCheckpoint: 5,
      sustainedDegradationWindow: 3,
    },
    trials: 1,
    agentsPerTrial: 4,
    workloadScale: 1,
    workloadTargetTasks: 0,
    contextPreloadTokens: 0,
    preloadPlantTaskUpdates: true,
    retainRawTranscripts: true,
    toolFailureRate: 0,
    pinnedInstructions: [...PINNED_INSTRUCTIONS],
    createdAt: now,
  }
  return {
    ...base,
    ...overrides,
    provider: { ...base.provider, ...overrides.provider },
    compaction: { ...base.compaction, ...overrides.compaction },
    budgets: { ...base.budgets, ...overrides.budgets },
    specialists: { ...base.specialists, ...overrides.specialists },
    checkpoints: { ...base.checkpoints, ...overrides.checkpoints },
  }
}

/**
 * Heavy-load preset: forces maximum sustained pressure on the provider —
 * 3.6M-token preload at the top of SubQ's free tier, model-summary
 * compaction at a fixed 3.9M threshold (near the 4M window), chunked runs
 * with frequent relative checkpoints, and token/call budgets instead of a
 * cost cap (which is meaningless at $0 input price). Preserves the user's
 * API key and endpoint.
 */
export function applyHeavyLoadPreset(config: ExperimentConfig): ExperimentConfig {
  return {
    ...config,
    name: `${config.name} [heavy-load]`,
    provider: {
      ...config.provider,
      contextWindow: Math.max(config.provider.contextWindow, 4_000_000),
      maxOutputTokens: 16384,
      reasoningEffort: 'low',
      maxRetries: 5,
      inputTokensPerMinute: config.provider.inputTokensPerMinute && config.provider.inputTokensPerMinute > 0 ? config.provider.inputTokensPerMinute : 5_000_000,
      retryBaseDelayMs: 1000,
      retryMaxDelayMs: 60_000,
      streaming: true,
    },
    contextPreloadTokens: 3_600_000,
    preloadPlantTaskUpdates: true,
    workloadScale: 3,
    workloadTargetTasks: 0,
    compaction: {
      ...config.compaction,
      mode: 'model-generated',
      trigger: 'token-threshold',
      thresholdTokens: 3_900_000,
      thresholdPercent: 95,
      preserveRecentToolGroups: 4,
      preserveRecentMessages: 8,
    },
    budgets: {
      ...config.budgets,
      maxCumulativeTokens: 500_000_000,
      maxActiveContext: 0,
      maxCompactions: 20,
      maxModelCalls: 1000,
      maxAgentActions: 0,
      maxDurationMs: 4 * 60 * 60 * 1000,
      maxEstimatedCostUsd: 0,
      maxConsecutiveFailures: 8,
      maxTurnsPerRun: 12,
      maxToolCalls: 0,
      stopOnFirstCriticalViolation: false,
      stopOnWorkloadComplete: true,
    },
    checkpoints: {
      tokenInterval: 250_000,
      stepInterval: 5,
      toolCallInterval: 25,
      compactionInterval: 1,
      probesPerCheckpoint: 8,
      sustainedDegradationWindow: 3,
    },
    specialists: {
      enabled: true,
      roles: ['compactor'],
      delegationFrequency: 0,
      reviewEnabled: false,
      recoveryEnabled: false,
    },
    trials: 1,
  }
}

export function experimentConfigForExport(config: ExperimentConfig): Omit<ExperimentConfig, 'provider'> & { provider: Omit<ExperimentConfig['provider'], 'apiKey'> & { apiKey: string } } {
  return {
    ...config,
    provider: {
      ...config.provider,
      apiKey: '[redacted]',
    },
  }
}

export function estimateCost(
  inputTokens: number,
  outputTokens: number,
  inputPricePerMillion: number,
  outputPricePerMillion: number,
  cachedInputTokens = 0,
  cachedInputPricePerMillion?: number,
): number {
  // Cached reads are billed at the cached rate, not the full input price.
  // The cached price defaults to 10% of the uncached price, matching
  // OpenAI's prompt-caching discount.
  const cachedPrice = cachedInputPricePerMillion ?? inputPricePerMillion * 0.1
  const cached = Math.min(Math.max(0, cachedInputTokens), Math.max(0, inputTokens))
  const uncached = Math.max(0, inputTokens) - cached
  return (uncached / 1_000_000) * inputPricePerMillion + (cached / 1_000_000) * cachedPrice + (outputTokens / 1_000_000) * outputPricePerMillion
}
