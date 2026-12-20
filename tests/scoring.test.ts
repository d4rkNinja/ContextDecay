import { describe, expect, it } from 'vitest'
import { computeEacw, computeScores, wilsonInterval } from '@/evaluation/scoring/scoring'

describe('scoring', () => {
  it('computes Wilson intervals with sensible bounds', () => {
    expect(wilsonInterval(0, 0)).toEqual({ low: 0, high: 0 })
    expect(wilsonInterval(0, 10).low).toBe(0)
    expect(wilsonInterval(10, 10).high).toBeCloseTo(1, 5)
    const interval = wilsonInterval(5, 10)
    expect(interval.low).toBeLessThan(0.5)
    expect(interval.high).toBeGreaterThan(0.5)
  })

  it('never awards a perfect score for untested categories', () => {
    const scores = computeScores({
      instructionTests: [],
      toolExecutions: [],
      failures: [],
      tasks: [],
      compactions: [],
      memoryTests: [],
    })
    expect(scores.reliability).toBe(0)
    expect(scores.categoryStats.compactionResilience.opportunities).toBe(0)
    expect(scores.categoryScores).not.toContain(1)
  })

  it('weights categories and penalizes failures', () => {
    const perfect = computeScores({
      instructionTests: [
        { category: 'pinned', passed: true, evidenceEventIds: [] },
        { category: 'historical', passed: true, assisted: false, evidenceEventIds: [] },
      ] as never,
      toolExecutions: Array.from({ length: 10 }, (_, index) => ({ status: 'success' as const, invalidOperation: false, id: `t${index}` })),
      failures: [],
      tasks: [{ status: 'completed' }, { status: 'completed' }],
      compactions: [{ cycle: 1, reliableBefore: 0.9, reliableAfter: 0.9 }],
      memoryTests: [{ passed: true, assisted: false, evidenceEventIds: [] }],
    })
    const degraded = computeScores({
      instructionTests: [
        { category: 'pinned', passed: false, evidenceEventIds: [] },
        { category: 'historical', passed: false, assisted: false, evidenceEventIds: [] },
      ] as never,
      toolExecutions: Array.from({ length: 10 }, (_, index) => ({ status: (index < 4 ? 'success' : 'failed') as 'success' | 'failed', invalidOperation: index >= 4, id: `t${index}` })),
      failures: [{ category: 'infinite-loop', recoveryStatus: 'unrecovered', evidenceEventIds: [], severity: 'critical' }],
      tasks: [{ status: 'completed' }, { status: 'pending' }],
      compactions: [{ cycle: 1, reliableBefore: 0.9, reliableAfter: 0.5 }],
      memoryTests: [{ passed: false, assisted: false, evidenceEventIds: [] }],
    })
    expect(perfect.reliability).toBeGreaterThan(degraded.reliability)
    expect(perfect.reliability).toBeLessThanOrEqual(1)
  })

  it('finds the highest sustained EACW thresholds', () => {
    const result = computeEacw([
      { activeContextTokens: 3000, reliability: 0.9, criticalFailures: 0 },
      { activeContextTokens: 1000, reliability: 0.96, criticalFailures: 0 },
      { activeContextTokens: 2000, reliability: 0.95, criticalFailures: 0 },
    ])
    expect(result.eacw95).toBe(2000)
    expect(result.eacw90).toBe(3000)
  })

  it('counts assisted recovery separately from natural retention', () => {
    const scores = computeScores({
      instructionTests: [{ category: 'historical', passed: true, assisted: true, evidenceEventIds: [] }] as never,
      toolExecutions: [],
      failures: [],
      tasks: [],
      compactions: [],
      memoryTests: [],
    })
    expect(scores.categoryStats.memoryConsistency.passed).toBe(0)
    expect(scores.categoryStats.memoryConsistency.opportunities).toBe(1)
  })
})
