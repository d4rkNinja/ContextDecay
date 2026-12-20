import { db } from './db'
import type { BenchmarkEvent, BenchmarkFailure, CompactionSnapshot, InstructionTest, MetricSample, ModelRequestRecord, RunRecord, ToolExecutionRecord, WorkspaceSnapshot } from '@/types'

export class PersistenceSink {
  private eventBuffer: BenchmarkEvent[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private quotaWarned = false

  enqueueEvents(events: BenchmarkEvent[]) {
    this.eventBuffer.push(...events)
    if (this.eventBuffer.length >= 200) void this.flushEvents()
    else if (!this.flushTimer) this.flushTimer = setTimeout(() => void this.flushEvents(), 500)
  }

  async flushEvents() {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    const events = this.eventBuffer
    this.eventBuffer = []
    if (events.length === 0) return
    try {
      await db.benchmark_events.bulkPut(events)
      if (!this.quotaWarned && navigator.storage?.estimate) {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate()
        if (quota > 0 && usage / quota > 0.85) {
          this.quotaWarned = true
          console.warn('ContextDecay storage quota above 85%. Export and clean old experiments.')
        }
      }
    } catch (error) {
      console.error('Failed to persist benchmark events', error)
    }
  }

  async saveRun(run: RunRecord) {
    await db.runs.put(run)
  }

  async saveFailure(failure: BenchmarkFailure) {
    await db.failures.put(failure)
  }

  async saveToolExecution(record: ToolExecutionRecord) {
    await db.tool_executions.put(record)
  }

  async saveModelRequest(record: ModelRequestRecord) {
    await db.model_requests.put(record)
  }

  async saveCompaction(snapshot: CompactionSnapshot) {
    await db.compaction_snapshots.put(snapshot)
  }

  async saveInstructionTests(tests: InstructionTest[]) {
    if (tests.length) await db.instruction_tests.bulkPut(tests)
  }

  async saveMetric(sample: MetricSample) {
    await db.metric_samples.put(sample)
  }

  async saveWorkspace(snapshot: WorkspaceSnapshot) {
    await db.workspace_snapshots.put(snapshot)
  }

  async markInterruptedRequests(experimentId: string, runId: string) {
    await db.model_requests
      .where('experimentId')
      .equals(experimentId)
      .filter((record) => record.runId === runId && record.status === 'started')
      .modify({ status: 'interrupted', completedAt: Date.now(), error: 'Browser session ended before request completion.' })
  }
}
