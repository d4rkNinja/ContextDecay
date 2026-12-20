import { describe, expect, it } from 'vitest'
import { collectVideoMessages, isVideoExportSupported, planMessageVideo, renderMessageVideo } from '@/reports/message-video'
import { pageFromHash } from '@/stores/experiment-store'
import type { BenchmarkEvent } from '@/types'

function makeEvent(overrides: Partial<BenchmarkEvent> & { type: string; payload: unknown }): BenchmarkEvent {
  return {
    id: `evt-${Math.random().toString(36).slice(2)}`,
    experimentId: 'exp-1',
    runId: 'run-1',
    agentId: 'primary',
    sequence: 1,
    timestamp: 1000,
    compactionCount: 0,
    severity: 'info',
    ...overrides,
  }
}

describe('message replay video', () => {
  const events: BenchmarkEvent[] = [
    makeEvent({ type: 'agent.message', payload: { text: 'First message' }, timestamp: 1000 }),
    makeEvent({ type: 'tool.executed', payload: { toolName: 'read_file' }, timestamp: 1100 }),
    makeEvent({ type: 'failure.detected', payload: { category: 'instruction-violation', observedBehavior: 'Protected write' }, timestamp: 1200 }),
    makeEvent({ type: 'agent.message', payload: { text: '   ' }, timestamp: 1300 }),
    makeEvent({ type: 'compaction.completed', payload: { cycle: 2, beforeTokens: 1000, afterTokens: 100 }, timestamp: 1400 }),
    makeEvent({ type: 'handoff', payload: { from: 'primary', to: 'reviewer' }, timestamp: 1500 }),
    makeEvent({ type: 'checkpoint.reached', payload: { checkpoint: 1, passed: 3, failed: 1 }, timestamp: 1600 }),
    makeEvent({ type: 'task.submitted', payload: { taskId: 'task-001' }, timestamp: 1700 }),
  ]

  it('collects messages, failures, compactions, handoffs, checkpoints and tasks in order', () => {
    const messages = collectVideoMessages(events)
    expect(messages.map((message) => message.kind)).toEqual(['message', 'failure', 'compaction', 'handoff', 'checkpoint', 'task'])
    expect(messages[0].text).toBe('First message')
    expect(messages[1].text).toContain('instruction-violation')
  })

  it('plans a readable timeline and respects the duration cap', () => {
    const messages = collectVideoMessages(events)
    const plan = planMessageVideo(messages, { secondsPerMessage: 1 })
    expect(plan.frames).toHaveLength(6)
    expect(plan.frames[0].startMs).toBe(0)
    expect(plan.frames[1].startMs).toBe(1000)
    expect(plan.durationMs).toBe(6000)
    expect(plan.width).toBe(1280)
    expect(plan.height).toBe(720)

    const capped = planMessageVideo(messages, { secondsPerMessage: 5, maxDurationMs: 3000 })
    expect(capped.durationMs).toBeLessThanOrEqual(3000)
    expect(capped.frames.at(-1)!.endMs).toBeCloseTo(capped.durationMs, 5)
  })

  it('gives each frame a minimum duration and handles empty input', () => {
    const messages = collectVideoMessages(events)
    const dense = planMessageVideo(messages, { secondsPerMessage: 0.01, maxDurationMs: 60_000 })
    expect(dense.frames[1].startMs - dense.frames[0].startMs).toBeGreaterThanOrEqual(350)
    expect(planMessageVideo([]).durationMs).toBe(0)
    expect(planMessageVideo([]).frames).toHaveLength(0)
  })

  it('reports unsupported recording environments honestly', async () => {
    expect(isVideoExportSupported()).toBe(false)
    await expect(renderMessageVideo(events)).rejects.toThrow(/requires a browser/)
  })
})

describe('hash routing', () => {
  it('maps hashes to pages and falls back to overview', () => {
    expect(pageFromHash('#/failures')).toBe('failures')
    expect(pageFromHash('#/live')).toBe('live')
    expect(pageFromHash('#/context')).toBe('context')
    expect(pageFromHash('#/compare')).toBe('compare')
    expect(pageFromHash('#/new')).toBe('new')
    expect(pageFromHash('#/overview')).toBe('overview')
    expect(pageFromHash('')).toBe('overview')
    expect(pageFromHash('#/unknown')).toBe('overview')
    expect(pageFromHash('#/failures?severity=high')).toBe('failures')
  })
})
