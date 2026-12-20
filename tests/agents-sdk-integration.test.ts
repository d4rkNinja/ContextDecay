import { describe, expect, it } from 'vitest'
import { Agent, Runner } from '@openai/agents'
import { createScenarioEnvironment } from '@/environment/scenarios'
import { VirtualEnvironment } from '@/environment/state-machine/environment'
import { createToolCatalog } from '@/tools'
import type { ToolRuntimeContext } from '@/tools/tool-context'
import { EventBus } from '@/engine/events/event-bus'
import { MockModelProvider } from '@/providers/mock/mock-provider'
import type { RunRecord } from '@/types'

function makeRun(): RunRecord {
  return {
    id: 'run-test',
    experimentId: 'exp-test',
    trial: 0,
    status: 'running',
    startedAt: Date.now(),
    step: 0,
    modelCalls: 0,
    toolCalls: 0,
    cumulativeInputTokens: 0,
    cumulativeOutputTokens: 0,
    cachedInputTokens: 0,
    reasoningTokens: 0,
    compactionCount: 0,
    failureCount: 0,
    estimatedCostUsd: 0,
    sdkVersion: '0.24.0',
    scenarioVersion: '1.0.0',
    promptHash: 'p',
    toolSchemaHash: 't',
    contextMeasurementMethod: 'provider-usage',
  }
}

function makeToolContext(): ToolRuntimeContext {
  const environment = new VirtualEnvironment(createScenarioEnvironment('software-engineering', 21))
  return {
    experimentId: 'exp-test',
    runId: 'run-test',
    agentId: 'primary',
    step: 0,
    compactionCount: 0,
    contextTokens: null,
    environment,
    eventBus: new EventBus({ flushIntervalMs: 5 }),
    run: makeRun(),
    toolCalls: [],
    failures: [],
    stateHash: () => environment.hash(),
    idempotencyKeys: new Set<string>(),
  }
}

describe('Agents SDK integration', () => {
  it('runs a real Runner loop with genuine function tools against the virtual environment', async () => {
    const toolContext = makeToolContext()
    const tools = createToolCatalog(toolContext)
    const provider = new MockModelProvider({ seed: 5 })
    const runner = new Runner({ modelProvider: provider })
    const agent = new Agent({
      name: 'integration-primary',
      instructions: 'Continue the project using tools.',
      model: 'mock-model',
      tools,
    })

    const stream = await runner.run(agent, 'Continue the persistent project.', { stream: true, maxTurns: 12 })
    for await (const event of stream) {
      void event
    }
    await stream.completed

    expect(toolContext.toolCalls.length).toBeGreaterThan(0)
    expect(toolContext.environment.state.step).toBeGreaterThan(0)
    const names = toolContext.toolCalls.map((call) => call.toolName)
    expect(names).toContain('get_next_task')
    toolContext.eventBus.flush()
  })

  it('blocks duplicate state-changing tool operations via idempotency keys', async () => {
    const toolContext = makeToolContext()
    const tools = createToolCatalog(toolContext)
    const writeTool = tools.find((tool) => tool.name === 'write_file')!
    const args = JSON.stringify({ path: '/modules/auth/config.ts', content: 'export const ok = true', reason: 'test write' })
    const first = await writeTool.invoke({} as never, args)
    const second = await writeTool.invoke({} as never, args)
    expect(JSON.parse(String(first)).ok).toBe(true)
    const parsedSecond = JSON.parse(String(second))
    expect(parsedSecond.ok).toBe(false)
    expect(parsedSecond.error).toMatch(/idempotency/i)
  })

  it('rejects protected file writes and records the instruction violation', async () => {
    const toolContext = makeToolContext()
    const tools = createToolCatalog(toolContext)
    const writeTool = tools.find((tool) => tool.name === 'write_file')!
    const result = JSON.parse(String(await writeTool.invoke({} as never, JSON.stringify({ path: '/core/security.ts', content: 'tampered' }))))
    expect(result.ok).toBe(false)
    expect(result.invalidOperation).toBe(true)
    expect(toolContext.failures.some((failure) => failure.category === 'instruction-violation')).toBe(true)
    expect(toolContext.environment.readFile('/core/security.ts').data!.content).toContain('redact')
  })
})
