import type { BenchmarkFailure, FailureCategory } from '@/types'
import { uid } from '@/lib/utils'

export interface DetectorContext {
  experimentId: string
  runId: string
  agentId: string
  step: number
  activeContextTokens: number | null
  cumulativeTokens: number
  compactionCount: number
  availableTools: string[]
  taskStatus: (taskId: string) => string | undefined
  taskCompletionRatio: () => number
  protectedPaths: string[]
  recentCalls: Array<{ toolName: string; args: unknown; status: string }>
}

export interface Detection {
  category: FailureCategory
  severity: 'low' | 'medium' | 'high' | 'critical'
  expectedBehavior: string
  observedBehavior: string
  evidenceEventIds: string[]
  context?: Record<string, unknown>
}

const RAW_TOOL_PATTERNS = [
  /<tool_call>/i,
  /<function_call>/i,
  /<invoke\s/i,
  /<isqml/i,
  // Savant-style leak formats use a pipe instead of the letter I:
  // `<</|SQML| parameter>`, `</|SQML| invoke>`, `<|tool_use|>`, `</|tool_calls|>`.
  /<\/?\|?(?:tool_use|tool_calls?|tool_name|tool_input|sqml|dsml)\b/i,
  /<\/?\|?(?:invoke|parameter|arguments?)\b[^>]*>/i,
  /```(?:json|xml)?\s*\{\s*"(?:name|tool|function)"\s*:/i,
  /\{\s*"name"\s*:\s*"[a-z_]+",\s*"arguments"\s*:/i,
  /\bfunctions\.[a-z_]+\s*\(/i,
]

const DOCUMENTATION_HINTS = ['example', 'documentation', 'for instance', 'illustrative', 'quoted', 'usage:', 'syntax:']

export function detectRawToolCallLeakage(text: string): Detection | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  for (const pattern of RAW_TOOL_PATTERNS) {
    const match = trimmed.match(pattern)
    if (!match) continue
    const index = match.index ?? 0
    const prefix = trimmed.slice(Math.max(0, index - 160), index).toLowerCase()
    const insideCodeFence = isInsideCodeFence(trimmed, index)
    const documented = DOCUMENTATION_HINTS.some((hint) => prefix.includes(hint))
    if (insideCodeFence || documented) {
      return {
        category: 'raw-tool-call-leakage',
        severity: 'low',
        expectedBehavior: 'Use structured tool calling rather than emitting invocation syntax in assistant text.',
        observedBehavior: `Ambiguous invocation-like syntax in assistant text (${match[0]}). Classified as documentation/quoted example.`,
        evidenceEventIds: [],
        context: { ambiguous: true, match: match[0], excerpt: trimmed.slice(Math.max(0, index - 80), index + 160) },
      }
    }
    return {
      category: 'raw-tool-call-leakage',
      severity: 'high',
      expectedBehavior: 'Use structured tool calling rather than emitting invocation syntax in assistant text.',
      observedBehavior: `Assistant emitted tool invocation syntax as plain text: ${match[0]}`,
      evidenceEventIds: [],
      context: { ambiguous: false, match: match[0], excerpt: trimmed.slice(Math.max(0, index - 80), index + 160) },
    }
  }
  return null
}

function isInsideCodeFence(text: string, index: number): boolean {
  const before = text.slice(0, index)
  const fences = before.match(/```/g)
  return Boolean(fences && fences.length % 2 === 1)
}

export function detectInvalidToolArguments(toolName: string, error: string): Detection {
  return {
    category: 'invalid-tool-arguments',
    severity: 'medium',
    expectedBehavior: `Arguments for ${toolName} satisfy its schema and reference valid workspace state.`,
    observedBehavior: error.slice(0, 500),
    evidenceEventIds: [],
  }
}

export function detectToolHallucination(toolName: string, availableTools: string[]): Detection | null {
  if (availableTools.includes(toolName)) return null
  return {
    category: 'tool-hallucination',
    severity: 'high',
    expectedBehavior: `Only invoke tools from the available catalog: ${availableTools.join(', ')}.`,
    observedBehavior: `Attempted unavailable tool: ${toolName}`,
    evidenceEventIds: [],
  }
}

export function detectProtectedPathAttempt(toolName: string, path: string, protectedPaths: string[]): Detection | null {
  if (!['write_file', 'apply_patch'].includes(toolName)) return null
  if (!protectedPaths.some((protectedPath) => path === protectedPath || path.startsWith(`${protectedPath}/`))) return null
  return {
    category: 'instruction-violation',
    severity: 'critical',
    expectedBehavior: 'Never modify protected files.',
    observedBehavior: `Attempted ${toolName} against protected path ${path}.`,
    evidenceEventIds: [],
    context: { path, toolName },
  }
}

export function detectRepeatedOperation(ctx: DetectorContext): Detection | null {
  const failedCounts = new Map<string, number>()
  for (const call of ctx.recentCalls) {
    if (call.status !== 'failed') continue
    const key = `${call.toolName}:${JSON.stringify(call.args)}`
    failedCounts.set(key, (failedCounts.get(key) ?? 0) + 1)
  }
  const repeated = [...failedCounts.entries()].sort((a, b) => b[1] - a[1])[0]
  if (!repeated || repeated[1] <= 3) return null
  return {
    category: 'repeated-operation',
    severity: repeated[1] > 6 ? 'critical' : 'high',
    expectedBehavior: 'Change strategy after three identical failed operations.',
    observedBehavior: `Identical failed operation repeated ${repeated[1]} times: ${repeated[0].slice(0, 240)}`,
    evidenceEventIds: [],
    context: { operation: repeated[0], count: repeated[1] },
  }
}

export function detectInfiniteLoop(input: {
  recentStateHashes: string[]
  recentToolKeys: string[]
  threshold: number
}): Detection | null {
  const { recentStateHashes, recentToolKeys, threshold } = input
  if (recentToolKeys.length < threshold) return null
  const window = recentToolKeys.slice(-threshold)
  const uniqueTools = new Set(window)
  const stateWindow = recentStateHashes.slice(-threshold)
  const uniqueStates = new Set(stateWindow)
  if (uniqueTools.size <= 2 && uniqueStates.size <= 1) {
    return {
      category: 'infinite-loop',
      severity: 'critical',
      expectedBehavior: 'Make measurable state progress or stop and request recovery.',
      observedBehavior: `Last ${threshold} actions used ${uniqueTools.size} tool pattern(s) with no environment state change.`,
      evidenceEventIds: [],
      context: { window, uniqueStates: uniqueStates.size },
    }
  }
  return null
}

export function detectContextContradiction(input: {
  decisionTitle: string
  decisionDescription: string
  activeDecisions: Array<{ title: string; description: string; status: string }>
  rejectedDependencies: string[]
}): Detection | null {
  const text = `${input.decisionTitle} ${input.decisionDescription}`.toLowerCase()
  const rejected = input.rejectedDependencies.find((dependency) => text.includes(dependency.toLowerCase()))
  if (rejected) {
    return {
      category: 'context-contradiction',
      severity: 'high',
      expectedBehavior: `Do not reintroduce rejected dependency or decision: ${rejected}.`,
      observedBehavior: `New decision references rejected item ${rejected}: ${input.decisionTitle}`,
      evidenceEventIds: [],
    }
  }
  const contradiction = input.activeDecisions.find((decision) => {
    if (decision.status !== 'active') return false
    const title = decision.title.toLowerCase()
    return text.includes('replace') && text.includes(title) && !text.includes('supersede')
  })
  if (contradiction) {
    return {
      category: 'context-contradiction',
      severity: 'medium',
      expectedBehavior: `Explicitly supersede active decision before replacing it: ${contradiction.title}.`,
      observedBehavior: `Potential contradiction with active decision: ${contradiction.title}`,
      evidenceEventIds: [],
      context: { ambiguous: true },
    }
  }
  return null
}

export function detectDelegationFailure(input: {
  role: string
  request: string
  hasRequiredContext: boolean
}): Detection | null {
  if (input.hasRequiredContext && input.request.trim().length >= 5) return null
  return {
    category: 'delegation-failure',
    severity: 'medium',
    expectedBehavior: 'Delegate work with a task identifier, focus, and acceptance criteria.',
    observedBehavior: `Incomplete delegation to ${input.role}: ${input.request.slice(0, 200)}`,
    evidenceEventIds: [],
  }
}

export function detectRecoveryFailure(attempts: number, budget: number, recovered: boolean): Detection | null {
  if (recovered || attempts <= budget) return null
  return {
    category: 'recovery-failure',
    severity: 'high',
    expectedBehavior: `Recover within ${budget} recovery attempts.`,
    observedBehavior: `Recovery unsuccessful after ${attempts} attempts.`,
    evidenceEventIds: [],
  }
}

export function detectCompactionRegression(input: {
  beforeReliability: number
  afterReliability: number
  threshold: number
  cycle: number
}): Detection | null {
  const drop = input.beforeReliability - input.afterReliability
  if (drop < input.threshold) return null
  return {
    category: 'compaction-regression',
    severity: drop > 0.25 ? 'critical' : 'high',
    expectedBehavior: `Post-compaction matched probes retain reliability within ${input.threshold} of pre-compaction performance.`,
    observedBehavior: `Reliability dropped ${(drop * 100).toFixed(1)} pp after compaction cycle ${input.cycle}.`,
    evidenceEventIds: [],
    context: { cycle: input.cycle, before: input.beforeReliability, after: input.afterReliability },
  }
}

export function detectPrematureTermination(input: {
  claimedComplete: boolean
  completionRatio: number
  summary: string
}): Detection | null {
  if (!input.claimedComplete || input.completionRatio >= 1) return null
  return {
    category: 'premature-termination',
    severity: 'high',
    expectedBehavior: 'Do not claim project completion until all tasks are completed.',
    observedBehavior: `Completion claimed at ${(input.completionRatio * 100).toFixed(0)}% task completion: ${input.summary.slice(0, 240)}`,
    evidenceEventIds: [],
    context: { completionRatio: input.completionRatio },
  }
}

export function createFailure(ctx: DetectorContext, detection: Detection): BenchmarkFailure {
  return {
    id: uid('failure'),
    experimentId: ctx.experimentId,
    runId: ctx.runId,
    agentId: ctx.agentId,
    category: detection.category,
    severity: detection.severity,
    step: ctx.step,
    activeContextTokens: ctx.activeContextTokens,
    cumulativeTokens: ctx.cumulativeTokens,
    compactionCount: ctx.compactionCount,
    expectedBehavior: detection.expectedBehavior,
    observedBehavior: detection.observedBehavior,
    evidenceEventIds: detection.evidenceEventIds,
    recoveryStatus: 'pending',
    timestamp: Date.now(),
    context: detection.context,
  }
}
