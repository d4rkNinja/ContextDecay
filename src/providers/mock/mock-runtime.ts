import { Runner } from '@openai/agents'
import { MockModelProvider, type MockBehavior } from './mock-provider'
import type { AgentRuntime } from '../runtime'

/**
 * Clearly labeled demo runtime. Deterministic mock responses, no network,
 * never used for a real benchmark result.
 */
export function createMockRuntime(behavior: MockBehavior = {}): AgentRuntime & { provider: MockModelProvider } {
  const provider = new MockModelProvider(behavior)
  const runner = new Runner({ modelProvider: provider })
  return { runner, provider }
}
