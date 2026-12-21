import type { Runner } from '@openai/agents'
import type { RateLimitTracker } from './rate-limit'

/**
 * Minimal runtime the orchestrator needs. Real provider bundles and the
 * clearly labeled demo (mock) bundle both satisfy it.
 */
export interface AgentRuntime {
  runner: Runner
  /** OpenAI client used only for provider-native compaction. */
  client?: unknown
  /**
   * Retry/pacing counters for real provider bundles. When present, the
   * orchestrator merges them into the run record and surfaces retries and
   * pacing waits as events.
   */
  rateLimit?: RateLimitTracker
}
