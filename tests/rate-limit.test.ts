import { describe, expect, it } from 'vitest'
import {
  ItpmPacer,
  RateLimitTracker,
  createRetryPolicy,
  estimateRequestInputTokens,
  retryableStatusOf,
  withItpmPacing,
} from '@/providers/rate-limit'
import { TokenTracker } from '@/context/token-tracker/token-tracker'
import { createDefaultExperimentConfig, estimateCost } from '@/config/defaults'
import type { Model, ModelProvider, ModelRequest } from '@openai/agents'

function fakeClock() {
  let now = 0
  const sleeps: number[] = []
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      now += ms
    },
    advance: (ms: number) => {
      now += ms
    },
    sleeps,
  }
}

describe('ItpmPacer', () => {
  it('spaces requests against a rolling 60s window', async () => {
    const clock = fakeClock()
    const delays: number[] = []
    const pacer = new ItpmPacer({
      limit: 5_000_000,
      now: clock.now,
      sleep: clock.sleep,
      events: { onPacingDelay: (info) => delays.push(info.waitMs) },
    })
    await pacer.acquire(1_000_000)
    await pacer.acquire(1_000_000)
    await pacer.acquire(1_000_000)
    await pacer.acquire(1_000_000)
    await pacer.acquire(1_000_000)
    expect(clock.sleeps).toEqual([])
    await pacer.acquire(1_000_000)
    expect(clock.sleeps.length).toBeGreaterThan(0)
    expect(delays.length).toBeGreaterThan(0)
    expect(pacer.usedTokens).toBeLessThanOrEqual(5_000_000)
  })

  it('lets an oversized single request through once the window is empty', async () => {
    const clock = fakeClock()
    const pacer = new ItpmPacer({ limit: 1_000_000, now: clock.now, sleep: clock.sleep })
    await pacer.acquire(3_600_000)
    expect(clock.sleeps).toEqual([])
    await pacer.acquire(100_000)
    expect(clock.sleeps[0]).toBeGreaterThan(0)
  })

  it('is disabled at limit 0', async () => {
    const clock = fakeClock()
    const pacer = new ItpmPacer({ limit: 0, now: clock.now, sleep: clock.sleep })
    expect(pacer.enabled).toBe(false)
    await pacer.acquire(10_000_000)
    expect(clock.sleeps).toEqual([])
  })

  it('releases window tokens after 60 seconds', async () => {
    const clock = fakeClock()
    const pacer = new ItpmPacer({ limit: 2_000_000, now: clock.now, sleep: clock.sleep })
    await pacer.acquire(2_000_000)
    clock.advance(60_001)
    expect(pacer.usedTokens).toBe(0)
    await pacer.acquire(2_000_000)
    expect(clock.sleeps).toEqual([])
  })
})

describe('withItpmPacing', () => {
  it('paces model requests through the wrapped provider', async () => {
    const clock = fakeClock()
    const pacer = new ItpmPacer({ limit: 100, now: clock.now, sleep: clock.sleep })
    let calls = 0
    const model: Model = {
      async getResponse() {
        calls += 1
        return { usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, inputTokensDetails: [], outputTokensDetails: [] } as never, output: [] }
      },
      async *getStreamedResponse() {},
    }
    const provider: ModelProvider = { getModel: async () => model }
    const wrapped = withItpmPacing(provider, pacer)
    const resolved = await wrapped.getModel('m')
    const request = { input: 'x'.repeat(400), tools: [], modelSettings: {}, handoffs: [], outputType: { type: 'text' } } as unknown as ModelRequest
    await resolved.getResponse(request)
    await resolved.getResponse(request)
    expect(calls).toBe(2)
    expect(clock.sleeps.length).toBeGreaterThan(0)
  })

  it('estimates request input tokens from the payload', () => {
    const request = { input: 'a'.repeat(4000), systemInstructions: 'sys', tools: [] } as unknown as ModelRequest
    expect(estimateRequestInputTokens(request)).toBeGreaterThanOrEqual(1000)
  })
})

describe('createRetryPolicy', () => {
  it('retries 429 with unsafe-replay approval and reports the retry', async () => {
    const seen: Array<{ status?: number; attempt: number }> = []
    const policy = createRetryPolicy({ maxRetries: 3, retryBaseDelayMs: 100, retryMaxDelayMs: 5000 }, {
      onRetry: (info) => seen.push(info),
    })
    const decision = await policy({
      error: Object.assign(new Error('rate'), { status: 429 }),
      attempt: 1,
      maxRetries: 3,
      stream: false,
      normalized: { statusCode: 429, isNetworkError: false, isAbort: false, retryAfterMs: 250 },
    } as never)
    expect(typeof decision).toBe('object')
    if (typeof decision === 'object') {
      expect(decision.retry).toBe(true)
      expect(decision.approveUnsafeReplay).toBe(true)
      expect(decision.delayMs).toBe(250)
    }
    expect(seen).toHaveLength(1)
    expect(seen[0].status).toBe(429)
  })

  it('does not retry non-retryable errors or when attempts are exhausted', async () => {
    const policy = createRetryPolicy({ maxRetries: 3 })
    const bad = await policy({
      error: Object.assign(new Error('bad'), { status: 400 }),
      attempt: 1,
      maxRetries: 3,
      stream: false,
      normalized: { statusCode: 400, isNetworkError: false, isAbort: false },
    } as never)
    expect(bad).toBe(false)
    const exhausted = await policy({
      error: Object.assign(new Error('rate'), { status: 429 }),
      attempt: 4,
      maxRetries: 3,
      stream: false,
      normalized: { statusCode: 429, isNetworkError: false, isAbort: false },
    } as never)
    expect(exhausted).toBe(false)
  })

  it('recognises retryable statuses', () => {
    expect(retryableStatusOf(Object.assign(new Error('x'), { status: 429 }))).toBe(429)
    expect(retryableStatusOf(Object.assign(new Error('x'), { status: 400 }))).toBeUndefined()
    expect(retryableStatusOf('nope')).toBeUndefined()
  })
})

describe('RateLimitTracker', () => {
  it('accumulates retries and pacing waits', () => {
    const tracker = new RateLimitTracker()
    tracker.events.onRetry?.({ attempt: 1, maxRetries: 3, delayMs: 100, status: 429 })
    tracker.events.onPacingDelay?.({ waitMs: 5000, inputTokens: 100, windowTokens: 90, limit: 100 })
    const snapshot = tracker.snapshot()
    expect(snapshot.retries).toBe(1)
    expect(snapshot.pacingDelays).toBe(1)
    expect(snapshot.totalPacingWaitMs).toBe(5000)
    expect(snapshot.lastStatus).toBe(429)
  })
})

describe('defaults', () => {
  it('enables retries, pacing, and a reasoning-safe output budget by default', () => {
    const config = createDefaultExperimentConfig()
    expect(config.provider.maxRetries).toBeGreaterThan(0)
    expect(config.provider.inputTokensPerMinute).toBe(5_000_000)
    expect(config.provider.maxOutputTokens).toBeGreaterThanOrEqual(8192)
  })
})

describe('cached-token cost discount', () => {
  it('bills cached input at the cached rate, not the full input price', () => {
    const tracker = new TokenTracker({ inputPricePerMillion: 10, outputPricePerMillion: 30 })
    tracker.recordUsage('a', { inputTokens: 1_000_000, outputTokens: 0, cachedInputTokens: 900_000, reasoningTokens: 0, totalTokens: 1_000_000 })
    // 100k uncached @ $10/M = $1.00; 900k cached @ $1/M (10%) = $0.90.
    expect(tracker.snapshot().estimatedCostUsd).toBeCloseTo(1.9, 6)
    expect(tracker.snapshot().cachedInput).toBe(900_000)
  })

  it('matches estimateCost with an explicit cached price', () => {
    const cost = estimateCost(1_000_000, 100_000, 10, 30, 900_000, 2)
    expect(cost).toBeCloseTo(1 + 1.8 + 3, 6)
  })
})
