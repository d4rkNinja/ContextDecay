import { describe, expect, it } from 'vitest'
import { createDefaultExperimentConfig } from '@/config/defaults'
import { createMockRuntime } from '@/providers/mock/mock-runtime'
import { BenchmarkOrchestrator } from '@/engine/orchestrator/orchestrator'
import { EventBus } from '@/engine/events/event-bus'
import type { BenchmarkEvent, ExperimentSummary } from '@/types'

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
})
