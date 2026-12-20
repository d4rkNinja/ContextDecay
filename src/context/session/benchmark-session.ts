import type { AgentInputItem, Session } from '@openai/agents-core'
import type { SessionItemRecord } from '@/types'
import { uid } from '@/lib/utils'

export interface SessionStoreAdapter {
  load(experimentId: string, runId: string, agentId: string): Promise<SessionItemRecord[]>
  append(records: SessionItemRecord[]): Promise<void>
  replaceAll(experimentId: string, runId: string, agentId: string, records: SessionItemRecord[]): Promise<void>
  archive(experimentId: string, runId: string, agentId: string, beforeCycle: number): Promise<void>
}

/**
 * Browser-persistent session implementing the Agents SDK Session interface.
 * The active item list is what the model sees; archived items are retained
 * exclusively for benchmark inspection.
 */
export class BenchmarkSession implements Session {
  private items: AgentInputItem[] = []
  private loaded = false
  private sessionId: string
  private compactionCycle = 0
  /** When false, pre-compaction history is discarded instead of archived for inspection. */
  retainArchived = true
  private readonly experimentId: string
  private readonly runId: string
  private readonly agentId: string
  private readonly store?: SessionStoreAdapter

  constructor(
    experimentId: string,
    runId: string,
    agentId: string,
    store?: SessionStoreAdapter,
    sessionId?: string,
  ) {
    this.experimentId = experimentId
    this.runId = runId
    this.agentId = agentId
    this.store = store
    this.sessionId = sessionId ?? uid('session')
  }

  async initialize(): Promise<void> {
    if (this.loaded) return
    if (this.store) {
      const records = await this.store.load(this.experimentId, this.runId, this.agentId)
      const active = records.filter((r) => !r.archived).sort((a, b) => a.timestamp - b.timestamp)
      this.items = active.map((r) => r.item as AgentInputItem)
      this.compactionCycle = records.reduce((max, r) => Math.max(max, r.compactionCycle), 0)
      this.sessionId = records[0]?.id ? `${this.agentId}_${this.runId}` : this.sessionId
    }
    this.loaded = true
  }

  async getSessionId(): Promise<string> {
    return this.sessionId
  }

  async getItems(limit?: number): Promise<AgentInputItem[]> {
    await this.initialize()
    if (limit === undefined) return [...this.items]
    if (limit <= 0) return []
    return this.items.slice(-limit)
  }

  async addItems(items: AgentInputItem[]): Promise<void> {
    await this.initialize()
    if (items.length === 0) return
    this.items.push(...items)
    if (this.store) {
      const now = Date.now()
      await this.store.append(items.map((item) => ({
        id: uid('sitem'),
        experimentId: this.experimentId,
        runId: this.runId,
        agentId: this.agentId,
        timestamp: now,
        item,
        archived: false,
        compactionCycle: this.compactionCycle,
      })))
    }
  }

  async popItem(): Promise<AgentInputItem | undefined> {
    await this.initialize()
    const item = this.items.pop()
    if (this.store) {
      const records = await this.store.load(this.experimentId, this.runId, this.agentId)
      const active = records.filter((r) => !r.archived).sort((a, b) => a.timestamp - b.timestamp)
      const last = active.at(-1)
      if (last) await this.store.replaceAll(this.experimentId, this.runId, this.agentId, active.slice(0, -1))
    }
    return item
  }

  async clearSession(): Promise<void> {
    await this.initialize()
    this.items = []
    if (this.store) await this.store.replaceAll(this.experimentId, this.runId, this.agentId, [])
  }

  async replaceActiveItems(items: AgentInputItem[], cycle: number): Promise<void> {
    await this.initialize()
    this.items = [...items]
    this.compactionCycle = cycle
    if (this.store) {
      const now = Date.now()
      await this.store.archive(this.experimentId, this.runId, this.agentId, cycle)
      await this.store.append(items.map((item) => ({
        id: uid('sitem'),
        experimentId: this.experimentId,
        runId: this.runId,
        agentId: this.agentId,
        timestamp: now,
        item,
        archived: false,
        compactionCycle: cycle,
      })))
    }
  }

  async appendArchived(items: AgentInputItem[], cycle: number): Promise<void> {
    if (!this.store || !this.retainArchived) return
    const now = Date.now()
    await this.store.append(items.map((item) => ({
      id: uid('sitem'),
      experimentId: this.experimentId,
      runId: this.runId,
      agentId: this.agentId,
      timestamp: now,
      item,
      archived: true,
      compactionCycle: cycle,
    })))
  }

  async archivedItems(): Promise<AgentInputItem[]> {
    if (!this.store) return []
    const records = await this.store.load(this.experimentId, this.runId, this.agentId)
    return records.filter((r) => r.archived).sort((a, b) => a.timestamp - b.timestamp).map((r) => r.item as AgentInputItem)
  }

  snapshot(): AgentInputItem[] {
    return structuredClone(this.items)
  }
}

export function estimateTokens(items: AgentInputItem[]): number {
  let chars = 0
  for (const item of items) {
    chars += JSON.stringify(item).length
  }
  return Math.ceil(chars / 4)
}

export function extractItemText(item: AgentInputItem): string {
  if (!('content' in item)) return ''
  const content = item.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && 'text' in part) return String(part.text)
        return ''
      })
      .join('\n')
  }
  return ''
}

export function isToolGroupItem(item: AgentInputItem): boolean {
  const type = (item as { type?: string }).type
  return type === 'function_call' || type === 'function_call_result' || type === 'hosted_tool_call' || type === 'computer_call' || type === 'computer_call_result'
}
