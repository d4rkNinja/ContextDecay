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
      maxRetries: 0,
      reasoningEffort: 'medium',
      temperature: undefined,
      maxOutputTokens: 4096,
      streaming: true,
      inputPricePerMillion: 0,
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

export function experimentConfigForExport(config: ExperimentConfig): Omit<ExperimentConfig, 'provider'> & { provider: Omit<ExperimentConfig['provider'], 'apiKey'> & { apiKey: string } } {
  return {
    ...config,
    provider: {
      ...config.provider,
      apiKey: '[redacted]',
    },
  }
}

export function estimateCost(inputTokens: number, outputTokens: number, inputPricePerMillion: number, outputPricePerMillion: number): number {
  return (inputTokens / 1_000_000) * inputPricePerMillion + (outputTokens / 1_000_000) * outputPricePerMillion
}
