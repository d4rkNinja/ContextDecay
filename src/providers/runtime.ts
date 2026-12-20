import type { Runner } from '@openai/agents'

/**
 * Minimal runtime the orchestrator needs. Real provider bundles and the
 * clearly labeled demo (mock) bundle both satisfy it.
 */
export interface AgentRuntime {
  runner: Runner
  /** OpenAI client used only for provider-native compaction. */
  client?: unknown
}
