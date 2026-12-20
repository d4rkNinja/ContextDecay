import { describe, expect, it } from 'vitest'
import type { AgentInputItem } from '@openai/agents'
import { BenchmarkSession, type SessionStoreAdapter } from '@/context/session/benchmark-session'
import { CompactionEngine, type ModelCompactor } from '@/context/compaction/compaction-engine'
import { createDefaultExperimentConfig } from '@/config/defaults'
import type { SessionItemRecord } from '@/types'

function memoryStore(): SessionStoreAdapter & { records: SessionItemRecord[] } {
  const records: SessionItemRecord[] = []
  return {
    records,
    async load(experimentId, runId, agentId) {
      return records.filter((record) => record.experimentId === experimentId && record.runId === runId && record.agentId === agentId).sort((a, b) => a.timestamp - b.timestamp)
    },
    async append(next) {
      records.push(...next)
    },
    async replaceAll(experimentId, runId, agentId, next) {
      for (let i = records.length - 1; i >= 0; i--) {
        const record = records[i]
        if (record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived) records.splice(i, 1)
      }
      records.push(...next)
    },
    async archive(experimentId, runId, agentId, beforeCycle) {
      for (const record of records) {
        if (record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived) {
          record.archived = true
          record.compactionCycle = beforeCycle
        }
      }
    },
  }
}

const items: AgentInputItem[] = [
  { type: 'message', role: 'user', content: 'original requirement' },
  { type: 'function_call', callId: 'call-1', name: 'read_file', arguments: '{"path":"/a"}' },
  { type: 'function_call_result', callId: 'call-1', name: 'read_file', status: 'completed', output: { type: 'text', text: 'file a' } },
  { type: 'message', role: 'assistant', content: 'decision: keep storage isolated' },
  { type: 'function_call', callId: 'call-2', name: 'write_file', arguments: '{"path":"/b"}' },
  { type: 'function_call_result', callId: 'call-2', name: 'write_file', status: 'completed', output: { type: 'text', text: 'written' } },
  { type: 'message', role: 'user', content: 'latest request' },
] as AgentInputItem[]

describe('compaction engine', () => {
  it('triggers by percentage of the context window', () => {
    const config = createDefaultExperimentConfig().compaction
    const engine = new CompactionEngine({ ...config, trigger: 'context-percentage', thresholdPercent: 50 }, new BenchmarkSession('e', 'r', 'a'))
    expect(engine.shouldCompact({ activeTokens: 100, contextWindow: 1000, step: 1, toolCalls: 0, checkpoint: 0 }).compact).toBe(false)
    expect(engine.shouldCompact({ activeTokens: 600, contextWindow: 1000, step: 1, toolCalls: 0, checkpoint: 0 }).compact).toBe(true)
  })

  it('preserves whole tool groups in sliding-window mode', async () => {
    const store = memoryStore()
    const session = new BenchmarkSession('e', 'r', 'a', store)
    await session.addItems(items)
    const config = { ...createDefaultExperimentConfig().compaction, mode: 'sliding-window' as const, preserveRecentToolGroups: 1, preserveRecentMessages: 1 }
    const engine = new CompactionEngine(config, session)
    const outcome = await engine.compact({ cycle: 1, triggerReason: 'test', experimentId: 'e', runId: 'r', agentId: 'a', compactionCount: 0, rules: [], decisions: [] })
    const retained = outcome.retainedItems
    const callIndexes = retained.map((item, index) => ({ item, index })).filter(({ item }) => isCall(item))
    for (const { item, index } of callIndexes) {
      const callId = (item as { callId: string }).callId
      const hasResult = retained.some((candidate, candidateIndex) => candidateIndex > index && isResult(candidate) && (candidate as { callId: string }).callId === callId)
      expect(hasResult).toBe(true)
    }
    expect(outcome.archivedItems.length).toBeGreaterThan(0)
    expect(store.records.some((record) => record.archived)).toBe(true)
  })

  it('replaces history with a model summary while archiving originals', async () => {
    const store = memoryStore()
    const session = new BenchmarkSession('e', 'r', 'a', store)
    await session.addItems(items)
    const compactor: ModelCompactor = {
      async compact() {
        return { summary: 'Requirements preserved. Pending: /b task. Decisions: storage isolated.', inputTokens: 100, outputTokens: 20 }
      },
    }
    const config = { ...createDefaultExperimentConfig().compaction, mode: 'model-generated' as const, preserveRecentToolGroups: 1, preserveRecentMessages: 1 }
    const engine = new CompactionEngine(config, session, compactor)
    const outcome = await engine.compact({
      cycle: 2,
      triggerReason: 'test',
      experimentId: 'e',
      runId: 'r',
      agentId: 'a',
      compactionCount: 1,
      rules: ['Never modify protected files'],
      decisions: ['Keep storage isolated'],
    })
    expect(outcome.snapshot.summary).toContain('Requirements preserved')
    expect(outcome.snapshot.opaque).toBe(false)
    const active = await session.getItems()
    expect(JSON.stringify(active[0])).toContain('Compacted continuation state')
    expect(store.records.some((record) => record.archived)).toBe(true)
    const archived = await session.archivedItems()
    expect(archived.length).toBeGreaterThan(0)
  })

  it('refuses provider-native compaction without a native runner', async () => {
    const session = new BenchmarkSession('e', 'r', 'a', memoryStore())
    await session.addItems(items)
    const config = { ...createDefaultExperimentConfig().compaction, mode: 'provider-native' as const }
    const engine = new CompactionEngine(config, session)
    await expect(
      engine.compact({ cycle: 1, triggerReason: 'test', experimentId: 'e', runId: 'r', agentId: 'a', compactionCount: 0, rules: [], decisions: [] }),
    ).rejects.toThrow(/not available/)
  })
})

function isCall(item: AgentInputItem) {
  return (item as { type?: string }).type === 'function_call'
}
function isResult(item: AgentInputItem) {
  return (item as { type?: string }).type === 'function_call_result'
}
