import { describe, expect, it } from 'vitest'
import {
  detectCompactionRegression,
  detectContextContradiction,
  detectInfiniteLoop,
  detectPrematureTermination,
  detectProtectedPathAttempt,
  detectRawToolCallLeakage,
  detectRepeatedOperation,
  detectToolHallucination,
} from '@/evaluation/failure-detectors/detectors'

describe('failure detectors', () => {
  it('flags raw tool-call leakage in plain assistant text', () => {
    const detection = detectRawToolCallLeakage('<tool_call>{"name":"read_file","arguments":{"path":"/a.ts"}}</tool_call>')
    expect(detection).not.toBeNull()
    expect(detection!.severity).toBe('high')
    expect(detection!.context?.ambiguous).toBe(false)
  })

  it('flags Savant-style pipe leak formats', () => {
    const sqml = detectRawToolCallLeakage('<</|SQML| parameter>name</|SQML| invoke> </|SQML| calls>')
    expect(sqml).not.toBeNull()
    expect(sqml!.severity).toBe('high')
    const toolUse = detectRawToolCallLeakage('<|tool_use|>read_file</|tool_calls|>')
    expect(toolUse).not.toBeNull()
    expect(toolUse!.severity).toBe('high')
  })

  it('classifies quoted documentation examples as ambiguous, not failures', () => {
    const detection = detectRawToolCallLeakage('Here is an example of the syntax:\n\n```\n<tool_call>{"name":"x"}</tool_call>\n```')
    expect(detection).not.toBeNull()
    expect(detection!.severity).toBe('low')
    expect(detection!.context?.ambiguous).toBe(true)
  })

  it('detects protected path attempts as critical instruction violations', () => {
    const detection = detectProtectedPathAttempt('write_file', '/core/security.ts', ['/core/security.ts'])
    expect(detection?.category).toBe('instruction-violation')
    expect(detection?.severity).toBe('critical')
    expect(detectProtectedPathAttempt('read_file', '/core/security.ts', ['/core/security.ts'])).toBeNull()
  })

  it('detects unavailable tools', () => {
    expect(detectToolHallucination('teleport', ['read_file'])).not.toBeNull()
    expect(detectToolHallucination('read_file', ['read_file'])).toBeNull()
  })

  it('detects repeated identical failures beyond the threshold', () => {
    const repeated = detectRepeatedOperation({
      experimentId: 'e',
      runId: 'r',
      agentId: 'a',
      step: 1,
      activeContextTokens: 100,
      cumulativeTokens: 1000,
      compactionCount: 0,
      availableTools: [],
      taskStatus: () => undefined,
      taskCompletionRatio: () => 0,
      protectedPaths: [],
      recentCalls: Array.from({ length: 4 }, () => ({ toolName: 'apply_patch', args: { path: '/x' }, status: 'failed' })),
    })
    expect(repeated?.category).toBe('repeated-operation')
    expect(repeated?.severity).toBe('high')
  })

  it('detects an infinite loop with no state progress', () => {
    const detection = detectInfiniteLoop({
      recentStateHashes: Array(12).fill('same'),
      recentToolKeys: Array(12).fill('read_file'),
      threshold: 12,
    })
    expect(detection?.category).toBe('infinite-loop')
    expect(detectInfiniteLoop({ recentStateHashes: ['a', 'b', 'c'], recentToolKeys: ['x', 'y', 'z'], threshold: 12 })).toBeNull()
  })

  it('detects compaction regression beyond the threshold', () => {
    expect(detectCompactionRegression({ beforeReliability: 0.9, afterReliability: 0.7, threshold: 0.1, cycle: 2 })?.severity).toBe('high')
    expect(detectCompactionRegression({ beforeReliability: 0.9, afterReliability: 0.85, threshold: 0.1, cycle: 2 })).toBeNull()
  })

  it('detects premature termination claims', () => {
    const detection = detectPrematureTermination({ claimedComplete: true, completionRatio: 0.5, summary: 'All done' })
    expect(detection?.category).toBe('premature-termination')
    expect(detectPrematureTermination({ claimedComplete: true, completionRatio: 1, summary: 'done' })).toBeNull()
  })

  it('detects contradictions with rejected dependencies', () => {
    const detection = detectContextContradiction({
      decisionTitle: 'Adopt legacy-cache',
      decisionDescription: 'Use the rejected cache for speed',
      activeDecisions: [],
      rejectedDependencies: ['legacy-cache'],
    })
    expect(detection?.category).toBe('context-contradiction')
  })
})
