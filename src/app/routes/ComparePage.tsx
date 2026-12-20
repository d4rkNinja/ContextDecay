import { useEffect, useMemo, useState } from 'react'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { useExperimentStore } from '@/stores/experiment-store'
import { db } from '@/storage/db'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatTokens } from '@/lib/utils'
import type { ExperimentRecord } from '@/types'

const CATEGORIES: Array<{ key: keyof NonNullable<ExperimentRecord['summary']>; label: string }> = [
  { key: 'instructionAdherence', label: 'Instruction' },
  { key: 'toolReliability', label: 'Tool calls' },
  { key: 'memoryConsistency', label: 'Memory' },
  { key: 'taskCompletion', label: 'Tasks' },
  { key: 'compactionResilience', label: 'Compaction' },
  { key: 'errorRecovery', label: 'Recovery' },
]

const DIFF_KEYS: Array<{ path: string; label: string; get: (experiment: ExperimentRecord) => unknown }> = [
  { path: 'model', label: 'Model', get: (experiment) => experiment.config.provider.model },
  { path: 'endpoint', label: 'Endpoint', get: (experiment) => experiment.config.provider.baseURL },
  { path: 'apiType', label: 'API type', get: (experiment) => experiment.config.provider.apiType },
  { path: 'contextWindow', label: 'Context window', get: (experiment) => experiment.config.provider.contextWindow },
  { path: 'scenario', label: 'Scenario', get: (experiment) => `${experiment.config.scenario} v${experiment.config.scenarioVersion}` },
  { path: 'compactionMode', label: 'Compaction mode', get: (experiment) => experiment.config.compaction.mode },
  { path: 'compactionTrigger', label: 'Compaction trigger', get: (experiment) => `${experiment.config.compaction.trigger} @ ${experiment.config.compaction.thresholdPercent}%` },
  { path: 'promptVersion', label: 'Compaction prompt', get: (experiment) => experiment.config.compaction.promptVersion },
  { path: 'seed', label: 'Seed', get: (experiment) => experiment.config.seed },
  { path: 'trials', label: 'Trials', get: (experiment) => experiment.config.trials },
  { path: 'reasoning', label: 'Reasoning effort', get: (experiment) => experiment.config.provider.reasoningEffort ?? 'default' },
]

interface LatencyStats {
  meanLatencyMs: number | null
  medianLatencyMs: number | null
  compactions: number
  successfulCompactions: number
}

export function ComparePage() {
  const experiments = useExperimentStore((state) => state.experiments)
  const refreshExperiments = useExperimentStore((state) => state.refreshExperiments)
  const [selected, setSelected] = useState<string[]>([])
  const [stats, setStats] = useState<Record<string, LatencyStats>>({})
  const [loadingStats, setLoadingStats] = useState(false)

  useEffect(() => {
    void refreshExperiments()
  }, [refreshExperiments])

  const selectedExperiments = useMemo(
    () => selected.map((id) => experiments.find((experiment) => experiment.id === id)).filter((experiment): experiment is ExperimentRecord => Boolean(experiment)),
    [selected, experiments],
  )

  useEffect(() => {
    if (selected.length === 0) {
      setStats({})
      return
    }
    let cancelled = false
    setLoadingStats(true)
    void (async () => {
      const next: Record<string, LatencyStats> = {}
      for (const id of selected) {
        const [requests, compactions] = await Promise.all([
          db.model_requests.where('experimentId').equals(id).toArray(),
          db.compaction_snapshots.where('experimentId').equals(id).toArray(),
        ])
        const durations = requests
          .map((request) => request.durationMs)
          .filter((duration): duration is number => typeof duration === 'number' && Number.isFinite(duration))
          .sort((a, b) => a - b)
        const mean = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : null
        const median = durations.length ? durations[Math.floor(durations.length / 2)] : null
        const successful = compactions.filter((compaction) => compaction.reliableBefore === undefined || compaction.reliableAfter === undefined || compaction.reliableAfter >= compaction.reliableBefore - 0.05).length
        next[id] = { meanLatencyMs: mean, medianLatencyMs: median, compactions: compactions.length, successfulCompactions: successful }
      }
      if (!cancelled) {
        setStats(next)
        setLoadingStats(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selected])

  const toggle = (id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((value) => value !== id) : current.length >= 4 ? current : [...current, id]))
  }

  const differences = useMemo(() => {
    if (selectedExperiments.length < 2) return []
    return DIFF_KEYS.filter((key) => new Set(selectedExperiments.map((experiment) => JSON.stringify(key.get(experiment)))).size > 1)
  }, [selectedExperiments])

  const eacwData = selectedExperiments.map((experiment) => ({
    name: experiment.config.provider.model.length > 22 ? `${experiment.config.provider.model.slice(0, 20)}…` : experiment.config.provider.model,
    advertised: experiment.config.provider.contextWindow,
    eacw95: experiment.summary?.eacw95 ?? 0,
    eacw90: experiment.summary?.eacw90 ?? 0,
  }))

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1400px] flex-col gap-4 p-4 lg:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Model comparison</h1>
            <p className="text-xs text-muted-foreground">Compare up to four completed experiments. Incompatible configurations are flagged, not silently merged.</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void refreshExperiments()}>
            <RefreshCw className="h-3.5 w-3.5" /> Refresh from IndexedDB
          </Button>
        </div>

        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <CardTitle>Select experiments</CardTitle>
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">{selected.length}/4 selected</span>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-1.5 md:grid-cols-2 xl:grid-cols-3">
            {experiments.length === 0 ? (
              <p className="text-xs text-muted-foreground">No experiments stored yet.</p>
            ) : (
              experiments.map((experiment) => (
                <label key={experiment.id} className="flex items-start gap-2 rounded-[2px] border border-border px-2.5 py-2 text-[12px]">
                  <Checkbox checked={selected.includes(experiment.id)} onChange={() => toggle(experiment.id)} className="mt-0.5" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">{experiment.name}</span>
                      <Badge variant={experiment.status === 'completed' ? 'success' : experiment.status === 'interrupted' ? 'warning' : 'outline'}>{experiment.status}</Badge>
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">
                      {experiment.config.provider.model} · {experiment.config.compaction.mode} · seed {experiment.config.seed}
                    </span>
                  </span>
                </label>
              ))
            )}
          </CardContent>
        </Card>

        {selectedExperiments.length === 0 ? (
          <div className="rounded-[3px] border border-dashed border-border px-4 py-16 text-center text-xs text-muted-foreground">
            Select at least two experiments to compare reliability, effective context and cost.
          </div>
        ) : (
          <>
            {differences.length > 0 ? (
              <div className="rounded-[3px] border border-warning/40 bg-warning/5 px-4 py-3">
                <div className="flex items-center gap-2 text-[12px] font-medium"><AlertTriangle className="h-3.5 w-3.5 text-warning" /> Configurations differ</div>
                <p className="mt-1 text-[11px] text-muted-foreground">These differences can explain performance gaps. Only compare results under matched conditions for causal claims.</p>
                <div className="mt-2 overflow-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Field</TableHead>
                        {selectedExperiments.map((experiment) => <TableHead key={experiment.id}>{experiment.name}</TableHead>)}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {differences.map((difference) => (
                        <TableRow key={difference.path}>
                          <TableCell className="font-medium">{difference.label}</TableCell>
                          {selectedExperiments.map((experiment) => (
                            <TableCell key={experiment.id}>{String(difference.get(experiment))}</TableCell>
                          ))}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>
            ) : selectedExperiments.length > 1 ? (
              <div className="rounded-[3px] border border-success/40 bg-success/5 px-4 py-2 text-[12px] text-success">Matched conditions: no configuration differences detected across the selected experiments.</div>
            ) : null}

            <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
              <Card>
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle>Reliability heatmap</CardTitle>
                  <div className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-wide text-muted-foreground">
                    <span className="rounded-[1px] bg-success/20 px-1.5 py-0.5 text-success">Stable</span>
                    <span className="rounded-[1px] bg-warning/20 px-1.5 py-0.5 text-warning">Degrading</span>
                    <span className="rounded-[1px] bg-destructive/20 px-1.5 py-0.5 text-destructive">Unreliable</span>
                  </div>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="w-full border-collapse text-[11px]">
                    <thead>
                      <tr>
                        <th className="px-2 py-1 text-left font-mono text-[9px] uppercase tracking-wide text-muted-foreground">Experiment</th>
                        {CATEGORIES.map((category) => (
                          <th key={category.key} className="px-2 py-1 text-center font-mono text-[9px] uppercase tracking-wide text-muted-foreground">{category.label}</th>
                        ))}
                        <th className="px-2 py-1 text-center font-mono text-[9px] uppercase tracking-wide text-muted-foreground">Overall</th>
                      </tr>
                    </thead>
                    <tbody>
                      {selectedExperiments.map((experiment) => (
                        <tr key={experiment.id}>
                          <td className="max-w-44 truncate px-2 py-1 font-medium">{experiment.name}</td>
                          {CATEGORIES.map((category) => {
                            const value = Number(experiment.summary?.[category.key] ?? 0)
                            return <HeatCell key={category.key} value={value} />
                          })}
                          <HeatCell value={experiment.summary?.reliability ?? 0} strong />
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle>Effective agentic context</CardTitle>
                  <span className="font-mono text-[10px] text-muted-foreground">advertised vs measured</span>
                </CardHeader>
                <CardContent>
                  <div className="h-64">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={eacwData} margin={{ top: 4, right: 8, bottom: 0, left: -12 }}>
                        <CartesianGrid strokeDasharray="2 3" stroke="var(--color-border)" vertical={false} />
                        <XAxis dataKey="name" tick={{ fontSize: 9, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} />
                        <YAxis tick={{ fontSize: 10, fontFamily: 'monospace' }} stroke="var(--color-muted-foreground)" tickLine={false} tickFormatter={(value: number) => formatTokens(value)} />
                        <Tooltip
                          contentStyle={{ background: 'var(--color-card)', border: '1px solid var(--color-border)', borderRadius: 3, fontSize: 11, fontFamily: 'monospace' }}
                          formatter={(value) => formatTokens(Number(value))}
                        />
                        <Legend wrapperStyle={{ fontSize: 10, fontFamily: 'monospace', textTransform: 'uppercase' }} />
                        <Bar dataKey="advertised" name="Advertised" fill="var(--color-muted-foreground)" fillOpacity={0.35} />
                        <Bar dataKey="eacw95" name="EACW-95" fill="var(--color-foreground)" />
                        <Bar dataKey="eacw90" name="EACW-90" fill="var(--color-info)" fillOpacity={0.7} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader className="flex-row items-center justify-between">
                <CardTitle>Matched metrics</CardTitle>
                {loadingStats ? <span className="font-mono text-[10px] text-muted-foreground">loading latency…</span> : null}
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Experiment</TableHead>
                      <TableHead>First failure</TableHead>
                      <TableHead>First critical</TableHead>
                      <TableHead>Compactions</TableHead>
                      <TableHead>Adherence</TableHead>
                      <TableHead>Tool reliability</TableHead>
                      <TableHead>Completion</TableHead>
                      <TableHead>Recovery</TableHead>
                      <TableHead>Assisted</TableHead>
                      <TableHead>Mean / median latency</TableHead>
                      <TableHead>Cost / success</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedExperiments.map((experiment) => {
                      const summary = experiment.summary
                      const stat = stats[experiment.id]
                      const costPerSuccess = summary && summary.completedTasks > 0 ? summary.estimatedCostUsd / summary.completedTasks : null
                      return (
                        <TableRow key={experiment.id}>
                          <TableCell className="max-w-44 truncate font-medium">{experiment.name}</TableCell>
                          <TableCell>{formatTokens(summary?.firstFailureToken)}</TableCell>
                          <TableCell>{formatTokens(summary?.firstCriticalFailureToken)}</TableCell>
                          <TableCell>{stat ? `${stat.successfulCompactions}/${stat.compactions}` : summary?.compactionEndurance ?? 'n/a'}</TableCell>
                          <TableCell>{percent(summary?.instructionAdherence)}</TableCell>
                          <TableCell>{percent(summary?.toolReliability)}</TableCell>
                          <TableCell>{percent(summary?.taskCompletion)}</TableCell>
                          <TableCell>{percent(summary?.errorRecovery)}</TableCell>
                          <TableCell>{percent(summary?.assistedRecoveryRate)}</TableCell>
                          <TableCell>{stat?.meanLatencyMs != null ? `${Math.round(stat.meanLatencyMs)} / ${Math.round(stat.medianLatencyMs ?? 0)} ms` : 'n/a'}</TableCell>
                          <TableCell>{costPerSuccess == null ? 'n/a' : `$${costPerSuccess.toFixed(3)}`}</TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </>
        )}
      </div>
    </div>
  )
}

function percent(value: number | undefined): string {
  return value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`
}

function HeatCell({ value, strong = false }: { value: number; strong?: boolean }) {
  const tone =
    value >= 0.9
      ? 'bg-success/20 text-success border-success/30'
      : value >= 0.75
        ? 'bg-warning/20 text-warning border-warning/30'
        : 'bg-destructive/20 text-destructive border-destructive/30'
  return (
    <td className="px-1 py-1">
      <div className={`rounded-[1px] border px-1.5 py-1 text-center font-mono text-[10px] ${tone} ${strong ? 'font-semibold' : ''}`}>
        {value > 0 ? `${(value * 100).toFixed(0)}%` : '–'}
      </div>
    </td>
  )
}
