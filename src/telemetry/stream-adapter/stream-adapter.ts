import type { RunStreamEvent, Agent, AgentInputItem } from '@openai/agents'
import { isOpenAIResponsesRawModelStreamEvent, isOpenAIChatCompletionsRawModelStreamEvent } from '@openai/agents-openai'
import { extractItemText } from '@/context/session/benchmark-session'

export interface NormalizedStreamEvent {
  kind: 'assistant-message' | 'reasoning' | 'tool-call' | 'tool-output' | 'handoff' | 'agent-updated' | 'model-event' | 'response-done' | 'other'
  agentId?: string
  agentName?: string
  text?: string
  toolName?: string
  toolCallId?: string
  toolArgs?: string
  toolOutput?: string
  handoffFrom?: string
  handoffTo?: string
  responseId?: string
  usage?: {
    inputTokens: number
    outputTokens: number
    cachedInputTokens: number
    reasoningTokens: number
    totalTokens: number
  }
  providerEventType?: string
  raw?: unknown
  timestamp: number
}

export function normalizeStreamEvent(event: RunStreamEvent): NormalizedStreamEvent {
  const timestamp = Date.now()
  if (event.type === 'agent_updated_stream_event') {
    return { kind: 'agent-updated', agentId: event.agent.name, agentName: event.agent.name, timestamp }
  }
  if (event.type === 'raw_model_stream_event') {
    const rawData = (event as { data?: unknown }).data
    const rawType = (rawData as { type?: string } | undefined)?.type ?? 'unknown'
    const usage = extractRawUsage(event)
    const responseId = extractResponseId(event)
    if (usage || rawType.includes('completed') || rawType.includes('done')) {
      return {
        kind: usage ? 'response-done' : 'model-event',
        providerEventType: rawType,
        responseId,
        usage,
        raw: rawData,
        timestamp,
      }
    }
    return { kind: 'model-event', providerEventType: rawType, raw: rawData, timestamp }
  }
  if (event.type === 'run_item_stream_event') {
    const item = event.item
    switch (event.name) {
      case 'message_output_created': {
        const message = item as { rawItem?: { content?: unknown; role?: string }; agent?: Agent }
        const text = extractItemText(message.rawItem as AgentInputItem)
        return { kind: 'assistant-message', agentId: message.agent?.name, agentName: message.agent?.name, text, raw: message.rawItem, timestamp }
      }
      case 'reasoning_item_created': {
        const reasoning = item as { rawItem?: { summary?: Array<{ text?: string }>; content?: Array<{ text?: string }> }; agent?: Agent }
        const summary = reasoning.rawItem?.summary?.map((part) => part.text).filter(Boolean).join('\n')
        const content = reasoning.rawItem?.content?.map((part) => part.text).filter(Boolean).join('\n')
        return {
          kind: 'reasoning',
          agentId: reasoning.agent?.name,
          agentName: reasoning.agent?.name,
          text: summary || content || '',
          raw: reasoning.rawItem,
          timestamp,
        }
      }
      case 'tool_called': {
        const call = item as { rawItem?: { name?: string; callId?: string; arguments?: string }; agent?: Agent }
        return {
          kind: 'tool-call',
          agentId: call.agent?.name,
          agentName: call.agent?.name,
          toolName: call.rawItem?.name,
          toolCallId: call.rawItem?.callId,
          toolArgs: call.rawItem?.arguments,
          raw: call.rawItem,
          timestamp,
        }
      }
      case 'tool_output': {
        const output = item as { rawItem?: { callId?: string; output?: unknown; name?: string }; agent?: Agent }
        return {
          kind: 'tool-output',
          agentId: output.agent?.name,
          agentName: output.agent?.name,
          toolCallId: output.rawItem?.callId,
          toolName: output.rawItem?.name,
          toolOutput: typeof output.rawItem?.output === 'string' ? output.rawItem.output : JSON.stringify(output.rawItem?.output),
          raw: output.rawItem,
          timestamp,
        }
      }
      case 'handoff_requested':
      case 'handoff_occurred': {
        const handoff = item as { sourceAgent?: Agent; targetAgent?: Agent; agent?: Agent; rawItem?: unknown }
        return {
          kind: 'handoff',
          agentId: handoff.sourceAgent?.name ?? handoff.agent?.name,
          agentName: handoff.sourceAgent?.name ?? handoff.agent?.name,
          handoffFrom: handoff.sourceAgent?.name ?? handoff.agent?.name,
          handoffTo: handoff.targetAgent?.name,
          raw: handoff.rawItem,
          timestamp,
        }
      }
      case 'compaction_item_created':
        return { kind: 'other', providerEventType: 'compaction_item_created', raw: item, timestamp }
      default:
        return { kind: 'other', providerEventType: event.name, raw: item, timestamp }
    }
  }
  return { kind: 'other', raw: event, timestamp }
}

function extractRawUsage(event: RunStreamEvent): NormalizedStreamEvent['usage'] | undefined {
  if (isOpenAIResponsesRawModelStreamEvent(event)) {
    const data = event.data.event
    if (data.type === 'response.completed' || data.type === 'response.incomplete') {
      const usage = data.response.usage
      if (!usage) return undefined
      return {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
        reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
        totalTokens: usage.total_tokens ?? 0,
      }
    }
    return undefined
  }
  if (isOpenAIChatCompletionsRawModelStreamEvent(event)) {
    const chunk = event.data.event
    if (!chunk.usage) return undefined
    return {
      inputTokens: chunk.usage.prompt_tokens ?? 0,
      outputTokens: chunk.usage.completion_tokens ?? 0,
      cachedInputTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
      reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
      totalTokens: chunk.usage.total_tokens ?? 0,
    }
  }
  const data = (event as { data?: { type?: string; response?: { usage?: { input_tokens?: number; output_tokens?: number; total_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } } } } }).data ?? {}
  if (data.response?.usage) {
    const usage = data.response.usage as {
      input_tokens?: number
      output_tokens?: number
      total_tokens?: number
      inputTokens?: number
      outputTokens?: number
      totalTokens?: number
      input_tokens_details?: { cached_tokens?: number }
      output_tokens_details?: { reasoning_tokens?: number }
    }
    return {
      inputTokens: usage.input_tokens ?? usage.inputTokens ?? 0,
      outputTokens: usage.output_tokens ?? usage.outputTokens ?? 0,
      cachedInputTokens: usage.input_tokens_details?.cached_tokens ?? 0,
      reasoningTokens: usage.output_tokens_details?.reasoning_tokens ?? 0,
      totalTokens: usage.total_tokens ?? usage.totalTokens ?? 0,
    }
  }
  return undefined
}

function extractResponseId(event: RunStreamEvent): string | undefined {
  if (isOpenAIResponsesRawModelStreamEvent(event)) {
    const data = event.data.event
    if ((data.type === 'response.completed' || data.type === 'response.created') && 'response' in data) {
      return data.response.id
    }
  }
  return undefined
}
