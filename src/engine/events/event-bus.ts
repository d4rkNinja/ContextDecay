import { uid } from '@/lib/utils'
import type { BenchmarkEvent, BenchmarkEventType } from '@/types'

type Listener = (events: BenchmarkEvent[]) => void
type AnyListener = (event: BenchmarkEvent) => void

export interface EventBusOptions {
  flushIntervalMs?: number
  maxQueue?: number
}

export class EventBus {
  private listeners = new Set<Listener>()
  private anyListeners = new Set<AnyListener>()
  private queue: BenchmarkEvent[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private sequence = 0
  private flushIntervalMs: number
  private maxQueue: number
  private persistHandler?: (events: BenchmarkEvent[]) => void | Promise<void>

  constructor(options: EventBusOptions = {}) {
    this.flushIntervalMs = options.flushIntervalMs ?? 60
    this.maxQueue = options.maxQueue ?? 5000
  }

  setPersistHandler(handler: (events: BenchmarkEvent[]) => void | Promise<void>) {
    this.persistHandler = handler
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  subscribeAll(listener: AnyListener): () => void {
    this.anyListeners.add(listener)
    return () => this.anyListeners.delete(listener)
  }

  nextSequence(): number {
    this.sequence += 1
    return this.sequence
  }

  currentSequence(): number {
    return this.sequence
  }

  emit(
    input: Omit<BenchmarkEvent, 'id' | 'sequence' | 'timestamp' | 'compactionCount'> & {
      id?: string
      timestamp?: number
      compactionCount?: number
    },
  ): BenchmarkEvent {
    const event: BenchmarkEvent = {
      id: input.id ?? uid('evt'),
      experimentId: input.experimentId,
      runId: input.runId,
      agentId: input.agentId,
      sequence: this.nextSequence(),
      timestamp: input.timestamp ?? Date.now(),
      type: input.type,
      contextTokens: input.contextTokens,
      cumulativeTokens: input.cumulativeTokens,
      compactionCount: input.compactionCount ?? 0,
      durationMs: input.durationMs,
      severity: input.severity ?? 'info',
      payload: input.payload,
    }
    this.queue.push(event)
    if (this.queue.length > this.maxQueue) {
      this.queue.splice(0, this.queue.length - this.maxQueue)
    }
    this.schedule()
    return event
  }

  emitType(
    type: BenchmarkEventType,
    base: Omit<BenchmarkEvent, 'id' | 'sequence' | 'timestamp' | 'type' | 'payload' | 'compactionCount'> & {
      payload: unknown
      compactionCount?: number
      severity?: BenchmarkEvent['severity']
    },
  ): BenchmarkEvent {
    return this.emit({ ...base, type, payload: base.payload })
  }

  private schedule() {
    if (this.timer) return
    this.timer = setTimeout(() => this.flush(), this.flushIntervalMs)
  }

  flush(): BenchmarkEvent[] {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.queue.length === 0) return []
    const events = this.queue
    this.queue = []
    for (const listener of this.listeners) listener(events)
    for (const event of events) {
      for (const listener of this.anyListeners) listener(event)
    }
    if (this.persistHandler) void this.persistHandler(events)
    return events
  }

  resetSequence(value = 0) {
    this.sequence = value
  }

  clear() {
    this.queue = []
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
