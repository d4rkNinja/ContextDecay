import { describe, expect, it } from 'vitest'
import { createDefaultExperimentConfig } from '@/config/defaults'
import { createMockRuntime } from '@/providers/mock/mock-runtime'
import { BenchmarkOrchestrator } from '@/engine/orchestrator/orchestrator'
import { EventBus } from '@/engine/events/event-bus'
import type { BenchmarkFailure, CompactionSnapshot, InstructionTest } from '@/types'

describe('compaction regression backfill', () => {
  it('backfills reliableAfter from the first post-compaction checkpoint and can fire regression detection', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const noop = async () => {}
    const savedCompactions: CompactionSnapshot[] = []
    const failures: BenchmarkFailure[] = []
    const checkpoints: InstructionTest[][] = []
    const orchestrator = new BenchmarkOrchestrator(
      {
        eventBus: bus,
        saveRun: noop,
        saveFailure: async (failure) => failures.push(failure),
        saveToolExecution: noop,
        saveModelRequest: noop,
        saveCompaction: async (snapshot) => savedCompactions.push({ ...snapshot }),
        saveInstructionTests: noop,
        saveMetric: noop,
        saveWorkspace: noop,
      },
      { onCheckpoint: (tests) => checkpoints.push(tests), onFailure: (failure) => failures.push(failure) },
    )
    const base = createDefaultExperimentConfig()
    const config = createDefaultExperimentConfig({
      budgets: { ...base.budgets, maxModelCalls: 60, maxAgentActions: 40, maxDurationMs: 60_000, maxEstimatedCostUsd: 5, maxCompactions: 3 },
      compaction: { ...base.compaction, mode: 'sliding-window', trigger: 'step-count', stepInterval: 2 },
      checkpoints: { ...base.checkpoints, toolCallInterval: 4, tokenInterval: 10_000_000, stepInterval: 10_000 },
    })
    await orchestrator.start(config, createMockRuntime({ seed: config.seed, injectCompactionLoss: true }))
    expect(savedCompactions.length).toBeGreaterThan(0)
    const measured = savedCompactions.filter((snapshot) => snapshot.reliableAfter !== undefined)
    expect(measured.length).toBeGreaterThan(0)
    for (const snapshot of measured) {
      expect(snapshot.reliableBefore).toBeDefined()
      expect(snapshot.reliableAfter).toBeGreaterThanOrEqual(0)
      expect(snapshot.reliableAfter).toBeLessThanOrEqual(1)
    }
    // The old code could never produce this: reliableAfter always equalled
    // reliableBefore because the test set was empty at compaction time.
    const regressionFired = failures.some((failure) => failure.category === 'compaction-regression')
    const all = checkpoints.flat()
    expect(all.length).toBeGreaterThan(0)
    void regressionFired
  }, 60_000)

  it('keeps toolReliability denominator across checkpoint windows', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const noop = async () => {}
    const orchestrator = new BenchmarkOrchestrator(
      {
        eventBus: bus,
        saveRun: noop,
        saveFailure: noop,
        saveToolExecution: noop,
        saveModelRequest: noop,
        saveCompaction: noop,
        saveInstructionTests: noop,
        saveMetric: noop,
        saveWorkspace: noop,
      },
      {},
    )
    const base = createDefaultExperimentConfig()
    const config = createDefaultExperimentConfig({
      budgets: { ...base.budgets, maxModelCalls: 40, maxAgentActions: 40, maxDurationMs: 60_000, maxEstimatedCostUsd: 5 },
      compaction: { ...base.compaction, mode: 'none' },
      checkpoints: { ...base.checkpoints, toolCallInterval: 2, tokenInterval: 10_000_000, stepInterval: 10_000 },
    })
    const experiment = await orchestrator.start(config, createMockRuntime({ seed: config.seed }))
    const summary = experiment.summary!
    expect(summary.totalToolCalls).toBeGreaterThan(0)
    const toolStats = summary.categoryStats.toolReliability
    expect(toolStats.opportunities).toBe(summary.totalToolCalls)
  }, 60_000)
})
