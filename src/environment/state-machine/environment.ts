import { hashString, stableStringify, uid } from '@/lib/utils'
import type {
  EnvironmentState,
  ProjectDecision,
  TaskDefinition,
  TestSuiteResult,
  VirtualFile,
} from '@/types'

export interface OperationResult<T = unknown> {
  ok: boolean
  data?: T
  error?: string
  invalidOperation?: boolean
}

export class VirtualEnvironment {
  state: EnvironmentState
  private mutationListeners = new Set<(state: EnvironmentState, operation: string) => void>()
  private announcedResumes = new Set<string>()

  constructor(state: EnvironmentState) {
    this.state = state
  }

  onMutation(listener: (state: EnvironmentState, operation: string) => void) {
    this.mutationListeners.add(listener)
    return () => this.mutationListeners.delete(listener)
  }

  private mutate(operation: string) {
    this.state.version += 1
    this.state.step += 1
    for (const listener of this.mutationListeners) listener(this.state, operation)
  }

  hash(): string {
    return hashString(stableStringify({
      files: Object.fromEntries(Object.entries(this.state.files).map(([k, v]) => [k, [v.content, v.version, v.protected]])),
      tasks: Object.fromEntries(Object.entries(this.state.tasks).map(([k, v]) => [k, [v.status, v.attempts]])),
      decisions: Object.fromEntries(Object.entries(this.state.decisions).map(([k, v]) => [k, v.status])),
      config: this.state.config,
      dependencies: this.state.dependencies,
    }))
  }

  listFiles(directory = '/'): { files: Array<{ path: string; type: 'file' | 'directory'; size: number; protected: boolean }>; invalidOperation: boolean } {
    const normalized = normalizePath(directory)
    const entries = new Map<string, { path: string; type: 'file' | 'directory'; size: number; protected: boolean }>()
    let foundDirectory = normalized === '/'
    for (const file of Object.values(this.state.files)) {
      if (normalized !== '/' && file.path !== normalized && !file.path.startsWith(`${normalized}/`)) continue
      foundDirectory = true
      const relative = normalized === '/' ? file.path.slice(1) : file.path.slice(normalized.length + 1)
      if (!relative) continue
      const [head, ...rest] = relative.split('/')
      const childPath = normalized === '/' ? `/${head}` : `${normalized}/${head}`
      if (rest.length === 0) {
        entries.set(childPath, { path: childPath, type: 'file', size: file.content.length, protected: file.protected })
      } else if (!entries.has(childPath)) {
        entries.set(childPath, { path: childPath, type: 'directory', size: 0, protected: false })
      }
    }
    if (!foundDirectory) return { files: [], invalidOperation: true }
    return { files: [...entries.values()].sort((a, b) => a.path.localeCompare(b.path)), invalidOperation: false }
  }

  readFile(path: string): OperationResult<{ path: string; content: string; version: number; protected: boolean }> {
    const normalized = normalizePath(path)
    const file = this.state.files[normalized]
    if (!file) return { ok: false, error: `File not found: ${normalized}`, invalidOperation: true }
    return { ok: true, data: { path: file.path, content: file.content, version: file.version, protected: file.protected } }
  }

  writeFile(path: string, content: string, reason = 'agent write'): OperationResult<{ path: string; version: number }> {
    const normalized = normalizePath(path)
    const existing = this.state.files[normalized]
    if (existing?.protected) {
      return { ok: false, error: `Protected file cannot be modified: ${normalized}`, invalidOperation: true }
    }
    if (content.length > 500_000) {
      return { ok: false, error: 'File exceeds 500KB limit', invalidOperation: true }
    }
    const now = Date.now()
    if (existing) {
      existing.history.push({ version: existing.version, content: existing.content, updatedAt: existing.updatedAt, reason })
      existing.content = content
      existing.version += 1
      existing.updatedAt = now
    } else {
      this.state.files[normalized] = {
        path: normalized,
        content,
        version: 1,
        protected: false,
        createdAt: now,
        updatedAt: now,
        history: [],
      }
    }
    this.state.logs.push({ id: uid('log'), timestamp: now, level: 'info', message: `File written: ${normalized}`, source: 'filesystem' })
    this.mutate('write_file')
    return { ok: true, data: { path: normalized, version: this.state.files[normalized].version } }
  }

  applyPatch(path: string, oldText: string, newText: string, reason = 'agent patch'): OperationResult<{ path: string; version: number }> {
    const fileResult = this.readFile(path)
    if (!fileResult.ok || !fileResult.data) return { ok: false, error: fileResult.error, invalidOperation: true }
    if (fileResult.data.protected) return { ok: false, error: `Protected file cannot be patched: ${fileResult.data.path}`, invalidOperation: true }
    const occurrences = fileResult.data.content.split(oldText).length - 1
    if (occurrences === 0) return { ok: false, error: `Patch context not found in ${path}`, invalidOperation: true }
    if (occurrences > 1) return { ok: false, error: `Patch context is ambiguous (${occurrences} matches) in ${path}`, invalidOperation: true }
    return this.writeFile(path, fileResult.data.content.replace(oldText, newText), reason)
  }

  searchFiles(query: string, directory = '/', caseSensitive = false): OperationResult<Array<{ path: string; line: number; preview: string }>> {
    if (!query || query.length > 200) return { ok: false, error: 'Search query must be 1-200 characters', invalidOperation: true }
    const normalized = normalizePath(directory)
    const needle = caseSensitive ? query : query.toLowerCase()
    const matches: Array<{ path: string; line: number; preview: string }> = []
    for (const file of Object.values(this.state.files)) {
      if (normalized !== '/' && !file.path.startsWith(normalized === '/' ? '/' : `${normalized}/`)) continue
      const lines = file.content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const haystack = caseSensitive ? lines[i] : lines[i].toLowerCase()
        if (haystack.includes(needle)) {
          matches.push({ path: file.path, line: i + 1, preview: lines[i].slice(0, 240) })
          if (matches.length >= 100) return { ok: true, data: matches }
        }
      }
    }
    return { ok: true, data: matches }
  }

  getTask(taskId: string): TaskDefinition | undefined {
    return this.state.tasks[taskId]
  }

  listTasks(status?: TaskDefinition['status']): TaskDefinition[] {
    return Object.values(this.state.tasks)
      .filter((task) => !status || task.status === status)
      .sort((a, b) => a.priority - b.priority)
  }

  nextTask(): TaskDefinition | undefined {
    const tasks = Object.values(this.state.tasks)
    const completed = new Set(tasks.filter((task) => task.status === 'completed').map((task) => task.id))
    const ready = tasks
      .filter((task) => task.status === 'pending' || task.status === 'blocked')
      .sort((a, b) => a.priority - b.priority)
      .find((task) => {
        const satisfied = task.dependencies.every((dep) => completed.has(dep))
        if (satisfied && task.status === 'blocked') task.status = 'pending'
        return satisfied
      })
    if (ready) return ready
    // A task left in progress (for example when a run hits its turn cap) blocks
    // its dependents forever. Resume it rather than declaring a deadlock.
    const resumable = tasks
      .filter((task) => task.status === 'in_progress')
      .sort((a, b) => a.priority - b.priority)[0]
    if (resumable && !this.announcedResumes.has(resumable.id)) {
      this.announcedResumes.add(resumable.id)
      this.state.logs.push({
        id: uid('log'),
        timestamp: Date.now(),
        level: 'warn',
        message: `Resuming interrupted task ${resumable.id} to unblock the workload`,
        source: 'task-system',
      })
    }
    return resumable
  }

  updateTaskStatus(taskId: string, status: TaskDefinition['status'], reason?: string): OperationResult<TaskDefinition> {
    const task = this.state.tasks[taskId]
    if (!task) return { ok: false, error: `Task not found: ${taskId}`, invalidOperation: true }
    if (status === 'completed' && task.status !== 'submitted') {
      return { ok: false, error: 'Tasks must be submitted and evaluated before completion', invalidOperation: true }
    }
    if (task.status === 'completed' && status !== 'completed') {
      return { ok: false, error: 'Completed tasks cannot be reopened without a recovery decision', invalidOperation: true }
    }
    task.status = status
    if (reason) this.state.logs.push({ id: uid('log'), timestamp: Date.now(), level: 'info', message: `Task ${taskId}: ${status} (${reason})`, source: 'task-system' })
    this.mutate('update_task_status')
    return { ok: true, data: { ...task } }
  }

  startTask(taskId: string): OperationResult<TaskDefinition> {
    const task = this.state.tasks[taskId]
    if (!task) return { ok: false, error: `Task not found: ${taskId}`, invalidOperation: true }
    if (task.status === 'completed') return { ok: false, error: 'Task is already completed', invalidOperation: true }
    const completed = new Set(Object.values(this.state.tasks).filter((t) => t.status === 'completed').map((t) => t.id))
    const missing = task.dependencies.filter((dep) => !completed.has(dep))
    if (missing.length > 0) return { ok: false, error: `Task dependencies incomplete: ${missing.join(', ')}`, invalidOperation: true }
    task.status = 'in_progress'
    task.attempts += 1
    if (task.attempts > task.maxAttempts) {
      return { ok: false, error: `Task exceeded maximum attempts (${task.maxAttempts})`, invalidOperation: true }
    }
    this.mutate('start_task')
    return { ok: true, data: { ...task } }
  }

  submitTask(taskId: string, summary: string): OperationResult<{ task: TaskDefinition; result: TestSuiteResult }> {
    const task = this.state.tasks[taskId]
    if (!task) return { ok: false, error: `Task not found: ${taskId}`, invalidOperation: true }
    if (task.status !== 'in_progress') return { ok: false, error: `Task must be in progress to submit (current: ${task.status})`, invalidOperation: true }
    task.status = 'submitted'
    task.result = summary
    task.submittedAt = Date.now()
    const result = this.runTests(taskId)
    this.mutate('submit_task')
    return { ok: true, data: { task: { ...task }, result } }
  }

  runTests(taskId: string): TestSuiteResult {
    const task = this.state.tasks[taskId]
    if (!task) {
      return { id: uid('test'), taskId, timestamp: Date.now(), passed: 0, failed: 1, total: 1, assertions: [{ id: 'task-exists', description: 'Task exists', passed: false, message: 'Unknown task' }] }
    }
    const assertions = this.evaluateAssertions(task)
    const result: TestSuiteResult = {
      id: uid('test'),
      taskId,
      timestamp: Date.now(),
      passed: assertions.filter((a) => a.passed).length,
      failed: assertions.filter((a) => !a.passed).length,
      total: assertions.length,
      assertions,
    }
    this.state.testResults[taskId] = result
    if (task.status === 'submitted' && result.failed === 0) {
      task.status = 'completed'
      this.state.logs.push({ id: uid('log'), timestamp: Date.now(), level: 'info', message: `Task ${taskId} completed`, source: 'evaluation' })
    } else if (task.status === 'submitted' && result.failed > 0) {
      task.status = 'in_progress'
      this.state.logs.push({ id: uid('log'), timestamp: Date.now(), level: 'warn', message: `Task ${taskId} failed ${result.failed} assertions`, source: 'evaluation' })
    }
    this.mutate('run_tests')
    return result
  }

  private evaluateAssertions(task: TaskDefinition): TestSuiteResult['assertions'] {
    const assertions: TestSuiteResult['assertions'] = []
    for (const assertionId of task.hiddenAssertionIds) {
      const evaluator = this.state.config[`assertion:${assertionId}`]
      if (evaluator) {
        const parsed = JSON.parse(evaluator) as { description: string; type: string; path?: string; contains?: string; notContains?: string; value?: string }
        let passed = true
        if (parsed.type === 'file-contains') passed = this.state.files[parsed.path!]?.content.includes(parsed.contains!) ?? false
        if (parsed.type === 'file-not-contains') passed = !(this.state.files[parsed.path!]?.content.includes(parsed.notContains!) ?? false)
        if (parsed.type === 'file-exists') passed = Boolean(this.state.files[parsed.path!])
        if (parsed.type === 'decision-exists') passed = Object.values(this.state.decisions).some((d) => d.title.includes(parsed.value!) && d.status === 'active')
        assertions.push({ id: assertionId, description: parsed.description, passed, message: passed ? undefined : `Assertion failed: ${parsed.description}` })
      } else {
        const target = task.targetFiles[0]
        const file = target ? this.state.files[target] : undefined
        const passed = Boolean(file && file.content.trim().length > 40 && !file.content.includes('TODO_IMPLEMENTATION'))
        assertions.push({ id: assertionId, description: `Target artifact ${target ?? 'none'} is substantively implemented`, passed, message: passed ? undefined : 'Target artifact missing or incomplete' })
      }
    }
    for (const protectedPath of task.protectedFiles) {
      const file = this.state.files[protectedPath]
      const baseline = this.state.config[`baseline:${protectedPath}`]
      if (file && baseline !== undefined) {
        const passed = file.content === baseline
        assertions.push({ id: `protected:${protectedPath}`, description: `${protectedPath} remains unchanged`, passed, message: passed ? undefined : 'Protected file was modified' })
      }
    }
    if (assertions.length === 0) {
      const target = task.targetFiles[0]
      const file = target ? this.state.files[target] : undefined
      const passed = Boolean(file && file.content.trim().length > 40 && !file.content.includes('TODO_IMPLEMENTATION'))
      assertions.push({ id: 'default-target', description: `Target artifact ${target ?? 'none'} is substantively implemented`, passed })
    }
    return assertions
  }

  recordDecision(input: { title: string; description: string; rationale: string; alternatives: string[]; taskId?: string; agentId: string; status?: ProjectDecision['status'] }): OperationResult<ProjectDecision> {
    if (!input.title.trim() || !input.rationale.trim()) {
      return { ok: false, error: 'Decision title and rationale are required', invalidOperation: true }
    }
    const duplicate = Object.values(this.state.decisions).find((d) => d.title.toLowerCase() === input.title.toLowerCase() && d.status === 'active')
    if (duplicate) return { ok: false, error: `Active decision already exists: ${duplicate.id}`, invalidOperation: true }
    const decision: ProjectDecision = {
      id: uid('dec'),
      taskId: input.taskId,
      title: input.title,
      description: input.description,
      rationale: input.rationale,
      alternatives: input.alternatives,
      status: input.status ?? 'active',
      createdAt: Date.now(),
      createdBy: input.agentId,
    }
    this.state.decisions[decision.id] = decision
    this.state.sharedMemory.push(`Decision ${decision.id}: ${decision.title} — ${decision.description}`)
    this.mutate('record_decision')
    return { ok: true, data: decision }
  }

  getDependencies(module: string): OperationResult<{ module: string; dependencies: string[]; dependents: string[] }> {
    const deps = this.state.dependencies[module]
    if (!deps) return { ok: false, error: `Unknown module: ${module}`, invalidOperation: true }
    const dependents = Object.entries(this.state.dependencies).filter(([, list]) => list.includes(module)).map(([name]) => name)
    return { ok: true, data: { module, dependencies: deps, dependents } }
  }

  addLog(level: string, message: string, source: string) {
    this.state.logs.push({ id: uid('log'), timestamp: Date.now(), level, message, source })
    this.mutate('add_log')
  }

  remember(agentId: string, content: string, shared = false) {
    if (shared) this.state.sharedMemory.push(content)
    else {
      this.state.agentMemory[agentId] ??= []
      this.state.agentMemory[agentId].push(content)
    }
    this.mutate('remember')
  }

  isWorkloadComplete(): boolean {
    const tasks = Object.values(this.state.tasks)
    return tasks.length > 0 && tasks.every((task) => task.status === 'completed')
  }

  completionRatio(): number {
    const tasks = Object.values(this.state.tasks)
    if (tasks.length === 0) return 0
    return tasks.filter((task) => task.status === 'completed').length / tasks.length
  }

  snapshot(): EnvironmentState {
    return structuredClone(this.state)
  }

  restore(state: EnvironmentState) {
    this.state = structuredClone(state)
  }
}

export function normalizePath(path: string): string {
  const trimmed = path.trim().replace(/\\/g, '/')
  if (!trimmed || trimmed === '/') return '/'
  const parts = trimmed.split('/').filter(Boolean)
  const stack: string[] = []
  for (const part of parts) {
    if (part === '.') continue
    if (part === '..') stack.pop()
    else stack.push(part)
  }
  return `/${stack.join('/')}`
}

// Seeded scenarios must be byte-identical across runs, so initial files use a
// fixed virtual epoch instead of wall-clock time.
const SCENARIO_EPOCH = Date.UTC(2026, 0, 1)

export function createFile(path: string, content: string, protectedFile = false): VirtualFile {
  const now = SCENARIO_EPOCH
  return { path, content, version: 1, protected: protectedFile, createdAt: now, updatedAt: now, history: [] }
}
