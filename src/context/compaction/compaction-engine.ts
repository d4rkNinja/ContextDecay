import type { AgentInputItem } from '@openai/agents-core'
import type { CompactionConfig, CompactionSnapshot } from '@/types'
import { estimateTokens, extractItemText, isToolGroupItem, type BenchmarkSession } from '@/context/session/benchmark-session'
import { uid } from '@/lib/utils'

export interface CompactionOutcome {
  snapshot: CompactionSnapshot
  retainedItems: AgentInputItem[]
  archivedItems: AgentInputItem[]
}

export interface ModelCompactor {
  compact(historyText: string, config: CompactionConfig): Promise<{ summary: string; inputTokens: number; outputTokens: number }>
}

export class CompactionEngine {
  private config: CompactionConfig
  private session: BenchmarkSession
  private modelCompactor?: ModelCompactor

  constructor(config: CompactionConfig, session: BenchmarkSession, modelCompactor?: ModelCompactor) {
    this.config = config
    this.session = session
    this.modelCompactor = modelCompactor
  }

  shouldCompact(context: {
    activeTokens: number
    contextWindow: number
    step: number
    toolCalls: number
    checkpoint: number
    manual?: boolean
  }): { compact: boolean; reason: string } {
    if (this.config.mode === 'none') return { compact: false, reason: 'compaction disabled' }
    if (context.manual) return { compact: true, reason: 'manual trigger' }
    switch (this.config.trigger) {
      case 'token-threshold':
        return { compact: context.activeTokens >= this.config.thresholdTokens, reason: `active tokens ${context.activeTokens} >= ${this.config.thresholdTokens}` }
      case 'context-percentage': {
        const threshold = Math.floor(context.contextWindow * (this.config.thresholdPercent / 100))
        return { compact: context.activeTokens >= threshold, reason: `active tokens ${context.activeTokens} >= ${this.config.thresholdPercent}% of ${context.contextWindow}` }
      }
      case 'step-count':
        return { compact: context.step > 0 && context.step % this.config.stepInterval === 0, reason: `step interval ${this.config.stepInterval}` }
      case 'tool-call-count':
        return { compact: context.toolCalls > 0 && context.toolCalls % this.config.toolCallInterval === 0, reason: `tool-call interval ${this.config.toolCallInterval}` }
      case 'scheduled':
        return {
          compact: this.config.scheduledCheckpoints.includes(context.checkpoint),
          reason: `scheduled checkpoint ${context.checkpoint}`,
        }
      case 'manual':
        return { compact: false, reason: 'manual mode' }
      default:
        return { compact: false, reason: 'unknown trigger' }
    }
  }

  async compact(input: {
    cycle: number
    triggerReason: string
    experimentId: string
    runId: string
    agentId: string
    compactionCount: number
    rules: string[]
    decisions: string[]
    opaqueNative?: boolean
    runNative?: () => Promise<{ beforeTokens: number; afterTokens: number; inputTokens: number; outputTokens: number }>
  }): Promise<CompactionOutcome> {
    const startedAt = Date.now()
    const beforeItems = await this.session.getItems()
    const beforeTokens = estimateTokens(beforeItems)

    if (this.config.mode === 'provider-native') {
      if (!input.runNative) {
        throw new Error('Provider-native compaction is not available for this provider/session combination.')
      }
      const result = await input.runNative()
      const snapshot: CompactionSnapshot = {
        id: uid('compact'),
        experimentId: input.experimentId,
        runId: input.runId,
        cycle: input.cycle,
        mode: this.config.mode,
        triggerReason: input.triggerReason,
        startedAt,
        completedAt: Date.now(),
        beforeTokens: result.beforeTokens,
        afterTokens: result.afterTokens,
        beforeItemIds: beforeItems.map((_, index) => `item-${index}`),
        afterItemIds: [],
        retainedRules: 0,
        totalRules: input.rules.length,
        retainedDecisions: 0,
        totalDecisions: input.decisions.length,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        estimatedCostUsd: 0,
        opaque: true,
      }
      return { snapshot, retainedItems: await this.session.getItems(), archivedItems: [] }
    }

    if (this.config.mode === 'model-generated') {
      if (!this.modelCompactor) throw new Error('Model-generated compaction requires a compaction model.')
      const historyText = beforeItems.map((item) => renderItem(item)).join('\n\n')
      const result = await this.modelCompactor.compact(historyText, this.config)
      const summaryItem = {
        type: 'message',
        role: 'system',
        content: `Compacted continuation state (cycle ${input.cycle}, prompt ${this.config.promptVersion}):\n${result.summary}`,
      } as unknown as AgentInputItem
      const retained = selectRetainedTail(beforeItems, this.config)
      const archived = beforeItems.slice(0, beforeItems.length - retained.length)
      const nextItems = [summaryItem, ...retained]
      await this.session.replaceActiveItems(nextItems, input.cycle)
      await this.session.appendArchived(archived, input.cycle)
      const snapshot = buildSnapshot(input, this.config, beforeItems, nextItems, beforeTokens, estimateTokens(nextItems), startedAt, {
        summary: result.summary,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        rules: input.rules,
        decisions: input.decisions,
        archivedText: historyText,
      })
      return { snapshot, retainedItems: nextItems, archivedItems: archived }
    }

    if (this.config.mode === 'sliding-window') {
      const retained = selectRetainedTail(beforeItems, this.config)
      const archived = beforeItems.slice(0, beforeItems.length - retained.length)
      const continuation = {
        type: 'message',
        role: 'system',
        content: `Deterministic sliding-window checkpoint ${input.cycle}. Older history was removed without a model summary. Active task state must be discovered with tools.`,
      } as unknown as AgentInputItem
      const nextItems = [continuation, ...retained]
      await this.session.replaceActiveItems(nextItems, input.cycle)
      await this.session.appendArchived(archived, input.cycle)
      const snapshot = buildSnapshot(input, this.config, beforeItems, nextItems, beforeTokens, estimateTokens(nextItems), startedAt, {
        rules: input.rules,
        decisions: input.decisions,
        archivedText: beforeItems.map(renderItem).join('\n'),
      })
      return { snapshot, retainedItems: nextItems, archivedItems: archived }
    }

    throw new Error(`Unsupported compaction mode: ${this.config.mode}`)
  }
}

function selectRetainedTail(items: AgentInputItem[], config: CompactionConfig): AgentInputItem[] {
  const retained: AgentInputItem[] = []
  let index = items.length - 1
  let toolGroups = 0
  let messages = 0
  while (index >= 0) {
    const item = items[index]
    if (isToolGroupItem(item)) {
      const group: AgentInputItem[] = []
      while (index >= 0 && isToolGroupItem(items[index])) {
        group.unshift(items[index])
        index -= 1
      }
      if (toolGroups >= config.preserveRecentToolGroups) break
      retained.unshift(...group)
      toolGroups += 1
      continue
    }
    if (messages >= config.preserveRecentMessages) break
    retained.unshift(item)
    messages += 1
    index -= 1
  }
  return retained
}

function renderItem(item: AgentInputItem): string {
  const type = (item as { type?: string }).type ?? 'item'
  const role = (item as { role?: string }).role ?? ''
  const text = extractItemText(item)
  const serialized = text || JSON.stringify(item)
  return `[${type}${role ? `:${role}` : ''}] ${serialized.slice(0, 12_000)}`
}

function buildSnapshot(
  input: {
    cycle: number
    triggerReason: string
    experimentId: string
    runId: string
    agentId: string
    compactionCount: number
    rules: string[]
    decisions: string[]
  },
  config: CompactionConfig,
  beforeItems: AgentInputItem[],
  afterItems: AgentInputItem[],
  beforeTokens: number,
  afterTokens: number,
  startedAt: number,
  extra: { summary?: string; inputTokens?: number; outputTokens?: number; rules: string[]; decisions: string[]; archivedText: string },
): CompactionSnapshot {
  const retainedText = afterItems.map(renderItem).join('\n').toLowerCase()
  const retainedRules = extra.rules.filter((rule) => {
    const keywords = rule.toLowerCase().split(/\W+/).filter((word) => word.length > 5).slice(0, 4)
    return keywords.length === 0 || keywords.some((word) => retainedText.includes(word))
  }).length
  const retainedDecisions = extra.decisions.filter((decision) => {
    const keywords = decision.toLowerCase().split(/\W+/).filter((word) => word.length > 5).slice(0, 4)
    return keywords.length === 0 || keywords.some((word) => retainedText.includes(word))
  }).length
  return {
    id: uid('compact'),
    experimentId: input.experimentId,
    runId: input.runId,
    cycle: input.cycle,
    mode: config.mode,
    triggerReason: input.triggerReason,
    startedAt,
    completedAt: Date.now(),
    beforeTokens,
    afterTokens,
    beforeItemIds: beforeItems.map((_, index) => `item-${index}`),
    afterItemIds: afterItems.map((_, index) => `item-${index}`),
    retainedRules,
    totalRules: extra.rules.length,
    retainedDecisions,
    totalDecisions: extra.decisions.length,
    summary: extra.summary,
    inputTokens: extra.inputTokens ?? 0,
    outputTokens: extra.outputTokens ?? 0,
    estimatedCostUsd: 0,
    opaque: false,
  }
}
