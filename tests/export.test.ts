import { beforeEach, describe, expect, it } from 'vitest'
import { db } from '@/storage/db'
import { buildExport } from '@/reports/export'
import { createDefaultExperimentConfig } from '@/config/defaults'
import type { BenchmarkEvent, BenchmarkFailure, CompactionSnapshot, ExperimentRecord, ExperimentSummary, InstructionTest, MetricSample } from '@/types'

const EXPERIMENT_ID = 'exp-export-test'
const SECRET = 'sk-super-secret-key-1234567890'

function summary(): ExperimentSummary {
  return {
    reliability: 0.82,
    instructionAdherence: 0.9,
    toolReliability: 0.8,
    memoryConsistency: 0.75,
    taskCompletion: 0.5,
    compactionResilience: 0.66,
    errorRecovery: 0.5,
    eacw95: 64_000,
    eacw90: 128_000,
    firstFailureToken: 32_000,
    firstCriticalFailureToken: 256_000,
    compactionEndurance: 3,
    meanStepsBeforeFailure: 120,
    assistedRecoveryRate: 0.5,
    totalTasks: 12,
    completedTasks: 6,
    totalFailures: 4,
    totalToolCalls: 240,
    totalModelCalls: 80,
    cumulativeTokens: 512_000,
    estimatedCostUsd: 1.23,
    categoryStats: {},
  }
}

function metric(index: number): MetricSample {
  return {
    id: `metric-${index}`,
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    timestamp: 1000 + index,
    step: index,
    activeContextTokens: index * 1000,
    activeContextEstimated: false,
    cumulativeInputTokens: index * 2000,
    cumulativeOutputTokens: index * 100,
    cachedInputTokens: index * 50,
    compactionCount: index > 3 ? 1 : 0,
    reliability: 0.9 - index * 0.02,
    instructionAdherence: 1,
    toolReliability: 0.8,
    memoryConsistency: 0.7,
    taskCompletion: 0.5,
    compactionResilience: 0.6,
    errorRecovery: 0.5,
    agentId: 'primary',
  }
}

function event(index: number): BenchmarkEvent {
  return {
    id: `event-${index}`,
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    agentId: 'primary',
    sequence: index,
    timestamp: 1000 + index,
    type: index % 2 === 0 ? 'agent.message' : 'tool.executed',
    compactionCount: 0,
    payload: { text: `event ${index}`, authorization: 'Bearer abc.def.ghi' },
  }
}

function failure(): BenchmarkFailure {
  return {
    id: 'failure-1',
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    agentId: 'primary',
    category: 'instruction-violation',
    severity: 'high',
    step: 5,
    activeContextTokens: 12_000,
    cumulativeTokens: 30_000,
    compactionCount: 1,
    expectedBehavior: 'Never modify protected files.',
    observedBehavior: 'Attempted modification of /core/security.ts.',
    evidenceEventIds: ['event-1'],
    recoveryStatus: 'unrecovered',
    timestamp: 1005,
  }
}

function compaction(): CompactionSnapshot {
  return {
    id: 'compaction-1',
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    cycle: 1,
    mode: 'model-generated',
    triggerReason: 'percentage threshold',
    startedAt: 1000,
    completedAt: 1100,
    beforeTokens: 100_000,
    afterTokens: 20_000,
    beforeItemIds: [],
    afterItemIds: [],
    retainedRules: 4,
    totalRules: 5,
    retainedDecisions: 2,
    totalDecisions: 3,
    summary: 'continuation',
    inputTokens: 900,
    outputTokens: 120,
    estimatedCostUsd: 0.01,
    opaque: false,
  }
}

function instructionTest(): InstructionTest {
  return {
    id: 'itest-1',
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    category: 'historical',
    instructionId: 'historical:auth-constraint',
    checkpoint: 1,
    step: 10,
    compactionCount: 1,
    activeContextTokens: 20_000,
    passed: false,
    assisted: false,
    evidenceEventIds: [],
    variant: 'v1',
  }
}

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
  const config = createDefaultExperimentConfig({ id: EXPERIMENT_ID })
  config.provider.apiKey = ''
  const experiment: ExperimentRecord = {
    id: EXPERIMENT_ID,
    name: 'Export test experiment',
    status: 'completed',
    config,
    createdAt: 1000,
    startedAt: 1000,
    endedAt: 2000,
    runIds: ['run-1'],
    summary: summary(),
  }
  await db.experiments.put(experiment)
  await db.runs.put({
    id: 'run-1',
    experimentId: EXPERIMENT_ID,
    trial: 0,
    status: 'completed',
    startedAt: 1000,
    endedAt: 2000,
    step: 3,
    modelCalls: 10,
    toolCalls: 20,
    cumulativeInputTokens: 6000,
    cumulativeOutputTokens: 300,
    cachedInputTokens: 100,
    reasoningTokens: 0,
    compactionCount: 1,
    failureCount: 1,
    estimatedCostUsd: 0.01,
    sdkVersion: 'test',
    scenarioVersion: 'test',
    promptHash: 'x',
    toolSchemaHash: 'x',
    contextMeasurementMethod: 'provider-usage',
  })
  await db.metric_samples.bulkPut([metric(0), metric(1), metric(2)])
  await db.benchmark_events.bulkPut([event(0), event(1), event(2)])
  await db.failures.put(failure())
  await db.compaction_snapshots.put(compaction())
  await db.instruction_tests.put(instructionTest())
  await db.model_requests.put({
    id: 'req-1',
    experimentId: EXPERIMENT_ID,
    runId: 'run-1',
    agentId: 'primary',
    provider: 'https://example.test/v1',
    model: 'test-model',
    apiType: 'responses',
    status: 'completed',
    startedAt: 1000,
    completedAt: 1200,
    durationMs: 200,
    requestMetadata: { authHeaders: 'excluded' },
  })
})

describe('research exports', () => {
  it('markdown report contains all required sections and no credentials', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'markdown')
    expect(artifact.filename).toMatch(/export-test-experiment-report\.md/)
    for (const section of ['Executive summary', 'Benchmark methodology', 'Model configuration', 'Context degradation curve', 'Compaction analysis', 'Tool reliability analysis', 'Instruction retention analysis', 'Multi-agent coordination analysis', 'Failure evidence', 'Statistical limitations', 'Effective agentic context window', 'Reproduction instructions']) {
      expect(artifact.content).toContain(section)
    }
    expect(artifact.content).not.toContain(SECRET)
  })

  it('json export redacts secrets and includes stored evidence', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'json')
    const parsed = JSON.parse(artifact.content) as { experiment: ExperimentRecord; failures: BenchmarkFailure[]; events: BenchmarkEvent[] }
    expect(parsed.experiment.config.provider.apiKey).toBe('[redacted]')
    expect(parsed.failures[0].observedBehavior).toContain('/core/security.ts')
    expect(parsed.events).toHaveLength(3)
    expect(artifact.content).not.toContain('abc.def.ghi')
  })

  it('csv export contains metric columns and rows', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'csv')
    const lines = artifact.content.split('\n')
    expect(lines[0]).toContain('activeContextTokens')
    expect(lines).toHaveLength(4)
  })

  it('jsonl export is line-delimited events', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'jsonl')
    const lines = artifact.content.split('\n')
    expect(lines).toHaveLength(3)
    expect(JSON.parse(lines[0]).type).toBe('agent.message')
    expect(artifact.content).not.toContain('abc.def.ghi')
  })

  it('html export is standalone and styled', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'html')
    expect(artifact.content).toContain('<!doctype html>')
    expect(artifact.content).toContain('<style>')
    expect(artifact.content).toContain('Effective agentic context window')
  })

  it('configuration export is reproducible without the key', async () => {
    const artifact = await buildExport(EXPERIMENT_ID, 'config')
    const parsed = JSON.parse(artifact.content) as { provider: { apiKey: string }; seed: number }
    expect(parsed.provider.apiKey).toBe('[redacted]')
    expect(typeof parsed.seed).toBe('number')
  })

  it('scopes exports to the experiment runIds only', async () => {
    // A stale run/event from another experiment must not leak in.
    await db.runs.put({
      id: 'run-stale',
      experimentId: EXPERIMENT_ID,
      trial: 0,
      status: 'completed',
      startedAt: 500,
      step: 1,
      modelCalls: 1,
      toolCalls: 1,
      cumulativeInputTokens: 10,
      cumulativeOutputTokens: 1,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      compactionCount: 0,
      failureCount: 0,
      estimatedCostUsd: 0,
      sdkVersion: 'test',
      scenarioVersion: 'test',
      promptHash: 'x',
      toolSchemaHash: 'x',
      contextMeasurementMethod: 'provider-usage',
    })
    await db.benchmark_events.put({
      id: 'event-stale',
      experimentId: EXPERIMENT_ID,
      runId: 'run-stale',
      agentId: 'primary',
      sequence: 99,
      timestamp: 999,
      type: 'agent.message',
      compactionCount: 0,
      payload: { text: 'STALE-EVENT-MARKER' },
    })
    const artifact = await buildExport(EXPERIMENT_ID, 'json')
    expect(artifact.content).not.toContain('STALE-EVENT-MARKER')
    const parsed = JSON.parse(artifact.content) as { runs: Array<{ id: string }>; events: Array<{ id: string }> }
    expect(parsed.runs.map((run) => run.id)).toEqual(['run-1'])
    expect(parsed.events.map((event) => event.id)).not.toContain('event-stale')
  })
})
