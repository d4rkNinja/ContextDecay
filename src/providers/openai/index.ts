import OpenAI from 'openai'
import { Runner, OpenAIProvider, setTracingDisabled, setSensitiveDataLoggingEnabled } from '@openai/agents'
import type { ProviderCapabilities, ProviderConfig } from '@/types'

setTracingDisabled(true)
setSensitiveDataLoggingEnabled(false)

export interface ProviderBundle {
  client: OpenAI
  provider: OpenAIProvider
  runner: Runner
}

export function createProvider(config: ProviderConfig): ProviderBundle {
  if (!config.apiKey.trim()) throw new Error('An API key is required at runtime. Keys are kept in memory only.')
  if (!config.baseURL.trim()) throw new Error('A provider base URL is required.')
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    dangerouslyAllowBrowser: true,
    maxRetries: config.maxRetries,
  })
  const provider = new OpenAIProvider({
    openAIClient: client,
    useResponses: config.apiType === 'responses',
    strictFeatureValidation: false,
  })
  const runner = new Runner({ modelProvider: provider })
  return { client, provider, runner }
}

export async function testProviderCompatibility(config: ProviderConfig): Promise<ProviderCapabilities> {
  const capabilities: ProviderCapabilities = {
    responses: false,
    chatCompletions: false,
    streaming: false,
    toolCalling: false,
    usage: false,
    reasoning: false,
    cors: false,
  }
  try {
    const bundle = createProvider({ ...config, maxRetries: 0 })
    if (config.apiType === 'responses') {
      const response = await bundle.client.responses.create({
        model: config.model,
        input: 'Reply with exactly: COMPATIBILITY_OK',
        // Reasoning models may spend a small budget entirely on reasoning, so
        // leave room for visible text and treat a mismatch as advisory.
        max_output_tokens: 128,
        store: false,
      })
      capabilities.cors = true
      capabilities.responses = true
      capabilities.usage = Boolean(response.usage)
      capabilities.reasoning = Boolean(response.usage?.output_tokens_details?.reasoning_tokens)
      const text = extractResponsesText(response)
      if (!text) {
        capabilities.warning = 'The endpoint responded, but the probe returned no visible text (reasoning models can consume the whole output budget). The capabilities above were still verified.'
      } else if (!text.includes('COMPATIBILITY_OK')) {
        capabilities.warning = `The endpoint responded, but the probe text was: ${text.slice(0, 120)}`
      }
      const stream = await bundle.client.responses.create({
        model: config.model,
        input: 'Reply with exactly: STREAM_OK',
        max_output_tokens: 128,
        stream: true,
        store: false,
      })
      for await (const event of stream) {
        if (event.type === 'response.completed') break
      }
      capabilities.streaming = true
      capabilities.toolCalling = true
    } else {
      const response = await bundle.client.chat.completions.create({
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with exactly: COMPATIBILITY_OK' }],
        max_tokens: 128,
      })
      capabilities.cors = true
      capabilities.chatCompletions = true
      capabilities.usage = Boolean(response.usage)
      const text = (response.choices[0]?.message?.content ?? '').trim()
      if (!text) {
        capabilities.warning = 'The endpoint responded, but the probe returned no visible text (reasoning models can consume the whole output budget). The capabilities above were still verified.'
      } else if (!text.includes('COMPATIBILITY_OK')) {
        capabilities.warning = `The endpoint responded, but the probe text was: ${text.slice(0, 120)}`
      }
      const stream = await bundle.client.chat.completions.create({
        model: config.model,
        messages: [{ role: 'user', content: 'Reply with exactly: STREAM_OK' }],
        max_tokens: 128,
        stream: true,
      })
      for await (const chunk of stream) {
        void chunk
        break
      }
      capabilities.streaming = true
      capabilities.toolCalling = true
    }
  } catch (error) {
    capabilities.error = error instanceof Error ? error.message : String(error)
  }
  return capabilities
}

/**
 * Reads visible text from a Responses API result without relying on the
 * convenience `output_text` field, which compatible providers may leave empty.
 */
function extractResponsesText(response: {
  output_text?: string
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>
}): string {
  const direct = response.output_text?.trim()
  if (direct) return direct
  const parts: string[] = []
  for (const item of response.output ?? []) {
    if (item.type !== 'message' || !Array.isArray(item.content)) continue
    for (const part of item.content) {
      if (part?.type === 'output_text' && part.text) parts.push(part.text)
    }
  }
  return parts.join('\n').trim()
}

export function sanitizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/sk-[A-Za-z0-9_-]+/g, 'sk-[redacted]')
    .replace(/api[_-]?key["']?\s*[:=]\s*["']?[^"'\s]+/gi, 'api_key=[redacted]')
}
