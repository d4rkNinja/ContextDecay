import { useMemo } from 'react'
import { Ban, Pause, Play, Square, Wand2 } from 'lucide-react'
import { useExperimentStore } from '@/stores/experiment-store'
import { ResizablePanels } from '@/components/ResizablePanels'
import { AgentTopology } from '@/components/topology/AgentTopology'
import { EventStream } from '@/components/events/EventStream'
import { StatusDot } from '@/components/StatusDot'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Separator } from '@/components/ui/separator'
import { ExportControls } from '@/components/ExportControls'
import type { AgentRoleId } from '@/types'
import { formatDuration, formatPercent, formatTokens } from '@/lib/utils'

export function LiveWorkspacePage() {
  const running = useExperimentStore((state) => state.running)
  const paused = useExperimentStore((state) => state.paused)
  const demoMode = useExperimentStore((state) => state.demoMode)
  const statusText = useExperimentStore((state) => state.statusText)
  const statusDetail = useExperimentStore((state) => state.statusDetail)
  const run = useExperimentStore((state) => state.run)
  const events = useExperimentStore((state) => state.events)
  const failures = useExperimentStore((state) => state.failures)
  const compactions = useExperimentStore((state) => state.compactions)
  const metrics = useExperimentStore((state) => state.metrics)
  const instructionTests = useExperimentStore((state) => state.instructionTests)
  const currentTask = useExperimentStore((state) => state.currentTask)
  const draft = useExperimentStore((state) => state.draft)
  const experiment = useExperimentStore((state) => state.experiment)
  const pause = useExperimentStore((state) => state.pause)
  const resume = useExperimentStore((state) => state.resume)
  const cancelActiveRequests = useExperimentStore((state) => state.cancelActiveRequests)
  const stop = useExperimentStore((state) => state.stop)
  const forceCompaction = useExperimentStore((state) => state.forceCompaction)

  const experimentId = experiment?.id ?? draft.id
  const lastMetric = metrics.at(-1)
  const lastUsageEvent = useMemo(() => {
    for (let index = events.length - 1; index >= 0; index--) {
      if (events[index].type === 'model.usage') return events[index]
    }
    return undefined
  }, [events])
  const usageIsNewer = (lastUsageEvent?.timestamp ?? 0) >= (lastMetric?.timestamp ?? 0)
  const activeContext = usageIsNewer ? lastUsageEvent?.contextTokens ?? 0 : lastMetric?.activeContextTokens ?? 0
  const activeContextEstimated = usageIsNewer ? false : lastMetric?.activeContextEstimated
  const contextWindow = draft.provider.contextWindow
  const roles = useMemo<AgentRoleId[]>(() => ['primary', ...(draft.specialists.enabled ? draft.specialists.roles : [])], [draft.specialists])
  const elapsed = run ? formatDuration((run.endedAt ?? Date.now()) - run.startedAt) : '0s'

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border bg-card/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StatusDot tone={running ? (paused ? 'paused' : 'running') : statusText === 'completed' ? 'success' : statusText === 'failed' ? 'error' : 'idle'} label={statusText} />
            {demoMode ? <Badge variant="warning">Demo · mock provider</Badge> : null}
            <span className="text-[12px] font-medium">{experiment?.name ?? draft.name}</span>
            <span className="font-mono text-[10px] text-muted-foreground">{experimentId.slice(0, 20)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={pause} disabled={!running || paused}>
              <Pause className="h-3.5 w-3.5" /> Pause
            </Button>
            <Button size="sm" variant="outline" onClick={resume} disabled={!running || !paused}>
              <Play className="h-3.5 w-3.5" /> Resume
            </Button>
            <Button size="sm" variant="outline" onClick={cancelActiveRequests} disabled={!running}>
              <Ban className="h-3.5 w-3.5" /> Cancel requests
            </Button>
            <Button size="sm" variant="outline" onClick={forceCompaction} disabled={!running}>
              <Wand2 className="h-3.5 w-3.5" /> Force compaction
            </Button>
            <Button size="sm" variant="destructive" onClick={stop} disabled={!running}>
              <Square className="h-3.5 w-3.5" /> Stop
            </Button>
            <ExportControls experimentId={experimentId} events={events} compact />
          </div>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-[10px] uppercase tracking-wide text-muted-foreground sm:grid-cols-4 xl:grid-cols-7">
          <span>Step <b className="text-foreground">{run?.step ?? 0}</b></span>
          <span>Context <b className="text-foreground">{formatTokens(activeContext, activeContextEstimated)}</b></span>
          <span>Tool calls <b className="text-foreground">{run?.toolCalls ?? 0}</b></span>
          <span>Failures <b className="text-foreground">{failures.length}</b></span>
          <span>Compactions <b className="text-foreground">{compactions.length}</b></span>
          <span>Model calls <b className="text-foreground">{run?.modelCalls ?? 0}</b></span>
          <span>Elapsed <b className="text-foreground">{elapsed}</b></span>
        </div>
        {statusDetail ? <p className="mt-1 truncate text-[11px] text-muted-foreground">{statusDetail}</p> : null}
        {!running && events.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[2px] border border-success/30 bg-success/5 px-2.5 py-1.5">
            <span className="text-[11px] text-success">
              Run finished · {events.length} events · {failures.length} failures · {compactions.length} compactions
            </span>
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">Download a report or record the replay video above</span>
          </div>
        ) : null}
      </div>

      <ResizablePanels
        className="min-h-0"
        panels={[
          <div key="left" className="flex h-full min-h-0 flex-col overflow-y-auto">
            <PanelHeader title="Agent topology" meta={`${roles.length} agents`} />
            <div className="p-3">
              <AgentTopology roles={roles} events={events} running={running} />
            </div>
            <PanelHeader title="Agent status" meta={paused ? 'paused' : running ? 'executing' : 'standby'} />
            <ul className="flex flex-col gap-1 px-3 pb-3">
              {roles.map((role) => (
                <li key={role} className="flex items-center justify-between rounded-[2px] border border-border px-2 py-1.5">
                  <span className="font-mono text-[11px] uppercase tracking-wide">{role}</span>
                  <StatusDot tone={running ? (role === 'primary' ? 'running' : 'idle') : 'idle'} label={running ? (role === 'primary' ? 'executing' : 'standby') : 'idle'} />
                </li>
              ))}
            </ul>
            <PanelHeader title="Task queue" meta={`${run?.step ?? 0} steps`} />
            <div className="flex flex-col gap-2 px-3 pb-4">
              {currentTask ? (
                <div className="rounded-[2px] border border-border px-2.5 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px]">{currentTask.id}</span>
                    <Badge variant="info">{currentTask.status}</Badge>
                  </div>
                  <p className="mt-1 text-[12px] leading-snug">{currentTask.title}</p>
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">No active task. Start a run to populate the queue.</p>
              )}
              <div className="grid grid-cols-2 gap-2 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                <div className="rounded-[2px] border border-border px-2 py-1.5">Checkpoints <b className="block text-[13px] text-foreground">{instructionTests.length}</b></div>
                <div className="rounded-[2px] border border-border px-2 py-1.5">Metrics <b className="block text-[13px] text-foreground">{metrics.length}</b></div>
              </div>
            </div>
          </div>,

          <div key="center" className="flex h-full min-h-0 flex-col">
            <PanelHeader title="Streaming execution" meta={`${events.length} events`} />
            <EventStream events={events} />
          </div>,

          <div key="right" className="flex h-full min-h-0 flex-col overflow-y-auto">
            <PanelHeader title="Context usage" meta={activeContextEstimated ? 'estimated' : 'provider usage'} />
            <div className="flex flex-col gap-2 px-3 pb-3">
              <div className="flex items-end justify-between">
                <span className="font-mono text-xl tracking-tight">{formatTokens(activeContext)}</span>
                <span className="font-mono text-[10px] text-muted-foreground">{formatPercent(activeContext / Math.max(1, contextWindow))} of {formatTokens(contextWindow)}</span>
              </div>
              <Progress value={activeContext / Math.max(1, contextWindow)} tone={activeContext / contextWindow > 0.85 ? 'destructive' : activeContext / contextWindow > 0.6 ? 'warning' : 'default'} />
              <div className="grid grid-cols-2 gap-2 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                <div className="rounded-[2px] border border-border px-2 py-1.5">Input <b className="block text-[12px] text-foreground">{formatTokens(run?.cumulativeInputTokens)}</b></div>
                <div className="rounded-[2px] border border-border px-2 py-1.5">Output <b className="block text-[12px] text-foreground">{formatTokens(run?.cumulativeOutputTokens)}</b></div>
                <div className="rounded-[2px] border border-border px-2 py-1.5">Cached <b className="block text-[12px] text-foreground">{formatTokens(run?.cachedInputTokens)}</b></div>
                <div className="rounded-[2px] border border-border px-2 py-1.5">Compactions <b className="block text-[12px] text-foreground">{run?.compactionCount ?? 0}</b></div>
              </div>
              <p className="text-[10px] leading-snug text-muted-foreground">
                Active context is what the model sees on a request. Cumulative tokens are not window occupancy.
              </p>
            </div>

            <PanelHeader title="Pinned instructions" meta={`${draft.pinnedInstructions.length} rules`} />
            <ol className="flex list-decimal flex-col gap-1 px-6 pb-3 text-[11px] leading-snug text-muted-foreground">
              {draft.pinnedInstructions.map((instruction) => (
                <li key={instruction}>{instruction}</li>
              ))}
            </ol>

            <PanelHeader title="Failure feed" meta={`${failures.length} total`} />
            <div className="flex flex-col gap-1.5 px-3 pb-4">
              {failures.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">No failures detected.</p>
              ) : (
                [...failures].reverse().slice(0, 8).map((failure) => (
                  <div key={failure.id} className="rounded-[2px] border border-border px-2 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-muted-foreground">#{failure.step} · {failure.category}</span>
                      <Badge variant={failure.severity === 'critical' ? 'critical' : failure.severity === 'high' ? 'destructive' : failure.severity === 'medium' ? 'warning' : 'outline'}>{failure.severity}</Badge>
                    </div>
                    <p className="mt-0.5 line-clamp-3 text-[11px] leading-snug">{failure.observedBehavior}</p>
                    <div className="mt-0.5 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">ctx {formatTokens(failure.activeContextTokens)} · {failure.recoveryStatus}</div>
                  </div>
                ))
              )}
            </div>

            <Separator />
            <div className="px-3 py-3">
              <div className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">Current task state</div>
              <pre className="mt-1 max-h-32 overflow-auto rounded-[2px] border border-border bg-muted/40 p-2 font-mono text-[10px] leading-snug">
{JSON.stringify(currentTask ?? { status: 'idle' }, null, 2)}
              </pre>
            </div>
          </div>,
        ]}
      />
    </div>
  )
}

function PanelHeader({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="flex items-center justify-between border-b border-border px-3 py-1.5">
      <span className="font-mono text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{title}</span>
      {meta ? <span className="max-w-40 truncate font-mono text-[10px] text-muted-foreground">{meta}</span> : null}
    </div>
  )
}
