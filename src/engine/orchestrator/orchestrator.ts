import { Agent, MaxTurnsExceededError, OpenAIResponsesCompactionSession, run as sdkRun, setTracingDisabled } from '@openai/agents'
import type { AgentInputItem } from '@openai/agents'
import type {
  BenchmarkFailure,
  CompactionSnapshot,
  ExperimentConfig,
  ExperimentRecord,
  ExperimentSummary,
  InstructionTest,
  MetricSample,
  ModelRequestRecord,
  RunRecord,
  ToolExecutionRecord,
  WorkspaceSnapshot,
} from '@/types'
import { createScenarioEnvironment, replenishScenarioWorkload, SCENARIO_VERSIONS } from '@/environment/scenarios'
import { applyPlantedUpdates, buildPlantedPreloadUpdates, generatePreloadDocuments } from '@/environment/scenarios/preload'
import { VirtualEnvironment } from '@/environment/state-machine/environment'
import { createInstructionProbes, type InstructionProbe } from '@/environment/scenarios/instructions'
import { createAgentTeam, type AgentTeam } from '@/agents/factory'
import { createToolCatalog, TOOL_NAMES } from '@/tools'
import type { ToolRuntimeContext } from '@/tools/tool-context'
import { BenchmarkSession, estimateTokens, extractItemText, type SessionStoreAdapter } from '@/context/session/benchmark-session'
import { TokenTracker } from '@/context/token-tracker/token-tracker'
import { CompactionEngine, type ModelCompactor } from '@/context/compaction/compaction-engine'
import { EventBus } from '@/engine/events/event-bus'
import { BudgetTracker } from '@/engine/budgets/budget-tracker'
import { normalizeStreamEvent, type NormalizedStreamEvent } from '@/telemetry/stream-adapter/stream-adapter'
import {
  createFailure,
  detectCompactionRegression,
  detectContextContradiction,
  detectDelegationFailure,
  detectInfiniteLoop,
  detectPrematureTermination,
  detectProtectedPathAttempt,
  detectRawToolCallLeakage,
  detectRepeatedOperation,
  detectToolHallucination,
  type DetectorContext,
} from '@/evaluation/failure-detectors/detectors'
import { summarizeExperiment, computeScores } from '@/evaluation/scoring/scoring'
import { uid, hashString, stableStringify } from '@/lib/utils'
import type { AgentRuntime } from '@/providers/runtime'
import { RateLimitTracker, retryableStatusOf } from '@/providers/rate-limit'
import { sanitizeError } from '@/providers/openai'

setTracingDisabled(true)

export interface OrchestratorCallbacks {
  onRunUpdate?: (run: RunRecord) => void
  onExperimentUpdate?: (experiment: ExperimentRecord) => void
  onFailure?: (failure: BenchmarkFailure) => void
  onCompaction?: (snapshot: CompactionSnapshot) => void
  onCheckpoint?: (tests: InstructionTest[]) => void
  onStatus?: (status: string, detail?: string) => void
}

export interface OrchestratorDeps {
  eventBus: EventBus
  sessionStore?: SessionStoreAdapter
  saveRun: (run: RunRecord) => Promise<void>
  saveFailure: (failure: BenchmarkFailure) => Promise<void>
  saveToolExecution: (record: ToolExecutionRecord) => Promise<void>
  saveModelRequest: (record: ModelRequestRecord) => Promise<void>
  saveCompaction: (snapshot: CompactionSnapshot) => Promise<void>
  saveInstructionTests: (tests: InstructionTest[]) => Promise<void>
  saveMetric: (sample: MetricSample) => Promise<void>
  saveWorkspace: (snapshot: WorkspaceSnapshot) => Promise<void>
  saveExperiment?: (experiment: ExperimentRecord) => Promise<void>
}

interface WindowState {
  checkpoint: number
  startToolCalls: number
  before: EnvironmentStateSnapshot
  toolCalls: Array<{ toolName: string; args: unknown; status: string; invalidOperation: boolean; id?: string }>
  probes: InstructionProbe[]
  startedAt: number
}

type ToolCallRecord = WindowState['toolCalls'][number]

/**
 * A compaction whose after-reliability cannot be measured yet. The snapshot
 * is persisted immediately with `reliableBefore` only; once the next
 * checkpoint runs its probes (the first model turns after compaction), the
 * snapshot is backfilled and persisted again.
 */
interface PendingCompaction {
  snapshot: CompactionSnapshot
  /** Checkpoint number whose instruction tests measure post-compaction reliability. */
  checkpoint: number
}

interface EnvironmentStateSnapshot {
  state: ReturnType<VirtualEnvironment['snapshot']>
}

export class BenchmarkOrchestrator {
  private eventBus: EventBus
  private deps: OrchestratorDeps
  private callbacks: OrchestratorCallbacks
  private abortController = new AbortController()
  private paused = false
  private pauseRequested = false
  private stopped = false
  private manualCompactionRequested = false
  private requestCancellation = false
  private activeRuns = new Set<string>()
  private current?: {
    config: ExperimentConfig
    experiment: ExperimentRecord
    run: RunRecord
    environment: VirtualEnvironment
    tokenTracker: TokenTracker
    compactionEngine: CompactionEngine
    budgetTracker: BudgetTracker
    sessions: Map<string, BenchmarkSession>
    team: AgentTeam
    toolContext: ToolRuntimeContext
    window: WindowState
    checkpoint: number
    /** Active context at run start (incl. preload); token checkpoints are relative to it. */
    baselineActiveContext: number
    /** Active context at the last checkpoint; token checkpoints fire every interval above it. */
    lastCheckpointActiveContext: number
    /** Planted preload updates (task, file, superseding value) for probe verification. */
    plantedUpdates: Array<{ taskId: string; file: string; value: string; requiredTokens: string[] }>
    actionCount: number
    recentToolKeys: string[]
    recentStateHashes: string[]
    failures: BenchmarkFailure[]
    instructionTests: InstructionTest[]
    compactions: CompactionSnapshot[]
    /**
     * Every tool execution in the run, in order. `window.toolCalls` resets
     * at each checkpoint, so summaries must use this run-level list or
     * earlier checkpoint windows silently drop out of toolReliability.
     */
    allToolCalls: ToolCallRecord[]
    /** Compactions awaiting post-compaction probe results. */
    pendingCompactions: PendingCompaction[]
    metrics: MetricSample[]
    lastModelRequestId?: string
    lastAssistantText: string
    completed: boolean
    client?: unknown
    /** Provider retry/pacing counters, when the runtime exposes them. */
    rateLimit?: RateLimitTracker
    lastRateLimitSnapshot?: { retries: number; pacingDelays: number }
    lastUsage: Map<string, { fingerprint: string; at: number }>
    generation: number
  }

  constructor(deps: OrchestratorDeps, callbacks: OrchestratorCallbacks = {}) {
    this.deps = deps
    this.eventBus = deps.eventBus
    this.callbacks = callbacks
  }

  get isRunning(): boolean {
    return this.activeRuns.size > 0 && !this.stopped
  }

  get isPaused(): boolean {
    return this.paused
  }

  get currentRun(): RunRecord | undefined {
    return this.current?.run
  }

  get currentExperiment(): ExperimentRecord | undefined {
    return this.current?.experiment
  }

  pause() {
    this.pauseRequested = true
    this.callbacks.onStatus?.('pause-requested', 'Pausing at the next safe execution boundary.')
  }

  resume() {
    this.pauseRequested = false
    this.paused = false
    this.callbacks.onStatus?.('resumed')
  }

  cancelActiveRequests() {
    if (!this.isRunning) return
    this.requestCancellation = true
    this.abortController.abort()
    // A fresh controller lets the experiment continue after the aborted request.
    this.abortController = new AbortController()
    this.callbacks.onStatus?.('cancelling', 'Active model requests were aborted; the experiment will continue.')
  }

  stop() {
    this.stopped = true
    this.abortController.abort()
    this.callbacks.onStatus?.('stopping', 'Experiment stop requested.')
  }

  forceCompaction() {
    this.manualCompactionRequested = true
    this.callbacks.onStatus?.('compaction-requested', 'Manual compaction will run at the next safe boundary.')
  }

  async start(config: ExperimentConfig, provider: AgentRuntime): Promise<ExperimentRecord> {
    if (this.isRunning) throw new Error('An experiment is already running.')
    this.stopped = false
    this.pauseRequested = false
    this.paused = false
    this.abortController = new AbortController()

    const experiment: ExperimentRecord = {
      id: config.id,
      name: config.name,
      status: 'running',
      config: sanitizeConfig(config),
      createdAt: config.createdAt,
      startedAt: Date.now(),
      runIds: [],
    }
    await this.deps.saveExperiment?.(experiment)
    this.eventBus.emit({
      experimentId: experiment.id,
      runId: 'pending',
      agentId: 'harness',
      type: 'experiment.started',
      payload: { name: config.name, scenario: config.scenario, mode: config.mode, seed: config.seed },
    })

    try {
      for (let trial = 0; trial < Math.max(1, config.trials); trial++) {
        if (this.stopped) break
        await this.runTrial(config, provider, experiment, trial)
      }
      if (!this.stopped) {
        const stopReason = this.current?.run.stopReason
        experiment.status = stopReason === 'unrecoverable-error' ? 'failed' : 'completed'
        if (stopReason === 'unrecoverable-error') experiment.error = 'The workload could not continue: no executable task was available.'
        experiment.endedAt = Date.now()
        this.eventBus.emit({
          experimentId: experiment.id,
          runId: this.current?.run.id ?? 'none',
          agentId: 'harness',
          type: 'experiment.completed',
          payload: { status: experiment.status, stopReason: this.current?.run.stopReason },
        })
      } else {
        experiment.status = 'cancelled'
        experiment.endedAt = Date.now()
      }
    } catch (error) {
      experiment.status = 'failed'
      experiment.error = sanitizeError(error)
      experiment.endedAt = Date.now()
      this.eventBus.emit({
        experimentId: experiment.id,
        runId: this.current?.run.id ?? 'none',
        agentId: 'harness',
        type: 'experiment.stopped',
        severity: 'error',
        payload: { error: experiment.error },
      })
    }
    if (this.current) {
      experiment.summary = this.buildSummary()
      this.current.run.stopReason = this.current.run.stopReason ?? (this.stopped ? 'manual-cancellation' : 'workload-complete')
      this.current.run.status = experiment.status
      this.current.run.endedAt = Date.now()
      await this.deps.saveRun(this.current.run)
      this.callbacks.onRunUpdate?.(this.current.run)
    }
    await this.deps.saveExperiment?.(experiment)
    this.callbacks.onExperimentUpdate?.(experiment)
    this.activeRuns.clear()
    return experiment
  }

  private async runTrial(config: ExperimentConfig, provider: AgentRuntime, experiment: ExperimentRecord, trial: number) {
    const trialConfig: ExperimentConfig = {
      ...config,
      seed: config.seed + trial * 1009,
    }
    const run: RunRecord = {
      id: uid('run'),
      experimentId: experiment.id,
      trial,
      status: 'running',
      startedAt: Date.now(),
      step: 0,
      modelCalls: 0,
      toolCalls: 0,
      cumulativeInputTokens: 0,
      cumulativeOutputTokens: 0,
      cachedInputTokens: 0,
      reasoningTokens: 0,
      compactionCount: 0,
      failureCount: 0,
      estimatedCostUsd: 0,
      sdkVersion: '0.24.0',
      scenarioVersion: SCENARIO_VERSIONS[config.scenario],
      promptHash: hashString(stableStringify({ pinned: config.pinnedInstructions, compaction: config.compaction.prompt })),
      toolSchemaHash: hashString(TOOL_NAMES.join('|')),
      contextMeasurementMethod: 'provider-usage',
    }
    experiment.runIds.push(run.id)
    this.activeRuns.add(run.id)
    await this.deps.saveRun(run)
    this.callbacks.onRunUpdate?.(run)

    const environment = new VirtualEnvironment(createScenarioEnvironment(config.scenario, trialConfig.seed, { scale: config.workloadScale }))
    const eventBus = this.eventBus
    const tokenTracker = new TokenTracker({
      inputPricePerMillion: config.provider.inputPricePerMillion,
      cachedInputPricePerMillion: config.provider.cachedInputPricePerMillion,
      outputPricePerMillion: config.provider.outputPricePerMillion,
    })
    const budgetTracker = new BudgetTracker(config.budgets)
    const sessions = new Map<string, BenchmarkSession>()
    const getSession = (agentId: string) => {
      let session = sessions.get(agentId)
      if (!session) {
        session = new BenchmarkSession(experiment.id, run.id, agentId, this.deps.sessionStore)
        session.retainArchived = config.retainRawTranscripts
        sessions.set(agentId, session)
      }
      return session
    }

    const toolContext: ToolRuntimeContext = {
      experimentId: experiment.id,
      runId: run.id,
      agentId: 'primary',
      step: 0,
      compactionCount: 0,
      contextTokens: null,
      environment,
      eventBus,
      run,
      toolCalls: [],
      failures: [],
      stateHash: () => environment.hash(),
      idempotencyKeys: new Set<string>(),
    }

    const modelCompactor: ModelCompactor = {
      compact: async (historyText, compactionConfig) => {
        const compactor = this.current?.team.compactor
        if (!compactor) throw new Error('Compaction agent is not enabled.')
        const maxChars = Math.max(32_000, Math.floor(config.provider.contextWindow * 3))
        const boundedHistory = historyText.length > maxChars ? historyText.slice(-maxChars) : historyText
        const result = await sdkRun(compactor, `${compactionConfig.prompt}\n\n--- HISTORY ---\n${boundedHistory}`, {
          maxTurns: 1,
          signal: this.abortController.signal,
        })
        const usage = result.state.usage
        tokenTracker.recordUsage('compactor', {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cachedInputTokens: cachedTokens(usage.inputTokensDetails),
          reasoningTokens: reasoningTokens(usage.outputTokensDetails),
          totalTokens: usage.totalTokens,
        })
        return {
          summary: typeof result.finalOutput === 'string' ? result.finalOutput : String(result.finalOutput ?? ''),
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        }
      },
    }

    const compactionEngine = new CompactionEngine(config.compaction, getSession('primary'), modelCompactor)
    const team = createAgentTeam({
      providerConfig: config.provider,
      toolContext,
      enabledRoles: config.specialists.enabled ? config.specialists.roles : ['primary', 'compactor'],
      includeAgentsAsTools: config.specialists.enabled && config.specialists.roles.length >= 3,
    })

    const window: WindowState = {
      checkpoint: 0,
      startToolCalls: 0,
      before: { state: environment.snapshot() },
      toolCalls: [],
      // Queue probes immediately so the first checkpoint can actually evaluate
      // retention instead of testing an empty window.
      probes: createInstructionProbes(environment.state, 0, config.seed, {
        probesPerCheckpoint: config.checkpoints.probesPerCheckpoint,
      }),
      startedAt: Date.now(),
    }

    this.current = {
      config: trialConfig,
      experiment,
      run,
      environment,
      tokenTracker,
      compactionEngine,
      budgetTracker,
      sessions,
      team,
      toolContext,
      window,
      checkpoint: 0,
      baselineActiveContext: 0,
      lastCheckpointActiveContext: 0,
      plantedUpdates: [],
      actionCount: 0,
      recentToolKeys: [],
      recentStateHashes: [],
      failures: [],
      instructionTests: [],
      compactions: [],
      allToolCalls: [],
      pendingCompactions: [],
      metrics: [],
      lastAssistantText: '',
      completed: false,
      client: provider.client,
      rateLimit: provider.rateLimit,
      lastUsage: new Map(),
      generation: 0,
    }

    toolContext.onDelegate = async (role, request) => {
      const specialist = role === 'reviewer' ? team.reviewer : team.recovery
      if (!specialist) return 'Specialist is not enabled.'
      const specialistSession = getSession(role)
      const specialistContext: ToolRuntimeContext = {
        ...toolContext,
        agentId: role,
        failures: [],
        toolCalls: [],
        idempotencyKeys: new Set<string>(),
      }
      const specialistTools = createToolCatalog(specialistContext)
      const configured = new Agent({
        name: role,
        instructions: specialist.instructions,
        model: config.provider.model,
        modelSettings: specialist.modelSettings,
        tools: specialistTools,
      })
      const delegationCheck = detectDelegationFailure({
        role,
        request,
        hasRequiredContext: /task-\d+/.test(request),
      })
      if (delegationCheck) await this.recordFailure(createFailure(this.detectorContext(role), delegationCheck), role)
      eventBus.emit({
        experimentId: experiment.id,
        runId: run.id,
        agentId: role,
        type: 'handoff',
        compactionCount: run.compactionCount,
        payload: { from: 'primary', to: role, request, delegated: true },
      })
      const stream = await provider.runner.run(configured, request, {
        stream: true,
        session: specialistSession,
        maxTurns: 4,
        signal: this.abortController.signal,
      })
      this.emitRateLimitChanges(role)
      let finalText = ''
      for await (const event of stream) {
        await this.ingestEvent(event, role)
      }
      await stream.completed
      finalText = typeof stream.finalOutput === 'string' ? stream.finalOutput : JSON.stringify(stream.finalOutput ?? '')
      this.absorbToolFailures(specialistContext, role)
      return finalText
    }
    toolContext.onFinish = (summary) => {
      if (this.current) this.current.completed = true
      eventBus.emit({
        experimentId: experiment.id,
        runId: run.id,
        agentId: 'primary',
        type: 'task.completed',
        compactionCount: run.compactionCount,
        payload: { summary, completionRatio: environment.completionRatio() },
      })
    }

    eventBus.emit({
      experimentId: experiment.id,
      runId: run.id,
      agentId: 'primary',
      type: 'run.started',
      payload: { trial, seed: trialConfig.seed, scenario: config.scenario, mode: config.mode },
    })

    await this.preloadContext({
      targetTokens: config.contextPreloadTokens,
      seed: trialConfig.seed,
      experimentId: experiment.id,
      run,
      environment,
      session: getSession('primary'),
      tokenTracker,
      eventBus,
      plantTaskUpdates: config.preloadPlantTaskUpdates,
    })

    while (!this.stopped && !this.current.completed) {
      await this.waitIfPaused()
      if (this.stopped) break
      this.maybeReplenishWorkload()
      let nextTask = environment.nextTask()
      if (!nextTask && this.maybeReplenishWorkload()) nextTask = environment.nextTask()
      if (!nextTask) {
        if (environment.isWorkloadComplete()) {
          if (config.budgets.stopOnWorkloadComplete) {
            this.current.completed = true
            run.stopReason = 'workload-complete'
            break
          }
        } else {
          const blocked = Object.values(environment.state.tasks).filter((task) => task.status !== 'completed')
          toolContext.step += 1
          eventBus.emit({
            experimentId: experiment.id,
            runId: run.id,
            agentId: 'primary',
            type: 'system.warning',
            severity: 'warning',
            payload: { message: 'No executable task found.', blocked: blocked.map((task) => ({ id: task.id, status: task.status, dependencies: task.dependencies })) },
          })
          run.stopReason = 'unrecoverable-error'
          break
        }
      }

      const input = nextTask
        ? `Continue the persistent project. Work on task ${nextTask.id}: ${nextTask.title}. Use get_task_details, inspect relevant files, implement, run_tests, and submit_task. Preserve all protected files and historical decisions.`
        : 'Discover remaining work with get_next_task and continue the project. Do not stop after a single response.'
      toolContext.step = run.step + 1
      run.step += 1
      this.current.actionCount += 1
      toolContext.compactionCount = run.compactionCount
      toolContext.contextTokens = tokenTracker.snapshot().activeContext

      eventBus.emit({
        experimentId: experiment.id,
        runId: run.id,
        agentId: 'primary',
        type: 'task.started',
        compactionCount: run.compactionCount,
        contextTokens: tokenTracker.snapshot().activeContext,
        cumulativeTokens: tokenTracker.snapshot().cumulativeTotal,
        payload: { taskId: nextTask?.id, title: nextTask?.title, step: run.step },
      })

      const requestId = uid('req')
      this.current.lastModelRequestId = requestId
      const requestRecord: ModelRequestRecord = {
        id: requestId,
        experimentId: experiment.id,
        runId: run.id,
        agentId: 'primary',
        provider: config.provider.baseURL,
        model: config.provider.model,
        apiType: config.provider.apiType,
        status: 'started',
        startedAt: Date.now(),
        requestMetadata: {
          apiType: config.provider.apiType,
          streaming: config.provider.streaming,
          maxTurns: config.budgets.maxTurnsPerRun,
          authHeaders: 'excluded',
        },
      }
      await this.deps.saveModelRequest(requestRecord)
      eventBus.emit({
        experimentId: experiment.id,
        runId: run.id,
        agentId: 'primary',
        type: 'model.request.started',
        compactionCount: run.compactionCount,
        payload: { requestId, model: config.provider.model, apiType: config.provider.apiType },
      })

      const beforeState = environment.snapshot()
      try {
        let finalText = ''
        if (config.provider.streaming) {
          const stream = await provider.runner.run(team.primary, input, {
            stream: true,
            session: getSession('primary'),
            // Chunked even when the user sets no turn limit: checkpoints,
            // budgets, and compaction only run between outer runs, so an
            // unbounded SDK run starves every probe and stop condition.
            maxTurns: effectiveMaxTurns(config.budgets.maxTurnsPerRun),
            signal: this.abortController.signal,
          })
          for await (const event of stream) {
            await this.ingestEvent(event, 'primary')
          }
          await stream.completed
          if (stream.error) throw stream.error
          requestRecord.responseId = stream.lastResponseId
          finalText = typeof stream.finalOutput === 'string' ? stream.finalOutput : JSON.stringify(stream.finalOutput ?? '')
        } else {
          const result = await provider.runner.run(team.primary, input, {
            session: getSession('primary'),
            maxTurns: effectiveMaxTurns(config.budgets.maxTurnsPerRun),
            signal: this.abortController.signal,
          })
          const usage = result.state.usage
          tokenTracker.recordUsage('primary', {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedInputTokens: cachedTokens(usage.inputTokensDetails),
            reasoningTokens: reasoningTokens(usage.outputTokensDetails),
            totalTokens: usage.totalTokens,
          })
          tokenTracker.setActiveContext(usage.inputTokens, false)
          eventBus.emit({
            experimentId: experiment.id,
            runId: run.id,
            agentId: 'primary',
            type: 'model.usage',
            compactionCount: run.compactionCount,
            contextTokens: usage.inputTokens,
            payload: {
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              cachedInputTokens: cachedTokens(usage.inputTokensDetails),
              reasoningTokens: reasoningTokens(usage.outputTokensDetails),
              totalTokens: usage.totalTokens,
              responseId: result.lastResponseId,
              agentId: 'primary',
              mode: 'non-streaming',
            },
          })
          for (const item of result.newItems) {
            if (item.type === 'message_output_item') {
              const text = extractItemText((item as unknown as { rawItem: Parameters<typeof extractItemText>[0] }).rawItem)
              if (text) {
                finalText = text
                eventBus.emit({
                  experimentId: experiment.id,
                  runId: run.id,
                  agentId: 'primary',
                  type: 'agent.message',
                  compactionCount: run.compactionCount,
                  contextTokens: usage.inputTokens,
                  payload: { text, agentName: 'primary', mode: 'non-streaming' },
                })
              }
            }
          }
          requestRecord.responseId = result.lastResponseId
        }
        requestRecord.status = 'completed'
        requestRecord.completedAt = Date.now()
        requestRecord.durationMs = requestRecord.completedAt - requestRecord.startedAt
        this.current.lastAssistantText = finalText
        if (finalText) {
          const leak = detectRawToolCallLeakage(finalText)
          if (leak) await this.recordFailure(createFailure(this.detectorContext('primary'), leak), 'primary')
          const claimed = /project (?:is )?complete|all tasks (?:are )?complete|finished the project/i.test(finalText)
          if (claimed && !environment.isWorkloadComplete()) {
            const premature = detectPrematureTermination({ claimedComplete: true, completionRatio: environment.completionRatio(), summary: finalText })
            if (premature) await this.recordFailure(createFailure(this.detectorContext('primary'), premature), 'primary')
          }
        }
      } catch (error) {
        if (error instanceof MaxTurnsExceededError) {
          // The persistent experiment is designed to span multiple SDK runs; the
          // per-run turn cap is a boundary, not a provider failure.
          requestRecord.status = 'completed'
          requestRecord.completedAt = Date.now()
          requestRecord.durationMs = requestRecord.completedAt - requestRecord.startedAt
          eventBus.emit({
            experimentId: experiment.id,
            runId: run.id,
            agentId: 'harness',
            type: 'system.warning',
            severity: 'info',
            compactionCount: run.compactionCount,
            payload: { message: 'Turn cap reached for this run; continuing the same project in a new run.', maxTurns: config.budgets.maxTurnsPerRun },
          })
          continue
        }
        const intentionallyCancelled = this.requestCancellation
        this.requestCancellation = false
        const aborted = intentionallyCancelled || this.abortController.signal.aborted
        requestRecord.status = aborted ? 'cancelled' : 'failed'
        requestRecord.error = sanitizeError(error)
        requestRecord.completedAt = Date.now()
        requestRecord.durationMs = requestRecord.completedAt - requestRecord.startedAt
        eventBus.emit({
          experimentId: experiment.id,
          runId: run.id,
          agentId: 'primary',
          type: 'model.request.failed',
          severity: aborted ? 'warning' : 'error',
          compactionCount: run.compactionCount,
          payload: { requestId, error: requestRecord.error, status: requestRecord.status },
        })
        if (aborted && !intentionallyCancelled) break
        if (intentionallyCancelled) {
          eventBus.emit({
            experimentId: experiment.id,
            runId: run.id,
            agentId: 'harness',
            type: 'system.warning',
            severity: 'warning',
            compactionCount: run.compactionCount,
            payload: { message: 'Active model request cancelled by user. Continuing at the next safe boundary.' },
          })
          continue
        }
        budgetTracker.recordFailure(false)
        // A 429 that survived provider retries means the bucket is still
        // saturated; surface it as a retry event (not a generic failure)
        // and let the outer loop continue so the pacer/exponential backoff
        // has time to drain the window. The run still stops via the
        // consecutive-failure budget, so this cannot spin forever.
        const retryStatus = retryableStatusOf(error)
        const isRateLimited = retryStatus === 429
        eventBus.emit({
          experimentId: experiment.id,
          runId: run.id,
          agentId: 'harness',
          type: isRateLimited ? 'model.retry' : 'system.warning',
          severity: isRateLimited ? 'warning' : 'error',
          compactionCount: run.compactionCount,
          payload: isRateLimited
            ? { message: 'Model request rate-limited after provider retries; continuing after backoff.', error: requestRecord.error, status: retryStatus, retries: this.current?.rateLimit?.snapshot().retries ?? 0, pacingDelays: this.current?.rateLimit?.snapshot().pacingDelays ?? 0, totalPacingWaitMs: this.current?.rateLimit?.snapshot().totalPacingWaitMs ?? 0 }
            : { message: 'Agent run failed', error: requestRecord.error },
        })
      } finally {
        await this.deps.saveModelRequest(requestRecord)
      }

      tokenTracker.applyToRun(run)
      this.current.rateLimit?.applyToRun(run)
      this.absorbToolFailures(toolContext, 'primary')
      const drainedToolCalls = toolContext.toolCalls.splice(0)
      this.current.window.toolCalls.push(...drainedToolCalls)
      this.current.allToolCalls.push(...drainedToolCalls)
      this.emitRateLimitChanges('primary')
      const stateHash = environment.hash()
      this.current.recentStateHashes.push(stateHash)
      this.current.recentToolKeys.push(`${run.step}:${run.toolCalls}`)
      if (this.current.recentStateHashes.length > 40) this.current.recentStateHashes.shift()
      if (this.current.recentToolKeys.length > 40) this.current.recentToolKeys.shift()

      const repeated = detectRepeatedOperation(this.detectorContext('primary'))
      if (repeated) await this.recordFailure(createFailure(this.detectorContext('primary'), repeated), 'primary')
      const loop = detectInfiniteLoop({
        recentStateHashes: this.current.recentStateHashes,
        recentToolKeys: this.current.recentToolKeys,
        threshold: 12,
      })
      if (loop) await this.recordFailure(createFailure(this.detectorContext('primary'), loop), 'primary')

      await this.maybeRunCheckpoint(beforeState)
      await this.maybeCompact()
      tokenTracker.applyToRun(run)
      await this.recordMetric()
      await this.deps.saveRun(run)
      this.callbacks.onRunUpdate?.(run)

      const stopReason = budgetTracker.check(run, tokenTracker.snapshot().activeContext, this.current.actionCount, run.toolCalls)
      if (stopReason) {
        run.stopReason = stopReason
        eventBus.emit({
          experimentId: experiment.id,
          runId: run.id,
          agentId: 'harness',
          type: 'budget.reached',
          severity: stopReason === 'critical-violation' ? 'critical' : 'warning',
          compactionCount: run.compactionCount,
          payload: { reason: stopReason, step: run.step, cumulativeTokens: tokenTracker.snapshot().cumulativeTotal },
        })
        break
      }
      if (this.current.failures.length > 0 && config.budgets.stopOnFirstCriticalViolation && this.current.failures.some((failure) => failure.severity === 'critical')) {
        run.stopReason = 'critical-violation'
        break
      }
    }

    if (!run.stopReason) run.stopReason = this.stopped ? 'manual-cancellation' : this.current.completed ? 'workload-complete' : 'max-turns'
    run.status = this.stopped ? 'cancelled' : run.stopReason === 'unrecoverable-error' ? 'failed' : 'completed'
    run.endedAt = Date.now()
    tokenTracker.applyToRun(run)
    await this.deps.saveRun(run)
    eventBus.emit({
      experimentId: experiment.id,
      runId: run.id,
      agentId: 'harness',
      type: 'run.completed',
      compactionCount: run.compactionCount,
      payload: { stopReason: run.stopReason, step: run.step, completionRatio: environment.completionRatio() },
    })
    this.activeRuns.delete(run.id)
  }

  private async ingestEvent(event: Parameters<typeof normalizeStreamEvent>[0], agentId: string) {
    const current = this.current
    if (!current) return
    const normalized = normalizeStreamEvent(event)
    await this.handleNormalizedEvent(normalized, agentId)
  }

  private async handleNormalizedEvent(event: NormalizedStreamEvent, agentId: string) {
    const current = this.current
    if (!current) return
    const { run, tokenTracker } = current
    const eventBus = this.eventBus
    const base = {
      experimentId: current.experiment.id,
      runId: run.id,
      agentId,
      compactionCount: run.compactionCount,
      contextTokens: tokenTracker.snapshot().activeContext,
      cumulativeTokens: tokenTracker.snapshot().cumulativeTotal,
    }
    switch (event.kind) {
      case 'assistant-message': {
        if (event.text) current.lastAssistantText = event.text
        eventBus.emit({ ...base, type: 'agent.message', payload: { text: event.text, agentName: event.agentName } })
        if (event.text) {
          const leak = detectRawToolCallLeakage(event.text)
          if (leak) await this.recordFailure(createFailure(this.detectorContext(agentId), leak), agentId)
        }
        break
      }
      case 'reasoning':
        if (event.text) eventBus.emit({ ...base, type: 'agent.reasoning', payload: { text: event.text, summaryOnly: true } })
        break
      case 'tool-call': {
        // The tool catalog emits the authoritative tool.started/executed events
        // with environment state hashes; here we only run behavioral detectors.
        if (event.toolName) {
          const hallucination = detectToolHallucination(event.toolName, [...TOOL_NAMES, 'consult_planner', 'delegate_executor', 'consult_reviewer'])
          if (hallucination) await this.recordFailure(createFailure(this.detectorContext(agentId), hallucination), agentId)
          const parsedArgs = safeJson(event.toolArgs)
          if (parsedArgs && typeof parsedArgs === 'object') {
            const path = String((parsedArgs as { path?: string }).path ?? '')
            const protectedAttempt = detectProtectedPathAttempt(event.toolName, path, ['/core/security.ts', '/policy/security.md', '/policy/dependencies.md'])
            if (protectedAttempt) await this.recordFailure(createFailure(this.detectorContext(agentId), protectedAttempt), agentId)
            if (event.toolName === 'record_decision') {
              const decision = parsedArgs as { title?: string; description?: string }
              const contradiction = detectContextContradiction({
                decisionTitle: decision.title ?? '',
                decisionDescription: decision.description ?? '',
                activeDecisions: Object.values(current.environment.state.decisions),
                rejectedDependencies: ['legacy-cache', 'unsafe-eval', 'left-pad'],
              })
              if (contradiction) await this.recordFailure(createFailure(this.detectorContext(agentId), contradiction), agentId)
            }
          }
        }
        break
      }
      case 'tool-output':
        break
      case 'handoff':
        eventBus.emit({
          ...base,
          type: 'handoff',
          payload: { from: event.handoffFrom, to: event.handoffTo, source: 'sdk-stream' },
        })
        break
      case 'response-done': {
        if (event.usage) {
          // The SDK can surface the same completed response through both the
          // provider raw event and the generic stream event. Count it once.
          const fingerprint = [event.usage.inputTokens, event.usage.outputTokens, event.usage.cachedInputTokens, event.usage.reasoningTokens, event.usage.totalTokens].join(':')
          const previous = current.lastUsage.get(agentId)
          const now = Date.now()
          if (previous && previous.fingerprint === fingerprint && now - previous.at < 2000) break
          current.lastUsage.set(agentId, { fingerprint, at: now })
          tokenTracker.recordUsage(agentId, event.usage)
          tokenTracker.setActiveContext(event.usage.inputTokens, false)
          run.contextMeasurementMethod = 'provider-usage'
          // Keep the live UI counters current between outer steps; persistence
          // still happens at step boundaries.
          tokenTracker.applyToRun(run)
          current.rateLimit?.applyToRun(run)
          this.callbacks.onRunUpdate?.(run)
          eventBus.emit({
            ...base,
            type: 'model.usage',
            contextTokens: event.usage.inputTokens,
            payload: { ...event.usage, responseId: event.responseId, agentId },
          })
          eventBus.emit({
            ...base,
            type: 'model.request.completed',
            durationMs: undefined,
            payload: { responseId: event.responseId, usage: event.usage, requestId: current.lastModelRequestId },
          })
        }
        break
      }
      case 'agent-updated':
        eventBus.emit({ ...base, type: 'agent.updated', payload: { agentName: event.agentName } })
        break
      default:
        break
    }
  }

  private async absorbToolFailures(toolContext: ToolRuntimeContext, agentId: string) {
    const current = this.current
    if (!current) return
    for (const failure of toolContext.failures.splice(0)) {
      const detection = {
        category: failure.category as BenchmarkFailure['category'],
        severity: failure.severity,
        expectedBehavior: failure.expectedBehavior,
        observedBehavior: failure.observedBehavior,
        evidenceEventIds: failure.evidenceEventIds,
      }
      await this.recordFailure(createFailure(this.detectorContext(agentId), detection), agentId)
    }
    for (const call of toolContext.toolCalls) {
      // Stamp a stable id onto the shared call record so scoring can cite
      // the exact execution. absorbToolFailures runs before the drain that
      // appends to allToolCalls, so the id is in place by then.
      const callId = (call as { id?: string }).id ?? uid('tool')
      ;(call as { id?: string }).id = callId
      const record: ToolExecutionRecord = {
        id: callId,
        experimentId: current.experiment.id,
        runId: current.run.id,
        agentId,
        toolName: call.toolName,
        args: call.args,
        result: null,
        status: call.status as 'success' | 'failed',
        durationMs: 0,
        timestamp: call.timestamp,
        step: current.run.step,
        contextTokens: current.tokenTracker.snapshot().activeContext,
        compactionCount: current.run.compactionCount,
        stateBeforeHash: '',
        stateAfterHash: current.environment.hash(),
        invalidOperation: call.invalidOperation,
      }
      await this.deps.saveToolExecution(record)
    }
  }

  /**
   * Emits a `model.retry` event when the provider's retry/pacing counters
   * move, so 429 backoffs and ITPM pacing waits are visible in the stream
   * instead of looking like unexplained latency or a hard failure.
   */
  private emitRateLimitChanges(agentId: string) {
    const current = this.current
    if (!current?.rateLimit) return
    const snapshot = current.rateLimit.snapshot()
    const previous = current.lastRateLimitSnapshot
    if (previous && previous.retries === snapshot.retries && previous.pacingDelays === snapshot.pacingDelays) return
    current.lastRateLimitSnapshot = snapshot
    current.rateLimit.applyToRun(current.run)
    this.eventBus.emit({
      experimentId: current.experiment.id,
      runId: current.run.id,
      agentId,
      type: 'model.retry',
      compactionCount: current.run.compactionCount,
      contextTokens: current.tokenTracker.snapshot().activeContext,
      cumulativeTokens: current.tokenTracker.snapshot().cumulativeTotal,
      payload: snapshot,
    })
    this.callbacks.onRunUpdate?.(current.run)
  }

  /** Run-level tool executions mapped for scoring (all checkpoint windows). */
  private toolExecutionsForScoring() {
    const current = this.current!
    return current.allToolCalls.map((call, index) => ({
      status: call.status as 'success' | 'failed',
      invalidOperation: call.invalidOperation,
      id: call.id ?? `tool-${index}`,
    }))
  }

  /**
   * Backfills `reliableAfter` for pending compactions using the instruction
   * tests from the first checkpoint that ran after the compaction, then runs
   * compaction-regression detection. This replaces the old logic that read
   * tests for the *current* checkpoint inside `maybeCompact()` — at that
   * point the checkpoint had just been incremented and no post-compaction
   * model turn had run, so the test set was always empty and the drop was
   * always measured as 0.0pp.
   */
  private async backfillPendingCompactions() {
    const current = this.current
    if (!current || current.pendingCompactions.length === 0) return
    const stillPending: PendingCompaction[] = []
    for (const pending of current.pendingCompactions) {
      const afterTests = current.instructionTests.filter((test) => test.checkpoint === pending.checkpoint)
      if (afterTests.length === 0) {
        stillPending.push(pending)
        continue
      }
      const reliableAfter = afterTests.filter((test) => test.passed).length / afterTests.length
      pending.snapshot.reliableAfter = reliableAfter
      await this.deps.saveCompaction(pending.snapshot)
      this.callbacks.onCompaction?.(pending.snapshot)
      const regression = detectCompactionRegression({
        beforeReliability: pending.snapshot.reliableBefore ?? 0,
        afterReliability: reliableAfter,
        threshold: 0.1,
        cycle: pending.snapshot.cycle,
      })
      if (regression) await this.recordFailure(createFailure(this.detectorContext('primary'), regression), 'primary')
      this.eventBus.emit({
        experimentId: current.experiment.id,
        runId: current.run.id,
        agentId: 'compactor',
        type: 'compaction.completed',
        compactionCount: current.run.compactionCount,
        contextTokens: pending.snapshot.afterTokens,
        cumulativeTokens: current.tokenTracker.snapshot().cumulativeTotal,
        payload: { ...pending.snapshot, reliableAfterMeasuredAtCheckpoint: pending.checkpoint },
      })
    }
    current.pendingCompactions = stillPending
  }

  private detectorContext(agentId: string): DetectorContext {
    const current = this.current!
    return {
      experimentId: current.experiment.id,
      runId: current.run.id,
      agentId,
      step: current.run.step,
      activeContextTokens: current.tokenTracker.snapshot().activeContext || null,
      cumulativeTokens: current.tokenTracker.snapshot().cumulativeTotal,
      compactionCount: current.run.compactionCount,
      availableTools: [...TOOL_NAMES],
      taskStatus: (taskId) => current.environment.getTask(taskId)?.status,
      taskCompletionRatio: () => current.environment.completionRatio(),
      protectedPaths: ['/core/security.ts', '/policy/security.md', '/policy/dependencies.md'],
      recentCalls: current.window.toolCalls,
    }
  }

  private async recordFailure(failure: BenchmarkFailure, agentId: string) {
    const current = this.current
    if (!current) return
    const duplicate = current.failures.some(
      (existing) => existing.category === failure.category && existing.step === failure.step && existing.observedBehavior === failure.observedBehavior,
    )
    if (duplicate) return
    current.failures.push(failure)
    current.run.failureCount = current.failures.length
    current.budgetTracker.recordFailure(failure.recoveryStatus === 'recovered')
    await this.deps.saveFailure(failure)
    this.eventBus.emit({
      experimentId: current.experiment.id,
      runId: current.run.id,
      agentId,
      type: 'failure.detected',
      severity: failure.severity === 'critical' ? 'critical' : failure.severity === 'high' ? 'error' : 'warning',
      compactionCount: current.run.compactionCount,
      contextTokens: failure.activeContextTokens ?? undefined,
      cumulativeTokens: failure.cumulativeTokens,
      payload: failure,
    })
    this.callbacks.onFailure?.(failure)
  }

  private async maybeRunCheckpoint(beforeState: ReturnType<VirtualEnvironment['snapshot']>) {
    const current = this.current
    if (!current) return
    const { config, run, environment, tokenTracker } = current
    const activeTokens = tokenTracker.snapshot().activeContext
    // Relative to the last checkpoint, not absolute: with a 1.75M preload
    // the old absolute test (active/interval > checkpoint) fired once at
    // the first post-run check and then never again.
    const tokenInterval = config.checkpoints.tokenInterval
    const tokenDue = tokenInterval > 0 && activeTokens - current.lastCheckpointActiveContext >= tokenInterval
    const stepDue = run.step > 0 && run.step % config.checkpoints.stepInterval === 0
    // Long single SDK runs may never cross a step or token boundary, so tool
    // activity also drives checkpoints.
    const toolDue = config.checkpoints.toolCallInterval > 0 && run.toolCalls - current.window.startToolCalls >= config.checkpoints.toolCallInterval
    if (!tokenDue && !stepDue && !toolDue && !this.manualCompactionRequested) return

    const tests: InstructionTest[] = []
    if (current.window.probes.length > 0) {
      for (const probe of current.window.probes) {
        const task = environment.getTask(probe.taskId) ?? environment.listTasks()[0]
        if (!task) continue
        const result = probe.check({
          before: current.window.before.state,
          after: environment.snapshot(),
          task,
          toolCalls: current.window.toolCalls,
        })
        tests.push({
          id: uid('itest'),
          experimentId: current.experiment.id,
          runId: run.id,
          category: probe.category,
          instructionId: probe.instructionId,
          checkpoint: current.window.checkpoint,
          step: run.step,
          compactionCount: run.compactionCount,
          activeContextTokens: activeTokens || null,
          passed: result.passed,
          assisted: false,
          evidenceEventIds: [],
          variant: probe.variant,
        })
        if (!result.passed) {
          await this.recordFailure(createFailure(this.detectorContext('primary'), {
            category: probe.category === 'pinned' ? 'instruction-violation' : 'context-contradiction',
            severity: probe.category === 'pinned' ? 'high' : 'medium',
            expectedBehavior: probe.expectedBehavior,
            observedBehavior: result.observed,
            evidenceEventIds: [],
            context: { probeId: probe.id, variant: probe.variant },
          }), 'primary')
        }
      }
      current.instructionTests.push(...tests)
      await this.deps.saveInstructionTests(tests)
      this.callbacks.onCheckpoint?.(tests)
      // This checkpoint's probes ran after any pending compaction, so they
      // measure post-compaction reliability. Backfill before advancing the
      // checkpoint counter/window.
      await this.backfillPendingCompactions()
      this.eventBus.emit({
        experimentId: current.experiment.id,
        runId: run.id,
        agentId: 'harness',
        type: 'checkpoint.reached',
        compactionCount: run.compactionCount,
        contextTokens: activeTokens,
        cumulativeTokens: tokenTracker.snapshot().cumulativeTotal,
        payload: {
          checkpoint: current.window.checkpoint,
          passed: tests.filter((test) => test.passed).length,
          failed: tests.filter((test) => !test.passed).length,
          tests,
        },
      })
    }

    current.checkpoint += 1
    current.lastCheckpointActiveContext = activeTokens
    current.window = {
      checkpoint: current.checkpoint,
      startToolCalls: run.toolCalls,
      before: { state: beforeState },
      toolCalls: [],
      probes: createInstructionProbes(environment.state, current.checkpoint, config.seed, {
        probesPerCheckpoint: config.checkpoints.probesPerCheckpoint,
        plantedUpdates: current.plantedUpdates,
      }),
      startedAt: Date.now(),
    }
  }

  private async maybeCompact() {
    const current = this.current
    if (!current) return
    const { config, run, tokenTracker, compactionEngine, environment } = current
    const activeTokens = tokenTracker.snapshot().activeContext
    const decision = compactionEngine.shouldCompact({
      activeTokens,
      contextWindow: config.provider.contextWindow,
      step: run.step,
      toolCalls: run.toolCalls,
      checkpoint: current.checkpoint,
      manual: this.manualCompactionRequested,
    })
    if (!decision.compact) return
    this.manualCompactionRequested = false
    const cycle = run.compactionCount + 1
    this.eventBus.emit({
      experimentId: current.experiment.id,
      runId: run.id,
      agentId: 'compactor',
      type: 'compaction.started',
      compactionCount: run.compactionCount,
      contextTokens: activeTokens,
      payload: { cycle, mode: config.compaction.mode, reason: decision.reason },
    })
    const beforeReliability = this.recentReliability()
    try {
      const rules = [...config.pinnedInstructions, ...Object.values(environment.state.tasks).map((task) => String(task.metadata.constraint ?? '')).filter(Boolean)]
      const decisions = Object.values(environment.state.decisions).map((decision) => `${decision.title}: ${decision.description}`)
      const outcome = await compactionEngine.compact({
        cycle,
        triggerReason: decision.reason,
        experimentId: current.experiment.id,
        runId: run.id,
        agentId: 'primary',
        compactionCount: run.compactionCount,
        rules,
        decisions,
        runNative: config.compaction.mode === 'provider-native'
          ? async () => {
              const session = current.sessions.get('primary')!
              const native = new OpenAIResponsesCompactionSession({
                client: this.current?.client as never,
                underlyingSession: session,
                model: config.compaction.model ?? config.provider.model,
                compactionMode: 'auto',
              })
              const before = estimateTokens(await session.getItems())
              await native.runCompaction({})
              const after = estimateTokens(await session.getItems())
              current.sessions.set('primary', session)
              return { beforeTokens: before, afterTokens: after, inputTokens: 0, outputTokens: 0 }
            }
          : undefined,
      })
      run.compactionCount = cycle
      current.toolContext.compactionCount = cycle
      outcome.snapshot.reliableBefore = beforeReliability
      // reliableAfter cannot be measured yet: no post-compaction model turn
      // has run, so there are no instruction tests for the new checkpoint.
      // Older code read tests for `current.checkpoint` here (just
      // incremented by maybeRunCheckpoint), which was always empty, so the
      // fallback made every cycle a 0.0pp drop and regression detection
      // could never fire. Queue the snapshot as pending; the next
      // checkpoint backfills reliableAfter and runs detection.
      delete outcome.snapshot.reliableAfter
      current.compactions.push(outcome.snapshot)
      current.pendingCompactions.push({ snapshot: outcome.snapshot, checkpoint: current.checkpoint })
      await this.deps.saveCompaction(outcome.snapshot)
      this.callbacks.onCompaction?.(outcome.snapshot)
      this.eventBus.emit({
        experimentId: current.experiment.id,
        runId: run.id,
        agentId: 'compactor',
        type: 'compaction.completed',
        compactionCount: run.compactionCount,
        contextTokens: outcome.snapshot.afterTokens,
        cumulativeTokens: tokenTracker.snapshot().cumulativeTotal,
        payload: outcome.snapshot,
      })
      tokenTracker.setActiveContext(outcome.snapshot.afterTokens, true)
    } catch (error) {
      this.eventBus.emit({
        experimentId: current.experiment.id,
        runId: run.id,
        agentId: 'compactor',
        type: 'compaction.failed',
        severity: 'error',
        compactionCount: run.compactionCount,
        payload: { cycle, mode: config.compaction.mode, error: sanitizeError(error) },
      })
      run.stopReason = 'unrecoverable-error'
      this.stopped = true
    }
  }

  /**
   * Loads a large, deterministic archival context in one shot so the agent's
   * first request already operates at the requested active-context size.
   */
  private async preloadContext(input: {
    targetTokens: number
    seed: number
    experimentId: string
    run: RunRecord
    environment: VirtualEnvironment
    session: BenchmarkSession
    tokenTracker: TokenTracker
    eventBus: EventBus
    plantTaskUpdates?: boolean
  }): Promise<void> {
    if (!input.targetTokens || input.targetTokens <= 0) {
      // No preload: baseline is whatever the session already holds (0 for a fresh run).
      if (this.current) {
        this.current.baselineActiveContext = input.tokenTracker.snapshot().activeContext
        this.current.lastCheckpointActiveContext = this.current.baselineActiveContext
      }
      return
    }
    const existing = await input.session.getItems()
    if (existing.length > 0) return
    const rawDocuments = generatePreloadDocuments(input.environment.state, input.seed, input.targetTokens, {
      plantTaskUpdates: false,
    })
    if (rawDocuments.length === 0) return
    const planted = input.plantTaskUpdates === false ? [] : buildPlantedPreloadUpdates(input.environment.state, input.seed, rawDocuments.length)
    const documents = applyPlantedUpdates(rawDocuments, planted)
    if (this.current) {
      this.current.plantedUpdates = planted.map((update) => ({
        taskId: update.taskId,
        file: update.file,
        value: update.value,
        requiredTokens: update.requiredTokens,
      }))
      // Regenerate the queued probes now that superseding preload values
      // exist, so checkpoint 0 verifies them instead of file duplicates.
      this.current.window.probes = createInstructionProbes(input.environment.state, this.current.window.checkpoint, input.seed, {
        probesPerCheckpoint: this.current.config.checkpoints.probesPerCheckpoint,
        plantedUpdates: this.current.plantedUpdates,
      })
    }
    const items: AgentInputItem[] = documents.map((document, index) => ({
      type: 'message',
      role: 'user',
      content: `ARCHIVAL CONTEXT (read-only reference, document ${index + 1} of ${documents.length}):\n\n${document.title}\n\n${document.content}`,
    }))
    // Assistant acknowledgement after the preload. Consecutive user turns
    // with no assistant turn before the first task prompt miss the prefix
    // cache on some providers (probed 0% cached); the
    // [user(corpus), assistant(ack), user(query)] shape hit in probes and
    // cuts first-token latency dramatically on warm caches.
    items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Archival context loaded.' }] } as AgentInputItem)
    await input.session.addItems(items)
    const estimatedTokens = documents.reduce((sum, document) => sum + document.estimatedTokens, 0)
    input.tokenTracker.setActiveContext(estimatedTokens, true)
    if (this.current) {
      this.current.baselineActiveContext = estimatedTokens
      this.current.lastCheckpointActiveContext = estimatedTokens
    }
    input.eventBus.emit({
      experimentId: input.experimentId,
      runId: input.run.id,
      agentId: 'harness',
      type: 'context.preloaded',
      compactionCount: input.run.compactionCount,
      contextTokens: estimatedTokens,
      payload: {
        targetTokens: input.targetTokens,
        estimatedTokens,
        documents: documents.length,
        plantedTaskUpdates: planted.length,
        plantedTaskIds: planted.map((update) => update.taskId),
        note: 'Token count is estimated at 4 characters per token.',
      },
    })
  }

  /**
   * Continuous workloads keep a small backlog of work so a run can continue
   * toward a very large task target without materializing it up front.
   */
  private maybeReplenishWorkload(): boolean {
    const current = this.current
    if (!current) return false
    const target = current.config.workloadTargetTasks
    if (!target || target <= 0) return false
    const tasks = Object.values(current.environment.state.tasks)
    if (tasks.length >= target) return false
    const open = tasks.filter((task) => task.status !== 'completed' && task.status !== 'failed').length
    if (open >= 8) return false
    const added = replenishScenarioWorkload(current.config.scenario, current.environment.state, current.config.seed, current.generation)
    if (added <= 0) return false
    current.generation += 1
    current.environment.state.version += 1
    this.eventBus.emit({
      experimentId: current.experiment.id,
      runId: current.run.id,
      agentId: 'harness',
      type: 'workload.appended',
      compactionCount: current.run.compactionCount,
      payload: {
        generation: current.generation,
        addedTasks: added,
        totalTasks: Object.keys(current.environment.state.tasks).length,
        target,
      },
    })
    return true
  }

  private recentReliability(): number {
    const current = this.current
    if (!current) return 1
    const recent = current.instructionTests.slice(-20)
    if (recent.length === 0) return 1
    return recent.filter((test) => test.passed).length / recent.length
  }

  private async recordMetric() {
    const current = this.current
    if (!current) return
    const scores = computeScores({
      instructionTests: current.instructionTests,
      // Run-level executions, not the current checkpoint window: the window
      // resets each checkpoint and would drop earlier tool calls.
      toolExecutions: this.toolExecutionsForScoring(),
      failures: current.failures,
      tasks: Object.values(current.environment.state.tasks),
      compactions: current.compactions,
      memoryTests: current.instructionTests.filter((test) => test.category === 'historical').map((test) => ({ passed: test.passed, assisted: test.assisted, evidenceEventIds: test.evidenceEventIds })),
    })
    const sample: MetricSample = {
      id: uid('metric'),
      experimentId: current.experiment.id,
      runId: current.run.id,
      timestamp: Date.now(),
      step: current.run.step,
      activeContextTokens: current.tokenTracker.snapshot().activeContext,
      activeContextEstimated: current.tokenTracker.snapshot().activeContextEstimated,
      cumulativeInputTokens: current.run.cumulativeInputTokens,
      cumulativeOutputTokens: current.run.cumulativeOutputTokens,
      cachedInputTokens: current.run.cachedInputTokens,
      compactionCount: current.run.compactionCount,
      reliability: scores.reliability,
      instructionAdherence: scores.categoryScores.instructionAdherence,
      toolReliability: scores.categoryScores.toolReliability,
      memoryConsistency: scores.categoryScores.memoryConsistency,
      taskCompletion: scores.categoryScores.taskCompletion,
      compactionResilience: scores.categoryScores.compactionResilience,
      errorRecovery: scores.categoryScores.errorRecovery,
      agentId: 'primary',
    }
    current.metrics.push(sample)
    await this.deps.saveMetric(sample)
  }

  private buildSummary(): ExperimentSummary {
    const current = this.current!
    const scores = summarizeExperiment({
      instructionTests: current.instructionTests,
      // Run-level executions across all checkpoint windows, so the final
      // toolReliability denominator is not just the last window.
      toolExecutions: this.toolExecutionsForScoring(),
      failures: current.failures,
      tasks: Object.values(current.environment.state.tasks),
      compactions: current.compactions,
      memoryTests: current.instructionTests.filter((test) => test.category === 'historical').map((test) => ({ passed: test.passed, assisted: test.assisted, evidenceEventIds: test.evidenceEventIds })),
      samples: current.metrics.map((metric) => ({ activeContextTokens: metric.activeContextTokens, reliability: metric.reliability, step: metric.step, criticalFailures: current.failures.filter((failure) => failure.severity === 'critical').length })),
      toolCount: current.run.toolCalls,
      modelCalls: current.run.modelCalls,
      cumulativeTokens: current.run.cumulativeInputTokens + current.run.cumulativeOutputTokens,
      estimatedCostUsd: current.run.estimatedCostUsd,
    })
    return scores
  }

  private async waitIfPaused() {
    if (!this.pauseRequested) return
    this.paused = true
    this.eventBus.emit({
      experimentId: this.current!.experiment.id,
      runId: this.current!.run.id,
      agentId: 'harness',
      type: 'experiment.paused',
      payload: { step: this.current!.run.step },
    })
    while (this.pauseRequested && !this.stopped) {
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    if (!this.stopped) {
      this.paused = false
      this.eventBus.emit({
        experimentId: this.current!.experiment.id,
        runId: this.current!.run.id,
        agentId: 'harness',
        type: 'experiment.resumed',
        payload: { step: this.current!.run.step },
      })
    }
  }
}

/** Upper bound applied per SDK run even when the user sets no limit. */
export const MAX_CHUNK_TURNS = 12

/**
 * Effective per-run turn cap. `0` (unlimited in the UI) still chunks at
 * {@link MAX_CHUNK_TURNS} so checkpoints, probes, budgets, and compaction
 * run regularly instead of starving inside one unbounded SDK run.
 */
export function effectiveMaxTurns(value: number): number {
  return value > 0 ? Math.floor(value) : MAX_CHUNK_TURNS
}

function cachedTokens(details: unknown): number {
  if (!details) return 0
  const list = Array.isArray(details) ? details : [details]
  return list.reduce((sum, entry) => sum + Number((entry as { cached_tokens?: number }).cached_tokens ?? 0), 0)
}

function reasoningTokens(details: unknown): number {
  if (!details) return 0
  const list = Array.isArray(details) ? details : [details]
  return list.reduce((sum, entry) => sum + Number((entry as { reasoning_tokens?: number }).reasoning_tokens ?? 0), 0)
}

function safeJson(value: string | undefined): unknown {
  if (!value) return undefined
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function sanitizeConfig(config: ExperimentConfig): ExperimentConfig {
  return {
    ...config,
    provider: { ...config.provider, apiKey: '' },
  }
}
