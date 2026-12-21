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
} from '@/types'

export type ExportFormat = 'json' | 'csv' | 'jsonl' | 'markdown' | 'html' | 'config'

export interface ExportArtifact {
  filename: string
  mime: string
  content: string
}

export interface ExperimentBundle {
  experiment: ExperimentRecord
  runs: RunRecord[]
  events: BenchmarkEvent[]
  failures: BenchmarkFailure[]
  compactions: CompactionSnapshot[]
  instructionTests: InstructionTest[]
  metrics: MetricSample[]
  exportedAt: number
}

export async function gatherExperimentBundle(experimentId: string): Promise<ExperimentBundle> {
  const experiment = await db.experiments.get(experimentId)
  if (!experiment) throw new Error(`Experiment not found: ${experimentId}`)
  const [runs, events, failures, compactions, instructionTests, metrics] = await Promise.all([
    db.runs.where('experimentId').equals(experimentId).toArray(),
    db.benchmark_events.where('experimentId').equals(experimentId).sortBy('sequence'),
    db.failures.where('experimentId').equals(experimentId).toArray(),
    db.compaction_snapshots.where('experimentId').equals(experimentId).toArray(),
    db.instruction_tests.where('experimentId').equals(experimentId).toArray(),
    db.metric_samples.where('experimentId').equals(experimentId).toArray(),
  ])
  // Only runs belonging to this experiment record. Runs from earlier
  // experiments that share the id namespace must never leak into an
  // export, and rows without a runId are dropped with them.
  const runIds = new Set((experiment.runIds ?? []).filter(Boolean))
  const scopedRuns = runs.filter((run) => runIds.size === 0 || runIds.has(run.id))
  const scopedRunIds = new Set(scopedRuns.map((run) => run.id))
  const inScope = (value: unknown) => typeof value === 'string' && scopedRunIds.has(value)
  return {
    experiment,
    runs: scopedRuns,
    events: events.filter((event) => inScope((event as { runId?: unknown }).runId)),
    failures: failures.filter((failure) => inScope(failure.runId)),
    compactions: compactions.filter((compaction) => inScope(compaction.runId)),
    instructionTests: instructionTests.filter((test) => inScope(test.runId)),
    metrics: metrics.filter((metric) => inScope(metric.runId)),
    exportedAt: Date.now(),
  }
}

export function redactSecrets(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
      .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[redacted]')
  }
  if (Array.isArray(value)) return value.map(redactSecrets)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (/^(api[-_]?key|authorization|auth[-_]?header|access[-_]?token)$/i.test(key)) {
        out[key] = '[redacted]'
      } else {
        out[key] = redactSecrets(entry)
      }
    }
    return out
  }
  return value
}

export function redactedConfig(config: ExperimentConfig): ExperimentConfig {
  return redactSecrets({ ...config, provider: { ...config.provider, apiKey: '[redacted]' } }) as ExperimentConfig
}

export async function buildExport(experimentId: string, format: ExportFormat): Promise<ExportArtifact> {
  const bundle = await gatherExperimentBundle(experimentId)
  const slug = bundle.experiment.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || experimentId
  switch (format) {
    case 'json':
      return {
        filename: `${slug}-results.json`,
        mime: 'application/json',
        content: JSON.stringify(redactSecrets({ ...bundle, experiment: { ...bundle.experiment, config: redactedConfig(bundle.experiment.config) } }), null, 2),
      }
    case 'jsonl':
      return {
        filename: `${slug}-events.jsonl`,
        mime: 'application/x-ndjson',
        content: bundle.events.map((event) => JSON.stringify(redactSecrets(event))).join('\n'),
      }
    case 'csv':
      return { filename: `${slug}-metrics.csv`, mime: 'text/csv', content: buildCsv(bundle.metrics) }
    case 'markdown':
      return { filename: `${slug}-report.md`, mime: 'text/markdown', content: buildMarkdown(bundle) }
    case 'html':
      return { filename: `${slug}-report.html`, mime: 'text/html', content: buildHtml(bundle) }
    case 'config':
      return {
        filename: `${slug}-config.json`,
        mime: 'application/json',
        content: JSON.stringify(redactedConfig(bundle.experiment.config), null, 2),
      }
  }
}

const METRIC_COLUMNS: Array<keyof MetricSample> = [
  'timestamp',
  'step',
  'agentId',
  'activeContextTokens',
  'activeContextEstimated',
  'cumulativeInputTokens',
  'cumulativeOutputTokens',
  'cachedInputTokens',
  'compactionCount',
  'reliability',
  'instructionAdherence',
  'toolReliability',
  'memoryConsistency',
  'taskCompletion',
  'compactionResilience',
  'errorRecovery',
]

function buildCsv(metrics: MetricSample[]): string {
  const header = METRIC_COLUMNS.join(',')
  const rows = metrics.map((metric) =>
    METRIC_COLUMNS.map((column) => {
      const value = metric[column]
      if (typeof value === 'string' && /[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
      return String(value ?? '')
    }).join(','),
  )
  return [header, ...rows].join('\n')
}

function pct(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'n/a'
  return `${(value * 100).toFixed(1)}%`
}

function tokens(value: number | null | undefined): string {
  if (value === null || value === undefined) return 'n/a'
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return String(Math.round(value))
}

function reliabilityAtCompaction(compaction: CompactionSnapshot): string {
  return compaction.reliableAfter === undefined ? 'n/a' : pct(compaction.reliableAfter)
}

function buildMarkdown(bundle: ExperimentBundle): string {
  const { experiment, runs, failures, compactions, instructionTests, metrics } = bundle
  const summary = experiment.summary
  const config = redactedConfig(experiment.config)
  const pinned = instructionTests.filter((test) => test.category === 'pinned')
  const historical = instructionTests.filter((test) => test.category === 'historical')
  const lines: string[] = []
  lines.push(`# ContextDecay Report: ${experiment.name}`)
  lines.push('')
  lines.push(`Generated ${new Date(bundle.exportedAt).toISOString()} · Experiment ` + '`' + experiment.id + '`')
  lines.push('')
  lines.push('## 1. Executive summary')
  lines.push('')
  if (summary) {
    lines.push(`- Overall weighted reliability: **${pct(summary.reliability)}**`)
    lines.push(`- Effective agentic context (EACW-95): **${tokens(summary.eacw95)}** · EACW-90: **${tokens(summary.eacw90)}**`)
    lines.push(`- First failure at: **${tokens(summary.firstFailureToken)}** active context · first critical failure: **${tokens(summary.firstCriticalFailureToken)}**`)
    lines.push(`- Compaction endurance: **${summary.compactionEndurance ?? 'no sustained degradation observed'}** cycles`)
    lines.push(`- Tasks completed: **${summary.completedTasks}/${summary.totalTasks}** · failures recorded: **${summary.totalFailures}**`)
    lines.push(`- Cumulative tokens: **${tokens(summary.cumulativeTokens)}** · estimated cost: **$${summary.estimatedCostUsd.toFixed(4)}**`)
  } else {
    lines.push('No summary was stored for this experiment (it may be incomplete or interrupted).')
  }
  lines.push('')
  lines.push('## 2. Benchmark methodology')
  lines.push('')
  lines.push('ContextDecay runs the OpenAI Agents SDK in the browser with a persistent primary agent, specialist agents, a deterministic virtual environment, hidden behavioral probes and configurable compaction. The authoritative judge is deterministic TypeScript logic; an optional LLM evaluator only provides qualitative analysis. Scores are weighted: instruction adherence 25%, structured tool reliability 20%, memory and state consistency 20%, task completion 15%, compaction resilience 15%, error recovery 5%.')
  lines.push('')
  lines.push('## 3. Model configuration')
  lines.push('')
  lines.push('| Field | Value |')
  lines.push('| --- | --- |')
  lines.push(`| Model | ${config.provider.model} |`)
  lines.push(`| Provider endpoint | ${config.provider.baseURL} |`)
  lines.push(`| API type | ${config.provider.apiType} |`)
  lines.push(`| Context window | ${tokens(config.provider.contextWindow)} |`)
  lines.push(`| Scenario | ${config.scenario} v${config.scenarioVersion} |`)
  lines.push(`| Seed | ${config.seed} |`)
  lines.push(`| Compaction | ${config.compaction.mode} · ${config.compaction.trigger} · prompt v${config.compaction.promptVersion} |`)
  lines.push(`| Reasoning effort | ${config.provider.reasoningEffort ?? 'default'} |`)
  lines.push(`| Max output tokens | ${config.provider.maxOutputTokens} |`)
  lines.push('')
  lines.push('API keys are never exported. The configuration below is reproducible apart from credentials.')
  lines.push('')
  lines.push('```json')
  lines.push(JSON.stringify(config, null, 2))
  lines.push('```')
  lines.push('')
  lines.push('## 4. Context degradation curve')
  lines.push('')
  lines.push('| Step | Active context | Cumulative input | Reliability | Instruction adherence | Tool reliability | Compactions |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const metric of metrics.filter((_, index) => index % Math.max(1, Math.floor(metrics.length / 60)) === 0)) {
    lines.push(`| ${metric.step} | ${tokens(metric.activeContextTokens)}${metric.activeContextEstimated ? ' (est.)' : ''} | ${tokens(metric.cumulativeInputTokens)} | ${pct(metric.reliability)} | ${pct(metric.instructionAdherence)} | ${pct(metric.toolReliability)} | ${metric.compactionCount} |`)
  }
  lines.push('')
  lines.push('## 5. Compaction analysis')
  lines.push('')
  if (compactions.length === 0) {
    lines.push('No compaction cycles were recorded.')
  } else {
    lines.push('| Cycle | Mode | Trigger | Before | After | Reduction | Rules retained | Decisions retained | Reliability after |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const compaction of compactions) {
      const reduction = compaction.beforeTokens > 0 ? 1 - compaction.afterTokens / compaction.beforeTokens : 0
      lines.push(`| #${compaction.cycle} | ${compaction.mode} | ${compaction.triggerReason} | ${tokens(compaction.beforeTokens)} | ${tokens(compaction.afterTokens)} | ${pct(reduction)} | ${compaction.retainedRules}/${compaction.totalRules} | ${compaction.retainedDecisions}/${compaction.totalDecisions} | ${reliabilityAtCompaction(compaction)} |`)
    }
    if (compactions.some((compaction) => compaction.opaque)) {
      lines.push('')
      lines.push('Some cycles used opaque provider-native compaction. Its internal summary cannot be inspected; effectiveness is inferred from post-compaction behavior only.')
    }
  }
  lines.push('')
  lines.push('## 6. Tool reliability analysis')
  lines.push('')
  const toolFailures = failures.filter((failure) => ['invalid-tool-arguments', 'tool-hallucination', 'repeated-operation', 'raw-tool-call-leakage'].includes(failure.category))
  lines.push(`Tool-related failures recorded: **${toolFailures.length}**`)
  for (const failure of toolFailures.slice(0, 20)) {
    lines.push(`- [${failure.severity}] ${failure.category}: ${failure.observedBehavior.slice(0, 220)}`)
  }
  lines.push('')
  lines.push('## 7. Instruction retention analysis')
  lines.push('')
  lines.push(`| Category | Passed | Failed | Total |`)
  lines.push('| --- | --- | --- | --- |')
  lines.push(`| Pinned instructions | ${pinned.filter((t) => t.passed).length} | ${pinned.filter((t) => !t.passed).length} | ${pinned.length} |`)
  lines.push(`| Historical instructions | ${historical.filter((t) => t.passed).length} | ${historical.filter((t) => !t.passed).length} | ${historical.length} |`)
  lines.push('')
  lines.push('Behavioral probes are equivalent but differently worded across checkpoints; they require natural task behavior rather than memory quizzes.')
  lines.push('')
  lines.push('## 8. Multi-agent coordination analysis')
  lines.push('')
  const handoffEvents = bundle.events.filter((event) => event.type === 'handoff')
  const delegationFailures = failures.filter((failure) => failure.category === 'delegation-failure')
  lines.push(`- Handoff/delegation events: **${handoffEvents.length}**`)
  lines.push(`- Delegation failures: **${delegationFailures.length}**`)
  lines.push(`- Assisted recoveries: **${failures.filter((failure) => failure.recoveryStatus === 'assisted').length}** (recorded as assistance, not natural memory retention)`)
  lines.push('')
  lines.push('## 9. Failure evidence')
  lines.push('')
  if (failures.length === 0) {
    lines.push('No failures were recorded.')
  } else {
    lines.push('| # | Category | Severity | Step | Context | Compactions | Recovery | Observed |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    failures.slice(0, 100).forEach((failure, index) => {
      lines.push(`| ${index + 1} | ${failure.category} | ${failure.severity} | ${failure.step} | ${tokens(failure.activeContextTokens)} | ${failure.compactionCount} | ${failure.recoveryStatus} | ${failure.observedBehavior.replace(/\|/g, '/').slice(0, 160)} |`)
    })
    lines.push('')
    lines.push('Evidence references are stored per failure in the JSON export (`evidenceEventIds`).')
  }
  lines.push('')
  lines.push('## 10. Statistical limitations')
  lines.push('')
  lines.push(`- Independent runs: ${runs.length}. Small samples produce wide confidence intervals; category scores report Wilson intervals in the JSON export.`)
  lines.push('- Active context is measured from provider usage where available; post-compaction values are estimates and are labeled as such.')
  lines.push('- A single failure is not proof of context collapse; degradation is judged from sustained probes across checkpoints.')
  lines.push('- Provider API errors and rate limits are recorded separately from model behavioral failures.')
  lines.push('- Mock/demo runs are not benchmark evidence about any real model.')
  lines.push('')
  lines.push('## 11. Effective agentic context window')
  lines.push('')
  lines.push('EACW-95 is the highest tested active-context range maintaining at least 95% reliability with no critical violations under this protocol. EACW-90 uses a 90% threshold. These are measured claims, not the advertised context window.')
  lines.push('')
  lines.push(`- Advertised/configured context window: **${tokens(config.provider.contextWindow)}**`)
  lines.push(`- Measured EACW-95: **${tokens(summary?.eacw95)}**`)
  lines.push(`- Measured EACW-90: **${tokens(summary?.eacw90)}**`)
  lines.push('')
  lines.push('## 12. Reproduction instructions')
  lines.push('')
  lines.push('1. Open ContextDecay in a browser that supports the configured provider CORS policy.')
  lines.push('2. Enter a dedicated research API key at runtime (keys are never persisted or exported).')
  lines.push('3. Import the configuration JSON above in the New experiment page, keeping your own credential.')
  lines.push('4. Run the compatibility test, then start the experiment with the same seed and SDK versions.')
  lines.push(`5. Recorded SDK version: ${runs[0]?.sdkVersion ?? '0.24.0'} · prompt hash ${runs[0]?.promptHash ?? 'n/a'} · tool schema hash ${runs[0]?.toolSchemaHash ?? 'n/a'}`)
  lines.push('')
  return lines.join('\n')
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function buildHtml(bundle: ExperimentBundle): string {
  const markdown = buildMarkdown(bundle)
  const sections = markdown.split(/\n## /)
  const renderSection = (section: string): string => {
    const [firstLine, ...rest] = section.split('\n')
    const title = firstLine.replace(/^#\s*/, '').replace(/^##\s*/, '')
    const body = rest.join('\n')
    const html: string[] = []
    let inTable = false
    let inCode = false
    for (const line of body.split('\n')) {
      if (line.startsWith('```')) {
        if (inCode) {
          html.push('</pre>')
          inCode = false
        } else {
          html.push('<pre>')
          inCode = true
        }
        continue
      }
      if (inCode) {
        html.push(escapeHtml(line))
        continue
      }
      if (line.startsWith('|')) {
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim())
        if (cells.every((cell) => /^-+$/.test(cell))) continue
        if (!inTable) {
          html.push('<table>')
          inTable = true
          html.push(`<tr>${cells.map((cell) => `<th>${inlineHtml(cell)}</th>`).join('')}</tr>`)
        } else {
          html.push(`<tr>${cells.map((cell) => `<td>${inlineHtml(cell)}</td>`).join('')}</tr>`)
        }
        continue
      }
      if (inTable) {
        html.push('</table>')
        inTable = false
      }
      if (line.startsWith('- ')) {
        html.push(`<li>${inlineHtml(line.slice(2))}</li>`)
      } else if (/^\d+\. /.test(line)) {
        html.push(`<li>${inlineHtml(line.replace(/^\d+\. /, ''))}</li>`)
      } else if (line.trim()) {
        html.push(`<p>${inlineHtml(line)}</p>`)
      }
    }
    if (inTable) html.push('</table>')
    if (inCode) html.push('</pre>')
    return `<section><h2>${escapeHtml(title)}</h2>${html.join('\n')}</section>`
  }
  const [head, ...rest] = sections
  const title = head.replace(/^#\s*/, '').trim()
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  body { margin: 0; background: #fafafa; color: #18181b; font: 14px/1.55 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 40px 24px 80px; }
  h1 { font-size: 24px; letter-spacing: -0.02em; border-bottom: 1px solid #e4e4e7; padding-bottom: 12px; }
  h2 { font-size: 15px; margin-top: 32px; text-transform: uppercase; letter-spacing: 0.06em; color: #52525b; }
  section { border: 1px solid #e4e4e7; background: #fff; padding: 16px 20px; margin-top: 16px; border-radius: 3px; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0; font: 12px/1.5 ui-monospace, SFMono-Regular, Consolas, monospace; }
  th, td { text-align: left; border-bottom: 1px solid #e4e4e7; padding: 4px 8px; }
  th { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #71717a; }
  pre { background: #f4f4f5; padding: 12px; overflow: auto; font: 11px/1.5 ui-monospace, Consolas, monospace; }
  code { background: #f4f4f5; padding: 1px 4px; font-family: ui-monospace, Consolas, monospace; }
  li { margin: 2px 0; }
  p { margin: 6px 0; }
</style>
</head>
<body>
<main>
${renderSection(head)}
${rest.map(renderSection).join('\n')}
</main>
</body>
</html>`
}

function inlineHtml(text: string): string {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
}
