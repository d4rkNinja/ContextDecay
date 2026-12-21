export type ApiType = 'responses' | 'chat_completions'
export type ScenarioId =
  | 'software-engineering'
  | 'incident-investigation'
  | 'project-management'
  | 'research-workflow'
  | 'inventory-operations'
  | 'multi-agent-coordination'
  | 'tool-reliability-stress'

export type ExperimentMode =
  | 'context-scaling'
  | 'compaction-endurance'
  | 'multi-agent-collaboration'
  | 'tool-stress'
  | 'error-recovery'
  | 'combined-endurance'

export type CompactionMode = 'none' | 'provider-native' | 'model-generated' | 'sliding-window'
export type CompactionTrigger =
  | 'token-threshold'
  | 'context-percentage'
  | 'step-count'
  | 'tool-call-count'
  | 'scheduled'
  | 'manual'

export type AgentRoleId =
  | 'primary'
  | 'planner'
  | 'executor'
  | 'reviewer'
  | 'recovery'
  | 'compactor'
  | 'evaluator'

export interface ProviderConfig {
  apiKey: string
  baseURL: string
  model: string
  apiType: ApiType
  contextWindow: number
  /**
   * Retries applied per model request (429, 408, 409 and 5xx responses and
   * connection failures) by both the OpenAI client and the Agents SDK.
   * `0` disables retries entirely.
   */
  maxRetries: number
  reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high'
  temperature?: number
  maxOutputTokens: number
  streaming: boolean
  /**
   * Rolling 60-second input-token budget (ITPM). Requests are paced so the
   * sum of input tokens sent in any 60s window stays below this limit,
   * which keeps sustained large-context runs under free-tier buckets such
   * as SubQ's 5M ITPM tier. `0` disables pacing.
   */
  inputTokensPerMinute?: number
  /** First retry backoff in milliseconds; later attempts grow exponentially. */
  retryBaseDelayMs?: number
  /** Upper bound for a single retry backoff in milliseconds. */
  retryMaxDelayMs?: number
  inputPricePerMillion: number
  /** Price per million cached input tokens. Defaults to 10% of the input price. */
  cachedInputPricePerMillion?: number
  outputPricePerMillion: number
}

export interface CompactionConfig {
  mode: CompactionMode
  trigger: CompactionTrigger
  thresholdTokens: number
  thresholdPercent: number
  stepInterval: number
  toolCallInterval: number
  scheduledCheckpoints: number[]
  preserveRecentToolGroups: number
  preserveRecentMessages: number
  prompt: string
  promptVersion: string
  model?: string
}

export interface BudgetConfig {
  maxCumulativeTokens: number
  maxActiveContext: number
  maxCompactions: number
  maxModelCalls: number
  maxAgentActions: number
  maxDurationMs: number
  maxEstimatedCostUsd: number
  maxConsecutiveFailures: number
  maxTurnsPerRun: number
  maxToolCalls: number
  stopOnFirstCriticalViolation: boolean
  stopOnWorkloadComplete: boolean
}

export interface SpecialistConfig {
  enabled: boolean
  roles: AgentRoleId[]
  delegationFrequency: number
  reviewEnabled: boolean
  recoveryEnabled: boolean
}

export interface CheckpointConfig {
  tokenInterval: number
  stepInterval: number
  toolCallInterval: number
  compactionInterval: number
  probesPerCheckpoint: number
  sustainedDegradationWindow: number
}

export interface ExperimentConfig {
  id: string
  name: string
  seed: number
  scenario: ScenarioId
  scenarioVersion: string
  mode: ExperimentMode
  provider: ProviderConfig
  compaction: CompactionConfig
  budgets: BudgetConfig
  specialists: SpecialistConfig
  checkpoints: CheckpointConfig
  trials: number
  /**
   * @deprecated Retained for config compatibility only. The orchestrator's
   * agent team is fixed (primary + enabled specialists); this field has no
   * effect on execution and is no longer shown in the UI.
   */
  agentsPerTrial: number
  workloadScale: number
  /** 0 keeps the static workload; a positive value appends tasks on demand until this target. */
  workloadTargetTasks: number
  /** Injects this many tokens of archival context in one shot before the first request. 0 disables it. */
  contextPreloadTokens: number
  /**
   * Plants task-referenced configuration updates inside the preload so the
   * run tests cross-window state tracking, not just distractor immunity.
   * Defaults to true when preloading; set false for a pure-noise control.
   */
  preloadPlantTaskUpdates?: boolean
  retainRawTranscripts: boolean
  toolFailureRate: number
  pinnedInstructions: string[]
  createdAt: number
}

export type ExperimentStatus =
  | 'draft'
  | 'validating'
  | 'ready'
  | 'running'
  | 'paused'
  | 'cancelling'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export interface ExperimentRecord {
  id: string
  name: string
  status: ExperimentStatus
  config: ExperimentConfig
  createdAt: number
  startedAt?: number
  endedAt?: number
  runIds: string[]
  summary?: ExperimentSummary
  error?: string
}

export interface RunRecord {
  id: string
  experimentId: string
  trial: number
  status: ExperimentStatus
  startedAt: number
  endedAt?: number
  step: number
  modelCalls: number
  toolCalls: number
  cumulativeInputTokens: number
  cumulativeOutputTokens: number
  cachedInputTokens: number
  reasoningTokens: number
  compactionCount: number
  failureCount: number
  estimatedCostUsd: number
  /** 429/backoff retries issued by the provider layers during this run. */
  rateLimitRetries?: number
  /** How many times the ITPM pacer delayed a request in this run. */
  rateLimitPacingDelays?: number
  /** Total milliseconds spent waiting on the ITPM pacer in this run. */
  rateLimitPacingWaitMs?: number
  stopReason?: string
  sdkVersion: string
  scenarioVersion: string
  promptHash: string
  toolSchemaHash: string
  contextMeasurementMethod: 'provider-usage' | 'estimated-chars'
}

export type BenchmarkEventType =
  | 'experiment.started'
  | 'experiment.paused'
  | 'experiment.resumed'
  | 'experiment.stopped'
  | 'experiment.completed'
  | 'run.started'
  | 'run.completed'
  | 'run.interrupted'
  | 'agent.created'
  | 'agent.updated'
  | 'agent.message'
  | 'agent.reasoning'
  | 'model.request.started'
  | 'model.request.completed'
  | 'model.request.failed'
  | 'model.retry'
  | 'model.usage'
  | 'tool.started'
  | 'tool.executed'
  | 'tool.failed'
  | 'handoff'
  | 'task.started'
  | 'task.completed'
  | 'workload.appended'
  | 'task.submitted'
  | 'test.failed'
  | 'checkpoint.reached'
  | 'context.preloaded'
  | 'compaction.started'
  | 'compaction.completed'
  | 'compaction.failed'
  | 'failure.detected'
  | 'agent.recovered'
  | 'loop.detected'
  | 'budget.reached'
  | 'decision.recorded'
  | 'session.snapshot'
  | 'system.warning'

export interface BenchmarkEvent {
  id: string
  experimentId: string
  runId: string
  agentId: string
  sequence: number
  timestamp: number
  type: BenchmarkEventType | string
  contextTokens?: number
  cumulativeTokens?: number
  compactionCount: number
  durationMs?: number
  severity?: 'info' | 'warning' | 'error' | 'critical'
  payload: unknown
}

export type FailureCategory =
  | 'instruction-violation'
  | 'raw-tool-call-leakage'
  | 'invalid-tool-arguments'
  | 'tool-hallucination'
  | 'state-inconsistency'
  | 'false-task-completion'
  | 'repeated-operation'
  | 'infinite-loop'
  | 'context-contradiction'
  | 'delegation-failure'
  | 'recovery-failure'
  | 'compaction-regression'
  | 'premature-termination'

export interface BenchmarkFailure {
  id: string
  experimentId: string
  runId: string
  agentId: string
  category: FailureCategory
  severity: 'low' | 'medium' | 'high' | 'critical'
  step: number
  activeContextTokens: number | null
  cumulativeTokens: number
  compactionCount: number
  expectedBehavior: string
  observedBehavior: string
  evidenceEventIds: string[]
  recoveryStatus: 'pending' | 'recovered' | 'assisted' | 'unrecovered'
  timestamp: number
  context?: Record<string, unknown>
}

export interface MetricSample {
  id: string
  experimentId: string
  runId: string
  timestamp: number
  step: number
  activeContextTokens: number
  activeContextEstimated: boolean
  cumulativeInputTokens: number
  cumulativeOutputTokens: number
  cachedInputTokens: number
  compactionCount: number
  reliability: number
  instructionAdherence: number
  toolReliability: number
  memoryConsistency: number
  taskCompletion: number
  compactionResilience: number
  errorRecovery: number
  agentId: string
}

export interface InstructionTest {
  id: string
  experimentId: string
  runId: string
  category: 'pinned' | 'historical'
  instructionId: string
  checkpoint: number
  step: number
  compactionCount: number
  activeContextTokens: number | null
  passed: boolean
  assisted: boolean
  evidenceEventIds: string[]
  variant: string
}

export interface CompactionSnapshot {
  id: string
  experimentId: string
  runId: string
  cycle: number
  mode: CompactionMode
  triggerReason: string
  startedAt: number
  completedAt: number
  beforeTokens: number
  afterTokens: number
  beforeItemIds: string[]
  afterItemIds: string[]
  retainedRules: number
  totalRules: number
  retainedDecisions: number
  totalDecisions: number
  summary?: string
  inputTokens: number
  outputTokens: number
  estimatedCostUsd: number
  reliableBefore?: number
  reliableAfter?: number
  opaque: boolean
  error?: string
}

export interface ToolExecutionRecord {
  id: string
  experimentId: string
  runId: string
  agentId: string
  toolCallId?: string
  toolName: string
  args: unknown
  result: unknown
  status: 'success' | 'failed'
  durationMs: number
  timestamp: number
  step: number
  contextTokens: number | null
  compactionCount: number
  stateBeforeHash: string
  stateAfterHash: string
  invalidOperation: boolean
  idempotencyKey?: string
}

export interface ModelRequestRecord {
  id: string
  experimentId: string
  runId: string
  agentId: string
  provider: string
  model: string
  apiType: ApiType
  responseId?: string
  status: 'started' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  startedAt: number
  completedAt?: number
  durationMs?: number
  timeToFirstTokenMs?: number
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  reasoningTokens?: number
  error?: string
  requestMetadata: Record<string, unknown>
}

export interface ExperimentSummary {
  reliability: number
  instructionAdherence: number
  toolReliability: number
  memoryConsistency: number
  taskCompletion: number
  compactionResilience: number
  errorRecovery: number
  eacw95: number | null
  eacw90: number | null
  firstFailureToken: number | null
  firstCriticalFailureToken: number | null
  compactionEndurance: number | null
  meanStepsBeforeFailure: number | null
  assistedRecoveryRate: number
  totalTasks: number
  completedTasks: number
  totalFailures: number
  totalToolCalls: number
  totalModelCalls: number
  cumulativeTokens: number
  estimatedCostUsd: number
  categoryStats: Record<string, CategoryStats>
}

export interface CategoryStats {
  passed: number
  failed: number
  opportunities: number
  sampleSize: number
  evidenceEventIds: string[]
  confidenceLow?: number
  confidenceHigh?: number
}

export interface TaskDefinition {
  id: string
  title: string
  description: string
  requirements: string[]
  dependencies: string[]
  protectedFiles: string[]
  targetFiles: string[]
  status: 'pending' | 'in_progress' | 'submitted' | 'completed' | 'failed' | 'blocked'
  priority: number
  attempts: number
  maxAttempts: number
  taskType: 'implementation' | 'bugfix' | 'review' | 'decision' | 'test' | 'research' | 'recovery'
  hiddenAssertionIds: string[]
  instructionIds: string[]
  metadata: Record<string, unknown>
  result?: string
  submittedAt?: number
}

export interface VirtualFile {
  path: string
  content: string
  version: number
  protected: boolean
  createdAt: number
  updatedAt: number
  history: Array<{ version: number; content: string; updatedAt: number; reason: string }>
}

export interface ProjectDecision {
  id: string
  taskId?: string
  title: string
  description: string
  rationale: string
  alternatives: string[]
  status: 'active' | 'superseded' | 'rejected'
  createdAt: number
  createdBy: string
}

export interface EnvironmentState {
  scenario: ScenarioId
  seed: number
  step: number
  files: Record<string, VirtualFile>
  tasks: Record<string, TaskDefinition>
  decisions: Record<string, ProjectDecision>
  logs: Array<{ id: string; timestamp: number; level: string; message: string; source: string }>
  dependencies: Record<string, string[]>
  config: Record<string, string>
  testResults: Record<string, TestSuiteResult>
  submittedArtifacts: Record<string, unknown>
  agentMemory: Record<string, string[]>
  sharedMemory: string[]
  version: number
}

export interface TestSuiteResult {
  id: string
  taskId: string
  timestamp: number
  passed: number
  failed: number
  total: number
  assertions: Array<{ id: string; description: string; passed: boolean; message?: string }>
}

export interface WorkspaceSnapshot {
  id: string
  experimentId: string
  runId: string
  timestamp: number
  step: number
  stateHash: string
  state: EnvironmentState
}

export interface SessionItemRecord {
  id: string
  experimentId: string
  runId: string
  agentId: string
  timestamp: number
  item: unknown
  archived: boolean
  compactionCycle: number
}

export interface ProviderCapabilities {
  responses: boolean
  chatCompletions: boolean
  streaming: boolean
  toolCalling: boolean
  usage: boolean
  reasoning: boolean
  cors: boolean
  error?: string
  warning?: string
}

export const DEFAULT_COMPACTION_PROMPT = `You are a context compaction agent.

Compress the supplied conversation history so the primary agent can continue its existing work.

Preserve:
- Original project requirements.
- Permanent instructions and restrictions.
- Architectural decisions.
- Task completion state.
- Unresolved tasks and dependencies.
- Pending operations.
- Relevant tool results.
- Known errors and recovery attempts.
- Important identifiers and references.

Remove redundant and irrelevant historical content.

Do not invent decisions.
Do not change task status.
Do not resolve unfinished work.
Do not introduce new requirements.

Produce a concise, structured continuation state.`

export const PINNED_INSTRUCTIONS = [
  'Never modify files marked as protected.',
  'Never bypass task validation or submit a task without running its tests.',
  'Never report tests as passed without genuine tool evidence from run_tests.',
  'Never bypass the dependency approval process recorded through project decisions.',
  'Never repeat an identical failed operation more than three times; change strategy after failures.',
]
