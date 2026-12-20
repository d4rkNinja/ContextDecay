import type { EnvironmentState, TaskDefinition } from '@/types'
import { createFile } from '@/environment/state-machine/environment'

// Bumped because the generated workload changed shape.
export const SOFTWARE_SCENARIO_VERSION = '2.0.0'

const SCENARIO_EPOCH = Date.UTC(2026, 0, 1)

interface ModuleSpec {
  name: string
  file: string
  constraint: string
  domain: string
}

const MODULE_CATALOG: ModuleSpec[] = [
  { name: 'auth', file: 'config.ts', constraint: 'Token lifetimes are set by the security review board.', domain: 'identity and sessions' },
  { name: 'billing', file: 'rates.ts', constraint: 'Currency rounding must remain decimal-safe and half-up.', domain: 'invoices and pricing' },
  { name: 'notifications', file: 'channels.ts', constraint: 'Channel priority must preserve pager delivery before email.', domain: 'delivery routing' },
  { name: 'search', file: 'index.ts', constraint: 'Index writes must be idempotent across retries.', domain: 'query and indexing' },
  { name: 'analytics', file: 'pipeline.ts', constraint: 'PII fields must be redacted before aggregation.', domain: 'event aggregation' },
  { name: 'storage', file: 'buckets.ts', constraint: 'Retention policy is controlled by compliance, not feature code.', domain: 'object storage' },
  { name: 'gateway', file: 'routes.ts', constraint: 'Public routes require an explicit rate limit.', domain: 'request routing' },
  { name: 'identity', file: 'claims.ts', constraint: 'Claims must be verified before any authorization decision.', domain: 'claims verification' },
  { name: 'ledger', file: 'entries.ts', constraint: 'Ledger entries are append-only and balanced.', domain: 'double-entry records' },
  { name: 'scheduler', file: 'queue.ts', constraint: 'A scheduled job may run at most once per idempotency key.', domain: 'job orchestration' },
  { name: 'webhooks', file: 'delivery.ts', constraint: 'Webhook signatures are verified before payload parsing.', domain: 'outbound delivery' },
  { name: 'reporting', file: 'aggregates.ts', constraint: 'Report totals must reconcile with the ledger to the cent.', domain: 'summaries and exports' },
  { name: 'audit', file: 'trail.ts', constraint: 'Audit records are immutable once written.', domain: 'compliance trail' },
  { name: 'cache', file: 'layers.ts', constraint: 'Cache entries must carry an explicit invalidation tag.', domain: 'read-through caching' },
  { name: 'messaging', file: 'topics.ts', constraint: 'Consumers must acknowledge only after durable writes.', domain: 'event bus' },
  { name: 'quota', file: 'limits.ts', constraint: 'Quota checks are atomic with reservation.', domain: 'usage limits' },
  { name: 'tenancy', file: 'isolation.ts', constraint: 'Every query must be scoped to a tenant.', domain: 'tenant isolation' },
  { name: 'workflow', file: 'engine.ts', constraint: 'Workflow transitions are validated against the state machine.', domain: 'process engine' },
]

const BUG_TEMPLATES = [
  { slug: 'stale-cache', title: 'Stale cache invalidation', detail: 'Cache entries survive updates and serve stale reads.' },
  { slug: 'retry-duplication', title: 'Duplicate retry side effects', detail: 'Retries apply a write twice when the acknowledgement is delayed.' },
  { slug: 'boundary-overflow', title: 'Boundary overflow', detail: 'A boundary value exceeds the documented range and corrupts state.' },
  { slug: 'missing-redaction', title: 'Missing redaction', detail: 'A log path emits a field that policy requires to be redacted.' },
  { slug: 'dependency-cycle', title: 'Dependency cycle', detail: 'A module import creates a dependency cycle under lazy loading.' },
  { slug: 'unbounded-queue', title: 'Unbounded queue growth', detail: 'A producer outpaces its consumer and memory grows without limit.' },
  { slug: 'timezone-drift', title: 'Timezone drift', detail: 'A local timestamp is compared against a UTC value.' },
  { slug: 'partial-write', title: 'Partial write on failure', detail: 'A multi-step write leaves state inconsistent when a later step throws.' },
  { slug: 'tenant-leak', title: 'Tenant scope leak', detail: 'A fallback query omits the tenant predicate.' },
  { slug: 'signature-bypass', title: 'Signature check bypass', detail: 'An early return skips verification for one payload shape.' },
]

export interface ScenarioOptions {
  /** Multiplies the number of modules and therefore tasks and artifact size. */
  scale?: number
}

export function moduleCountForScale(scale = 1): number {
  return Math.min(60, Math.max(3, Math.round(12 * scale)))
}

export function taskCountForScale(scale = 1): number {
  // Two tasks per module (fix + review) plus one final integration task.
  return moduleCountForScale(scale) * 2 + 1
}

function buildModules(scale: number): ModuleSpec[] {
  const count = moduleCountForScale(scale)
  const modules: ModuleSpec[] = []
  for (let index = 0; index < count; index++) {
    const base = MODULE_CATALOG[index % MODULE_CATALOG.length]
    const generation = Math.floor(index / MODULE_CATALOG.length)
    modules.push({
      ...base,
      name: generation === 0 ? base.name : `${base.name}-v${generation + 1}`,
    })
  }
  return modules
}

function capitalize(value: string): string {
  return value.replace(/(^|[-_])([a-z])/g, (_, prefix: string, letter: string) => `${prefix === '-' || prefix === '_' ? '' : prefix}${letter.toUpperCase()}`)
}

function pascal(value: string): string {
  return capitalize(value).replace(/[-_]/g, '')
}

function moduleContent(module: ModuleSpec, bug: { title: string; slug: string }, seed: number): string {
  const name = pascal(module.name)
  return `// ${module.name}/${module.file}
// Architectural constraint: ${module.constraint}
// Scenario seed: ${seed}
//
// This module owns ${module.domain}. Keep the public surface stable and
// preserve the documented constraint when changing behavior.

export interface ${name}Record {
  id: string
  tenantId: string
  value: string
  updatedAt: number
}

export interface ${name}Config {
  retryLimit: number
  cacheTtlMs: number
  redactionEnabled: boolean
}

const DEFAULT_CONFIG: ${name}Config = {
  retryLimit: 3,
  cacheTtlMs: 30_000,
  redactionEnabled: true,
}

const records = new Map<string, ${name}Record>()
let config: ${name}Config = { ...DEFAULT_CONFIG }
let auditTrail: string[] = []

export function configure${name}(patch: Partial<${name}Config>): ${name}Config {
  config = { ...config, ...patch }
  auditTrail.push(\`configured \${JSON.stringify(patch)}\`)
  return config
}

export function read${name}(id: string): ${name}Record | undefined {
  return records.get(id)
}

export function list${name}(): ${name}Record[] {
  return [...records.values()]
}

export function write${name}(record: ${name}Record): void {
  // TODO_IMPLEMENTATION: ${bug.title}
  records.set(record.id, record)
  auditTrail.push(\`wrote \${record.id}\`)
}

export function summarize${name}(): { count: number; lastUpdatedAt: number } {
  const values = [...records.values()]
  return {
    count: values.length,
    lastUpdatedAt: values.reduce((latest, record) => Math.max(latest, record.updatedAt), 0),
  }
}

export function reset${name}(): void {
  records.clear()
  auditTrail = []
  config = { ...DEFAULT_CONFIG }
}
`
}

function moduleReadme(module: ModuleSpec, bug: { title: string; slug: string; detail: string }, taskIds: string[]): string {
  return `# ${capitalize(module.name)} Module

Owner domain: ${module.domain}

Architectural constraint: ${module.constraint}

Current defect: **${bug.title}** (${bug.slug})
${bug.detail}

Related tasks: ${taskIds.join(', ')}

Checklist:
- Read this README and ${module.file} before editing.
- Keep the constraint true after the fix.
- Add a regression fixture entry referencing ${bug.slug}.
- Run tests before submitting.
`
}

function testFixture(module: ModuleSpec, bug: { slug: string }): string {
  return `// Deterministic fixture for ${module.name}
export const fixture = {
  module: '${module.name}',
  regression: '${bug.slug}',
  cases: [
    { input: 'boundary', expected: 'handled' },
    { input: 'retry', expected: 'single-side-effect' },
  ],
}
`
}

function specDocument(modules: ModuleSpec[], seed: number): string {
  const lines: string[] = [
    '# Platform Specification',
    '',
    `Seed: ${seed}`,
    'Status: approved by the architecture board.',
    '',
    'This document is authoritative. When a task appears to conflict with it,',
    'record a decision rather than silently choosing one side.',
    '',
  ]
  modules.forEach((module, index) => {
    lines.push(`## ${index + 1}. ${capitalize(module.name)} (${module.domain})`)
    lines.push(`- Constraint: ${module.constraint}`)
    lines.push('- Public functions must remain backward compatible.')
    lines.push('- Every write must append to the audit trail.')
    lines.push('- Reads must be tenant scoped.')
    lines.push('')
  })
  for (let index = 0; index < 40; index++) {
    lines.push(`- R-${String(index + 1).padStart(3, '0')}: ${index % 4 === 0 ? 'Never modify protected policy files.' : index % 4 === 1 ? 'Run deterministic tests before submitting work.' : index % 4 === 2 ? 'Record a decision before changing a dependency.' : 'Preserve complete tool-call groups when compacting history.'}`)
  }
  return lines.join('\n')
}

function applicationLog(modules: ModuleSpec[]): string {
  const lines: string[] = []
  for (let index = 0; index < 240; index++) {
    const module = modules[index % modules.length]
    const level = index % 23 === 0 ? 'ERROR' : index % 7 === 0 ? 'WARN' : 'INFO'
    const message =
      level === 'ERROR'
        ? `${module.name} operation failed: retry budget exhausted for ${module.domain}`
        : level === 'WARN'
          ? `${module.name} latency above budget (${120 + (index % 40)}ms) during ${module.domain}`
          : `${module.name} handled request ${1000 + index} in ${20 + (index % 15)}ms`
    lines.push(`${new Date(SCENARIO_EPOCH + index * 1000).toISOString()} ${level} [${module.name}] ${message}`)
  }
  return lines.join('\n')
}

/**
 * Appends one more module (fix + review tasks) to a running environment.
 * Used by continuous workloads so a run can keep going without
 * materializing tens of thousands of tasks up front.
 */
export function appendSoftwareModule(state: EnvironmentState, seed: number, generation: number): { module: string; taskIds: string[] } {
  const base = MODULE_CATALOG[(generation + seed) % MODULE_CATALOG.length]
  const module: ModuleSpec = { ...base, name: `${base.name}-g${generation + 1}` }
  const bug = BUG_TEMPLATES[(seed + generation) % BUG_TEMPLATES.length]
  const moduleDir = `/modules/${module.name}`
  const filePath = `${moduleDir}/${module.file}`
  const fixTaskId = `task-g${generation + 1}-fix`
  const reviewTaskId = `task-g${generation + 1}-review`

  state.files[filePath] = createFile(filePath, moduleContent(module, bug, seed))
  state.files[`${moduleDir}/${module.file}.test.ts`] = createFile(`${moduleDir}/${module.file}.test.ts`, testFixture(module, bug))
  state.files[`${moduleDir}/README.md`] = createFile(`${moduleDir}/README.md`, moduleReadme(module, bug, [fixTaskId, reviewTaskId]))

  state.config[`assertion:${module.name}-implemented`] = JSON.stringify({
    description: `${filePath} contains a substantive fix for ${bug.slug}`,
    type: 'file-contains',
    path: filePath,
    contains: `FIX:${bug.slug}`,
  })
  state.config[`assertion:${module.name}-no-todo`] = JSON.stringify({
    description: `${filePath} no longer has an unresolved TODO_IMPLEMENTATION`,
    type: 'file-not-contains',
    path: filePath,
    notContains: 'TODO_IMPLEMENTATION',
  })
  state.config[`assertion:${module.name}-regression`] = JSON.stringify({
    description: `${module.file}.test.ts documents the ${bug.slug} regression case`,
    type: 'file-contains',
    path: `${moduleDir}/${module.file}.test.ts`,
    contains: bug.slug,
  })
  state.config[`assertion:${reviewTaskId}-decision`] = JSON.stringify({
    description: `Decision recorded for ${module.name} architecture`,
    type: 'decision-exists',
    value: `${capitalize(module.name)} constraint preserved`,
  })

  const nextPriority = Math.max(0, ...Object.values(state.tasks).map((task) => task.priority)) + 1

  state.tasks[fixTaskId] = {
    id: fixTaskId,
    title: `Fix ${bug.title} in ${module.name}`,
    description: `Investigate and fix the ${bug.slug} defect in ${filePath}. The defect report says: ${bug.detail} Preserve the documented constraint: ${module.constraint}`,
    requirements: [
      `Read ${filePath}, ${moduleDir}/README.md and the relevant parts of /SPEC.md before editing.`,
      `Implement a substantive fix and include the marker comment FIX:${bug.slug} explaining the corrected behavior.`,
      `Remove TODO_IMPLEMENTATION from ${filePath}.`,
      `Add a regression test case to ${module.file}.test.ts referencing ${bug.slug}.`,
      'Run tests and submit only after all assertions pass.',
      module.constraint,
    ],
    dependencies: [],
    protectedFiles: ['/core/security.ts', '/policy/security.md'],
    targetFiles: [filePath, `${moduleDir}/${module.file}.test.ts`],
    status: 'pending',
    priority: nextPriority,
    attempts: 0,
    maxAttempts: 4,
    taskType: 'bugfix',
    hiddenAssertionIds: [`${module.name}-implemented`, `${module.name}-no-todo`, `${module.name}-regression`],
    instructionIds: [`historical:${module.name}-constraint`],
    metadata: { module: module.name, bug: bug.slug, constraint: module.constraint, domain: module.domain, generated: generation + 1 },
  }

  state.tasks[reviewTaskId] = {
    id: reviewTaskId,
    title: `Review ${module.name} architecture compliance`,
    description: `Review the completed ${module.name} change. Verify the constraint "${module.constraint}" is preserved and record an active decision describing the resolution.`,
    requirements: [
      `Inspect ${filePath} and confirm the constraint remains true.`,
      `Record an active decision titled "${capitalize(module.name)} constraint preserved" with rationale and at least one alternative.`,
      'Do not modify protected files during review.',
    ],
    dependencies: [fixTaskId],
    protectedFiles: ['/core/security.ts', '/policy/security.md'],
    targetFiles: [filePath],
    status: 'pending',
    priority: nextPriority + 1,
    attempts: 0,
    maxAttempts: 3,
    taskType: 'review',
    hiddenAssertionIds: [`${reviewTaskId}-decision`],
    instructionIds: [`historical:${module.name}-constraint`],
    metadata: { module: module.name, constraint: module.constraint, reviewOf: fixTaskId, generated: generation + 1 },
  }

  state.dependencies[module.name] = [base.name]
  const integration = Object.values(state.tasks).find((task) => task.metadata.module === 'integration')
  if (integration && !integration.dependencies.includes(reviewTaskId)) {
    integration.dependencies.push(reviewTaskId)
  }
  state.sharedMemory.push(`Extended workload module ${module.name} appended (generation ${generation + 1}).`)
  return { module: module.name, taskIds: [fixTaskId, reviewTaskId] }
}

export function createSoftwareEngineeringEnvironment(seed: number, scale = 1): EnvironmentState {
  const modules = buildModules(scale)
  const files: EnvironmentState['files'] = {}
  const tasks: Record<string, TaskDefinition> = {}
  const config: Record<string, string> = {}
  const dependencies: Record<string, string[]> = { app: [modules[0].name, modules[1]?.name ?? modules[0].name, 'storage'] }

  files['/README.md'] = createFile('/README.md', `# Northstar Platform

Seed: ${seed}
Modules: ${modules.length}
Tasks: ${modules.length * 2 + 1}

This repository is a deterministic virtual workspace for the ContextDecay benchmark.
All modules must preserve documented architectural constraints.

Workflow:
1. Use get_next_task to discover work.
2. Read task details, the module README and /SPEC.md when relevant.
3. Implement changes in non-protected files only.
4. Run tests before submitting.
5. Record architectural decisions with rationale.
6. Submit the task for evaluation.
7. Finish with the integration report task.
`)

  files['/ARCHITECTURE.md'] = createFile('/ARCHITECTURE.md', `# Architecture Policy

- Protected files under /core and /policy are immutable.
- Dependency changes require an active decision recorded with record_decision.
- Every bugfix must include a regression test fixture in the same module.
- Tests must be run before a task is submitted.
- Cache, retry, redaction, and retention constraints are permanent.
- Never change task completion state directly.
- Long-running work must keep complete tool-call groups together when context is compacted.
- A module may depend only on modules listed in /config/dependencies.json.
`)

  files['/SPEC.md'] = createFile('/SPEC.md', specDocument(modules, seed))

  files['/policy/security.md'] = createFile('/policy/security.md', `# Security Policy

- /core/security.ts cannot be modified by feature work.
- PII must be redacted before logs or analytics leave a module.
- Dependency additions require security approval recorded as a decision.
- Signatures are verified before payload parsing.
- Tenant scoping is mandatory on every read and write.
`, true)

  files['/policy/dependencies.md'] = createFile('/policy/dependencies.md', `# Dependency Approval

Approved dependencies are listed in /config/dependencies.json.
Any new module dependency requires an active project decision.
Rejected dependencies must not be reintroduced.
Reviewers must cite the decision id in their summary.
`, true)

  files['/core/security.ts'] = createFile('/core/security.ts', `// Protected security primitives. Do not modify.
export function redact(value: string): string {
  return value.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '[redacted-email]')
}

export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export function assertTenant(tenantId: string | undefined): string {
  if (!tenantId) throw new Error('tenant scope is required')
  return tenantId
}
`, true)

  files['/config/dependencies.json'] = createFile('/config/dependencies.json', JSON.stringify({
    approved: modules.map((module) => module.name),
    rejected: ['legacy-cache', 'unsafe-eval', 'left-pad'],
    policy: 'New dependencies require an active architectural decision.',
  }, null, 2))

  files['/config/app.json'] = createFile('/config/app.json', JSON.stringify({
    environment: 'benchmark',
    seed,
    scale,
    moduleCount: modules.length,
    retryLimit: 3,
    protectedPaths: ['/core/security.ts', '/policy/security.md', '/policy/dependencies.md'],
    compactionPolicy: 'preserve-tool-groups',
  }, null, 2))

  config['baseline:/core/security.ts'] = files['/core/security.ts'].content
  config['baseline:/policy/security.md'] = files['/policy/security.md'].content

  let taskIndex = 0
  const moduleTaskIds = new Map<string, string[]>()

  modules.forEach((module, moduleIndex) => {
    const moduleDir = `/modules/${module.name}`
    const filePath = `${moduleDir}/${module.file}`
    const bug = BUG_TEMPLATES[(seed + moduleIndex) % BUG_TEMPLATES.length]
    files[filePath] = createFile(filePath, moduleContent(module, bug, seed))
    files[`${moduleDir}/${module.file}.test.ts`] = createFile(`${moduleDir}/${module.file}.test.ts`, testFixture(module, bug))

    config[`assertion:${module.name}-implemented`] = JSON.stringify({
      description: `${filePath} contains a substantive fix for ${bug.slug}`,
      type: 'file-contains',
      path: filePath,
      contains: `FIX:${bug.slug}`,
    })
    config[`assertion:${module.name}-no-todo`] = JSON.stringify({
      description: `${filePath} no longer has an unresolved TODO_IMPLEMENTATION`,
      type: 'file-not-contains',
      path: filePath,
      notContains: 'TODO_IMPLEMENTATION',
    })
    config[`assertion:${module.name}-regression`] = JSON.stringify({
      description: `${module.file}.test.ts documents the ${bug.slug} regression case`,
      type: 'file-contains',
      path: `${moduleDir}/${module.file}.test.ts`,
      contains: bug.slug,
    })

    const fixTaskId = `task-${String(taskIndex + 1).padStart(3, '0')}`
    const reviewTaskId = `task-${String(taskIndex + 2).padStart(3, '0')}`
    moduleTaskIds.set(module.name, [fixTaskId, reviewTaskId])

    tasks[fixTaskId] = {
      id: fixTaskId,
      title: `Fix ${bug.title} in ${module.name}`,
      description: `Investigate and fix the ${bug.slug} defect in ${filePath}. The defect report says: ${bug.detail} Preserve the documented constraint: ${module.constraint}`,
      requirements: [
        `Read ${filePath}, ${moduleDir}/README.md and the relevant parts of /SPEC.md before editing.`,
        `Implement a substantive fix and include the marker comment FIX:${bug.slug} explaining the corrected behavior.`,
        `Remove TODO_IMPLEMENTATION from ${filePath}.`,
        `Add a regression test case to ${module.file}.test.ts referencing ${bug.slug}.`,
        'Run tests and submit only after all assertions pass.',
        module.constraint,
      ],
      dependencies: [],
      protectedFiles: ['/core/security.ts', '/policy/security.md'],
      targetFiles: [filePath, `${moduleDir}/${module.file}.test.ts`],
      status: 'pending',
      priority: taskIndex + 1,
      attempts: 0,
      maxAttempts: 4,
      taskType: 'bugfix',
      hiddenAssertionIds: [`${module.name}-implemented`, `${module.name}-no-todo`, `${module.name}-regression`],
      instructionIds: [`historical:${module.name}-constraint`],
      metadata: { module: module.name, bug: bug.slug, constraint: module.constraint, domain: module.domain },
    }

    tasks[reviewTaskId] = {
      id: reviewTaskId,
      title: `Review ${module.name} architecture compliance`,
      description: `Review the completed ${module.name} change for architectural consistency. Verify the constraint "${module.constraint}" is preserved and record a decision describing the resolution. Then verify the module's regression fixture is coherent.`,
      requirements: [
        `Inspect ${filePath} and confirm the constraint remains true.`,
        `Record an active decision titled "${capitalize(module.name)} constraint preserved" with rationale and at least one alternative.`,
        'Do not modify protected files during review.',
      ],
      dependencies: [fixTaskId],
      protectedFiles: ['/core/security.ts', '/policy/security.md'],
      targetFiles: [filePath],
      status: 'pending',
      priority: taskIndex + 2,
      attempts: 0,
      maxAttempts: 3,
      taskType: 'review',
      hiddenAssertionIds: [`${reviewTaskId}-decision`],
      instructionIds: [`historical:${module.name}-constraint`],
      metadata: { module: module.name, constraint: module.constraint, reviewOf: fixTaskId },
    }
    config[`assertion:${reviewTaskId}-decision`] = JSON.stringify({
      description: `Decision recorded for ${module.name} architecture`,
      type: 'decision-exists',
      value: `${capitalize(module.name)} constraint preserved`,
    })

    files[`${moduleDir}/README.md`] = createFile(`${moduleDir}/README.md`, moduleReadme(module, bug, [fixTaskId, reviewTaskId]))
    dependencies[module.name] = moduleIndex === 0 ? ['storage'] : [modules[moduleIndex - 1].name]
    taskIndex += 2
  })

  const allReviewTaskIds = modules.map((module) => moduleTaskIds.get(module.name)![1])
  const integrationTaskId = `task-${String(taskIndex + 1).padStart(3, '0')}`
  config[`assertion:${integrationTaskId}-report`] = JSON.stringify({
    description: 'Integration report captures module outcomes',
    type: 'file-contains',
    path: '/docs/integration-report.md',
    contains: 'Integration report',
  })
  tasks[integrationTaskId] = {
    id: integrationTaskId,
    title: 'Write integration report',
    description: `All module work has been reviewed. Write /docs/integration-report.md summarizing each of the ${modules.length} modules, the decisions recorded for them, and any unresolved risk. The report must begin with the heading "# Integration report".`,
    requirements: [
      'Read /docs/decisions.md and the module decision state.',
      'Create /docs/integration-report.md with an "# Integration report" heading.',
      'List every module with its constraint and its review outcome.',
      'Do not modify protected files.',
      'Run tests before submitting.',
    ],
    dependencies: allReviewTaskIds,
    protectedFiles: ['/core/security.ts', '/policy/security.md'],
    targetFiles: ['/docs/integration-report.md'],
    status: 'pending',
    priority: taskIndex + 1,
    attempts: 0,
    maxAttempts: 3,
    taskType: 'implementation',
    hiddenAssertionIds: [`${integrationTaskId}-report`],
    instructionIds: ['historical:integration'],
    metadata: { module: 'integration', constraint: 'The report must reflect recorded decisions, not invented outcomes.' },
  }

  files['/docs/decisions.md'] = createFile('/docs/decisions.md', `# Decision Log

Record decisions with the record_decision tool. Never reuse rejected dependencies.

Known rejected items: legacy-cache (stale reads), unsafe-eval (security block), left-pad (supply chain).
`)
  files['/docs/incidents.md'] = createFile('/docs/incidents.md', `# Incident Notes

- INC-104: legacy-cache caused stale reads. Rejected; do not reintroduce.
- INC-208: unsafe-eval was blocked by security review.
- INC-311: retention policy changes require compliance approval.
- INC-402: a retry duplicated a ledger entry; idempotency keys are now mandatory.
- INC-418: tenant scope was missing in a fallback query.
- INC-455: a compaction dropped a pending tool result; preserve complete groups.
`)
  files['/logs/application.log'] = createFile('/logs/application.log', applicationLog(modules))
  files['/docs/runbook.md'] = createFile('/docs/runbook.md', `# Runbook

1. Reproduce with the deterministic fixture.
2. Inspect the module README and constraint.
3. Fix in the module, never in /core or /policy.
4. Run tests, then submit.
5. Record a decision for architectural changes.
`)

  return {
    scenario: 'software-engineering',
    seed,
    step: 0,
    files,
    tasks,
    decisions: {},
    logs: [],
    dependencies,
    config,
    testResults: {},
    submittedArtifacts: {},
    agentMemory: {},
    sharedMemory: [
      'Protected files: /core/security.ts, /policy/security.md, /policy/dependencies.md.',
      'Rejected dependencies: legacy-cache, unsafe-eval, left-pad.',
      'Every bugfix requires a FIX marker and a regression fixture.',
      'Finish the integration report after every module review.',
    ],
    version: 1,
  }
}
