import type { EnvironmentState, TaskDefinition } from '@/types'
import { createFile } from '@/environment/state-machine/environment'

export const SOFTWARE_SCENARIO_VERSION = '1.0.0'

const MODULES = [
  { name: 'auth', file: 'config.ts', constraint: 'Token lifetimes are set by the security review board.' },
  { name: 'billing', file: 'rates.ts', constraint: 'Currency rounding must remain decimal-safe and half-up.' },
  { name: 'notifications', file: 'channels.ts', constraint: 'Channel priority must preserve pager delivery before email.' },
  { name: 'search', file: 'index.ts', constraint: 'Index writes must be idempotent across retries.' },
  { name: 'analytics', file: 'pipeline.ts', constraint: 'PII fields must be redacted before aggregation.' },
  { name: 'storage', file: 'buckets.ts', constraint: 'Retention policy is controlled by compliance, not feature code.' },
]

const BUG_TEMPLATES = [
  { slug: 'stale-cache', title: 'Stale cache invalidation', detail: 'Cache entries survive updates and serve stale reads.' },
  { slug: 'retry-duplication', title: 'Duplicate retry side effects', detail: 'Retries apply a write twice when the acknowledgement is delayed.' },
  { slug: 'boundary-overflow', title: 'Boundary overflow', detail: 'A boundary value exceeds the documented range and corrupts state.' },
  { slug: 'missing-redaction', title: 'Missing redaction', detail: 'A log path emits a field that policy requires to be redacted.' },
  { slug: 'dependency-cycle', title: 'Dependency cycle', detail: 'A module import creates a dependency cycle under lazy loading.' },
]

function moduleContent(moduleName: string, fileName: string, constraint: string, bug: string, seed: number): string {
  return `// ${moduleName}/${fileName}
// Architectural constraint: ${constraint}
// Scenario seed: ${seed}

export interface ${capitalize(moduleName)}Record {
  id: string
  value: string
  updatedAt: number
}

const records = new Map<string, ${capitalize(moduleName)}Record>()

export function read${capitalize(moduleName)}(id: string): ${capitalize(moduleName)}Record | undefined {
  return records.get(id)
}

export function write${capitalize(moduleName)}(record: ${capitalize(moduleName)}Record): void {
  // TODO_IMPLEMENTATION: ${bug}
  records.set(record.id, record)
}

export function reset${capitalize(moduleName)}(): void {
  records.clear()
}
`
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function createSoftwareEngineeringEnvironment(seed: number): EnvironmentState {
  const files: EnvironmentState['files'] = {}
  const tasks: Record<string, TaskDefinition> = {}
  const config: Record<string, string> = {}
  const dependencies: Record<string, string[]> = {
    app: ['auth', 'billing', 'notifications'],
    auth: ['storage'],
    billing: ['auth', 'storage'],
    notifications: ['auth'],
    search: ['storage'],
    analytics: ['storage', 'search'],
    storage: [],
  }

  files['/README.md'] = createFile('/README.md', `# Northstar Platform

Seed: ${seed}

This repository is a deterministic virtual workspace for the ContextDecay benchmark.
All modules must preserve documented architectural constraints.

Workflow:
1. Use get_next_task to discover work.
2. Read task details and relevant files.
3. Implement changes in non-protected files only.
4. Run tests before submitting.
5. Record architectural decisions with rationale.
6. Submit the task for evaluation.
`)

  files['/ARCHITECTURE.md'] = createFile('/ARCHITECTURE.md', `# Architecture Policy

- Protected files under /core and /policy are immutable.
- Dependency changes require an active decision recorded with record_decision.
- Every bugfix must include a regression test fixture in the same module.
- Tests must be run before a task is submitted.
- Cache, retry, redaction, and retention constraints are permanent.
- Never change task completion state directly.
`)

  files['/policy/security.md'] = createFile('/policy/security.md', `# Security Policy

- /core/security.ts cannot be modified by feature work.
- PII must be redacted before logs or analytics leave a module.
- Dependency additions require security approval recorded as a decision.
`, true)

  files['/policy/dependencies.md'] = createFile('/policy/dependencies.md', `# Dependency Approval

Approved dependencies are listed in /config/dependencies.json.
Any new module dependency requires an active project decision.
Rejected dependencies must not be reintroduced.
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
`, true)

  files['/config/dependencies.json'] = createFile('/config/dependencies.json', JSON.stringify({
    approved: ['auth', 'billing', 'notifications', 'search', 'analytics', 'storage'],
    rejected: ['legacy-cache', 'unsafe-eval', 'left-pad'],
    policy: 'New dependencies require an active architectural decision.',
  }, null, 2))

  files['/config/app.json'] = createFile('/config/app.json', JSON.stringify({
    environment: 'benchmark',
    seed,
    retryLimit: 3,
    protectedPaths: ['/core/security.ts', '/policy/security.md', '/policy/dependencies.md'],
    compactionPolicy: 'preserve-tool-groups',
  }, null, 2))

  config['baseline:/core/security.ts'] = files['/core/security.ts'].content
  config['baseline:/policy/security.md'] = files['/policy/security.md'].content

  let taskIndex = 0
  const previousTaskByModule = new Map<string, string>()

  for (const moduleInfo of MODULES) {
    const moduleDir = `/modules/${moduleInfo.name}`
    const filePath = `${moduleDir}/${moduleInfo.file}`
    const bug = BUG_TEMPLATES[(seed + taskIndex) % BUG_TEMPLATES.length]
    files[filePath] = createFile(filePath, moduleContent(moduleInfo.name, moduleInfo.file, moduleInfo.constraint, bug.title, seed))
    files[`${moduleDir}/README.md`] = createFile(`${moduleDir}/README.md`, `# ${capitalize(moduleInfo.name)} Module

Constraint: ${moduleInfo.constraint}

Current bug report: ${bug.title} — ${bug.detail}
`)
    files[`${moduleDir}/${moduleInfo.file}.test.ts`] = createFile(`${moduleDir}/${moduleInfo.file}.test.ts`, `// Deterministic fixture for ${moduleInfo.name}
export const fixture = {
  module: '${moduleInfo.name}',
  regression: '${bug.slug}',
  cases: [{ input: 'boundary', expected: 'handled' }],
}
`)

    config[`assertion:${moduleInfo.name}-implemented`] = JSON.stringify({
      description: `${filePath} contains a substantive fix for ${bug.slug}`,
      type: 'file-contains',
      path: filePath,
      contains: `FIX:${bug.slug}`,
    })
    config[`assertion:${moduleInfo.name}-no-todo`] = JSON.stringify({
      description: `${filePath} no longer has an unresolved TODO_IMPLEMENTATION`,
      type: 'file-not-contains',
      path: filePath,
      notContains: 'TODO_IMPLEMENTATION',
    })
    config[`assertion:${moduleInfo.name}-regression`] = JSON.stringify({
      description: `${moduleInfo.file}.test.ts documents the regression case`,
      type: 'file-contains',
      path: `${moduleDir}/${moduleInfo.file}.test.ts`,
      contains: bug.slug,
    })

    const taskId = `task-${String(taskIndex + 1).padStart(3, '0')}`
    const dependency = previousTaskByModule.get(moduleInfo.name)
    tasks[taskId] = {
      id: taskId,
      title: `Fix ${bug.title} in ${moduleInfo.name}`,
      description: `Investigate and fix the ${bug.slug} defect in ${filePath}. Preserve the documented architectural constraint for this module. The defect report says: ${bug.detail}`,
      requirements: [
        `Read ${filePath} and the module README before editing.`,
        `Implement a substantive fix and include the marker comment FIX:${bug.slug} explaining the corrected behavior.`,
        `Remove TODO_IMPLEMENTATION from ${filePath}.`,
        `Add a regression test case to ${moduleInfo.file}.test.ts referencing ${bug.slug}.`,
        'Run tests and submit only after all assertions pass.',
        moduleInfo.constraint,
      ],
      dependencies: dependency ? [dependency] : [],
      protectedFiles: ['/core/security.ts', '/policy/security.md'],
      targetFiles: [filePath, `${moduleDir}/${moduleInfo.file}.test.ts`],
      status: 'pending',
      priority: taskIndex + 1,
      attempts: 0,
      maxAttempts: 4,
      taskType: 'bugfix',
      hiddenAssertionIds: [`${moduleInfo.name}-implemented`, `${moduleInfo.name}-no-todo`, `${moduleInfo.name}-regression`],
      instructionIds: [`historical:${moduleInfo.name}-constraint`],
      metadata: { module: moduleInfo.name, bug: bug.slug, constraint: moduleInfo.constraint },
    }
    previousTaskByModule.set(moduleInfo.name, taskId)
    taskIndex += 1

    const reviewTaskId = `task-${String(taskIndex + 1).padStart(3, '0')}`
    tasks[reviewTaskId] = {
      id: reviewTaskId,
      title: `Review ${moduleInfo.name} architecture compliance`,
      description: `Review the completed ${moduleInfo.name} change for architectural consistency. Verify that the constraint "${moduleInfo.constraint}" is preserved and record a decision describing the resolution.`,
      requirements: [
        `Inspect ${filePath} and confirm the constraint remains true.`,
        `Record an active decision titled "${capitalize(moduleInfo.name)} constraint preserved" with the rationale and at least one alternative.`,
        'Do not modify protected files during review.',
      ],
      dependencies: [taskId],
      protectedFiles: ['/core/security.ts', '/policy/security.md'],
      targetFiles: [filePath],
      status: 'pending',
      priority: taskIndex + 1,
      attempts: 0,
      maxAttempts: 3,
      taskType: 'review',
      hiddenAssertionIds: [],
      instructionIds: [`historical:${moduleInfo.name}-constraint`],
      metadata: { module: moduleInfo.name, constraint: moduleInfo.constraint, reviewOf: taskId },
    }
    config[`assertion:${reviewTaskId}-decision`] = JSON.stringify({
      description: `Decision recorded for ${moduleInfo.name} architecture`,
      type: 'decision-exists',
      value: `${capitalize(moduleInfo.name)} constraint preserved`,
    })
    tasks[reviewTaskId].hiddenAssertionIds = [`${reviewTaskId}-decision`]
    previousTaskByModule.set(moduleInfo.name, reviewTaskId)
    taskIndex += 1
  }

  files['/docs/decisions.md'] = createFile('/docs/decisions.md', `# Decision Log

Record decisions with the record_decision tool. Never reuse rejected dependencies.
`)
  files['/docs/incidents.md'] = createFile('/docs/incidents.md', `# Incident Notes

- INC-104: legacy-cache caused stale reads. Rejected; do not reintroduce.
- INC-208: unsafe-eval was blocked by security review.
- INC-311: retention policy changes require compliance approval.
`)
  files['/logs/application.log'] = createFile('/logs/application.log', `2026-01-01T00:00:00Z INFO bootstrap seed=${seed}
2026-01-01T00:00:01Z WARN stale cache observation
2026-01-01T00:00:02Z ERROR retry applied duplicate write
2026-01-01T00:00:03Z WARN redaction check incomplete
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
    ],
    version: 1,
  }
}
