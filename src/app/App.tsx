import { useEffect, type ComponentType } from 'react'
import {
  Activity,
  AlertTriangle,
  FlaskConical,
  GitCompareArrows,
  LayoutDashboard,
  Radio,
} from 'lucide-react'
import { useExperimentStore, type AppPage } from '@/stores/experiment-store'
import { bootstrapRecovery } from '@/storage/recovery'
import { StatusDot, type StatusTone } from '@/components/StatusDot'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { OverviewPage } from './routes/OverviewPage'
import { NewExperimentPage } from './routes/NewExperimentPage'
import { LiveWorkspacePage } from './routes/LiveWorkspacePage'
import { ContextAnalysisPage } from './routes/ContextAnalysisPage'
import { FailureExplorerPage } from './routes/FailureExplorerPage'
import { ComparePage } from './routes/ComparePage'

const NAV: Array<{ page: AppPage; label: string; icon: typeof LayoutDashboard; hint: string }> = [
  { page: 'overview', label: 'Overview', icon: LayoutDashboard, hint: 'Benchmark summary' },
  { page: 'new', label: 'New experiment', icon: FlaskConical, hint: 'Configure and launch' },
  { page: 'live', label: 'Live workspace', icon: Radio, hint: 'Streaming execution' },
  { page: 'context', label: 'Context analysis', icon: Activity, hint: 'Compaction research' },
  { page: 'failures', label: 'Failures', icon: AlertTriangle, hint: 'Evidence explorer' },
  { page: 'compare', label: 'Compare', icon: GitCompareArrows, hint: 'Models and configs' },
]

const PAGE_COMPONENTS: Record<AppPage, ComponentType> = {
  overview: OverviewPage,
  new: NewExperimentPage,
  live: LiveWorkspacePage,
  context: ContextAnalysisPage,
  failures: FailureExplorerPage,
  compare: ComparePage,
}

export default function App() {
  const page = useExperimentStore((state) => state.page)
  const setPage = useExperimentStore((state) => state.setPage)
  const running = useExperimentStore((state) => state.running)
  const paused = useExperimentStore((state) => state.paused)
  const statusText = useExperimentStore((state) => state.statusText)
  const demoMode = useExperimentStore((state) => state.demoMode)
  const refreshExperiments = useExperimentStore((state) => state.refreshExperiments)
  const experiments = useExperimentStore((state) => state.experiments)

  useEffect(() => {
    void bootstrapRecovery().then(() => refreshExperiments())
  }, [refreshExperiments])

  const tone: StatusTone = running ? (paused ? 'paused' : 'running') : statusText === 'failed' ? 'error' : statusText === 'completed' ? 'success' : 'idle'
  const PageComponent = PAGE_COMPONENTS[page]

  return (
    <div className="dot-matrix flex h-screen w-full overflow-hidden bg-background text-foreground">
      <aside className="flex w-56 shrink-0 flex-col border-r border-border bg-card/80">
        <div className="flex items-center gap-2 border-b border-border px-4 py-4">
          <span className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-foreground bg-foreground text-[11px] font-bold text-background">CD</span>
          <div className="leading-tight">
            <div className="text-[13px] font-semibold tracking-tight">ContextDecay</div>
            <div className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">Agentic context benchmark</div>
          </div>
        </div>
        <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2" aria-label="Main navigation">
          {NAV.map((item) => {
            const Icon = item.icon
            const active = page === item.page
            return (
              <button
                key={item.page}
                type="button"
                onClick={() => setPage(item.page)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'group flex items-center gap-2 rounded-[3px] border border-transparent px-2.5 py-2 text-left text-[13px] transition-colors',
                  active ? 'border-border bg-muted font-medium text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="flex-1">{item.label}</span>
                {active ? <span className="h-1 w-1 rounded-full bg-foreground" aria-hidden /> : null}
              </button>
            )
          })}
        </nav>
        <div className="border-t border-border px-4 py-3">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">Local workspace</span>
            <span className="font-mono text-[10px] text-muted-foreground">{experiments.length}</span>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-muted-foreground">IndexedDB persistence. No backend, no telemetry, keys in memory only.</p>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-card/80 px-4">
          <div className="flex items-center gap-3">
            <span className="text-[13px] font-medium">{NAV.find((item) => item.page === page)?.label}</span>
            <span className="font-mono text-[11px] text-muted-foreground">{NAV.find((item) => item.page === page)?.hint}</span>
          </div>
          <div className="flex items-center gap-3">
            {demoMode ? <Badge variant="warning">Demo mode</Badge> : null}
            <StatusDot tone={tone} label={statusText} />
            <span className="hidden font-mono text-[10px] uppercase tracking-wide text-muted-foreground sm:inline">v0.1.0</span>
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-hidden">
          <PageComponent />
        </main>
      </div>
    </div>
  )
}
