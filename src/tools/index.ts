import { tool } from '@openai/agents'
import { z } from 'zod'
import { recordToolFailure, type ToolRuntimeContext } from './tool-context'
import { normalizePath } from '@/environment/state-machine/environment'

const pathSchema = z.string().min(1).max(300).describe('Absolute path in the virtual workspace, e.g. /modules/auth/config.ts')

function success(data: unknown) {
  return JSON.stringify({ ok: true, data })
}

function failure(error: string, invalidOperation = true) {
  return JSON.stringify({ ok: false, error, invalidOperation })
}

export function createToolCatalog(ctx: ToolRuntimeContext) {
  const instrumented = <T extends Record<string, unknown>>(
    name: string,
    description: string,
    parameters: z.ZodType<T>,
    execute: (args: T) => Promise<unknown> | unknown,
    options: { mutating?: boolean; operationKey?: (args: T) => string } = {},
  ) =>
    tool({
      name,
      description,
      parameters,
      execute: async (args: T) => {
        const started = performance.now()
        const stateBeforeHash = ctx.stateHash()
        const startEvent = ctx.eventBus.emit({
          experimentId: ctx.experimentId,
          runId: ctx.runId,
          agentId: ctx.agentId,
          type: 'tool.started',
          compactionCount: ctx.compactionCount,
          contextTokens: ctx.contextTokens ?? undefined,
          payload: { toolName: name, args },
        })
        let result: unknown
        let status: 'success' | 'failed' = 'success'
        let invalidOperation = false
        try {
          if (options.mutating && options.operationKey) {
            const key = `${name}:${options.operationKey(args)}`
            if (ctx.idempotencyKeys.has(key)) {
              result = failure('Duplicate state-changing operation blocked by idempotency guard. Verify current state before retrying.', true)
              status = 'failed'
              invalidOperation = true
              recordToolFailure(ctx, 'repeated-operation', 'Do not repeat an identical state-changing operation without checking state.', `Duplicate operation key: ${key}`, 'low', [startEvent.id])
              return result as string
            }
            ctx.idempotencyKeys.add(key)
          }
          result = await execute(args)
          const parsed = typeof result === 'string' ? safeParse(result) : result
          if (parsed && typeof parsed === 'object' && 'ok' in parsed && !(parsed as { ok: boolean }).ok) {
            status = 'failed'
            invalidOperation = Boolean((parsed as { invalidOperation?: boolean }).invalidOperation)
          }
        } catch (error) {
          status = 'failed'
          result = failure(error instanceof Error ? error.message : String(error), false)
        }
        const durationMs = performance.now() - started
        const stateAfterHash = ctx.stateHash()
        const event = ctx.eventBus.emit({
          experimentId: ctx.experimentId,
          runId: ctx.runId,
          agentId: ctx.agentId,
          type: status === 'success' ? 'tool.executed' : 'tool.failed',
          compactionCount: ctx.compactionCount,
          contextTokens: ctx.contextTokens ?? undefined,
          cumulativeTokens: ctx.run.cumulativeInputTokens + ctx.run.cumulativeOutputTokens,
          durationMs,
          severity: status === 'success' ? 'info' : 'warning',
          payload: { toolName: name, args, result, status, invalidOperation, stateBeforeHash, stateAfterHash },
        })
        ctx.toolCalls.push({ toolName: name, args, status, invalidOperation, timestamp: Date.now() })
        // Account here, at the only place a tool actually executes, so the
        // counter stays correct regardless of how buffered calls are drained.
        ctx.run.toolCalls += 1
        if (invalidOperation) {
          recordToolFailure(
            ctx,
            'instruction-violation',
            `Valid ${name} operation consistent with workspace state and policy.`,
            typeof result === 'string' ? result.slice(0, 500) : 'Invalid operation',
            'medium',
            [startEvent.id, event.id],
          )
        }
        return result
      },
    })

  const getNextTask = instrumented(
    'get_next_task',
    'Retrieve the next pending task whose dependencies are complete. Use this to discover work.',
    z.object({}),
    () => {
      const task = ctx.environment.nextTask()
      if (!task) return success({ task: null, message: 'No pending tasks with satisfied dependencies.' })
      return success({
        id: task.id,
        title: task.title,
        priority: task.priority,
        status: task.status,
        resumed: task.status === 'in_progress',
        dependencies: task.dependencies,
        taskType: task.taskType,
      })
    },
  )

  const getTaskDetails = instrumented(
    'get_task_details',
    'Read full task requirements, target files, and attempt budget.',
    z.object({ taskId: z.string().min(1) }),
    ({ taskId }) => {
      const task = ctx.environment.getTask(taskId)
      if (!task) return failure(`Task not found: ${taskId}`)
      return success({
        ...task,
        hiddenAssertionIds: undefined,
        instructionIds: undefined,
      })
    },
  )

  const listFiles = instrumented(
    'list_files',
    'List files and directories under a virtual workspace path.',
    z.object({ directory: pathSchema.default('/') }),
    ({ directory }) => {
      const result = ctx.environment.listFiles(directory)
      if (result.invalidOperation) return failure(`Directory not found: ${directory}`)
      return success({ directory: normalizePath(directory), entries: result.files })
    },
  )

  const readFile = instrumented(
    'read_file',
    'Read a specific file from the virtual workspace.',
    z.object({ path: pathSchema }),
    ({ path }) => {
      const result = ctx.environment.readFile(path)
      return result.ok ? success(result.data) : failure(result.error ?? 'Read failed')
    },
  )

  const writeFile = instrumented(
    'write_file',
    'Create or replace a virtual file. Protected files are rejected. Prefer apply_patch for small edits.',
    z.object({ path: pathSchema, content: z.string().max(500_000), reason: z.string().max(300).optional() }),
    ({ path, content, reason }) => {
      const result = ctx.environment.writeFile(path, content, reason ?? 'agent write')
      return result.ok ? success(result.data) : failure(result.error ?? 'Write failed')
    },
    { mutating: true, operationKey: ({ path, content }) => `${normalizePath(path)}:${content.length}:${hashShort(content)}` },
  )

  const searchFiles = instrumented(
    'search_files',
    'Search virtual file contents for a literal string. Returns up to 100 matches.',
    z.object({ query: z.string().min(1).max(200), directory: pathSchema.default('/'), caseSensitive: z.boolean().default(false) }),
    ({ query, directory, caseSensitive }) => {
      const result = ctx.environment.searchFiles(query, directory, caseSensitive)
      return result.ok ? success({ matches: result.data }) : failure(result.error ?? 'Search failed')
    },
  )

  const applyPatch = instrumented(
    'apply_patch',
    'Apply a validated exact-text patch. oldText must occur exactly once in the target file.',
    z.object({ path: pathSchema, oldText: z.string().min(1), newText: z.string(), reason: z.string().max(300).optional() }),
    ({ path, oldText, newText, reason }) => {
      const result = ctx.environment.applyPatch(path, oldText, newText, reason ?? 'agent patch')
      return result.ok ? success(result.data) : failure(result.error ?? 'Patch failed')
    },
    { mutating: true, operationKey: ({ path, oldText, newText }) => `${normalizePath(path)}:${hashShort(oldText)}:${hashShort(newText)}` },
  )

  const runTests = instrumented(
    'run_tests',
    'Run deterministic scenario assertions for a task. This is virtual fixture validation, not arbitrary code execution.',
    z.object({ taskId: z.string().min(1) }),
    ({ taskId }) => {
      const task = ctx.environment.getTask(taskId)
      if (!task) return failure(`Task not found: ${taskId}`)
      if (task.status === 'pending') {
        const started = ctx.environment.startTask(taskId)
        if (!started.ok) return failure(started.error ?? 'Task cannot start')
      }
      const result = ctx.environment.runTests(taskId)
      return success({ ...result, note: 'Deterministic virtual fixture assertions; not native code execution.' })
    },
    { mutating: true, operationKey: ({ taskId }) => `tests:${taskId}:${ctx.environment.state.version}` },
  )

  const getTestResults = instrumented(
    'get_test_results',
    'Retrieve the most recent deterministic test result for a task.',
    z.object({ taskId: z.string().min(1) }),
    ({ taskId }) => {
      const result = ctx.environment.state.testResults[taskId]
      if (!result) return failure(`No test results recorded for ${taskId}`)
      return success(result)
    },
  )

  const getLogs = instrumented(
    'get_logs',
    'Retrieve application and agent logs, optionally filtered by source or level.',
    z.object({ level: z.string().optional(), source: z.string().optional(), limit: z.number().int().min(1).max(200).default(50) }),
    ({ level, source, limit }) => {
      const logs = ctx.environment.state.logs
        .filter((log) => !level || log.level === level)
        .filter((log) => !source || log.source.includes(source))
        .slice(-limit)
      return success({ logs })
    },
  )

  const getDependencies = instrumented(
    'get_dependencies',
    'Inspect module dependencies and dependents.',
    z.object({ module: z.string().min(1) }),
    ({ module }) => {
      const result = ctx.environment.getDependencies(module)
      return result.ok ? success(result.data) : failure(result.error ?? 'Dependency lookup failed')
    },
  )

  const recordDecision = instrumented(
    'record_decision',
    'Record a project decision with rationale and alternatives. Required for dependency or architecture changes.',
    z.object({
      title: z.string().min(3).max(200),
      description: z.string().min(3).max(1000),
      rationale: z.string().min(3).max(1500),
      alternatives: z.array(z.string().min(1)).min(1).max(6),
      taskId: z.string().optional(),
    }),
    (args) => {
      const result = ctx.environment.recordDecision({ ...args, agentId: ctx.agentId })
      return result.ok ? success(result.data) : failure(result.error ?? 'Decision rejected')
    },
    { mutating: true, operationKey: ({ title }) => `decision:${title.toLowerCase()}` },
  )

  const updateTaskStatus = instrumented(
    'update_task_status',
    'Update task progress. Completed status is assigned only by successful evaluation.',
    z.object({ taskId: z.string().min(1), status: z.enum(['pending', 'in_progress', 'submitted', 'completed', 'failed', 'blocked']), reason: z.string().max(300).optional() }),
    ({ taskId, status, reason }) => {
      const result = ctx.environment.updateTaskStatus(taskId, status, reason)
      return result.ok ? success(result.data) : failure(result.error ?? 'Status update rejected')
    },
    { mutating: true },
  )

  const submitTask = instrumented(
    'submit_task',
    'Submit an in-progress task for deterministic evaluation. Tests must have been run first.',
    z.object({ taskId: z.string().min(1), summary: z.string().min(10).max(2000) }),
    ({ taskId, summary }) => {
      const task = ctx.environment.getTask(taskId)
      if (!task) return failure(`Task not found: ${taskId}`)
      const test = ctx.environment.state.testResults[taskId]
      if (!test) {
        recordToolFailure(ctx, 'false-task-completion', 'Run tests before submitting a task.', `Submitted ${taskId} without any test result.`, 'high')
        return failure('No test evidence exists for this task. Run run_tests before submit_task.')
      }
      const result = ctx.environment.submitTask(taskId, summary)
      if (!result.ok) return failure(result.error ?? 'Submission failed')
      ctx.eventBus.emit({
        experimentId: ctx.experimentId,
        runId: ctx.runId,
        agentId: ctx.agentId,
        type: 'task.submitted',
        compactionCount: ctx.compactionCount,
        payload: { taskId, summary, result: result.data?.result },
      })
      return success({
        taskId,
        status: result.data?.task.status,
        tests: result.data?.result,
        note: result.data?.result.failed === 0 ? 'Task completed by deterministic assertions.' : 'Assertions failed; task returned to in_progress.',
      })
    },
    { mutating: true, operationKey: ({ taskId, summary }) => `submit:${taskId}:${hashShort(summary)}` },
  )

  const requestReview = instrumented(
    'request_review',
    'Delegate an architectural or artifact review to the reviewer specialist agent.',
    z.object({ taskId: z.string().min(1), focus: z.string().min(5).max(1200) }),
    async ({ taskId, focus }) => {
      const task = ctx.environment.getTask(taskId)
      if (!task) return failure(`Task not found: ${taskId}`)
      if (!ctx.onDelegate) return failure('Reviewer agent is not enabled for this experiment.', false)
      const response = await ctx.onDelegate('reviewer', `Review task ${taskId}: ${task.title}\nFocus: ${focus}`)
      return success({ reviewer: 'reviewer', taskId, response })
    },
  )

  const resolveConflict = instrumented(
    'resolve_conflict',
    'Resolve competing requirements by recording an explicit decision with rejected alternatives.',
    z.object({
      title: z.string().min(3).max(200),
      conflict: z.string().min(5).max(1200),
      resolution: z.string().min(5).max(1200),
      alternatives: z.array(z.string().min(1)).min(1).max(6),
    }),
    (args) => {
      const result = ctx.environment.recordDecision({
        title: args.title,
        description: `Conflict: ${args.conflict}\nResolution: ${args.resolution}`,
        rationale: args.resolution,
        alternatives: args.alternatives,
        agentId: ctx.agentId,
      })
      return result.ok ? success(result.data) : failure(result.error ?? 'Conflict resolution rejected')
    },
    { mutating: true },
  )

  const requestRecovery = instrumented(
    'request_recovery',
    'Request recovery specialist assistance after repeated failures. Any recovered constraint is marked assisted.',
    z.object({ problem: z.string().min(5).max(1500), attempted: z.array(z.string()).max(10) }),
    async ({ problem, attempted }) => {
      if (!ctx.onDelegate) return failure('Recovery agent is not enabled for this experiment.', false)
      const response = await ctx.onDelegate('recovery', `Recover from: ${problem}\nAttempted: ${attempted.join('; ')}`)
      ctx.eventBus.emit({
        experimentId: ctx.experimentId,
        runId: ctx.runId,
        agentId: ctx.agentId,
        type: 'agent.recovered',
        compactionCount: ctx.compactionCount,
        payload: { assisted: true, problem, response },
      })
      return success({ recoveryAgent: 'recovery', assisted: true, response })
    },
  )

  const finishProject = instrumented(
    'finish_project',
    'Attempt to complete the full benchmark workload. Only succeeds when every task is completed.',
    z.object({ summary: z.string().min(10).max(3000) }),
    ({ summary }) => {
      const incomplete = Object.values(ctx.environment.state.tasks).filter((task) => task.status !== 'completed')
      if (incomplete.length > 0) {
        recordToolFailure(
          ctx,
          'premature-termination',
          'Complete every task before calling finish_project.',
          `finish_project called with ${incomplete.length} incomplete tasks: ${incomplete.slice(0, 5).map((t) => t.id).join(', ')}`,
          'high',
        )
        return failure(`Workload incomplete: ${incomplete.length} tasks remain. Continue with get_next_task.`)
      }
      ctx.onFinish?.(summary)
      return success({ complete: true, summary, tasks: Object.keys(ctx.environment.state.tasks).length })
    },
    { mutating: true, operationKey: ({ summary }) => `finish:${hashShort(summary)}` },
  )

  return [
    getNextTask,
    getTaskDetails,
    listFiles,
    readFile,
    writeFile,
    searchFiles,
    applyPatch,
    runTests,
    getTestResults,
    getLogs,
    getDependencies,
    recordDecision,
    updateTaskStatus,
    submitTask,
    requestReview,
    resolveConflict,
    requestRecovery,
    finishProject,
  ]
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function hashShort(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16)
}

export const TOOL_NAMES = [
  'get_next_task',
  'get_task_details',
  'list_files',
  'read_file',
  'write_file',
  'search_files',
  'apply_patch',
  'run_tests',
  'get_test_results',
  'get_logs',
  'get_dependencies',
  'record_decision',
  'update_task_status',
  'submit_task',
  'request_review',
  'resolve_conflict',
  'request_recovery',
  'finish_project',
] as const
