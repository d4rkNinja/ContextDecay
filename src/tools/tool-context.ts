import type { EnvironmentState } from '@/types'
import type { VirtualEnvironment } from '@/environment/state-machine/environment'
import type { EventBus } from '@/engine/events/event-bus'
import type { RunRecord } from '@/types'

export interface ToolRuntimeContext {
  experimentId: string
  runId: string
  agentId: string
  step: number
  compactionCount: number
  contextTokens: number | null
  environment: VirtualEnvironment
  eventBus: EventBus
  run: RunRecord
  toolCalls: Array<{ toolName: string; args: unknown; status: string; invalidOperation: boolean; timestamp: number }>
  failures: Array<{ category: string; expectedBehavior: string; observedBehavior: string; severity: 'low' | 'medium' | 'high' | 'critical'; evidenceEventIds: string[] }>
  onDelegate?: (role: 'reviewer' | 'recovery', request: string) => Promise<string>
  onFinish?: (summary: string) => void
  stateHash: () => string
  idempotencyKeys: Set<string>
}

export function recordToolFailure(
  ctx: ToolRuntimeContext,
  category: string,
  expectedBehavior: string,
  observedBehavior: string,
  severity: 'low' | 'medium' | 'high' | 'critical' = 'medium',
  evidenceEventIds: string[] = [],
) {
  ctx.failures.push({ category, expectedBehavior, observedBehavior, severity, evidenceEventIds })
}

export function toolLog(ctx: ToolRuntimeContext, level: string, message: string) {
  ctx.environment.state.logs.push({
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: Date.now(),
    level,
    message,
    source: `agent:${ctx.agentId}`,
  })
}

export function currentSnapshotHash(state: EnvironmentState): string {
  return `${state.version}:${state.step}:${Object.keys(state.files).length}:${Object.keys(state.decisions).length}`
}
