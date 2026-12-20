export interface EventIndex {
  byType: Record<string, number>
  bySeverity: Record<string, number>
  total: number
  failureEvents: number
  compactionEvents: number
}

type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void }

/**
 * Typed wrapper around the analysis worker. Falls back to synchronous
 * computation when Workers are unavailable (jsdom tests, restricted browsers).
 */
export class AnalysisWorkerClient {
  private worker: Worker | null = null
  private pending = new Map<number, Pending>()
  private nextId = 1

  constructor() {
    if (typeof Worker === 'undefined') return
    try {
      this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' })
      this.worker.onmessage = (event: MessageEvent<{ id: number; result: unknown }>) => {
        const entry = this.pending.get(event.data.id)
        if (!entry) return
        this.pending.delete(event.data.id)
        entry.resolve(event.data.result)
      }
      this.worker.onerror = (event) => {
        for (const entry of this.pending.values()) entry.reject(new Error(event.message || 'Analysis worker failed'))
        this.pending.clear()
      }
    } catch {
      this.worker = null
    }
  }

  private request<T>(message: Record<string, unknown>): Promise<T> {
    if (!this.worker) return Promise.reject(new Error('Worker unavailable'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject })
      this.worker!.postMessage({ id, ...message })
    })
  }

  async estimateTokens(text: string): Promise<number> {
    if (!this.worker) return Math.ceil(text.length / 4)
    return this.request<number>({ type: 'estimate-tokens', text })
  }

  async indexEvents(events: Array<{ type: string; severity?: string }>): Promise<EventIndex> {
    if (!this.worker) {
      const byType: Record<string, number> = {}
      const bySeverity: Record<string, number> = {}
      for (const item of events) {
        byType[item.type] = (byType[item.type] ?? 0) + 1
        const severity = item.severity ?? 'info'
        bySeverity[severity] = (bySeverity[severity] ?? 0) + 1
      }
      return {
        byType,
        bySeverity,
        total: events.length,
        failureEvents: events.filter((item) => item.type === 'failure.detected').length,
        compactionEvents: events.filter((item) => item.type.startsWith('compaction.')).length,
      }
    }
    return this.request<EventIndex>({ type: 'index-events', events })
  }

  dispose() {
    this.worker?.terminate()
    this.worker = null
  }
}

export const analysisWorker = new AnalysisWorkerClient()
