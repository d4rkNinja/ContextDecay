import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, History, Search } from 'lucide-react'
import { useExperimentStore } from '@/stores/experiment-store'
import { db } from '@/storage/db'
import { summarizeEvent } from '@/components/events/EventStream'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { formatTokens } from '@/lib/utils'
import type { BenchmarkEvent, BenchmarkFailure } from '@/types'

const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const
const RECOVERY = ['pending', 'recovered', 'assisted', 'unrecovered'] as const

export function FailureExplorerPage() {
  const experiments = useExperimentStore((state) => state.experiments)
  const refreshExperiments = useExperimentStore((state) => state.refreshExperiments)
  const liveFailures = useExperimentStore((state) => state.failures)
  const liveEvents = useExperimentStore((state) => state.events)

  const [selection, setSelection] = useState('live')
  const [storedFailures, setStoredFailures] = useState<BenchmarkFailure[]>([])
  const [storedEvents, setStoredEvents] = useState<BenchmarkEvent[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  const [category, setCategory] = useState('all')
  const [severity, setSeverity] = useState('all')
  const [recovery, setRecovery] = useState('all')
  const [agent, setAgent] = useState('all')
  const [tokenMin, setTokenMin] = useState('')
  const [tokenMax, setTokenMax] = useState('')
  const [compactionMin, setCompactionMin] = useState('')
  const [compactionMax, setCompactionMax] = useState('')

  const [expanded, setExpanded] = useState<string | null>(null)
  const [replay, setReplay] = useState<{ failure: BenchmarkFailure; events: BenchmarkEvent[] } | null>(null)
  const [replayLoading, setReplayLoading] = useState(false)

  useEffect(() => {
    void refreshExperiments()
  }, [refreshExperiments])

  useEffect(() => {
    if (selection === 'live') {
      setStoredFailures([])
      setStoredEvents([])
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const [failures, events] = await Promise.all([
          db.failures.where('experimentId').equals(selection).toArray(),
          db.benchmark_events.where('experimentId').equals(selection).limit(20_000).toArray(),
        ])
        if (!cancelled) {
          setStoredFailures(failures)
          setStoredEvents(events.sort((a, b) => a.sequence - b.sequence))
          setLoadError(null)
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selection])

  const failures = selection === 'live' ? liveFailures : storedFailures
  const events = selection === 'live' ? liveEvents : storedEvents

  const categories = useMemo(() => [...new Set(failures.map((failure) => failure.category))].sort(), [failures])
  const agents = useMemo(() => [...new Set(failures.map((failure) => failure.agentId))].sort(), [failures])

  const filtered = useMemo(
    () =>
      failures.filter((failure) => {
        if (category !== 'all' && failure.category !== category) return false
        if (severity !== 'all' && failure.severity !== severity) return false
        if (recovery !== 'all' && failure.recoveryStatus !== recovery) return false
        if (agent !== 'all' && failure.agentId !== agent) return false
        if (tokenMin && (failure.activeContextTokens ?? 0) < Number(tokenMin)) return false
        if (tokenMax && (failure.activeContextTokens ?? 0) > Number(tokenMax)) return false
        if (compactionMin && failure.compactionCount < Number(compactionMin)) return false
        if (compactionMax && failure.compactionCount > Number(compactionMax)) return false
        return true
      }),
    [failures, category, severity, recovery, agent, tokenMin, tokenMax, compactionMin, compactionMax],
  )

  const byCategory = useMemo(() => {
    const map = new Map<string, number>()
    for (const failure of failures) map.set(failure.category, (map.get(failure.category) ?? 0) + 1)
    return [...map.entries()].sort((a, b) => b[1] - a[1])
  }, [failures])

  const startReplay = async (failure: BenchmarkFailure) => {
    setReplayLoading(true)
    try {
      if (selection === 'live') {
        const near = events
          .filter((event) => Math.abs(event.timestamp - failure.timestamp) <= 45_000)
          .slice(-60)
        setReplay({ failure, events: near })
      } else {
        const near = await db.benchmark_events
          .where('experimentId')
          .equals(selection)
          .filter((event) => Math.abs(event.timestamp - failure.timestamp) <= 45_000)
          .limit(80)
          .toArray()
        setReplay({ failure, events: near.sort((a, b) => a.sequence - b.sequence) })
      }
    } finally {
      setReplayLoading(false)
    }
  }

  const selectedExperiment = experiments.find((experiment) => experiment.id === selection)

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 border-b border-border px-4 py-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Failure explorer</h1>
              <p className="text-xs text-muted-foreground">Every finding links to evidence and can be replayed from stored events.</p>
            </div>
            <Select value={selection} onChange={(event) => setSelection(event.target.value)} className="w-72">
              <option value="live">Live / current session</option>
              {experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>{experiment.name} · {experiment.status}</option>
              ))}
            </Select>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
            <Field label="Category">
              <Select value={category} onChange={(event) => setCategory(event.target.value)}>
                <option value="all">All</option>
                {categories.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </Field>
            <Field label="Severity">
              <Select value={severity} onChange={(event) => setSeverity(event.target.value)}>
                <option value="all">All</option>
                {SEVERITIES.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </Field>
            <Field label="Recovery">
              <Select value={recovery} onChange={(event) => setRecovery(event.target.value)}>
                <option value="all">All</option>
                {RECOVERY.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </Field>
            <Field label="Agent">
              <Select value={agent} onChange={(event) => setAgent(event.target.value)}>
                <option value="all">All</option>
                {agents.map((value) => <option key={value} value={value}>{value}</option>)}
              </Select>
            </Field>
            <Field label="Context min">
              <Input type="number" value={tokenMin} onChange={(event) => setTokenMin(event.target.value)} placeholder="0" />
            </Field>
            <Field label="Context max">
              <Input type="number" value={tokenMax} onChange={(event) => setTokenMax(event.target.value)} placeholder="∞" />
            </Field>
            <Field label="Compaction min">
              <Input type="number" value={compactionMin} onChange={(event) => setCompactionMin(event.target.value)} placeholder="0" />
            </Field>
            <Field label="Compaction max">
              <Input type="number" value={compactionMax} onChange={(event) => setCompactionMax(event.target.value)} placeholder="∞" />
            </Field>
          </div>
          {byCategory.length > 0 ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {byCategory.map(([name, count]) => (
                <button key={name} type="button" onClick={() => setCategory(category === name ? 'all' : name)}>
                  <Badge variant={category === name ? 'default' : 'outline'}>{name} · {count}</Badge>
                </button>
              ))}
            </div>
          ) : null}
          {loadError ? <p className="mt-2 text-[11px] text-destructive">Failed to load failures: {loadError}</p> : null}
        </div>

        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="flex h-full items-center justify-center p-8 text-center text-xs text-muted-foreground">
              {failures.length === 0 ? 'No failures recorded for this selection.' : 'No failures match the current filters.'}
            </div>
          ) : (
            <ul className="divide-y divide-border">
              {[...filtered].reverse().map((failure) => {
                const open = expanded === failure.id
                return (
                  <li key={failure.id}>
                    <button
                      type="button"
                      onClick={() => setExpanded(open ? null : failure.id)}
                      aria-expanded={open}
                      className="flex w-full items-start gap-2 px-4 py-2 text-left hover:bg-muted/50"
                    >
                      {open ? <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                      <span className="mt-0.5 w-12 shrink-0 font-mono text-[10px] text-muted-foreground">#{failure.step}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[12px] font-medium">{failure.category.replace(/-/g, ' ')}</span>
                          <Badge variant={failure.severity === 'critical' ? 'critical' : failure.severity === 'high' ? 'destructive' : failure.severity === 'medium' ? 'warning' : 'outline'}>{failure.severity}</Badge>
                          <Badge variant="outline">{failure.recoveryStatus}</Badge>
                          <span className="font-mono text-[10px] text-muted-foreground">{failure.agentId} · ctx {formatTokens(failure.activeContextTokens)} · comp {failure.compactionCount}</span>
                        </span>
                        <span className="mt-0.5 line-clamp-2 block text-[11px] text-muted-foreground">{failure.observedBehavior}</span>
                      </span>
                    </button>
                    {open ? (
                      <div className="border-t border-border bg-muted/20 px-10 py-3">
                        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                          <DetailBlock label="Expected behavior" value={failure.expectedBehavior} />
                          <DetailBlock label="Observed behavior" value={failure.observedBehavior} />
                          <DetailBlock label="Agent" value={failure.agentId} />
                          <DetailBlock label="Model" value={selectedExperiment?.config.provider.model ?? useExperimentStore.getState().draft.provider.model} />
                          <DetailBlock label="Active context" value={formatTokens(failure.activeContextTokens)} />
                          <DetailBlock label="Cumulative tokens" value={formatTokens(failure.cumulativeTokens)} />
                          <DetailBlock label="Compactions at failure" value={String(failure.compactionCount)} />
                          <DetailBlock label="Evidence event ids" value={failure.evidenceEventIds.length ? failure.evidenceEventIds.join(', ') : 'none recorded'} />
                        </div>
                        {failure.context ? (
                          <div className="mt-3">
                            <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Context</div>
                            <pre className="mt-1 max-h-48 overflow-auto rounded-[2px] border border-border bg-card p-2 font-mono text-[10px] leading-snug">
{JSON.stringify(failure.context, null, 2)}
                            </pre>
                          </div>
                        ) : null}
                        <div className="mt-3 flex items-center gap-2">
                          <Button size="sm" variant="outline" onClick={() => void startReplay(failure)} disabled={replayLoading}>
                            <History className="h-3.5 w-3.5" /> Replay from stored events
                          </Button>
                          <span className="text-[10px] text-muted-foreground">Deterministic reconstruction only. No model calls are made.</span>
                        </div>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </div>

      <aside className="flex w-[380px] shrink-0 flex-col border-l border-border bg-card/60" aria-label="Replay panel">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">Replay</span>
          {replay ? <span className="font-mono text-[10px] text-muted-foreground">{replay.events.length} events</span> : null}
        </div>
        {replay ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="border-b border-border px-3 py-2">
              <div className="text-[11px] font-medium">#{replay.failure.step} · {replay.failure.category}</div>
              <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">window ±45s around {new Date(replay.failure.timestamp).toLocaleTimeString()}</div>
            </div>
            <ol className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 py-2">
              {replay.events.length === 0 ? (
                <li className="py-6 text-center text-[11px] text-muted-foreground">No stored events in this window.</li>
              ) : (
                replay.events.map((event) => (
                  <li key={event.id} className="relative border-l border-border pb-2 pl-3">
                    <span className="absolute -left-[3px] top-1 h-1.5 w-1.5 rounded-full bg-muted-foreground" aria-hidden />
                    <div className="flex items-center gap-1.5 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                      <span>#{event.sequence}</span>
                      <span>{new Date(event.timestamp).toLocaleTimeString([], { hour12: false })}</span>
                      <span>{event.agentId.slice(0, 10)}</span>
                    </div>
                    <div className="text-[10px] leading-snug">
                      <span className="font-mono text-muted-foreground">{event.type}</span> {summarizeEvent(event).slice(0, 200)}
                    </div>
                  </li>
                ))
              )}
            </ol>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-[11px] text-muted-foreground">
            <Search className="h-4 w-4" />
            Expand a failure and choose Replay to reconstruct the timeline from stored events.
          </div>
        )}
      </aside>
    </div>
  )
}

function DetailBlock({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-[11px] leading-snug">{value}</div>
    </div>
  )
}
