import { useEffect, useMemo, useState } from 'react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { useExperimentStore } from '@/stores/experiment-store'
import { db } from '@/storage/db'
import { analysisWorker, type EventIndex } from '@/workers/analysis-client'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Select } from '@/components/ui/select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatPercent, formatTokens } from '@/lib/utils'
import type { BenchmarkEvent, CompactionSnapshot, InstructionTest, MetricSample } from '@/types'

const tooltipStyle = {
  background: 'var(--color-card)',
  border: '1px solid var(--color-border)',
  borderRadius: 3,
  fontSize: 11,
  fontFamily: 'monospace',
}

interface LoadedData {
  metrics: MetricSample[]
  compactions: CompactionSnapshot[]
  instructionTests: InstructionTest[]
  events: BenchmarkEvent[]
}

export function ContextAnalysisPage() {
  const experiments = useExperimentStore((state) => state.experiments)
  const refreshExperiments = useExperimentStore((state) => state.refreshExperiments)
  const liveMetrics = useExperimentStore((state) => state.metrics)
  const liveCompactions = useExperimentStore((state) => state.compactions)
  const liveInstructionTests = useExperimentStore((state) => state.instructionTests)
  const liveEvents = useExperimentStore((state) => state.events)
  const running = useExperimentStore((state) => state.running)
  const draft = useExperimentStore((state) => state.draft)
  const [selection, setSelection] = useState<string>('live')
  const [loaded, setLoaded] = useState<LoadedData | null>(null)
  const [eventIndex, setEventIndex] = useState<EventIndex | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    void refreshExperiments()
  }, [refreshExperiments])

  useEffect(() => {
    if (selection === 'live') {
      setLoaded(null)
      setLoadError(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const [metrics, compactions, instructionTests, events] = await Promise.all([
          db.metric_samples.where('experimentId').equals(selection).toArray(),
          db.compaction_snapshots.where('experimentId').equals(selection).toArray(),
          db.instruction_tests.where('experimentId').equals(selection).toArray(),
          db.benchmark_events.where('experimentId').equals(selection).limit(20_000).toArray(),
        ])
        if (!cancelled) {
          setLoaded({ metrics, compactions, instructionTests, events: events.sort((a, b) => a.sequence - b.sequence) })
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

  const metrics = useMemo(() => (selection === 'live' ? liveMetrics : loaded?.metrics ?? []), [selection, liveMetrics, loaded])
  const compactions = useMemo(() => (selection === 'live' ? liveCompactions : loaded?.compactions ?? []), [selection, liveCompactions, loaded])
  const instructionTests = useMemo(() => (selection === 'live' ? liveInstructionTests : loaded?.instructionTests ?? []), [selection, liveInstructionTests, loaded])
  const events = useMemo(() => (selection === 'live' ? liveEvents : loaded?.events ?? []), [selection, liveEvents, loaded])

  useEffect(() => {
    let cancelled = false
    void analysisWorker
      .indexEvents(events.map((event) => ({ type: event.type, severity: event.severity })))
      .then((index) => {
        if (!cancelled) setEventIndex(index)
      })
      .catch(() => {
        if (!cancelled) setEventIndex(null)
      })
    return () => {
      cancelled = true
    }
  }, [events])

  const occupancyData = useMemo(
    () => metrics.map((metric) => ({
      step: metric.step,
      context: metric.activeContextTokens,
      cumulative: metric.cumulativeInputTokens + metric.cumulativeOutputTokens,
      reliability: Math.round(metric.reliability * 1000) / 10,
    })),
    [metrics],
  )

  const retentionData = useMemo(() => {
    const byCheckpoint = new Map<number, { pinned: number[]; historical: number[] }>()
    for (const test of instructionTests) {
      const entry = byCheckpoint.get(test.checkpoint) ?? { pinned: [], historical: [] }
      ;(test.category === 'pinned' ? entry.pinned : entry.historical).push(test.passed ? 1 : 0)
      byCheckpoint.set(test.checkpoint, entry)
    }
    return [...byCheckpoint.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([checkpoint, entry]) => ({
        checkpoint,
        pinned: entry.pinned.length ? Math.round((entry.pinned.reduce((a, b) => a + b, 0) / entry.pinned.length) * 1000) / 10 : null,
        historical: entry.historical.length ? Math.round((entry.historical.reduce((a, b) => a + b, 0) / entry.historical.length) * 1000) / 10 : null,
      }))
  }, [instructionTests])

  const compactionData = useMemo(
    () =>
      [...compactions]
        .sort((a, b) => a.cycle - b.cycle)
        .map((compaction) => ({
          cycle: `#${compaction.cycle}`,
          before: compaction.beforeTokens,
          after: compaction.afterTokens,
          reliability: compaction.reliableAfter === undefined ? null : Math.round(compaction.reliableAfter * 1000) / 10,
          rules: compaction.totalRules ? compaction.retainedRules / compaction.totalRules : null,
          decisions: compaction.totalDecisions ? compaction.retainedDecisions / compaction.totalDecisions : null,
        })),
    [compactions],
  )

  const agentContext = useMemo(() => {
    const byAgent = new Map<string, number>()
    for (const event of events) {
      if (event.type !== 'model.usage') continue
      const payload = event.payload as { inputTokens?: number; agentId?: string }
      byAgent.set(payload.agentId ?? event.agentId, payload.inputTokens ?? 0)
    }
    return [...byAgent.entries()].map(([agent, tokens]) => ({ agent, tokens }))
  }, [events])

  const typeDistribution = useMemo(
    () =>
      eventIndex
        ? Object.entries(eventIndex.byType)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 12)
            .map(([type, count]) => ({ type: type.replace(/\./g, ' '), count }))
        : [],
    [eventIndex],
  )

  const latestMetric = metrics.at(-1)
  const threshold = Math.floor(draft.provider.contextWindow * (draft.compaction.thresholdPercent / 100))

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-4 lg:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Context and compaction analysis</h1>
            <p className="text-xs text-muted-foreground">Occupancy, compaction cycles, retention and token composition.</p>
          </div>
          <div className="flex items-center gap-2">
            {selection === 'live' && running ? <Badge variant="info">Live run</Badge> : null}
            <Select value={selection} onChange={(event) => setSelection(event.target.value)} className="w-72">
              <option value="live">Live / current session</option>
              {experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>
                  {experiment.name} · {experiment.status}
                </option>
              ))}
            </Select>
          </div>
        </div>

        {loadError ? <p className="text-xs text-destructive">Failed to load experiment data: {loadError}</p> : null}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <MiniStat label="Active context" value={formatTokens(latestMetric?.activeContextTokens, latestMetric?.activeContextEstimated)} />
          <MiniStat label="Cumulative input" value={formatTokens(latestMetric?.cumulativeInputTokens)} />
          <MiniStat label="Cumulative output" value={formatTokens(latestMetric?.cumulativeOutputTokens)} />
          <MiniStat label="Cached input" value={formatTokens(latestMetric?.cachedInputTokens)} />
          <MiniStat label="Compaction cycles" value={String(compactions.length)} />
          <MiniStat label="Indexed events" value={eventIndex ? String(eventIndex.total) : String(events.length)} />
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Context occupancy</CardTitle>
              <span className="font-mono text-[10px] text-muted-foreground">threshold {formatTokens(threshold)}</span>
            </CardHeader>
            <CardContent>
              {occupancyData.length < 2 ? (
                <EmptyChart />
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={occupancyData} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="step" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} tickFormatter={(value: number) => formatTokens(value)} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatTokens(Number(value))} labelFormatter={(value) => `step ${value}`} />
                      <ReferenceLine y={threshold} stroke="var(--color-warning)" strokeDasharray="3 3" />
                      <Area type="monotone" dataKey="context" name="Active context" stroke="var(--color-foreground)" fill="var(--color-foreground)" fillOpacity={0.1} strokeWidth={1.5} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Cumulative token consumption</CardTitle></CardHeader>
            <CardContent>
              {occupancyData.length < 2 ? (
                <EmptyChart />
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={occupancyData} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="step" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} tickFormatter={(value: number) => formatTokens(value)} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatTokens(Number(value))} labelFormatter={(value) => `step ${value}`} />
                      <Area type="monotone" dataKey="cumulative" name="Cumulative tokens" stroke="var(--color-info)" fill="var(--color-info)" fillOpacity={0.08} strokeWidth={1.5} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Compaction size reduction</CardTitle>
              <span className="font-mono text-[10px] text-muted-foreground">{compactions.length} cycles</span>
            </CardHeader>
            <CardContent>
              {compactionData.length === 0 ? (
                <EmptyChart />
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={compactionData} margin={{ top: 4, right: 8, bottom: 0, left: -16 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="cycle" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} tickFormatter={(value: number) => formatTokens(value)} />
                      <Tooltip contentStyle={tooltipStyle} formatter={(value) => formatTokens(Number(value))} />
                      <Bar dataKey="before" name="Before" fill="var(--color-muted-foreground)" fillOpacity={0.4} />
                      <Bar dataKey="after" name="After" fill="var(--color-foreground)" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Instruction retention by checkpoint</CardTitle>
              <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-foreground" /> Pinned</span>
                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-info" /> Historical</span>
              </div>
            </CardHeader>
            <CardContent>
              {retentionData.length === 0 ? (
                <EmptyChart />
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={retentionData} margin={{ top: 4, right: 8, bottom: 0, left: -22 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="checkpoint" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} labelFormatter={(value) => `checkpoint ${value}`} formatter={(value) => `${value}%`} />
                      <Line type="monotone" dataKey="pinned" name="Pinned" stroke="var(--color-foreground)" strokeWidth={1.5} dot={{ r: 2 }} connectNulls />
                      <Line type="monotone" dataKey="historical" name="Historical" stroke="var(--color-info)" strokeWidth={1.2} strokeDasharray="3 3" dot={{ r: 2 }} connectNulls />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Context occupancy by agent</CardTitle>
              <span className="font-mono text-[10px] text-muted-foreground">latest request per agent</span>
            </CardHeader>
            <CardContent>
              {agentContext.length === 0 ? (
                <EmptyChart />
              ) : (
                <div className="flex flex-col gap-2 py-2">
                  {agentContext.map((entry) => (
                    <div key={entry.agent} className="flex items-center gap-2">
                      <span className="w-24 shrink-0 truncate font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{entry.agent}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-[1px] bg-muted">
                        <div className="h-full bg-foreground" style={{ width: `${Math.min(100, (entry.tokens / Math.max(1, ...agentContext.map((item) => item.tokens))) * 100)}%` }} />
                      </div>
                      <span className="w-16 shrink-0 text-right font-mono text-[10px]">{formatTokens(entry.tokens)}</span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Event distribution</CardTitle>
              <span className="font-mono text-[10px] text-muted-foreground">indexed in worker</span>
            </CardHeader>
            <CardContent>
              {typeDistribution.length === 0 ? (
                <EmptyChart />
              ) : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={typeDistribution} layout="vertical" margin={{ top: 4, right: 12, bottom: 0, left: 8 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" horizontal={false} />
                      <XAxis type="number" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis type="category" dataKey="type" width={130} tick={{ fontSize: 9, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Bar dataKey="count" name="Events" fill="var(--color-foreground)" />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Compaction history</CardTitle>
            <span className="font-mono text-[10px] text-muted-foreground">rules and decisions retained are heuristic for model summaries</span>
          </CardHeader>
          <CardContent className="p-0">
            {compactions.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">No compaction cycles recorded for this selection.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Cycle</TableHead>
                    <TableHead>Mode</TableHead>
                    <TableHead>Trigger</TableHead>
                    <TableHead>Before</TableHead>
                    <TableHead>After</TableHead>
                    <TableHead>Reduction</TableHead>
                    <TableHead>Rules</TableHead>
                    <TableHead>Decisions</TableHead>
                    <TableHead>Reliability after</TableHead>
                    <TableHead>Cost</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {[...compactions].sort((a, b) => a.cycle - b.cycle).map((compaction) => (
                    <TableRow key={compaction.id}>
                      <TableCell>#{compaction.cycle}</TableCell>
                      <TableCell>
                        <Badge variant={compaction.opaque ? 'warning' : 'outline'}>{compaction.mode}{compaction.opaque ? ' · opaque' : ''}</Badge>
                      </TableCell>
                      <TableCell className="max-w-48 truncate text-muted-foreground">{compaction.triggerReason}</TableCell>
                      <TableCell>{formatTokens(compaction.beforeTokens)}</TableCell>
                      <TableCell>{formatTokens(compaction.afterTokens)}</TableCell>
                      <TableCell>{compaction.beforeTokens ? formatPercent(1 - compaction.afterTokens / compaction.beforeTokens) : 'n/a'}</TableCell>
                      <TableCell>{compaction.totalRules ? `${compaction.retainedRules}/${compaction.totalRules}` : 'n/a'}</TableCell>
                      <TableCell>{compaction.totalDecisions ? `${compaction.retainedDecisions}/${compaction.totalDecisions}` : 'n/a'}</TableCell>
                      <TableCell>{compaction.reliableAfter === undefined ? 'n/a' : formatPercent(compaction.reliableAfter)}</TableCell>
                      <TableCell>${compaction.estimatedCostUsd.toFixed(4)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[3px] border border-border bg-card px-3 py-2">
      <div className="text-[10px] uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-lg leading-tight">{value}</div>
    </div>
  )
}

function EmptyChart() {
  return (
    <div className="flex h-60 items-center justify-center rounded-[2px] border border-dashed border-border text-center text-xs text-muted-foreground">
      Not enough data for this visualization yet.
    </div>
  )
}
