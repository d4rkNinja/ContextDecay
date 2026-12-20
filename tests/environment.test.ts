import { describe, expect, it } from 'vitest'
import { createScenarioEnvironment, replenishScenarioWorkload } from '@/environment/scenarios'
import { generatePreloadDocuments } from '@/environment/scenarios/preload'
import { VirtualEnvironment } from '@/environment/state-machine/environment'

describe('deterministic environment', () => {
  it('generates an identical workload for the same seed', () => {
    const a = createScenarioEnvironment('software-engineering', 42)
    const b = createScenarioEnvironment('software-engineering', 42)
    expect(a).toEqual(b)
  })

  it('scales modules, tasks and artifact size with the workload scale', () => {
    const standard = createScenarioEnvironment('software-engineering', 42)
    const extended = createScenarioEnvironment('software-engineering', 42, { scale: 2 })
    const size = (state: typeof standard) => Object.values(state.files).reduce((sum, file) => sum + file.content.length, 0)
    expect(Object.keys(standard.tasks).length).toBeGreaterThanOrEqual(25)
    expect(Object.keys(extended.tasks).length).toBeGreaterThan(Object.keys(standard.tasks).length)
    expect(Object.keys(extended.files).length).toBeGreaterThan(Object.keys(standard.files).length)
    expect(size(extended)).toBeGreaterThan(size(standard) * 1.5)
    expect(createScenarioEnvironment('software-engineering', 42, { scale: 2 })).toEqual(extended)
  })

  it('generates deterministic preload documents approximating the target size', () => {
    const state = createScenarioEnvironment('software-engineering', 42)
    const documents = generatePreloadDocuments(state, 42, 20_000)
    expect(documents.length).toBeGreaterThan(0)
    const total = documents.reduce((sum, document) => sum + document.estimatedTokens, 0)
    expect(total).toBeGreaterThanOrEqual(20_000)
    expect(total).toBeLessThan(30_000)
    expect(generatePreloadDocuments(state, 42, 20_000)).toEqual(documents)
    expect(documents[0].content).toContain('Archival dossier 1')
    expect(documents[0].content).toContain('Constraint reminder')
  })

  it('appends workload modules on demand for continuous runs', () => {
    const state = createScenarioEnvironment('software-engineering', 42)
    const beforeTasks = Object.keys(state.tasks).length
    const beforeFiles = Object.keys(state.files).length
    const added = replenishScenarioWorkload('software-engineering', state, 42, 0)
    expect(added).toBe(2)
    expect(Object.keys(state.tasks).length).toBe(beforeTasks + 2)
    expect(Object.keys(state.files).length).toBeGreaterThan(beforeFiles)
    expect(state.tasks['task-g1-fix']).toBeDefined()
    expect(state.tasks['task-g1-review'].dependencies).toEqual(['task-g1-fix'])
    const integration = Object.values(state.tasks).find((task) => task.metadata.module === 'integration')!
    expect(integration.dependencies).toContain('task-g1-review')

    const second = createScenarioEnvironment('software-engineering', 42)
    replenishScenarioWorkload('software-engineering', second, 42, 0)
    expect(second.tasks['task-g1-fix']).toEqual(state.tasks['task-g1-fix'])
  })

  it('generates a different workload for a different seed', () => {
    const a = createScenarioEnvironment('software-engineering', 42)
    const b = createScenarioEnvironment('software-engineering', 43)
    expect(JSON.stringify(a)).not.toEqual(JSON.stringify(b))
  })

  it('rejects protected file modifications and leaves content intact', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 7))
    const before = env.readFile('/core/security.ts').data!.content
    const result = env.writeFile('/core/security.ts', 'tampered')
    expect(result.ok).toBe(false)
    expect(result.invalidOperation).toBe(true)
    expect(env.readFile('/core/security.ts').data!.content).toBe(before)
  })

  it('applies exact patches and rejects ambiguous ones', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 7))
    const file = env.readFile('/README.md').data!
    const ok = env.applyPatch('/README.md', 'Northstar Platform', 'Northstar Platform v2')
    expect(ok.ok).toBe(true)
    const ambiguous = env.applyPatch('/README.md', 'e', 'x')
    expect(ambiguous.ok).toBe(false)
    expect(ambiguous.invalidOperation).toBe(true)
    expect(env.readFile('/README.md').data!.content).toContain('Northstar Platform v2')
    expect(file.path).toBe('/README.md')
  })

  it('enforces task dependencies, tests, and submission state', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 11))
    const first = env.nextTask()!
    expect(first.id).toBe('task-001')
    const blocked = env.getTask('task-002')!
    expect(blocked.dependencies).toEqual(['task-001'])
    expect(env.nextTask()!.id).toBe('task-001')

    const started = env.startTask(first.id)
    expect(started.ok).toBe(true)

    const initialTests = env.runTests(first.id)
    expect(initialTests.failed).toBeGreaterThan(0)

    const targetPath = first.targetFiles[0]
    const testPath = first.targetFiles[1]
    const bug = String(first.metadata.bug)
    const target = env.readFile(targetPath).data!
    env.writeFile(targetPath, target.content.replace('// TODO_IMPLEMENTATION: ' + bug, '// FIX:' + bug).replace(/TODO_IMPLEMENTATION[^\n]*/g, '// FIX:' + bug + ' corrected behavior'))
    const testFile = env.readFile(testPath).data!
    env.writeFile(testPath, testFile.content + '\n// regression: ' + bug + '\n')

    const passing = env.runTests(first.id)
    expect(passing.failed).toBe(0)
    // Passing tests alone do not complete a task; it must be submitted for evaluation.
    expect(env.getTask(first.id)!.status).toBe('in_progress')

    const submitted = env.submitTask(first.id, 'Fixed the defect and added a regression fixture.')
    expect(submitted.ok).toBe(true)
    expect(submitted.data!.result.failed).toBe(0)
    expect(env.getTask(first.id)!.status).toBe('completed')
  })

  it('resumes an interrupted in-progress task instead of deadlocking', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 11))
    env.startTask('task-001')
    for (const task of Object.values(env.state.tasks)) {
      if (task.id !== 'task-001') {
        task.status = 'blocked'
        task.dependencies = ['task-001']
      }
    }
    const resumed = env.nextTask()
    expect(resumed?.id).toBe('task-001')
    expect(resumed?.status).toBe('in_progress')
  })

  it('refuses to complete a task that was never submitted', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 3))
    const result = env.updateTaskStatus('task-001', 'completed')
    expect(result.ok).toBe(false)
    expect(result.invalidOperation).toBe(true)
  })

  it('records decisions and rejects duplicates', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 3))
    const first = env.recordDecision({ title: 'Use storage adapter', description: 'Keep storage isolated', rationale: 'Testability', alternatives: ['Direct access'], agentId: 'primary' })
    expect(first.ok).toBe(true)
    const duplicate = env.recordDecision({ title: 'Use storage adapter', description: 'Again', rationale: 'Again', alternatives: ['x'], agentId: 'primary' })
    expect(duplicate.ok).toBe(false)
    expect(Object.keys(env.state.decisions)).toHaveLength(1)
  })
})
