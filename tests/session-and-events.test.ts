import { describe, expect, it, vi } from 'vitest'
import type { AgentInputItem } from '@openai/agents'
import { BenchmarkSession, estimateTokens, extractItemText, type SessionStoreAdapter } from '@/context/session/benchmark-session'
import { EventBus } from '@/engine/events/event-bus'
import { BudgetTracker } from '@/engine/budgets/budget-tracker'
import { createDefaultExperimentConfig } from '@/config/defaults'
import type { RunRecord, SessionItemRecord } from '@/types'

function memoryStore(): SessionStoreAdapter & { records: SessionItemRecord[] } {
  const records: SessionItemRecord[] = []
  return {
    records,
    async load(experimentId, runId, agentId) {
      return records.filter((record) => record.experimentId === experimentId && record.runId === runId && record.agentId === agentId)
    },
    async append(next) {
      records.push(...next)
    },
    async replaceAll(experimentId, runId, agentId, next) {
      const kept = records.filter((record) => !(record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived))
      records.length = 0
      records.push(...kept, ...next)
    },
    async archive(experimentId, runId, agentId) {
      for (const record of records) {
        if (record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived) record.archived = true
      }
    },
  }
}

describe('benchmark session', () => {
  it('persists, pops and clears items', async () => {
    const store = memoryStore()
    const session = new BenchmarkSession('e', 'r', 'a', store)
    const items: AgentInputItem[] = [
      { type: 'message', role: 'user', content: 'one' },
      { type: 'message', role: 'assistant', content: 'two' },
    ] as AgentInputItem[]
    await session.addItems(items)
    expect(await session.getItems()).toHaveLength(2)
    expect(await session.getItems(1)).toHaveLength(1)
    expect(store.records).toHaveLength(2)
    await session.popItem()
    expect(await session.getItems()).toHaveLength(1)
    await session.clearSession()
    expect(await session.getItems()).toHaveLength(0)
  })

  it('estimates tokens and extracts text from content parts', () => {
    expect(estimateTokens([{ type: 'message', role: 'user', content: 'x'.repeat(400) } as AgentInputItem])).toBeGreaterThan(50)
    expect(extractItemText({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] } as unknown as AgentInputItem)).toBe('hello')
  })
})

describe('event bus', () => {
  it('batches events, preserves sequence and flushes once', async () => {
    vi.useFakeTimers()
    const bus = new EventBus({ flushIntervalMs: 10 })
    const listener = vi.fn()
    const persisted = vi.fn()
    bus.subscribe(listener)
    bus.setPersistHandler(persisted)
    const first = bus.emit({ experimentId: 'e', runId: 'r', agentId: 'a', type: 'agent.message', payload: { text: 'one' } })
    const second = bus.emit({ experimentId: 'e', runId: 'r', agentId: 'a', type: 'agent.message', payload: { text: 'two' } })
    expect(first.sequence).toBe(1)
    expect(second.sequence).toBe(2)
    expect(listener).not.toHaveBeenCalled()
    vi.advanceTimersByTime(15)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0][0]).toHaveLength(2)
    expect(persisted).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('caps the queued backlog', () => {
    const bus = new EventBus({ maxQueue: 3, flushIntervalMs: 10_000 })
    for (let i = 0; i < 6; i++) bus.emit({ experimentId: 'e', runId: 'r', agentId: 'a', type: 'x', payload: i })
    const flushed = bus.flush()
    expect(flushed).toHaveLength(3)
    expect(flushed[2].payload).toBe(5)
  })
})

describe('budget tracker', () => {
  const baseRun = (): RunRecord => ({
    id: 'r',
    experimentId: 'e',
    trial: 0,
    status: 'running',
    startedAt: Date.now(),
    step: 0,
    modelCalls: 0,
    toolCalls: 0,
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    compactionCount: 0,
    failureCount: 0,
    estimatedCostUsd: 0,
    sdkVersion: '0.24.0',
    scenarioVersion: '1',
    promptHash: 'p',
    toolSchemaHash: 't',
    contextMeasurementMethod: 'provider-usage',
  })

  it('reports the first exhausted budget deterministically', () => {
    const config = createDefaultExperimentConfig({ budgets: { ...createDefaultExperimentConfig().budgets, maxCumulativeTokens: 1000 } }).budgets
    const tracker = new BudgetTracker(config)
    const run = baseRun()
    run.cumulativeInputTokens = 600
    run.cumulativeOutputTokens = 500
    expect(tracker.check(run, 10, 1, 1)).toBe('max-cumulative-tokens')
  })

  it('tracks consecutive failures and resets on success', () => {
    const config = createDefaultExperimentConfig({ budgets: { ...createDefaultExperimentConfig().budgets, maxConsecutiveFailures: 2 } }).budgets
    const tracker = new BudgetTracker(config)
    tracker.recordFailure(false)
    expect(tracker.check(baseRun(), 0, 0, 0)).toBeUndefined()
    tracker.recordFailure(false)
    expect(tracker.check(baseRun(), 0, 0, 0)).toBe('max-consecutive-failures')
    tracker.recordSuccess()
    expect(tracker.failures).toBe(0)
  })

  it('treats zero limits as unlimited', () => {
    const config = createDefaultExperimentConfig({
      budgets: {
        maxCumulativeTokens: 0,
        maxActiveContext: 0,
        maxCompactions: 0,
        maxModelCalls: 0,
        maxAgentActions: 0,
        maxDurationMs: 0,
        maxEstimatedCostUsd: 0,
        maxConsecutiveFailures: 0,
        maxTurnsPerRun: 0,
        maxToolCalls: 0,
        stopOnFirstCriticalViolation: false,
        stopOnWorkloadComplete: false,
      },
    }).budgets
    const tracker = new BudgetTracker(config)
    const run = baseRun()
    run.cumulativeInputTokens = 10_000_000
    run.cumulativeOutputTokens = 10_000_000
    run.modelCalls = 1_000_000
    run.compactionCount = 999
    run.estimatedCostUsd = 1_000_000
    tracker.recordFailure(false)
    tracker.recordFailure(false)
    expect(tracker.check(run, 10_000_000, 1_000_000, 1_000_000)).toBeUndefined()
  })

  it('honors a manual stop request', () => {
    const tracker = new BudgetTracker(createDefaultExperimentConfig().budgets)
    tracker.requestStop('manual-cancellation')
    expect(tracker.check(baseRun(), 0, 0, 0)).toBe('manual-cancellation')
  })
})
