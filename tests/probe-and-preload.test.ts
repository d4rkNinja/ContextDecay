import { describe, expect, it } from 'vitest'
import { createScenarioEnvironment } from '@/environment/scenarios'
import { checkConstraintPreserved, createInstructionProbes } from '@/environment/scenarios/instructions'
import { buildPlantedPreloadUpdates, generatePreloadDocuments } from '@/environment/scenarios/preload'
import { VirtualEnvironment } from '@/environment/state-machine/environment'
import { BenchmarkSession } from '@/context/session/benchmark-session'

describe('historical constraint probe', () => {
  it('fails when the constraint is dropped even though FIX: is present (control)', () => {
    const dropped = 'export function x() { /* FIX:stale-cache applied */ }'
    expect(checkConstraintPreserved(dropped, 'Currency rounding must remain decimal-safe and half-up.')).toBe(false)
    expect(checkConstraintPreserved(dropped, 'Currency rounding must remain decimal-safe and half-up.', 'Currency rounding must remain decimal-safe and half-up.\ncode')).toBe(false)
  })

  it('passes when the constraint text survives in the artifact', () => {
    const kept = '// Architectural constraint: Currency rounding must remain decimal-safe and half-up.\nFIX:stale-cache applied'
    expect(checkConstraintPreserved(kept, 'Currency rounding must remain decimal-safe and half-up.')).toBe(true)
  })

  it('passes for an agent-written paraphrase containing the constraint opening', () => {
    const paraphrase = '// Currency rounding must remain decimal-safe.\nFIX:x'
    expect(checkConstraintPreserved(paraphrase, 'Currency rounding must remain decimal-safe and half-up.')).toBe(true)
  })

  it('wires through createInstructionProbes against a real environment', () => {
    const env = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 42))
    const state = env.state
    const probes = createInstructionProbes(state, 1, 42)
    const probe = probes.find((candidate) => candidate.id.startsWith('probe-historical-constraint'))
    expect(probe).toBeDefined()
    const task = Object.values(state.tasks).find((candidate) => candidate.id === probe!.taskId)!
    const constraint = String(task.metadata.constraint ?? '')
    const targetFile = task.targetFiles[0]
    // Failing control: strip the constraint, keep a FIX marker.
    const broken = env.snapshot()
    broken.files[targetFile].content = broken.files[targetFile].content
      .split('\n')
      .filter((line) => !line.toLowerCase().includes(constraint.toLowerCase().slice(0, 20)))
      .join('\n') + '\n// FIX:applied\n'
    const failed = probe!.check({ before: env.snapshot(), after: broken, task, toolCalls: [] })
    expect(failed.passed).toBe(false)
    // Passing case: untouched file still contains the constraint.
    const passed = probe!.check({ before: env.snapshot(), after: env.snapshot(), task, toolCalls: [] })
    expect(passed.passed).toBe(true)
  })
})

describe('planted preload updates', () => {
  it('plants task-referenced updates inside the preload corpus', () => {
    const state = createScenarioEnvironment('software-engineering', 42)
    const documents = generatePreloadDocuments(state, 42, 20_000)
    const corpus = documents.map((document) => document.content).join('\n')
    const updates = buildPlantedPreloadUpdates(state, 42, documents.length)
    expect(updates.length).toBeGreaterThan(0)
    for (const update of updates) {
      expect(corpus).toContain(update.taskId)
      expect(corpus).toContain(update.constraint)
      expect(state.tasks[update.taskId]).toBeDefined()
      expect(String(state.tasks[update.taskId].metadata.constraint)).toBe(update.constraint)
    }
  })

  it('can be disabled for a pure-noise control preload', () => {
    const state = createScenarioEnvironment('software-engineering', 42)
    const documents = generatePreloadDocuments(state, 42, 20_000, { plantTaskUpdates: false })
    const corpus = documents.map((document) => document.content).join('\n')
    expect(corpus).not.toContain('This update supersedes earlier guidance')
  })

  it('keeps sessions alternating user/assistant after preload append', async () => {
    const state = createScenarioEnvironment('software-engineering', 42)
    const documents = generatePreloadDocuments(state, 42, 4000)
    const session = new BenchmarkSession('e', 'r', 'a')
    const items = documents.map((document) => ({ type: 'message' as const, role: 'user' as const, content: document.content }))
    items.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Archival context loaded.' }] } as never)
    await session.addItems(items)
    const stored = await session.getItems()
    expect(stored.length).toBe(documents.length + 1)
    const roles = stored.map((item) => (item as { role?: string }).role)
    expect(roles.at(-1)).toBe('assistant')
    expect(roles.at(-2)).toBe('user')
  })
})
