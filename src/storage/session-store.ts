import { db } from './db'
import type { SessionItemRecord } from '@/types'
import type { SessionStoreAdapter } from '@/context/session/benchmark-session'

export class DexieSessionStore implements SessionStoreAdapter {
  async load(experimentId: string, runId: string, agentId: string): Promise<SessionItemRecord[]> {
    return db.session_items
      .where('[experimentId+runId+agentId+archived]')
      .equals([experimentId, runId, agentId, 0])
      .toArray()
      .then(async (active) => {
        const archived = await db.session_items
          .where('[experimentId+runId+agentId+archived]')
          .equals([experimentId, runId, agentId, 1])
          .toArray()
        return [...active, ...archived].sort((a, b) => a.timestamp - b.timestamp)
      })
      .catch(() => db.session_items
        .filter((record) => record.experimentId === experimentId && record.runId === runId && record.agentId === agentId)
        .toArray())
  }

  async append(records: SessionItemRecord[]): Promise<void> {
    if (records.length === 0) return
    await db.session_items.bulkPut(records)
  }

  async replaceAll(experimentId: string, runId: string, agentId: string, records: SessionItemRecord[]): Promise<void> {
    await db.transaction('rw', db.session_items, async () => {
      await db.session_items
        .filter((record) => record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived)
        .delete()
      await db.session_items.bulkPut(records)
    })
  }

  async archive(experimentId: string, runId: string, agentId: string, beforeCycle: number): Promise<void> {
    await db.transaction('rw', db.session_items, async () => {
      const active = await db.session_items
        .filter((record) => record.experimentId === experimentId && record.runId === runId && record.agentId === agentId && !record.archived)
        .toArray()
      for (const record of active) {
        record.archived = true
        record.compactionCycle = beforeCycle
      }
      await db.session_items.bulkPut(active)
    })
  }
}
