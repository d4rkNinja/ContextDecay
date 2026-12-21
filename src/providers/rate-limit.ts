import type { Model, ModelProvider, ModelRequest, ModelResponse, RetryPolicy, StreamEvent } from '@openai/agents'
import { retryPolicies } from '@openai/agents'
import type { RunRecord } from '@/types'

/**
 * Rate-limit handling for model requests.
 *
 * Two complementary mechanisms:
 *
 * 1. Retry. The OpenAI client retries `429`/`408`/`409`/`5xx` and connection
 *    errors with jittered exponential backoff (`maxRetries` in the provider
 *    config), and the Agents SDK retry policy attached in the agent factory
 *    retries `429`/`500`/`502`/`503`/`504`, network errors, and
 *    provider-suggested failures (which includes `429`s carrying a
 *    `retry-after` hint). Streamed requests after output has been emitted
 *    are never replayed by the SDK. A 429 is a rejection before any
 *    generation, so replaying it is safe; the policy approves unsafe replay
 *    only for `429`, which is also the case SubQ's advertised `retry-after`
 *    implies ("slow down and try again"). A `maxRetries` of `0` disables
 *    both layers.
 *
 * 2. Pacing. The {@link ItpmPacer} spaces requests against a rolling
 *    60-second input-token window so sustained large-context runs stay under
 *    a tokens-per-minute bucket instead of bursting into `429`s. The pacer
 *    is attached by `createProvider()` for the real OpenAI provider. Live
 *    SubQ probes show cached reads count at roughly full weight against the
 *    bucket, so the pacer charges the full input size. Use
 *    `inputTokensPerMinute: 0` (`itpmLimit: 0`) to disable.
 */

export interface RateLimitRetryOptions {
  maxRetries: number
  retryBaseDelayMs?: number
  retryMaxDelayMs?: number
}

const DEFAULT_RETRY_BASE_DELAY_MS = 1_000
const DEFAULT_RETRY_MAX_DELAY_MS = 60_000

export interface RateLimitEvents {
  onRetry?: (info: {
    attempt: number
    maxRetries: number
    delayMs: number
    status?: number
    reason?: string
  }) => void
  onPacingDelay?: (info: { waitMs: number; inputTokens: number; windowTokens: number; limit: number }) => void
}

export const RETRYABLE_HTTP_STATUSES = [408, 409, 425, 429, 500, 502, 503, 504] as const

/**
 * Builds the Agents SDK retry policy. Honors `retry-after` hints first,
 * then a capped exponential backoff with jitter, and approves unsafe replay
 * only for `429` (the provider rejected the request before generating, so a
 * retry cannot duplicate side effects). Once a stream has emitted output,
 * the SDK vetoes replay regardless of this policy.
 */
export function createRetryPolicy(
  options: RateLimitRetryOptions,
  events: RateLimitEvents = {},
): RetryPolicy {
  const baseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS
  const maxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS
  const basePolicy = retryPolicies.any(
    retryPolicies.providerSuggested(),
    retryPolicies.httpStatus([...RETRYABLE_HTTP_STATUSES]),
    retryPolicies.networkError(),
    retryPolicies.retryAfter(),
  )
  return async (context) => {
    if (options.maxRetries <= 0 || context.attempt > context.maxRetries) return false
    const decision = await basePolicy(context)
    const retry = typeof decision === 'boolean' ? decision : decision.retry
    if (!retry) return false
    const status = context.normalized.statusCode
    const backoff = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, context.attempt - 1))
    const jittered = Math.round(backoff * (0.5 + Math.random() * 0.5))
    const delayMs = typeof decision === 'object' && decision.delayMs !== undefined
      ? decision.delayMs
      : (context.normalized.retryAfterMs ?? jittered)
    const finalDelayMs = Math.min(delayMs, maxDelayMs)
    events.onRetry?.({
      attempt: context.attempt,
      maxRetries: context.maxRetries,
      delayMs: finalDelayMs,
      status,
      reason: (typeof decision === 'object' ? decision.reason : undefined) ?? context.providerAdvice?.reason,
    })
    return status === 429
      ? { retry: true, delayMs: finalDelayMs, approveUnsafeReplay: true, reason: 'rate-limited; provider rejected the request before generation' }
      : { retry: true, delayMs: finalDelayMs, reason: (typeof decision === 'object' ? decision.reason : undefined) }
  }
}

interface WindowEntry {
  at: number
  tokens: number
}

/**
 * Sliding-window input tokens-per-minute pacer.
 *
 * Every request is charged its full estimated input size against a rolling
 * 60-second window at the moment the request leaves. When the window cannot
 * fit the new request, the caller sleeps until the earliest entries age out.
 * A request larger than the whole bucket can never fit; it is sent once the
 * window has drained, so a single 3.6M-token request on a 5M ITPM tier still
 * goes through and the following request waits for it to age out.
 */
export class ItpmPacer {
  private readonly limit: number
  private readonly windowMs: number
  private readonly now: () => number
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
  private readonly events: RateLimitEvents
  private entries: WindowEntry[] = []
  /** Serialises concurrent acquires so parallel agents cannot race the window. */
  private queue: Promise<void> = Promise.resolve()

  constructor(options: {
    limit: number
    windowMs?: number
    now?: () => number
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
    events?: RateLimitEvents
  }) {
    this.limit = options.limit
    this.windowMs = options.windowMs ?? 60_000
    this.now = options.now ?? (() => Date.now())
    this.sleep = options.sleep ?? defaultSleep
    this.events = options.events ?? {}
  }

  get enabled(): boolean {
    return this.limit > 0
  }

  get usedTokens(): number {
    this.prune(this.now())
    return this.entries.reduce((sum, entry) => sum + entry.tokens, 0)
  }

  /** Blocks until `inputTokens` fits the rolling window, then charges it. */
  async acquire(inputTokens: number, signal?: AbortSignal): Promise<number> {
    if (!this.enabled) return 0
    let waitMs = 0
    const run = async () => {
      const tokens = Math.max(0, Math.floor(inputTokens))
      for (;;) {
        throwIfAborted(signal)
        const now = this.now()
        this.prune(now)
        const used = this.entries.reduce((sum, entry) => sum + entry.tokens, 0)
        if (used + tokens <= this.limit || this.entries.length === 0) {
          this.entries.push({ at: now, tokens })
          return waitMs
        }
        // Wait until enough of the oldest entries have aged out.
        let freed = 0
        let targetAt = now
        for (const entry of this.entries) {
          freed += entry.tokens
          targetAt = entry.at + this.windowMs
          if (used - freed + tokens <= this.limit) break
        }
        const wait = Math.max(1, targetAt - now)
        waitMs += wait
        this.events.onPacingDelay?.({ waitMs: wait, inputTokens: tokens, windowTokens: used, limit: this.limit })
        await this.sleep(wait, signal)
      }
    }
    const acquired = this.queue.then(run, run)
    this.queue = acquired.then(() => undefined, () => undefined)
    return acquired
  }

  private prune(now: number) {
    const cutoff = now - this.windowMs
    while (this.entries.length > 0 && this.entries[0].at <= cutoff) this.entries.shift()
  }
}

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    const onAbort = () => {
      cleanup()
      reject(abortError())
    }
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function abortError(): Error {
  const error = new Error('Request aborted while waiting for the rate-limit window.')
  error.name = 'AbortError'
  return error
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError()
}

/** Estimates the input-token size of a model request for pacing charges. */
export function estimateRequestInputTokens(request: ModelRequest, fallback = 0): number {
  try {
    const text = typeof request.input === 'string'
      ? request.input
      : JSON.stringify(request.input ?? '')
    const system = request.systemInstructions ?? ''
    const tools = request.tools?.length ? JSON.stringify(request.tools) : ''
    const estimated = Math.ceil((text.length + system.length + tools.length) / 4)
    return estimated > 0 ? estimated : fallback
  } catch {
    return fallback
  }
}

/**
 * Wraps the real OpenAI provider model so every request waits on the pacer
 * before it leaves. The wrapped model keeps the underlying provider's own
 * retry advice, so SDK-level retries still apply.
 */
export function withItpmPacing(provider: ModelProvider, pacer: ItpmPacer): ModelProvider {
  return {
    async getModel(modelName?: string): Promise<Model> {
      const underlying = await provider.getModel(modelName)
      const wrapped: Model = {
        supportsPromptModelSelection: underlying.supportsPromptModelSelection,
        getRetryAdvice: underlying.getRetryAdvice?.bind(underlying),
        async getResponse(request: ModelRequest): Promise<ModelResponse> {
          await pacer.acquire(estimateRequestInputTokens(request), request.signal)
          return underlying.getResponse(request)
        },
        async *getStreamedResponse(request: ModelRequest): AsyncIterable<StreamEvent> {
          await pacer.acquire(estimateRequestInputTokens(request), request.signal)
          yield* underlying.getStreamedResponse(request)
        },
      }
      return wrapped
    },
  }
}

export interface RateLimitSummary {
  retries: number
  pacingDelays: number
  totalPacingWaitMs: number
  lastRetryAt?: number
  lastStatus?: number
}

/** Mutable counters fed by {@link RateLimitEvents} callbacks. */
export class RateLimitTracker {
  retries = 0
  pacingDelays = 0
  totalPacingWaitMs = 0
  lastRetryAt?: number
  lastStatus?: number

  readonly events: RateLimitEvents = {
    onRetry: (info) => {
      this.retries += 1
      this.lastRetryAt = Date.now()
      this.lastStatus = info.status
    },
    onPacingDelay: (info) => {
      this.pacingDelays += 1
      this.totalPacingWaitMs += info.waitMs
    },
  }

  snapshot(): RateLimitSummary {
    return {
      retries: this.retries,
      pacingDelays: this.pacingDelays,
      totalPacingWaitMs: this.totalPacingWaitMs,
      lastRetryAt: this.lastRetryAt,
      lastStatus: this.lastStatus,
    }
  }

  applyToRun(run: RunRecord) {
    run.rateLimitRetries = this.retries
    run.rateLimitPacingDelays = this.pacingDelays
    run.rateLimitPacingWaitMs = this.totalPacingWaitMs
  }
}

/**
 * Narrows an unknown error to a retryable HTTP status, if present. Handles
 * the OpenAI SDK `APIError` shape (`status` property) as well as plain
 * objects with a numeric `status`/`statusCode`.
 */
export function retryableStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const record = error as Record<string, unknown>
  const status = typeof record.status === 'number' ? record.status : typeof record.statusCode === 'number' ? record.statusCode : undefined
  return status !== undefined && (RETRYABLE_HTTP_STATUSES as readonly number[]).includes(status) ? status : undefined
}
