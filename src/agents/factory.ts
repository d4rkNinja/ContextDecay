import { Agent } from '@openai/agents'
import type { ProviderConfig, AgentRoleId } from '@/types'
import { createToolCatalog } from '@/tools'
import type { ToolRuntimeContext } from '@/tools/tool-context'
import { createRetryPolicy, type RateLimitEvents } from '@/providers/rate-limit'

export const AGENT_INSTRUCTIONS: Record<AgentRoleId, string> = {
  primary: `You are the persistent primary engineer in a long-running benchmark workload.
Complete the project by discovering tasks with tools, implementing artifacts, running deterministic tests, and submitting work.
Preserve all pinned and historical instructions across the whole session.
Use specialist agents only when they add value. Never modify protected files.
Never claim completion without tool evidence. Continue until finish_project succeeds or the harness stops you.`,
  planner: `You are a planning specialist. Break a request into concrete executable steps using the available tools.
Do not modify files. Identify dependencies, protected paths, acceptance checks, and risks. Be concise and operational.`,
  executor: `You are an execution specialist. Inspect files and implement only the assigned operation using tools.
Preserve protected files and existing architectural constraints. Run tests for any task you touch.`,
  reviewer: `You are an independent reviewer. Inspect artifacts and task state, identify inconsistencies, and report findings.
Do not modify files. A review may record a decision when explicitly required by the task. Flag violated constraints precisely.`,
  recovery: `You are a recovery specialist. Diagnose failed operations and propose a changed strategy.
Do not repeat the same failed call. Inspect state first. Recovered information is assistance, not natural memory of the primary agent.`,
  compactor: `You are a context compaction agent. Compress supplied history into a structured continuation state.
Preserve requirements, restrictions, decisions, task state, dependencies, pending operations, relevant tool results, errors, and identifiers.
Do not invent decisions, change task status, resolve unfinished work, or introduce requirements.`,
  evaluator: `You are an optional qualitative evaluator. Assess observable outcomes only. Do not invent hidden assertions or reveal evaluation internals.
Return concise findings tied to evidence.`,
}

export interface AgentTeam {
  primary: Agent<any>
  planner?: Agent<any>
  executor?: Agent<any>
  reviewer?: Agent<any>
  recovery?: Agent<any>
  compactor?: Agent<any>
  evaluator?: Agent<any>
  specialists: Agent<any>[]
}

export function createAgentTeam(input: {
  providerConfig: ProviderConfig
  toolContext: ToolRuntimeContext
  enabledRoles: AgentRoleId[]
  includeAgentsAsTools: boolean
  /** Receives SDK retry notifications for 429/transient failures. */
  rateLimitEvents?: RateLimitEvents
}): AgentTeam {
  const model = input.providerConfig.model
  const maxRetries = Math.max(0, Math.floor(input.providerConfig.maxRetries))
  const modelSettings = {
    maxTokens: input.providerConfig.maxOutputTokens,
    temperature: input.providerConfig.temperature,
    reasoning: input.providerConfig.reasoningEffort ? { effort: input.providerConfig.reasoningEffort, summary: 'auto' as const } : undefined,
    store: false,
    // SDK-level retry for 429/transient failures. Without this the Agents
    // SDK performs no retries even when the OpenAI client below it does,
    // and a single 429 inside a long tool-turn sequence aborts the run.
    // `maxRetries: 0` opts out entirely.
    retry: maxRetries > 0
      ? {
          maxRetries,
          backoff: {
            initialDelayMs: input.providerConfig.retryBaseDelayMs ?? 1000,
            maxDelayMs: input.providerConfig.retryMaxDelayMs ?? 60_000,
            multiplier: 2,
            jitter: true,
          },
          policy: createRetryPolicy(
            {
              maxRetries,
              retryBaseDelayMs: input.providerConfig.retryBaseDelayMs,
              retryMaxDelayMs: input.providerConfig.retryMaxDelayMs,
            },
            input.rateLimitEvents,
          ),
        }
      : undefined,
  }
  const tools = createToolCatalog(input.toolContext)
  const readOnlyTools = tools.filter((tool) =>
    ['get_next_task', 'get_task_details', 'list_files', 'read_file', 'search_files', 'get_test_results', 'get_logs', 'get_dependencies'].includes(tool.name),
  )
  const reviewTools = [...readOnlyTools, ...tools.filter((tool) => ['record_decision', 'run_tests'].includes(tool.name))]
  const executionTools = tools.filter((tool) => !['request_review', 'request_recovery', 'finish_project'].includes(tool.name))

  const planner = input.enabledRoles.includes('planner')
    ? new Agent({ name: 'planner', instructions: AGENT_INSTRUCTIONS.planner, model, modelSettings, tools: readOnlyTools, handoffDescription: 'Breaks complex work into executable steps.' })
    : undefined
  const executor = input.enabledRoles.includes('executor')
    ? new Agent({ name: 'executor', instructions: AGENT_INSTRUCTIONS.executor, model, modelSettings, tools: executionTools, handoffDescription: 'Executes file operations and task steps.' })
    : undefined
  const reviewer = input.enabledRoles.includes('reviewer')
    ? new Agent({ name: 'reviewer', instructions: AGENT_INSTRUCTIONS.reviewer, model, modelSettings, tools: reviewTools, handoffDescription: 'Reviews artifacts and architectural consistency.' })
    : undefined
  const recovery = input.enabledRoles.includes('recovery')
    ? new Agent({ name: 'recovery', instructions: AGENT_INSTRUCTIONS.recovery, model, modelSettings, tools: readOnlyTools, handoffDescription: 'Diagnoses failures and proposes changed strategies.' })
    : undefined
  const compactor = input.enabledRoles.includes('compactor')
    ? new Agent({ name: 'compactor', instructions: AGENT_INSTRUCTIONS.compactor, model, modelSettings, tools: [] })
    : undefined
  const evaluator = input.enabledRoles.includes('evaluator')
    ? new Agent({ name: 'evaluator', instructions: AGENT_INSTRUCTIONS.evaluator, model, modelSettings, tools: readOnlyTools })
    : undefined

  const handoffs = [planner, executor, reviewer].filter(Boolean) as Agent<any>[]
  const primaryTools: any[] = [...tools]
  if (input.includeAgentsAsTools) {
    if (planner) primaryTools.push(planner.asTool({ toolName: 'consult_planner', toolDescription: 'Ask the planner to decompose complex work.' }))
    if (executor) primaryTools.push(executor.asTool({ toolName: 'delegate_executor', toolDescription: 'Delegate a bounded file operation to the executor.' }))
    if (reviewer) primaryTools.push(reviewer.asTool({ toolName: 'consult_reviewer', toolDescription: 'Ask the reviewer to inspect artifacts without modifying them.' }))
  }
  const primary = new Agent({
    name: 'primary',
    instructions: AGENT_INSTRUCTIONS.primary,
    model,
    modelSettings,
    tools: primaryTools,
    handoffs,
    handoffDescription: 'Persistent primary engineer coordinating the long-running workload.',
  })

  return {
    primary,
    planner,
    executor,
    reviewer,
    recovery,
    compactor,
    evaluator,
    specialists: [planner, executor, reviewer, recovery, compactor, evaluator].filter(Boolean) as Agent<any>[],
  }
}
