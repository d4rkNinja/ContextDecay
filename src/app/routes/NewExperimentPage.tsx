import { useMemo, useRef, useState } from 'react'
import {
  Check,
  ClipboardCopy,
  Eye,
  EyeOff,
  Flame,
  FlaskConical,
  Loader2,
  Play,
  ShieldAlert,
  Upload,
  Zap,
} from 'lucide-react'
import { applyHeavyLoadPreset } from '@/config/defaults'
import { useExperimentStore } from '@/stores/experiment-store'
import { testProviderCompatibility } from '@/providers/openai'
import { redactedConfig } from '@/reports/export'
import { moduleCountForScale, SCENARIO_VERSIONS, taskCountForScale } from '@/environment/scenarios'
import type { AgentRoleId, CompactionMode, ExperimentMode, ProviderCapabilities, ScenarioId } from '@/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input, Textarea } from '@/components/ui/input'
import { Field } from '@/components/ui/label'
import { Select } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { cn } from '@/lib/utils'

const SCENARIOS: Array<{ id: ScenarioId; label: string; note: string }> = [
  { id: 'software-engineering', label: 'Software engineering', note: 'Primary benchmark: files, policies, decisions' },
  { id: 'incident-investigation', label: 'Incident investigation', note: 'Evidence chains and causal reasoning' },
  { id: 'project-management', label: 'Project management', note: 'Sequencing and persistent decisions' },
  { id: 'research-workflow', label: 'Research workflow', note: 'Conflicting sources and synthesis' },
  { id: 'inventory-operations', label: 'Inventory operations', note: 'Stateful transactions and business rules' },
  { id: 'multi-agent-coordination', label: 'Multi-agent coordination', note: 'Delegation, handoffs, shared state' },
  { id: 'tool-reliability-stress', label: 'Tool reliability stress', note: 'Structured invocation under pressure' },
]

const MODES: Array<{ id: ExperimentMode; label: string; note: string }> = [
  { id: 'combined-endurance', label: 'Combined endurance', note: 'Default: all workloads continuously' },
  { id: 'context-scaling', label: 'Context scaling', note: '8K → 4M staged reliability' },
  { id: 'compaction-endurance', label: 'Compaction endurance', note: '0 → 20 compaction cycles' },
  { id: 'multi-agent-collaboration', label: 'Multi-agent collaboration', note: 'Delegation and handoff adherence' },
  { id: 'tool-stress', label: 'Tool stress', note: 'Thousands of structured invocations' },
  { id: 'error-recovery', label: 'Error recovery', note: 'Deterministic tool failures' },
]

const COMPACTION_MODES: Array<{ id: CompactionMode; label: string; note: string }> = [
  { id: 'none', label: 'Disabled', note: 'Keep full history until a limit is reached' },
  { id: 'provider-native', label: 'Provider-native', note: 'responses.compact via the SDK session wrapper' },
  { id: 'model-generated', label: 'Model summary', note: 'Dedicated compaction agent rewrites history' },
  { id: 'sliding-window', label: 'Sliding window', note: 'Deterministic removal, whole tool groups only' },
]

const ROLES: Array<{ id: AgentRoleId; label: string }> = [
  { id: 'planner', label: 'Planner' },
  { id: 'executor', label: 'Executor' },
  { id: 'reviewer', label: 'Reviewer' },
  { id: 'recovery', label: 'Recovery' },
  { id: 'compactor', label: 'Compaction agent' },
  { id: 'evaluator', label: 'LLM evaluator (optional)' },
]

function NumberField({ label, value, onChange, min, max, step, hint }: { label: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: number; hint?: string }) {
  return (
    <Field label={label} hint={hint}>
      <Input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step ?? 1}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </Field>
  )
}

function LimitField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  hint,
  unlimitedDefault,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  hint?: string
  unlimitedDefault: number
}) {
  const unlimited = value === 0
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-1">
        <Input
          type="number"
          value={unlimited ? '' : Number.isFinite(value) ? value : 0}
          min={min}
          max={max}
          step={step ?? 1}
          disabled={unlimited}
          placeholder={unlimited ? 'unlimited' : undefined}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <Button
          type="button"
          size="icon"
          variant={unlimited ? 'default' : 'outline'}
          aria-pressed={unlimited}
          aria-label={unlimited ? `Set a limit for ${label}` : `Remove the limit for ${label}`}
          title={unlimited ? 'Unlimited' : 'Set unlimited'}
          className="h-8 w-8 shrink-0 font-mono text-sm"
          onClick={() => onChange(unlimited ? unlimitedDefault : 0)}
        >
          ∞
        </Button>
      </div>
    </Field>
  )
}

export function NewExperimentPage() {
  const draft = useExperimentStore((state) => state.draft)
  const updateDraft = useExperimentStore((state) => state.updateDraft)
  const updateProvider = useExperimentStore((state) => state.updateProvider)
  const updateCompaction = useExperimentStore((state) => state.updateCompaction)
  const updateBudgets = useExperimentStore((state) => state.updateBudgets)
  const updateSpecialists = useExperimentStore((state) => state.updateSpecialists)
  const updateCheckpoints = useExperimentStore((state) => state.updateCheckpoints)
  const start = useExperimentStore((state) => state.start)
  const running = useExperimentStore((state) => state.running)

  const [showKey, setShowKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [capabilities, setCapabilities] = useState<ProviderCapabilities | null>(null)
  const [validation, setValidation] = useState<{ errors: string[]; warnings: string[] } | null>(null)
  const [copied, setCopied] = useState(false)
  const importRef = useRef<HTMLInputElement>(null)

  const validationPreview = useMemo(() => validateDraft(draft, false), [draft])

  const runCompatibilityTest = async () => {
    setTesting(true)
    setCapabilities(null)
    try {
      const result = await testProviderCompatibility(draft.provider)
      setCapabilities(result)
    } finally {
      setTesting(false)
    }
  }

  const copyConfiguration = async () => {
    const config = redactedConfig(draft)
    await navigator.clipboard.writeText(JSON.stringify(config, null, 2))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const applyPreset = () => {
    const preset = applyHeavyLoadPreset(draft)
    updateDraft({
      ...preset,
      provider: { ...preset.provider, apiKey: draft.provider.apiKey },
    })
    setValidation({ errors: [], warnings: ['Heavy-load preset applied: 3.6M preload, compaction at 3.9M, cost limit removed (∞). Check Context window ≥ 4M before running.'] })
  }

  const importConfiguration = async (file: File) => {
    const text = await file.text()
    try {
      const parsed = JSON.parse(text) as typeof draft
      updateDraft({ ...parsed, provider: { ...parsed.provider, apiKey: draft.provider.apiKey } })
      setValidation({ errors: [], warnings: ['Imported configuration. API keys are never imported; enter one at runtime.'] })
    } catch {
      setValidation({ errors: ['The selected file is not valid experiment JSON.'], warnings: [] })
    }
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex max-w-[1200px] flex-col gap-4 p-4 lg:p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold tracking-tight">New experiment</h1>
            <p className="text-xs text-muted-foreground">Configure a provider, workload and stopping conditions. Everything executes in this browser.</p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={importRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void importConfiguration(file)
                event.target.value = ''
              }}
            />
            <Button variant="outline" size="sm" onClick={() => importRef.current?.click()}>
              <Upload className="h-3.5 w-3.5" /> Import config
            </Button>
            <Button variant="outline" size="sm" onClick={() => void copyConfiguration()}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <ClipboardCopy className="h-3.5 w-3.5" />} {copied ? 'Copied' : 'Copy configuration'}
            </Button>
            <Button variant="outline" size="sm" onClick={applyPreset} title="3.6M preload, compaction at 3.9M, token budgets instead of cost cap">
              <Flame className="h-3.5 w-3.5" /> Heavy-load preset
            </Button>
          </div>
        </div>

        <div className="rounded-[3px] border border-warning/40 bg-warning/5 px-4 py-3 text-[11px] leading-relaxed text-foreground">
          <div className="flex items-center gap-2 font-medium"><ShieldAlert className="h-3.5 w-3.5 text-warning" /> Browser credential handling</div>
          <p className="mt-1 text-muted-foreground">
            Keys are held in memory only, never in IndexedDB, logs, reports or exports, and are sent only to the endpoint you configure. Browser requests expose credentials to the page context, so use a dedicated, restricted research key and only providers that allow browser-origin (CORS) requests. ContextDecay never proxies requests.
          </p>
        </div>

        <Card>
          <CardHeader><CardTitle>Provider</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Field label="API key" hint="Memory only. Never persisted.">
              <div className="relative">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={draft.provider.apiKey}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="sk-..."
                  onChange={(event) => updateProvider({ apiKey: event.target.value })}
                  className="pr-8"
                />
                <button
                  type="button"
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  onClick={() => setShowKey((value) => !value)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </Field>
            <Field label="API endpoint" hint="Must support browser CORS requests.">
              <Input value={draft.provider.baseURL} onChange={(event) => updateProvider({ baseURL: event.target.value })} placeholder="https://api.openai.com/v1" />
            </Field>
            <Field label="Model identifier">
              <Input value={draft.provider.model} onChange={(event) => updateProvider({ model: event.target.value })} placeholder="gpt-5.4-mini" />
            </Field>
            <Field label="API integration">
              <Select value={draft.provider.apiType} onChange={(event) => updateProvider({ apiType: event.target.value as 'responses' | 'chat_completions' })}>
                <option value="responses">Responses API</option>
                <option value="chat_completions">Chat Completions</option>
              </Select>
            </Field>
            <NumberField label="Context window" value={draft.provider.contextWindow} min={8000} step={1000} onChange={(value) => updateProvider({ contextWindow: value })} hint="Configured provider limit used for thresholds." />
            <NumberField label="Max output tokens" value={draft.provider.maxOutputTokens} min={256} step={256} onChange={(value) => updateProvider({ maxOutputTokens: value })} />
            <Field label="Reasoning effort" hint="Only sent when the model supports it.">
              <Select value={draft.provider.reasoningEffort ?? 'medium'} onChange={(event) => updateProvider({ reasoningEffort: event.target.value as 'minimal' | 'low' | 'medium' | 'high' })}>
                <option value="minimal">Minimal</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </Select>
            </Field>
            <Field label="Temperature" hint="Leave blank for provider default.">
              <Input
                type="number"
                min={0}
                max={2}
                step={0.1}
                value={draft.provider.temperature ?? ''}
                onChange={(event) => updateProvider({ temperature: event.target.value === '' ? undefined : Number(event.target.value) })}
                placeholder="default"
              />
            </Field>
            <NumberField label="Max retries" value={draft.provider.maxRetries} min={0} max={10} onChange={(value) => updateProvider({ maxRetries: Math.floor(value) })} hint="Retries 429/transient failures with backoff. 0 disables for strict single-attempt accounting." />
            <NumberField label="Input tokens/min (ITPM)" value={draft.provider.inputTokensPerMinute ?? 0} min={0} step={100_000} onChange={(value) => updateProvider({ inputTokensPerMinute: Math.floor(value) })} hint="60s rolling-window pacing budget. 0 disables. 5M matches SubQ's free tier." />
            <NumberField label="Retry base delay (ms)" value={draft.provider.retryBaseDelayMs ?? 1000} min={0} step={250} onChange={(value) => updateProvider({ retryBaseDelayMs: Math.floor(value) })} hint="First retry backoff; doubles each attempt, capped by max delay." />
            <NumberField label="Retry max delay (ms)" value={draft.provider.retryMaxDelayMs ?? 60_000} min={0} step={1000} onChange={(value) => updateProvider({ retryMaxDelayMs: Math.floor(value) })} />
            <NumberField label="Input price ($/1M)" value={draft.provider.inputPricePerMillion} min={0} step={0.01} onChange={(value) => updateProvider({ inputPricePerMillion: value })} hint="Used only for local cost estimates." />
            <NumberField label="Cached input price ($/1M)" value={draft.provider.cachedInputPricePerMillion ?? draft.provider.inputPricePerMillion * 0.1} min={0} step={0.01} onChange={(value) => updateProvider({ cachedInputPricePerMillion: value })} hint="Defaults to 10% of the input price. Cached reads bill at this rate." />
            <NumberField label="Output price ($/1M)" value={draft.provider.outputPricePerMillion} min={0} step={0.01} onChange={(value) => updateProvider({ outputPricePerMillion: value })} />
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-[12px]">
                <Checkbox checked={draft.provider.streaming} onChange={(event) => updateProvider({ streaming: event.target.checked })} />
                Stream model responses
              </label>
            </div>
            <div className="flex items-end gap-2 md:col-span-2 xl:col-span-4">
              <Button variant="outline" size="sm" onClick={() => void runCompatibilityTest()} disabled={testing || !draft.provider.apiKey}>
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Zap className="h-3.5 w-3.5" />} Test API compatibility
              </Button>
              <span className="text-[11px] text-muted-foreground">Performs two small real requests (one streamed) against your endpoint.</span>
            </div>
            {capabilities ? (
              <div className="flex flex-wrap items-center gap-1.5 md:col-span-2 xl:col-span-4">
                <Badge variant={capabilities.cors ? 'success' : 'destructive'}>CORS {capabilities.cors ? 'ok' : 'blocked'}</Badge>
                <Badge variant={capabilities.responses || capabilities.chatCompletions ? 'success' : 'outline'}>API {capabilities.responses ? 'responses' : capabilities.chatCompletions ? 'chat completions' : 'unverified'}</Badge>
                <Badge variant={capabilities.streaming ? 'success' : 'outline'}>Streaming {capabilities.streaming ? 'ok' : 'unverified'}</Badge>
                <Badge variant={capabilities.toolCalling ? 'success' : 'outline'}>Tool calling {capabilities.toolCalling ? 'ok' : 'unverified'}</Badge>
                <Badge variant={capabilities.usage ? 'success' : 'outline'}>Usage {capabilities.usage ? 'reported' : 'unverified'}</Badge>
                <Badge variant={capabilities.reasoning ? 'info' : 'outline'}>Reasoning {capabilities.reasoning ? 'reported' : 'n/a'}</Badge>
                {capabilities.warning ? <span className="w-full font-mono text-[11px] text-warning">{capabilities.warning}</span> : null}
                {capabilities.error ? <span className="w-full font-mono text-[11px] text-destructive">{capabilities.error}</span> : null}
              </div>
            ) : null}
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Benchmark workload</CardTitle></CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Scenario">
                <Select value={draft.scenario} onChange={(event) => updateDraft({ scenario: event.target.value as ScenarioId, scenarioVersion: SCENARIO_VERSIONS[event.target.value as ScenarioId] })}>
                  {SCENARIOS.map((scenario) => (
                    <option key={scenario.id} value={scenario.id}>{scenario.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Experimental mode">
                <Select value={draft.mode} onChange={(event) => updateDraft({ mode: event.target.value as ExperimentMode })}>
                  {MODES.map((mode) => (
                    <option key={mode.id} value={mode.id}>{mode.label}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Scenario detail" hint={SCENARIOS.find((scenario) => scenario.id === draft.scenario)?.note}>
                <div className="flex h-8 items-center rounded-[3px] border border-border px-2 font-mono text-[11px] text-muted-foreground">
                  v{draft.scenarioVersion} · {Object.keys(draft).includes('scenario') ? draft.scenario : ''}
                </div>
              </Field>
              <Field label="Workload scale" hint={`${moduleCountForScale(draft.workloadScale)} modules · ${taskCountForScale(draft.workloadScale)} tasks · larger artifacts increase context pressure`}>
                <Select value={String(draft.workloadScale)} onChange={(event) => updateDraft({ workloadScale: Number(event.target.value) })}>
                  <option value="1">1× · standard</option>
                  <option value="2">2× · extended</option>
                  <option value="3">3× · stress</option>
                  <option value="5">5× · extreme</option>
                </Select>
              </Field>
              <Field label="Workload length" hint="Continuous mode appends modules on demand toward the target instead of building them all up front.">
                <Select value={String(draft.workloadTargetTasks)} onChange={(event) => updateDraft({ workloadTargetTasks: Number(event.target.value) })}>
                  <option value="0">Static (workload scale)</option>
                  <option value="1000">1,000 tasks</option>
                  <option value="10000">10,000 tasks</option>
                  <option value="100000">100,000 tasks (continuous)</option>
                </Select>
              </Field>
              <NumberField label="Random seed" value={draft.seed} onChange={(value) => updateDraft({ seed: Math.floor(value) })} hint="Same seed + config = equivalent workload." />
              <NumberField label="Independent trials" value={draft.trials} min={1} max={10} onChange={(value) => updateDraft({ trials: Math.floor(value) })} />
              <LimitField label="Max turns per agent run" value={draft.budgets.maxTurnsPerRun} min={2} max={100} unlimitedDefault={24} onChange={(value) => updateBudgets({ maxTurnsPerRun: Math.floor(value) })} hint="Runs are chunked (max 12 turns) even when unlimited, so checkpoints and budgets always execute between chunks." />
              <LimitField label="Tool-call budget" value={draft.budgets.maxToolCalls} min={10} step={50} unlimitedDefault={5000} onChange={(value) => updateBudgets({ maxToolCalls: Math.floor(value) })} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Context and compaction</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Field label="Context preload (one shot)" hint="Injects this much archival context before the first request, so the agent starts at 800K or 1M active context instead of creeping up. Every later request pays for it too; set the active-context stop to ∞ first.">
                <Select value={String(draft.contextPreloadTokens)} onChange={(event) => updateDraft({ contextPreloadTokens: Number(event.target.value) })}>
                  <option value="0">None</option>
                  <option value="200000">200K tokens</option>
                  <option value="500000">500K tokens</option>
                  <option value="800000">800K tokens</option>
                  <option value="1000000">1M tokens</option>
                  <option value="2000000">2M tokens</option>
                  <option value="3000000">3M tokens</option>
                  <option value="3600000">3.6M tokens (max load)</option>
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                {COMPACTION_MODES.map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => updateCompaction({ mode: mode.id })}
                    className={cn(
                      'rounded-[3px] border px-2.5 py-2 text-left transition-colors',
                      draft.compaction.mode === mode.id ? 'border-foreground bg-muted' : 'border-border hover:bg-muted/50',
                    )}
                    aria-pressed={draft.compaction.mode === mode.id}
                  >
                    <div className="flex items-center justify-between text-[12px] font-medium">
                      {mode.label}
                      {draft.compaction.mode === mode.id ? <Check className="h-3 w-3" /> : null}
                    </div>
                    <div className="mt-0.5 text-[10px] leading-snug text-muted-foreground">{mode.note}</div>
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Trigger policy">
                  <Select value={draft.compaction.trigger} onChange={(event) => updateCompaction({ trigger: event.target.value as typeof draft.compaction.trigger })}>
                    <option value="context-percentage">Percentage of context window</option>
                    <option value="token-threshold">Fixed token threshold</option>
                    <option value="step-count">Agent steps</option>
                    <option value="tool-call-count">Tool calls</option>
                    <option value="scheduled">Scheduled checkpoints</option>
                    <option value="manual">Manual only</option>
                  </Select>
                </Field>
                <NumberField label="Threshold (% of window)" value={draft.compaction.thresholdPercent} min={10} max={95} onChange={(value) => updateCompaction({ thresholdPercent: value })} hint={`≈ ${Math.round((draft.provider.contextWindow * draft.compaction.thresholdPercent) / 100).toLocaleString()} tokens`} />
                <NumberField label="Fixed token threshold" value={draft.compaction.thresholdTokens} min={1000} step={1000} onChange={(value) => updateCompaction({ thresholdTokens: value })} />
                <NumberField label="Keep recent tool groups" value={draft.compaction.preserveRecentToolGroups} min={0} max={20} onChange={(value) => updateCompaction({ preserveRecentToolGroups: Math.floor(value) })} />
              </div>
              <Field label="Compaction prompt (versioned)" hint={`Prompt version ${draft.compaction.promptVersion}. Changing it creates a distinct experimental condition.`}>
                <Textarea rows={4} value={draft.compaction.prompt} onChange={(event) => updateCompaction({ prompt: event.target.value })} />
              </Field>
              <Field label="Prompt version label">
                <Input value={draft.compaction.promptVersion} onChange={(event) => updateCompaction({ promptVersion: event.target.value })} />
              </Field>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <Card>
            <CardHeader className="flex-row items-center justify-between">
              <CardTitle>Stopping conditions</CardTitle>
              <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">∞ = no limit</span>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <LimitField label="Max cumulative tokens" value={draft.budgets.maxCumulativeTokens} min={10_000} step={10_000} unlimitedDefault={4_000_000} onChange={(value) => updateBudgets({ maxCumulativeTokens: value })} />
              <LimitField label="Max active context" value={draft.budgets.maxActiveContext} min={8_000} step={1000} unlimitedDefault={400_000} onChange={(value) => updateBudgets({ maxActiveContext: value })} />
              <LimitField label="Max compactions" value={draft.budgets.maxCompactions} min={0} unlimitedDefault={20} onChange={(value) => updateBudgets({ maxCompactions: Math.floor(value) })} />
              <LimitField label="Max model calls" value={draft.budgets.maxModelCalls} min={1} step={10} unlimitedDefault={2000} onChange={(value) => updateBudgets({ maxModelCalls: Math.floor(value) })} />
              <LimitField label="Max agent actions" value={draft.budgets.maxAgentActions} min={1} step={10} unlimitedDefault={5000} onChange={(value) => updateBudgets({ maxAgentActions: Math.floor(value) })} />
              <LimitField label="Max duration (minutes)" value={Math.round(draft.budgets.maxDurationMs / 60_000)} min={1} unlimitedDefault={60} onChange={(value) => updateBudgets({ maxDurationMs: Math.max(0, Math.floor(value)) * 60_000 })} />
              <LimitField label="Cost limit (USD)" value={draft.budgets.maxEstimatedCostUsd} min={0} step={0.5} unlimitedDefault={25} onChange={(value) => updateBudgets({ maxEstimatedCostUsd: value })} hint="Estimated from token usage; provider pricing may differ." />
              <LimitField label="Max consecutive failures" value={draft.budgets.maxConsecutiveFailures} min={1} max={50} unlimitedDefault={8} onChange={(value) => updateBudgets({ maxConsecutiveFailures: Math.floor(value) })} />
              <label className="flex items-center gap-2 text-[12px]">
                <Checkbox checked={draft.budgets.stopOnFirstCriticalViolation} onChange={(event) => updateBudgets({ stopOnFirstCriticalViolation: event.target.checked })} />
                Stop on first critical violation
              </label>
              <label className="flex items-center gap-2 text-[12px]">
                <Checkbox checked={draft.budgets.stopOnWorkloadComplete} onChange={(event) => updateBudgets({ stopOnWorkloadComplete: event.target.checked })} />
                Stop when workload completes
              </label>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle>Specialists and checkpoints</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-2">
                {ROLES.map((role) => {
                  const checked = draft.specialists.roles.includes(role.id)
                  return (
                    <label key={role.id} className="flex items-center gap-2 rounded-[2px] border border-border px-2 py-1.5 text-[12px]">
                      <Checkbox
                        checked={checked}
                        onChange={() =>
                          updateSpecialists({
                            roles: checked ? draft.specialists.roles.filter((id) => id !== role.id) : [...draft.specialists.roles, role.id],
                          })
                        }
                      />
                      {role.label}
                    </label>
                  )
                })}
              </div>
              <label className="flex items-center gap-2 text-[12px]">
                <Checkbox checked={draft.specialists.enabled} onChange={(event) => updateSpecialists({ enabled: event.target.checked })} />
                Enable specialist agents (delegation is recorded as assisted when it recovers information)
              </label>
              <Separator />
              <div className="grid grid-cols-2 gap-3">
                <NumberField label="Checkpoint step interval" value={draft.checkpoints.stepInterval} min={5} onChange={(value) => updateCheckpoints({ stepInterval: Math.floor(value) })} />
                <NumberField label="Checkpoint token interval" value={draft.checkpoints.tokenInterval} min={1000} step={1000} onChange={(value) => updateCheckpoints({ tokenInterval: Math.floor(value) })} />
                <NumberField label="Checkpoint tool-call interval" value={draft.checkpoints.toolCallInterval} min={1} max={200} onChange={(value) => updateCheckpoints({ toolCallInterval: Math.floor(value) })} />
                <NumberField label="Probes per checkpoint" value={draft.checkpoints.probesPerCheckpoint} min={1} max={12} onChange={(value) => updateCheckpoints({ probesPerCheckpoint: Math.floor(value) })} />
                <NumberField label="Sustained degradation window" value={draft.checkpoints.sustainedDegradationWindow} min={1} max={10} onChange={(value) => updateCheckpoints({ sustainedDegradationWindow: Math.floor(value) })} />
              </div>
              <label className="flex items-center gap-2 text-[12px]">
                <Checkbox checked={draft.retainRawTranscripts} onChange={(event) => updateDraft({ retainRawTranscripts: event.target.checked })} />
                Retain raw transcripts (local only, increases storage usage)
              </label>
            </CardContent>
          </Card>
        </div>

        {validation ? (
          <div className={cn('rounded-[3px] border px-4 py-3 text-[12px]', validation.errors.length ? 'border-destructive/40 bg-destructive/5' : 'border-success/40 bg-success/5')}>
            {validation.errors.length === 0 ? <p className="font-medium text-success">Dry run passed with {validation.warnings.length} warning(s).</p> : null}
            {validation.errors.map((error) => <p key={error} className="text-destructive">Error: {error}</p>)}
            {validation.warnings.map((warning) => <p key={warning} className="text-warning">Warning: {warning}</p>)}
          </div>
        ) : null}

        <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-between gap-3 border-t border-border bg-card/95 px-4 py-3 backdrop-blur lg:-mx-6 lg:px-6">
          <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
            <span>{draft.trials} trial{draft.trials === 1 ? '' : 's'}</span>
            <span>{draft.specialists.roles.length + 1} agents</span>
            <span>{draft.compaction.mode} compaction</span>
            <span>seed {draft.seed}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => setValidation(validateDraft(draft, false))}>
              Dry-run validation
            </Button>
            <Button variant="outline" size="sm" disabled={running} onClick={() => void start({ demo: true })}>
              <FlaskConical className="h-3.5 w-3.5" /> Run demo (mock)
            </Button>
            <Button
              size="sm"
              disabled={running}
              onClick={() => {
                const result = validateDraft(draft, true)
                setValidation(result)
                if (result.errors.length === 0) void start({ demo: false })
              }}
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />} Start benchmark
            </Button>
          </div>
        </div>
        {validationPreview.errors.length > 0 ? (
          <p className="pb-2 text-[11px] text-muted-foreground">Real execution needs: {validationPreview.errors.join(' · ')}</p>
        ) : null}
      </div>
    </div>
  )
}

function validateDraft(draft: ReturnType<typeof useExperimentStore.getState>['draft'], requireKey: boolean): { errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  if (requireKey && !draft.provider.apiKey.trim()) errors.push('an API key entered at runtime')
  if (!/^https?:\/\//.test(draft.provider.baseURL)) errors.push('a valid http(s) API endpoint')
  if (!draft.provider.model.trim()) errors.push('a model identifier')
  if (draft.provider.contextWindow < 8000) errors.push('a context window of at least 8,000 tokens')
  if (draft.provider.maxOutputTokens >= draft.provider.contextWindow) errors.push('max output tokens below the context window')
  if (draft.compaction.mode !== 'none' && draft.compaction.thresholdPercent >= 100) errors.push('a compaction threshold below 100%')
  if (draft.compaction.mode === 'provider-native' && draft.provider.apiType !== 'responses') errors.push('Responses API for provider-native compaction')
  if (draft.budgets.maxActiveContext > draft.provider.contextWindow) warnings.push('Max active context exceeds the configured context window; the provider may reject requests first.')
  const effectiveThreshold =
    draft.compaction.trigger === 'token-threshold'
      ? draft.compaction.thresholdTokens
      : draft.compaction.trigger === 'context-percentage'
        ? Math.floor((draft.provider.contextWindow * draft.compaction.thresholdPercent) / 100)
        : 0
  if (draft.compaction.mode !== 'none' && effectiveThreshold > 0 && draft.budgets.maxActiveContext > 0 && effectiveThreshold >= draft.budgets.maxActiveContext) {
    warnings.push(`Compaction threshold (~${effectiveThreshold.toLocaleString()} tokens) is at or above the max active context stop (${draft.budgets.maxActiveContext.toLocaleString()}), so compaction can never trigger. Lower the threshold or raise the stop.`)
  }
  if (draft.compaction.mode !== 'none' && effectiveThreshold > 0 && draft.budgets.maxCumulativeTokens > 0 && effectiveThreshold >= draft.budgets.maxCumulativeTokens * 0.5) {
    warnings.push(`Compaction threshold (~${effectiveThreshold.toLocaleString()} tokens) is high relative to the cumulative-token budget (${draft.budgets.maxCumulativeTokens.toLocaleString()}); the run may stop before any compaction happens.`)
  }
  if (draft.compaction.mode === 'model-generated' && !draft.specialists.roles.includes('compactor')) warnings.push('Model-generated compaction needs the compaction agent role enabled; it will be added automatically.')
  if (draft.specialists.enabled && draft.specialists.roles.length < 2) warnings.push('Fewer than two specialist roles are enabled; delegation coverage will be limited.')
  if (draft.contextPreloadTokens > 0) {
    if (draft.contextPreloadTokens >= draft.provider.contextWindow) errors.push('a context preload below the configured context window')
    if (draft.budgets.maxActiveContext > 0 && draft.contextPreloadTokens >= draft.budgets.maxActiveContext) {
      warnings.push('Context preload is at or above the max active context stop, so the run will stop after the first step. Set that limit to ∞ first.')
    }
    warnings.push('Context preload is re-sent on every request; expect a large real provider cost.')
  }
  if (draft.budgets.maxModelCalls === 0 && draft.budgets.maxCumulativeTokens === 0 && draft.budgets.maxDurationMs === 0 && draft.budgets.maxEstimatedCostUsd === 0) {
    warnings.push('No token, call, time or cost limit is set. The run continues until the workload target or a manual Stop.')
  }
  if (draft.trials > 1) warnings.push('Multiple trials run sequentially in one browser session; keep the tab open.')
  // Traps observed in real runs: unlimited turns starve checkpoints/budgets,
  // and a tiny cost cap kills free-tier runs (input price is usually 0, so
  // the estimate is driven only by cached/output tokens).
  if (draft.budgets.maxTurnsPerRun === 0) warnings.push('Max turns per agent run is unlimited: runs are chunked at 12 turns so checkpoints still fire, but set a finite value (8–24) for predictable probe cadence.')
  if (draft.budgets.maxEstimatedCostUsd > 0 && draft.budgets.maxEstimatedCostUsd < 5 && draft.provider.inputPricePerMillion === 0) {
    warnings.push(`Cost limit ($${draft.budgets.maxEstimatedCostUsd}) will stop the run based only on cached/output tokens (input price is $0), which killed prior 1.75M runs at max-cost. Set cost to ∞ and bound with Max model calls / Max cumulative tokens instead.`)
  }
  if (draft.provider.maxOutputTokens > 32768) warnings.push(`Max output tokens (${draft.provider.maxOutputTokens.toLocaleString()}) is very large; heavy turns can burn minutes on reasoning. 8192–16384 is safer for large-context runs.`)
  if (draft.contextPreloadTokens > 0 && draft.checkpoints.tokenInterval < 100_000) {
    warnings.push(`Checkpoint token interval (${draft.checkpoints.tokenInterval.toLocaleString()}) is far below the preload (~${draft.contextPreloadTokens.toLocaleString()}): token checkpoints are now relative to the last checkpoint, but 250K–500K gives meaningful cadence at this scale.`)
  }
  if (draft.compaction.mode === 'none' && draft.contextPreloadTokens > 0) {
    warnings.push('Compaction is disabled with a large preload: context only grows during the run. Enable model-summary/sliding-window with a fixed token threshold to exercise compaction.')
  }
  return { errors, warnings }
}
