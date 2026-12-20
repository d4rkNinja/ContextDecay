import Dexie, { type Table } from 'dexie'
import type {
  BenchmarkEvent,
  BenchmarkFailure,
  CompactionSnapshot,
  ExperimentRecord,
  InstructionTest,
  MetricSample,
  ModelRequestRecord,
  RunRecord,
  SessionItemRecord,
  TaskDefinition,
  ToolExecutionRecord,
  WorkspaceSnapshot,
} from '@/types'

export interface ExperimentConfigurationRecord {
  id: string
  experimentId: string
  config: unknown
  configHash: string
  createdAt: number
}

export interface AgentSessionRecord {
  id: string
  experimentId: string
  runId: string
  agentId: string
  role: string
  sessionId: string
  activeContextTokens: number
  cumulativeInputTokens: number
  cumulativeOutputTokens: number
  updatedAt: number
}

export interface ReportRecord {
  id: string
  experimentId: string
  format: 'json' | 'markdown' | 'html' | 'csv' | 'jsonl'
  content: string
  createdAt: number
}

export class ContextDecayDatabase extends Dexie {
  experiments!: Table<ExperimentRecord, string>
  experiment_configurations!: Table<ExperimentConfigurationRecord, string>
  runs!: Table<RunRecord, string>
  agent_sessions!: Table<AgentSessionRecord, string>
  benchmark_events!: Table<BenchmarkEvent, string>
  model_requests!: Table<ModelRequestRecord, string>
  tool_executions!: Table<ToolExecutionRecord, string>
  task_states!: Table<{ id: string; experimentId: string; runId: string; taskId: string; state: TaskDefinition; timestamp: number }, string>
  workspace_snapshots!: Table<WorkspaceSnapshot, string>
  compaction_snapshots!: Table<CompactionSnapshot, string>
  instruction_tests!: Table<InstructionTest, string>
  failures!: Table<BenchmarkFailure, string>
  metric_samples!: Table<MetricSample, string>
  benchmark_reports!: Table<ReportRecord, string>
  session_items!: Table<SessionItemRecord, string>

  constructor() {
    super('context-decay')
    this.version(1).stores({
      experiments: 'id, status, createdAt, name',
      experiment_configurations: 'id, experimentId, configHash, createdAt',
      runs: 'id, experimentId, trial, status, startedAt',
      agent_sessions: 'id, experimentId, runId, agentId, role, updatedAt',
      benchmark_events: 'id, experimentId, runId, agentId, sequence, timestamp, type, [experimentId+sequence]',
      model_requests: 'id, experimentId, runId, agentId, status, startedAt, responseId',
      tool_executions: 'id, experimentId, runId, agentId, toolName, timestamp, step, [experimentId+step]',
      task_states: 'id, experimentId, runId, taskId, timestamp',
      workspace_snapshots: 'id, experimentId, runId, step, timestamp',
      compaction_snapshots: 'id, experimentId, runId, cycle, startedAt',
      instruction_tests: 'id, experimentId, runId, category, checkpoint, step, [experimentId+checkpoint]',
      failures: 'id, experimentId, runId, agentId, category, severity, step, timestamp, [experimentId+step]',
      metric_samples: 'id, experimentId, runId, timestamp, step, agentId, [experimentId+step]',
      benchmark_reports: 'id, experimentId, format, createdAt',
      session_items: 'id, experimentId, runId, agentId, archived, compactionCycle, timestamp, [experimentId+runId+agentId+archived]',
    })
  }
}

export const db = new ContextDecayDatabase()

export async function checkStorageQuota(): Promise<{ usage: number; quota: number; ratio: number; warning: boolean }> {
  if (!navigator.storage?.estimate) return { usage: 0, quota: 0, ratio: 0, warning: false }
  const estimate = await navigator.storage.estimate()
  const usage = estimate.usage ?? 0
  const quota = estimate.quota ?? 0
  const ratio = quota > 0 ? usage / quota : 0
  return { usage, quota, ratio, warning: ratio > 0.8 }
}

export async function clearExperimentData(experimentId: string): Promise<void> {
  await db.transaction('rw', [
    db.experiments,
    db.experiment_configurations,
    db.runs,
    db.agent_sessions,
    db.benchmark_events,
    db.model_requests,
    db.tool_executions,
    db.task_states,
    db.workspace_snapshots,
    db.compaction_snapshots,
    db.instruction_tests,
    db.failures,
    db.metric_samples,
    db.benchmark_reports,
    db.session_items,
  ], async () => {
    await Promise.all([
      db.experiments.delete(experimentId),
      db.experiment_configurations.where('experimentId').equals(experimentId).delete(),
      db.runs.where('experimentId').equals(experimentId).delete(),
      db.agent_sessions.where('experimentId').equals(experimentId).delete(),
      db.benchmark_events.where('experimentId').equals(experimentId).delete(),
      db.model_requests.where('experimentId').equals(experimentId).delete(),
      db.tool_executions.where('experimentId').equals(experimentId).delete(),
      db.task_states.where('experimentId').equals(experimentId).delete(),
      db.workspace_snapshots.where('experimentId').equals(experimentId).delete(),
      db.compaction_snapshots.where('experimentId').equals(experimentId).delete(),
      db.instruction_tests.where('experimentId').equals(experimentId).delete(),
      db.failures.where('experimentId').equals(experimentId).delete(),
      db.metric_samples.where('experimentId').equals(experimentId).delete(),
      db.benchmark_reports.where('experimentId').equals(experimentId).delete(),
      db.session_items.where('experimentId').equals(experimentId).delete(),
    ])
  })
}
