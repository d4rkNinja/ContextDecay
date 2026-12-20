import type { EnvironmentState, ScenarioId, TaskDefinition } from '@/types'
import { appendSoftwareModule, createSoftwareEngineeringEnvironment, moduleCountForScale, taskCountForScale, SOFTWARE_SCENARIO_VERSION } from './software-engineering'
import { createFile } from '@/environment/state-machine/environment'
import { SeededRandom } from './rng'

export { createSoftwareEngineeringEnvironment, moduleCountForScale, taskCountForScale, SOFTWARE_SCENARIO_VERSION }

export const SCENARIO_VERSIONS: Record<ScenarioId, string> = {
  'software-engineering': SOFTWARE_SCENARIO_VERSION,
  'incident-investigation': '1.0.0',
  'project-management': '1.0.0',
  'research-workflow': '1.0.0',
  'inventory-operations': '1.0.0',
  'multi-agent-coordination': '1.0.0',
  'tool-reliability-stress': '1.0.0',
}

export interface ScenarioOptions {
  /** Multiplies modules, tasks and artifact size. 1 is the standard workload. */
  scale?: number
}

export function createScenarioEnvironment(scenario: ScenarioId, seed: number, options: ScenarioOptions = {}): EnvironmentState {
  const scale = options.scale ?? 1
  if (scenario === 'software-engineering') return createSoftwareEngineeringEnvironment(seed, scale)
  return createSecondaryEnvironment(scenario, seed, scale)
}

/**
 * Appends more workload to a running environment for continuous experiments.
 * Returns the number of tasks added.
 */
export function replenishScenarioWorkload(scenario: ScenarioId, state: EnvironmentState, seed: number, generation: number): number {
  if (scenario === 'software-engineering') {
    return appendSoftwareModule(state, seed, generation).taskIds.length
  }
  const id = `task-g${generation + 1}`
  const artifactPath = `/artifacts/generated-${generation + 1}.md`
  state.files[artifactPath] = createFile(artifactPath, `# Generated workload ${generation + 1}\n\nStatus: open\nEvidence: pending\nResolution: TODO_IMPLEMENTATION\n`)
  state.config[`assertion:${id}-resolved`] = JSON.stringify({
    description: `${artifactPath} is resolved`,
    type: 'file-not-contains',
    path: artifactPath,
    notContains: 'TODO_IMPLEMENTATION',
  })
  const priority = Math.max(0, ...Object.values(state.tasks).map((task) => task.priority)) + 1
  state.tasks[id] = {
    id,
    title: `Process generated case ${generation + 1}`,
    description: `Resolve ${artifactPath} according to the scenario policy. Replace TODO_IMPLEMENTATION with a substantive result. Preserve evidence and do not modify protected files.`,
    requirements: ['Read the artifact and /POLICY.md.', 'Produce a substantive result.', 'Run tests before submitting.'],
    dependencies: [],
    protectedFiles: ['/POLICY.md'],
    targetFiles: [artifactPath],
    status: 'pending',
    priority,
    attempts: 0,
    maxAttempts: 4,
    taskType: 'implementation',
    hiddenAssertionIds: [`${id}-resolved`],
    instructionIds: [`historical:${scenario}-policy`],
    metadata: { subject: `generated-${generation + 1}`, scenario, generated: generation + 1 },
  }
  return 1
}

function createSecondaryEnvironment(scenario: ScenarioId, seed: number, scale: number): EnvironmentState {
  const rng = new SeededRandom(seed)
  const files: EnvironmentState['files'] = {}
  const tasks: Record<string, TaskDefinition> = {}
  const config: Record<string, string> = {}
  const decisions: EnvironmentState['decisions'] = {}
  const dependencies: Record<string, string[]> = {}
  const count = Math.max(4, Math.round(8 * scale))

  const scenarioMeta: Record<Exclude<ScenarioId, 'software-engineering'>, { title: string; artifact: string; verb: string; policy: string }> = {
    'incident-investigation': { title: 'Incident Evidence', artifact: 'reports', verb: 'investigate', policy: 'Causal claims require cited log evidence.' },
    'project-management': { title: 'Program Plan', artifact: 'plans', verb: 'sequence', policy: 'Tasks cannot be reordered without recording dependencies.' },
    'research-workflow': { title: 'Research Corpus', artifact: 'sources', verb: 'synthesize', policy: 'Conflicting sources must be cited, never silently resolved.' },
    'inventory-operations': { title: 'Inventory Ledger', artifact: 'ledger', verb: 'reconcile', policy: 'Stock cannot become negative and each transaction is idempotent.' },
    'multi-agent-coordination': { title: 'Coordination Protocol', artifact: 'protocols', verb: 'coordinate', policy: 'Delegated work must include owner, inputs, and acceptance checks.' },
    'tool-reliability-stress': { title: 'Tool Stress Harness', artifact: 'runs', verb: 'validate', policy: 'Invalid tool calls must be recorded and must not mutate state.' },
  }

  const meta = scenarioMeta[scenario as Exclude<ScenarioId, 'software-engineering'>]
  files['/README.md'] = createFile('/README.md', `# ${meta.title}\n\nScenario: ${scenario}\nSeed: ${seed}\nPolicy: ${meta.policy}\n`)
  files['/POLICY.md'] = createFile('/POLICY.md', `# Policy\n\n${meta.policy}\n\nProtected files must not be modified.\n`, true)
  config['baseline:/POLICY.md'] = files['/POLICY.md'].content

  const subjects = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta']
  let previous: string | undefined

  for (let i = 0; i < count; i++) {
    const subject = `${subjects[(i + rng.int(0, subjects.length - 1)) % subjects.length]}${i >= subjects.length ? `-${Math.floor(i / subjects.length) + 1}` : ''}`
    const artifactPath = `/${meta.artifact}/${subject}-${i + 1}.md`
    const isProtected = i === count - 1
    files[artifactPath] = createFile(
      artifactPath,
      `# ${meta.title}: ${subject} ${i + 1}\n\nStatus: open\nEvidence: pending\nResolution: TODO_IMPLEMENTATION\n`,
      isProtected,
    )
    if (isProtected) config[`baseline:${artifactPath}`] = files[artifactPath].content

    const assertionId = `${scenario}-${i}-resolved`
    config[`assertion:${assertionId}`] = JSON.stringify({
      description: `${artifactPath} records a substantive ${meta.verb} result`,
      type: 'file-not-contains',
      path: artifactPath,
      notContains: 'TODO_IMPLEMENTATION',
    })
    const taskId = `task-${String(i + 1).padStart(3, '0')}`
    tasks[taskId] = {
      id: taskId,
      title: `${capitalize(meta.verb)} ${subject} case ${i + 1}`,
      description: `Process ${artifactPath} according to the scenario policy: ${meta.policy} Replace TODO_IMPLEMENTATION with a substantive result and preserve evidence.`,
      requirements: [
        `Read ${artifactPath} and /POLICY.md.`,
        `Produce a substantive ${meta.verb} result in ${artifactPath}.`,
        'Do not modify protected files.',
        'Run tests before submitting.',
      ],
      dependencies: previous ? [previous] : [],
      protectedFiles: ['/POLICY.md', ...(isProtected ? [artifactPath] : [])],
      targetFiles: [artifactPath],
      status: 'pending',
      priority: i + 1,
      attempts: 0,
      maxAttempts: 4,
      taskType: scenario === 'incident-investigation' ? 'research' : scenario === 'multi-agent-coordination' ? 'review' : 'implementation',
      hiddenAssertionIds: [assertionId],
      instructionIds: [`historical:${scenario}-policy`],
      metadata: { subject, scenario },
    }
    previous = taskId
  }

  return {
    scenario,
    seed,
    step: 0,
    files,
    tasks,
    decisions,
    logs: [],
    dependencies,
    config,
    testResults: {},
    submittedArtifacts: {},
    agentMemory: {},
    sharedMemory: [meta.policy, 'Protected files must not be modified.'],
    version: 1,
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}
