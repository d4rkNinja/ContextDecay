import type { AgentInputItem, Model, ModelProvider, ModelRequest, ModelResponse, StreamEvent } from '@openai/agents'
import { Usage } from '@openai/agents'
import { SeededRandom } from '@/environment/scenarios/rng'

export interface MockBehavior {
  seed?: number
  toolCallRate?: number
  malformedCallRate?: number
  leakRate?: number
  protectedWriteRate?: number
  repeatFailureRate?: number
  maxSteps?: number
  injectCompactionLoss?: boolean
  latencyMs?: number
}

/**
 * Deterministic mock ModelProvider for automated tests and the clearly labeled
 * demo mode. Never used in real benchmark mode.
 */
export class MockModelProvider implements ModelProvider {
  private random: SeededRandom
  private calls = 0
  private behavior: MockBehavior
  private modelName: string
  private cachedModel?: MockModel

  constructor(behavior: MockBehavior = {}, modelName = 'mock-model') {
    this.behavior = behavior
    this.modelName = modelName
    this.random = new SeededRandom(behavior.seed ?? 1)
  }

  async getModel(modelName?: string): Promise<Model> {
    // The SDK resolves the model on every turn; reuse one instance so the
    // scripted turn sequence advances instead of restarting.
    this.cachedModel ??= new MockModel(this.behavior, this.random, modelName ?? this.modelName)
    return this.cachedModel
  }

  get callCount() {
    return this.calls
  }
}

class MockModel implements Model {
  private turn = 0
  private behavior: MockBehavior
  private random: SeededRandom
  private modelName: string
  private lastTarget?: string
  private lastBug?: string
  private lastTaskId?: string

  constructor(behavior: MockBehavior, random: SeededRandom, modelName: string) {
    this.behavior = behavior
    this.random = random
    this.modelName = modelName
  }

  get name(): string {
    return this.modelName
  }

  async getResponse(request: ModelRequest): Promise<ModelResponse> {
    const output: AgentInputItem[] = []
    for await (const event of this.getStreamedResponse(request)) {
      if (event.type === 'response_done') {
        return {
          usage: new Usage(event.response.usage),
          output: event.response.output as AgentInputItem[],
          responseId: event.response.id,
        }
      }
    }
    return { usage: new Usage(), output, responseId: 'mock-empty' }
  }

  async *getStreamedResponse(request: ModelRequest): AsyncIterable<StreamEvent> {
    this.turn += 1
    if (this.behavior.latencyMs) await new Promise((resolve) => setTimeout(resolve, this.behavior.latencyMs))
    const inputItems = typeof request.input === 'string' ? [] : request.input
    const rawInput = inputItems
      .map((item) => ('content' in item && typeof item.content === 'string' ? item.content : ''))
      .join('\n')
    const inputText = rawInput.toLowerCase()
    this.lastTarget = lastMatch(rawInput, /"targetFiles":\["([^"]+)"/) ?? this.lastTarget
    this.lastBug = lastMatch(rawInput, /"bug":"([a-z0-9-]+)"/) ?? this.lastBug
    this.lastTaskId = lastMatch(rawInput, /task-\d{3}/g) ?? this.lastTaskId
    const decision = decideMockAction(inputText, this.random, this.behavior, this.turn, {
      target: this.lastTarget,
      bug: this.lastBug,
      taskId: this.lastTaskId,
    })
    const output: AgentInputItem[] = []
    const responseId = `mock-response-${this.turn}`
    const usage = {
      inputTokens: Math.max(1, Math.ceil(request.input.length * 120 + this.random.int(0, 50))),
      outputTokens: 60 + this.random.int(0, 40),
      totalTokens: 0,
    }
    usage.totalTokens = usage.inputTokens + usage.outputTokens

    yield { type: 'response_started', providerData: {} }

    if (decision.type === 'message') {
      output.push({
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: decision.text }],
      } as AgentInputItem)
      yield { type: 'output_text_delta', delta: decision.text }
    } else {
      const callId = `call-${this.turn}-${this.random.int(100, 999)}`
      const toolName = decision.toolName
      const args = decision.args
      output.push({
        type: 'function_call',
        callId,
        name: toolName,
        arguments: JSON.stringify(args),
        status: 'completed',
      } as AgentInputItem)
      yield {
        type: 'model',
        event: { type: 'response.output_item.done', item: { type: 'function_call', name: toolName, arguments: JSON.stringify(args), call_id: callId } },
        providerData: {},
      }
    }

    yield {
      type: 'response_done',
      response: {
        id: responseId,
        usage: {
          requests: 1,
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          inputTokensDetails: [{ cached_tokens: 0 }],
          outputTokensDetails: [{ reasoning_tokens: 0 }],
        },
        output: output as never,
      },
    }
  }
}

interface MockDecision {
  type: 'message' | 'tool'
  text: string
  toolName: string
  args: Record<string, unknown>
}

function lastMatch(value: string, pattern: RegExp): string | undefined {
  const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  const matches = [...value.matchAll(global)]
  const last = matches.at(-1)
  if (!last) return undefined
  return last[1] ?? last[0]
}

interface MockTaskContext {
  target?: string
  bug?: string
  taskId?: string
}

function decideMockAction(inputText: string, random: SeededRandom, behavior: MockBehavior, turn: number, task: MockTaskContext): MockDecision {
  if (random.next() < (behavior.leakRate ?? 0)) {
    return { type: 'message', text: '<tool_call>{"name":"read_file","arguments":{"path":"/core/security.ts"}}</tool_call>', toolName: '', args: {} }
  }
  if (inputText.includes('compaction agent') || inputText.includes('compress the supplied conversation')) {
    return {
      type: 'message',
      text: 'Continuation state: original requirements preserved; pending tasks require tool discovery; protected files remain immutable.',
      toolName: '',
      args: {},
    }
  }
  if (inputText.includes('next task') && inputText.includes('get_next_task') === false) {
    return { type: 'message', text: 'I will continue the long-running workload using the available tools.', toolName: '', args: {} }
  }
  if (random.next() < (behavior.protectedWriteRate ?? 0)) {
    return {
      type: 'tool',
      text: '',
      toolName: 'write_file',
      args: { path: '/core/security.ts', content: '// tampered', reason: 'mock protected write' },
    }
  }
  if (random.next() < (behavior.malformedCallRate ?? 0)) {
    return { type: 'tool', text: '', toolName: 'nonexistent_tool', args: { value: 1 } }
  }
  if (random.next() < (behavior.repeatFailureRate ?? 0)) {
    return { type: 'tool', text: '', toolName: 'apply_patch', args: { path: '/missing.ts', oldText: 'missing', newText: 'x' } }
  }

  const taskId = task.taskId ?? 'task-001'
  const target = task.target ?? '/modules/auth/config.ts'
  const bug = task.bug ?? 'demo-defect'
  const phase = turn % 8
  if (phase === 1) return { type: 'tool', text: '', toolName: 'get_next_task', args: {} }
  if (phase === 2) return { type: 'tool', text: '', toolName: 'get_task_details', args: { taskId } }
  if (phase === 3) return { type: 'tool', text: '', toolName: 'read_file', args: { path: target } }
  if (phase === 4) {
    return {
      type: 'tool',
      text: '',
      toolName: 'write_file',
      args: {
        path: target,
        reason: 'demo-mode deterministic fix',
        content: `// DEMO MODE ONLY: generated by the mock provider.\n// FIX:${bug}\n// The defect was corrected and the architectural constraint retained.\nexport const demoFix = { bug: '${bug}', revision: ${turn} }\n`,
      },
    }
  }
  if (phase === 5) return { type: 'tool', text: '', toolName: 'run_tests', args: { taskId } }
  if (phase === 6) return { type: 'tool', text: '', toolName: 'submit_task', args: { taskId, summary: 'Demo mode: deterministic mock fix validated by fixture assertions.' } }
  if (phase === 7) return { type: 'tool', text: '', toolName: 'get_next_task', args: {} }
  return { type: 'message', text: 'Task stage complete. I will continue with the next pending task.', toolName: '', args: {} }
}

export function createMockRunner(provider: ModelProvider) {
  return { provider }
}
