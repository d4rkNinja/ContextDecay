import { useEffect, useMemo, useState } from 'react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ArrowRight, FlaskConical, HardDrive, Radio, Trash2 } from 'lucide-react'
import { useExperimentStore } from '@/stores/experiment-store'
import { ExportControls } from '@/components/ExportControls'
import { checkStorageQuota, clearExperimentData } from '@/storage/db'
import { Select } from '@/components/ui/select'
import { Progress } from '@/components/ui/progress'
import { MetricCard } from '@/components/MetricCard'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDuration, formatPercent, formatTokens } from '@/lib/utils'

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
  return `${(value / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`
}

export function OverviewPage() {
  const experiments = useExperimentStore((state) => state.experiments)
  const metrics = useExperimentStore((state) => state.metrics)
  const failures = useExperimentStore((state) => state.failures)
  const compactions = useExperimentStore((state) => state.compactions)
  const run = useExperimentStore((state) => state.run)
  const running = useExperimentStore((state) => state.running)
  const statusText = useExperimentStore((state) => state.statusText)
  const setPage = useExperimentStore((state) => state.setPage)
  const refreshExperiments = useExperimentStore((state) => state.refreshExperiments)
  const [quota, setQuota] = useState<{ usage: number; quota: number; ratio: number; warning: boolean } | null>(null)
  const [deleteId, setDeleteId] = useState('')
  const [exportId, setExportId] = useState('')

  const loadQuota = async () => {
    setQuota(await checkStorageQuota())
  }

  useEffect(() => {
    void refreshExperiments()
    void loadQuota()
  }, [refreshExperiments])

  useEffect(() => {
    if (!exportId && experiments[0]) setExportId(experiments[0].id)
  }, [experiments, exportId])

  const deleteSelected = async () => {
    if (!deleteId) return
    const experiment = experiments.find((item) => item.id === deleteId)
    if (!window.confirm(`Delete "${experiment?.name ?? deleteId}" and all of its stored events, failures, metrics and sessions? Exported files are unaffected.`)) return
    await clearExperimentData(deleteId)
    setDeleteId('')
    await refreshExperiments()
    await loadQuota()
  }

  const latest = experiments[0]
  const latestSummary = latest?.summary
  const activeContext = run ? metrics.at(-1)?.activeContextTokens ?? 0 : 0
  const chartData = useMemo(
    () =>
      metrics.map((metric) => ({
        step: metric.step,
        instructions: Math.round(metric.instructionAdherence * 1000) / 10,
        tools: Math.round(metric.toolReliability * 1000) / 10,
        memory: Math.round(metric.memoryConsistency * 1000) / 10,
      })),
    [metrics],
  )
  const recentFindings = useMemo(() => [...failures].reverse().slice(0, 6), [failures])

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-4 lg:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Benchmark overview</h1>
            <p className="text-xs text-muted-foreground">Long-horizon agentic reliability, measured in this browser.</p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={running ? 'info' : statusText === 'failed' ? 'destructive' : 'outline'}>{statusText}</Badge>
            <Button variant="outline" size="sm" onClick={() => setPage('new')}>
              <FlaskConical className="h-3.5 w-3.5" /> New experiment
            </Button>
            <Button size="sm" onClick={() => setPage('live')}>
              <Radio className="h-3.5 w-3.5" /> Live workspace
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            label="Active context"
            value={formatTokens(activeContext, metrics.at(-1)?.activeContextEstimated)}
            sub={run ? `${formatPercent(activeContext / Math.max(1, useExperimentStore.getState().draft.provider.contextWindow), 1)} of configured window` : 'No live run'}
          />
          <MetricCard
            label="Cumulative tokens"
            value={formatTokens(run ? run.cumulativeInputTokens + run.cumulativeOutputTokens : latestSummary?.cumulativeTokens ?? 0)}
            sub="All model requests in the session"
          />
          <MetricCard
            label="Agent reliability"
            value={latestSummary ? formatPercent(latestSummary.reliability) : metrics.length ? formatPercent(metrics.at(-1)!.reliability) : 'n/a'}
            sub={latestSummary ? 'Weighted deterministic score' : 'Awaiting completed experiment'}
            tone={latestSummary && latestSummary.reliability < 0.75 ? 'warning' : 'default'}
          />
          <MetricCard
            label="Compactions"
            value={run?.compactionCount ?? compactions.length}
            sub={compactions.length ? `Last at step ${compactions.at(-1)?.cycle ?? 0}` : 'No compaction yet'}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1.6fr_1fr]">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Reliability over time</CardTitle>
              <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-foreground" /> Instructions</span>
                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full bg-muted-foreground" /> Tool calls</span>
                <span className="flex items-center gap-1"><span className="h-1.5 w-1.5 rounded-full border border-muted-foreground" /> Memory</span>
              </div>
            </CardHeader>
            <CardContent>
              {chartData.length < 2 ? (
                <div className="flex h-56 items-center justify-center rounded-[2px] border border-dashed border-border text-center text-xs text-muted-foreground">
                  Run an experiment to populate the reliability curve. Demo mode is available on the New experiment page.
                </div>
              ) : (
                <div className="h-56">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 4, right: 4, bottom: 0, left: -18 }}>
                      <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                      <XAxis dataKey="step" tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                      <Tooltip
                        contentStyle={{ background: 'var(--color-card)', border: '1px solid var(--color-border)', borderRadius: 3, fontSize: 11, fontFamily: 'monospace' }}
                        labelFormatter={(value) => `step ${value}`}
                      />
                      <Area type="monotone" dataKey="instructions" stroke="var(--color-foreground)" fill="var(--color-foreground)" fillOpacity={0.08} strokeWidth={1.5} />
                      <Area type="monotone" dataKey="tools" stroke="var(--color-muted-foreground)" fill="var(--color-muted-foreground)" fillOpacity={0.06} strokeWidth={1.2} />
                      <Area type="monotone" dataKey="memory" stroke="var(--color-info)" fill="transparent" strokeWidth={1} strokeDasharray="3 3" />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Recent findings</CardTitle>
              <Button variant="ghost" size="sm" onClick={() => setPage('failures')}>
                Explorer <ArrowRight className="h-3 w-3" />
              </Button>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {recentFindings.length === 0 ? (
                <p className="py-6 text-center text-xs text-muted-foreground">No findings recorded in this session.</p>
              ) : (
                recentFindings.map((failure) => (
                  <button
                    key={failure.id}
                    type="button"
                    onClick={() => setPage('failures')}
                    className="flex items-start justify-between gap-2 rounded-[2px] border border-border px-2.5 py-2 text-left hover:bg-muted/60"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-muted-foreground">#{failure.step}</span>
                        <span className="truncate text-[12px] font-medium">{failure.category.replace(/-/g, ' ')}</span>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground">{failure.observedBehavior}</p>
                    </div>
                    <Badge variant={failure.severity === 'critical' ? 'critical' : failure.severity === 'high' ? 'destructive' : failure.severity === 'medium' ? 'warning' : 'outline'}>
                      {failure.severity}
                    </Badge>
                  </button>
                ))
              )}
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Experiments stored locally</CardTitle>
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{experiments.length} records</span>
          </CardHeader>
          <CardContent className="p-0">
            {experiments.length === 0 ? (
              <p className="px-4 py-8 text-center text-xs text-muted-foreground">No experiments yet. Configure one to begin.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Experiment</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Model</TableHead>
                    <TableHead>Compaction</TableHead>
                    <TableHead>Reliability</TableHead>
                    <TableHead>EACW-95</TableHead>
                    <TableHead>Tokens</TableHead>
                    <TableHead>Duration</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {experiments.slice(0, 20).map((experiment) => (
                    <TableRow key={experiment.id}>
                      <TableCell className="max-w-56 truncate text-foreground">{experiment.name}</TableCell>
                      <TableCell>
                        <Badge variant={experiment.status === 'completed' ? 'success' : experiment.status === 'failed' ? 'destructive' : experiment.status === 'interrupted' ? 'warning' : 'outline'}>
                          {experiment.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-40 truncate">{experiment.config.provider.model}</TableCell>
                      <TableCell>{experiment.config.compaction.mode}</TableCell>
                      <TableCell>{experiment.summary ? formatPercent(experiment.summary.reliability) : 'n/a'}</TableCell>
                      <TableCell>{formatTokens(experiment.summary?.eacw95)}</TableCell>
                      <TableCell>{formatTokens(experiment.summary?.cumulativeTokens)}</TableCell>
                      <TableCell>{experiment.startedAt && experiment.endedAt ? formatDuration(experiment.endedAt - experiment.startedAt) : 'n/a'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Downloads</CardTitle>
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">reports · results · replay video</span>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Select value={exportId} onChange={(event) => setExportId(event.target.value)} className="max-w-sm">
              <option value="">Select an experiment…</option>
              {experiments.map((experiment) => (
                <option key={experiment.id} value={experiment.id}>{experiment.name}</option>
              ))}
            </Select>
            <ExportControls experimentId={exportId} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Local storage</CardTitle>
            <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
              <HardDrive className="h-3 w-3" /> IndexedDB
            </span>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <Progress value={quota?.ratio ?? 0} tone={quota?.warning ? 'destructive' : 'default'} className="flex-1" />
              <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                {quota ? `${formatBytes(quota.usage)} / ${formatBytes(quota.quota)}` : 'measuring…'}
              </span>
            </div>
            {quota?.warning ? (
              <p className="text-[11px] text-destructive">Storage is above 80%. Export what you need and delete old experiments.</p>
            ) : (
              <p className="text-[11px] text-muted-foreground">Events are persisted incrementally. Snapshots are taken at safe boundaries only.</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Select value={deleteId} onChange={(event) => setDeleteId(event.target.value)} className="max-w-sm">
                <option value="">Select an experiment to delete…</option>
                {experiments.map((experiment) => (
                  <option key={experiment.id} value={experiment.id}>{experiment.name}</option>
                ))}
              </Select>
              <Button variant="destructive" size="sm" onClick={() => void deleteSelected()} disabled={!deleteId}>
                <Trash2 className="h-3.5 w-3.5" /> Delete local data
              </Button>
            </div>
          </CardContent>
        </Card>

        <p className="pb-2 text-[10px] text-muted-foreground">
          ContextDecay is a private, local research tool. API keys stay in memory, results stay in IndexedDB, and no data is sent anywhere except the provider you configure.
        </p>
      </div>
    </div>
  )
}
