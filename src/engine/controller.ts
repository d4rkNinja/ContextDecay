import { db } from '@/storage/db'
import { EventBus } from './events/event-bus'
import { BenchmarkOrchestrator } from './orchestrator/orchestrator'
import { PersistenceSink } from '@/storage/persistence'
import { DexieSessionStore } from '@/storage/session-store'
import type { AgentRuntime } from '@/providers/runtime'
import type {
  BenchmarkEvent,
  BenchmarkFailure,
  CompactionSnapshot,
  ExperimentConfig,
  ExperimentRecord,
  InstructionTest,
  RunRecord,
} from '@/types'

type Listener<T> = (value: T) => void

/**
 * Single engine facade. The UI subscribes to normalized events and state
 * updates; it never drives agent execution directly.
 */
export class BenchmarkController {
  readonly eventBus = new EventBus()
  readonly orchestrator: BenchmarkOrchestrator
  private persistence = new PersistenceSink()
  private eventListeners = new Set<Listener<BenchmarkEvent[]>>()
  private runListeners = new Set<Listener<RunRecord>>()
  private failureListeners = new Set<Listener<BenchmarkFailure>>()
  private compactionListeners = new Set<Listener<CompactionSnapshot>>()
  private checkpointListeners = new Set<Listener<InstructionTest[]>>()
  private experimentListeners = new Set<Listener<ExperimentRecord>>()
  private statusListeners = new Set<Listener<{ status: string; detail?: string }>>()

  constructor() {
    this.eventBus.setPersistHandler((events) => {
      this.persistence.enqueueEvents(events)
      for (const listener of this.eventListeners) listener(events)
    })
    this.orchestrator = new BenchmarkOrchestrator(
      {
        eventBus: this.eventBus,
        sessionStore: new DexieSessionStore(),
        saveRun: (run) => this.persistence.saveRun(run),
        saveFailure: (failure) => this.persistence.saveFailure(failure),
        saveToolExecution: (record) => this.persistence.saveToolExecution(record),
        saveModelRequest: (record) => this.persistence.saveModelRequest(record),
        saveCompaction: (snapshot) => this.persistence.saveCompaction(snapshot),
        saveInstructionTests: (tests) => this.persistence.saveInstructionTests(tests),
        saveMetric: (sample) => this.persistence.saveMetric(sample),
        saveWorkspace: (snapshot) => this.persistence.saveWorkspace(snapshot),
        saveExperiment: async (experiment) => {
          await db.experiments.put(experiment)
        },
      },
      {
        onRunUpdate: (run) => {
          for (const listener of this.runListeners) listener(run)
        },
        onFailure: (failure) => {
          for (const listener of this.failureListeners) listener(failure)
        },
        onCompaction: (snapshot) => {
          for (const listener of this.compactionListeners) listener(snapshot)
        },
        onCheckpoint: (tests) => {
          for (const listener of this.checkpointListeners) listener(tests)
        },
        onExperimentUpdate: (experiment) => {
          for (const listener of this.experimentListeners) listener(experiment)
        },
        onStatus: (status, detail) => {
          for (const listener of this.statusListeners) listener({ status, detail })
        },
      },
    )
  }

  onEvents(listener: Listener<BenchmarkEvent[]>) {
    this.eventListeners.add(listener)
    return () => this.eventListeners.delete(listener)
  }

  onRun(listener: Listener<RunRecord>) {
    this.runListeners.add(listener)
    return () => this.runListeners.delete(listener)
  }

  onFailure(listener: Listener<BenchmarkFailure>) {
    this.failureListeners.add(listener)
    return () => this.failureListeners.delete(listener)
  }

  onCompaction(listener: Listener<CompactionSnapshot>) {
    this.compactionListeners.add(listener)
    return () => this.compactionListeners.delete(listener)
  }

  onCheckpoint(listener: Listener<InstructionTest[]>) {
    this.checkpointListeners.add(listener)
    return () => this.checkpointListeners.delete(listener)
  }

  onExperiment(listener: Listener<ExperimentRecord>) {
    this.experimentListeners.add(listener)
    return () => this.experimentListeners.delete(listener)
  }

  onStatus(listener: Listener<{ status: string; detail?: string }>) {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  async start(config: ExperimentConfig, runtime: AgentRuntime): Promise<ExperimentRecord> {
    this.eventBus.resetSequence(0)
    return this.orchestrator.start(config, runtime)
  }

  pause() {
    this.orchestrator.pause()
  }

  resume() {
    this.orchestrator.resume()
  }

  cancelActiveRequests() {
    this.orchestrator.cancelActiveRequests()
  }

  stop() {
    this.orchestrator.stop()
  }

  forceCompaction() {
    this.orchestrator.forceCompaction()
  }

  get running(): boolean {
    return this.orchestrator.isRunning
  }

  get paused(): boolean {
    return this.orchestrator.isPaused
  }
}

export const benchmarkController = new BenchmarkController()
