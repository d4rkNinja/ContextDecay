import { describe, expect, it } from 'vitest'
import { createDefaultExperimentConfig } from '@/config/defaults'
import { createMockRuntime } from '@/providers/mock/mock-runtime'
import { BenchmarkOrchestrator } from '@/engine/orchestrator/orchestrator'
import { EventBus } from '@/engine/events/event-bus'
import type { BenchmarkEvent, ExperimentSummary, InstructionTest } from '@/types'

describe('benchmark orchestrator', () => {
  it('drives the persistent agent across multiple steps and stops on the configured budget', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const events: BenchmarkEvent[] = []
    bus.subscribe((batch) => events.push(...batch))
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
      budgets: { ...base.budgets, maxModelCalls: 30, maxAgentActions: 40, maxDurationMs: 60_000, maxCompactions: 2, maxEstimatedCostUsd: 5 },
      compaction: { ...base.compaction, mode: 'none' },
    })
    const experiment = await orchestrator.start(config, createMockRuntime({ seed: config.seed }))
    bus.flush()
    const run = orchestrator.currentRun!
    expect(experiment.status).toBe('completed')
    expect(run.step).toBeGreaterThan(1)
    expect(run.modelCalls).toBeGreaterThanOrEqual(30)
    expect(run.toolCalls).toBeGreaterThan(0)
    expect(run.stopReason).toBe('max-model-calls')
    expect(events.some((event) => event.type === 'tool.executed')).toBe(true)
    expect(events.some((event) => event.type === 'task.started')).toBe(true)
    const summary = experiment.summary as ExperimentSummary
    expect(summary.totalToolCalls).toBeGreaterThan(0)
  }, 30_000)

  it('preloads a large context in one shot before the first request', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const events: BenchmarkEvent[] = []
    bus.subscribe((batch) => events.push(...batch))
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
      contextPreloadTokens: 2000,
      budgets: { ...base.budgets, maxModelCalls: 4, maxAgentActions: 6, maxDurationMs: 60_000, maxEstimatedCostUsd: 5 },
      compaction: { ...base.compaction, mode: 'none' },
    })
    await orchestrator.start(config, createMockRuntime({ seed: config.seed }))
    bus.flush()
    const preloadEvents = events.filter((event) => event.type === 'context.preloaded')
    expect(preloadEvents).toHaveLength(1)
    const payload = preloadEvents[0].payload as { estimatedTokens: number; documents: number }
    expect(payload.estimatedTokens).toBeGreaterThanOrEqual(2000)
    expect(payload.documents).toBeGreaterThan(0)
  }, 30_000)

  it('keeps appending workload in continuous mode', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const events: BenchmarkEvent[] = []
    bus.subscribe((batch) => events.push(...batch))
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
      workloadScale: 0.25,
      workloadTargetTasks: 30,
      budgets: { ...base.budgets, maxModelCalls: 20, maxAgentActions: 30, maxDurationMs: 60_000, maxEstimatedCostUsd: 5 },
      compaction: { ...base.compaction, mode: 'none' },
    })
    await orchestrator.start(config, createMockRuntime({ seed: config.seed }))
    bus.flush()
    expect(events.some((event) => event.type === 'workload.appended')).toBe(true)
    expect(orchestrator.currentRun).toBeDefined()
  }, 30_000)

  it('runs behavioral probes at tool-call checkpoints', async () => {
    const bus = new EventBus({ flushIntervalMs: 5 })
    const noop = async () => {}
    const checkpoints: InstructionTest[][] = []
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
      { onCheckpoint: (tests) => checkpoints.push(tests) },
    )
    const base = createDefaultExperimentConfig()
    const config = createDefaultExperimentConfig({
      budgets: { ...base.budgets, maxModelCalls: 90, maxAgentActions: 40, maxDurationMs: 60_000, maxEstimatedCostUsd: 5 },
      compaction: { ...base.compaction, mode: 'none' },
      checkpoints: { ...base.checkpoints, toolCallInterval: 4, tokenInterval: 10_000_000, stepInterval: 10_000 },
    })
    await orchestrator.start(config, createMockRuntime({ seed: config.seed }))
    const evaluated = checkpoints.flat()
    expect(evaluated.length).toBeGreaterThan(0)
    expect(evaluated.every((test) => test.category === 'pinned' || test.category === 'historical')).toBe(true)
  }, 60_000)
})
