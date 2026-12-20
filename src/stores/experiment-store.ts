import { create } from 'zustand'
import { benchmarkController } from '@/engine/controller'
import { createProvider } from '@/providers/openai'
import { createMockRuntime } from '@/providers/mock/mock-runtime'
import { createDefaultExperimentConfig } from '@/config/defaults'
import { db } from '@/storage/db'
import type {
  BenchmarkEvent,
  BenchmarkFailure,
  CompactionSnapshot,
  ExperimentConfig,
  ExperimentRecord,
  InstructionTest,
  MetricSample,
  RunRecord,
  TaskDefinition,
} from '@/types'

export type AppPage = 'overview' | 'new' | 'live' | 'context' | 'failures' | 'compare'

const APP_PAGES: AppPage[] = ['overview', 'new', 'live', 'context', 'failures', 'compare']

/** Maps a location hash such as #/failures to a page. Unknown values fall back to overview. */
export function pageFromHash(hash: string): AppPage {
  const value = hash.replace(/^#\/?/, '').split(/[?&]/)[0]
  return (APP_PAGES as string[]).includes(value) ? (value as AppPage) : 'overview'
}

function initialPage(): AppPage {
  return typeof window === 'undefined' ? 'overview' : pageFromHash(window.location.hash)
}

interface AppState {
  page: AppPage
  setPage: (page: AppPage) => void

  draft: ExperimentConfig
  updateDraft: (patch: Partial<ExperimentConfig>) => void
  updateProvider: (patch: Partial<ExperimentConfig['provider']>) => void
  updateCompaction: (patch: Partial<ExperimentConfig['compaction']>) => void
  updateBudgets: (patch: Partial<ExperimentConfig['budgets']>) => void
  updateSpecialists: (patch: Partial<ExperimentConfig['specialists']>) => void
  updateCheckpoints: (patch: Partial<ExperimentConfig['checkpoints']>) => void
  resetDraft: () => void

  running: boolean
  paused: boolean
  demoMode: boolean
  statusText: string
  statusDetail?: string
  experiment?: ExperimentRecord
  run?: RunRecord
  events: BenchmarkEvent[]
  failures: BenchmarkFailure[]
  compactions: CompactionSnapshot[]
  instructionTests: InstructionTest[]
  metrics: MetricSample[]
  currentTask?: Pick<TaskDefinition, 'id' | 'title' | 'status'>

  start: (options: { demo: boolean }) => Promise<void>
  pause: () => void
  resume: () => void
  cancelActiveRequests: () => void
  stop: () => void
  forceCompaction: () => void

  experiments: ExperimentRecord[]
  refreshExperiments: () => Promise<void>
}

const MAX_LIVE_EVENTS = 3000

export const useExperimentStore = create<AppState>((set, get) => ({
  page: initialPage(),
  setPage: (page) => {
    set({ page })
    if (typeof window !== 'undefined' && pageFromHash(window.location.hash) !== page) {
      window.location.hash = `/${page}`
    }
  },

  draft: createDefaultExperimentConfig(),
  updateDraft: (patch) => set((state) => ({ draft: { ...state.draft, ...patch } })),
  updateProvider: (patch) => set((state) => ({ draft: { ...state.draft, provider: { ...state.draft.provider, ...patch } } })),
  updateCompaction: (patch) => set((state) => ({ draft: { ...state.draft, compaction: { ...state.draft.compaction, ...patch } } })),
  updateBudgets: (patch) => set((state) => ({ draft: { ...state.draft, budgets: { ...state.draft.budgets, ...patch } } })),
  updateSpecialists: (patch) => set((state) => ({ draft: { ...state.draft, specialists: { ...state.draft.specialists, ...patch } } })),
  updateCheckpoints: (patch) => set((state) => ({ draft: { ...state.draft, checkpoints: { ...state.draft.checkpoints, ...patch } } })),
  resetDraft: () => set({ draft: createDefaultExperimentConfig() }),

  running: false,
  paused: false,
  demoMode: false,
  statusText: 'idle',
  events: [],
  failures: [],
  compactions: [],
  instructionTests: [],
  metrics: [],

  start: async ({ demo }) => {
    const state = get()
    if (state.running) return
    const draft = state.draft
    const config: ExperimentConfig = demo
      ? {
          ...draft,
          name: `${draft.name} [DEMO]`,
          trials: 1,
          budgets: {
            ...draft.budgets,
            maxModelCalls: 80,
            maxAgentActions: 120,
            maxDurationMs: 5 * 60_000,
            maxCumulativeTokens: 600_000,
            maxEstimatedCostUsd: 1,
            maxCompactions: 3,
            stopOnWorkloadComplete: true,
          },
        }
      : draft
    const normalized: ExperimentConfig = {
      ...config,
      specialists: {
        ...config.specialists,
        roles:
          config.compaction.mode === 'model-generated' && !config.specialists.roles.includes('compactor')
            ? [...config.specialists.roles, 'compactor']
            : config.specialists.roles,
      },
    }
    set({
      running: true,
      paused: false,
      demoMode: demo,
      statusText: demo ? 'demo running' : 'running',
      statusDetail: undefined,
      experiment: undefined,
      run: undefined,
      events: [],
      failures: [],
      compactions: [],
      instructionTests: [],
      metrics: [],
      currentTask: undefined,
      page: 'live',
    })
    try {
      const runtime = demo
        ? createMockRuntime({ seed: config.seed, malformedCallRate: 0.04, leakRate: 0.02, protectedWriteRate: 0.02, repeatFailureRate: 0.04 })
        : createProvider(config.provider)
      const experiment = await benchmarkController.start(normalized, runtime)
      set({ experiment, running: false, paused: false, statusText: experiment.status, statusDetail: experiment.error })
    } catch (error) {
      set({ running: false, paused: false, statusText: 'failed', statusDetail: error instanceof Error ? error.message : String(error) })
    }
    await get().refreshExperiments()
  },

  pause: () => {
    benchmarkController.pause()
    set({ paused: true, statusText: 'pausing' })
  },
  resume: () => {
    benchmarkController.resume()
    set({ paused: false, statusText: 'running' })
  },
  cancelActiveRequests: () => {
    benchmarkController.cancelActiveRequests()
    set({ statusText: 'cancelling active requests' })
  },
  stop: () => {
    benchmarkController.stop()
    set({ statusText: 'stopping' })
  },
  forceCompaction: () => {
    benchmarkController.forceCompaction()
    set({ statusText: 'manual compaction requested' })
  },

  experiments: [],
  refreshExperiments: async () => {
    const experiments = await db.experiments.orderBy('createdAt').reverse().toArray()
    set({ experiments })
  },
}))

// Deep links and browser back/forward stay in sync with the active page.
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    useExperimentStore.setState({ page: pageFromHash(window.location.hash) })
  })
}

// Keep the store updated from normalized engine output without re-rendering per token.
benchmarkController.onEvents((events) => {
  useExperimentStore.setState((state) => ({
    events: [...state.events, ...events].slice(-MAX_LIVE_EVENTS),
  }))
  useExperimentStore.setState((state) => {
    let currentTask = state.currentTask
    for (const event of events) {
      const payload = event.payload as { taskId?: string; title?: string; result?: { failed?: number } }
      if (event.type === 'task.started' && payload.taskId) {
        currentTask = { id: payload.taskId, title: payload.title ?? payload.taskId, status: 'in_progress' }
      } else if (event.type === 'task.submitted' && currentTask && payload.taskId === currentTask.id) {
        currentTask = { ...currentTask, status: payload.result?.failed === 0 ? 'completed' : 'in_progress' }
      } else if (event.type === 'task.completed' && currentTask) {
        currentTask = { ...currentTask, status: 'completed' }
      }
    }
    return currentTask === state.currentTask ? {} : { currentTask }
  })
})

benchmarkController.onRun((run) => {
  useExperimentStore.setState({ run })
})

benchmarkController.onFailure((failure) => {
  useExperimentStore.setState((state) => ({ failures: [...state.failures, failure] }))
})

benchmarkController.onCompaction((snapshot) => {
  useExperimentStore.setState((state) => ({ compactions: [...state.compactions, snapshot] }))
})

benchmarkController.onCheckpoint((tests) => {
  useExperimentStore.setState((state) => ({ instructionTests: [...state.instructionTests, ...tests] }))
})

benchmarkController.onExperiment((experiment) => {
  useExperimentStore.setState({ experiment })
})

benchmarkController.onStatus(({ status, detail }) => {
  useExperimentStore.setState({ statusText: status, statusDetail: detail })
})
