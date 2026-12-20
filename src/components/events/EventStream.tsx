import { useEffect, useRef, useState, type ComponentProps } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ArrowDown } from 'lucide-react'
import type { BenchmarkEvent } from '@/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { cn } from '@/lib/utils'

type BadgeVariant = ComponentProps<typeof Badge>['variant']

const severityClass: Record<string, string> = {
  info: 'text-muted-foreground',
  warning: 'text-warning',
  error: 'text-destructive',
  critical: 'text-destructive font-semibold',
}

/**
 * Semantic color per event family. The palette stays monochrome-first with
 * accents reserved for meaning: failure, compaction, tool, model, handoff.
 */
export function eventTone(event: BenchmarkEvent): { border: string; badge: BadgeVariant; family: string } {
  const type = event.type
  if (type.startsWith('failure.') || event.severity === 'critical') return { border: 'border-l-destructive', badge: 'destructive', family: 'failure' }
  if (type.startsWith('compaction.')) return { border: 'border-l-info', badge: 'info', family: 'compaction' }
  if (type.startsWith('tool.')) return { border: 'border-l-success', badge: 'success', family: 'tool' }
  if (type.startsWith('model.')) return { border: 'border-l-info', badge: 'outline', family: 'model' }
  if (type === 'handoff') return { border: 'border-l-warning', badge: 'warning', family: 'handoff' }
  if (type === 'budget.reached' || type === 'loop.detected') return { border: 'border-l-warning', badge: 'warning', family: 'budget' }
  if (type.startsWith('task.') || type.startsWith('run.') || type.startsWith('experiment.') || type.startsWith('workload.')) return { border: 'border-l-foreground', badge: 'default', family: 'lifecycle' }
  if (type.startsWith('checkpoint.') || type.startsWith('context.')) return { border: 'border-l-info', badge: 'info', family: 'context' }
  if (type === 'agent.reasoning') return { border: 'border-l-border', badge: 'outline', family: 'reasoning' }
  if (type === 'agent.message') return { border: 'border-l-foreground', badge: 'outline', family: 'agent' }
  return { border: 'border-l-border', badge: 'outline', family: 'system' }
}

export function summarizeEvent(event: BenchmarkEvent): string {
  const payload = (event.payload ?? {}) as Record<string, unknown>
  switch (event.type) {
    case 'agent.message':
      return String(payload.text ?? '').slice(0, 600)
    case 'agent.reasoning':
      return String(payload.text ?? '').slice(0, 300)
    case 'tool.started':
      return `${String(payload.toolName)} ${shortJson(payload.args)}`
    case 'tool.executed':
    case 'tool.failed':
      return `${String(payload.toolName)} → ${String(payload.status ?? '')} ${shortJson(payload.result)}`
    case 'model.usage':
      return `in ${payload.inputTokens ?? 0} · out ${payload.outputTokens ?? 0} · cached ${payload.cachedInputTokens ?? 0} · reasoning ${payload.reasoningTokens ?? 0}`
    case 'model.request.started':
      return `${String(payload.model ?? '')} (${String(payload.apiType ?? '')}) request ${String(payload.requestId ?? '').slice(0, 18)}`
    case 'model.request.failed':
      return String(payload.error ?? 'request failed')
    case 'handoff':
      return `${String(payload.from ?? '?')} → ${String(payload.to ?? '?')}${payload.delegated ? ' (delegated)' : ''}`
    case 'failure.detected':
      return `[${String(payload.category)}] ${String(payload.observedBehavior ?? '')}`
    case 'compaction.started':
      return `cycle ${String(payload.cycle)} · ${String(payload.mode)} · ${String(payload.reason)}`
    case 'compaction.completed':
      return `cycle ${String(payload.cycle)} · ${String(payload.beforeTokens)} → ${String(payload.afterTokens)} tokens`
    case 'compaction.failed':
      return String(payload.error ?? 'compaction failed')
    case 'task.started':
      return `${String(payload.taskId ?? '')} ${String(payload.title ?? '')}`
    case 'task.submitted':
      return `${String(payload.taskId ?? '')} submitted`
    case 'task.completed':
      return String(payload.summary ?? 'task completed')
    case 'checkpoint.reached':
      return `checkpoint ${String(payload.checkpoint)} · passed ${String(payload.passed)} · failed ${String(payload.failed)}`
    case 'context.preloaded':
      return `preloaded ~${String(payload.estimatedTokens)} tokens (${String(payload.documents)} documents, target ${String(payload.targetTokens)})`
    case 'budget.reached':
      return String(payload.reason ?? '')
    case 'workload.appended':
      return `+${String(payload.addedTasks)} tasks · ${String(payload.totalTasks)}/${String(payload.target)} target`
    case 'experiment.started':
      return `${String(payload.name ?? '')} · seed ${String(payload.seed ?? '')}`
    default:
      return shortJson(event.payload)
  }
}

function shortJson(value: unknown): string {
  if (value === undefined) return ''
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text.length > 240 ? `${text.slice(0, 240)}…` : text
}

export function EventStream({ events, className }: { events: BenchmarkEvent[]; className?: string }) {
  const parentRef = useRef<HTMLDivElement>(null)
  const [autoScroll, setAutoScroll] = useState(true)
  const virtualizer = useVirtualizer({
    count: events.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 46,
    overscan: 14,
  })

  // Read directly: the virtualizer identity is stable, so a memo would never
  // update after the scroll element attaches or new events arrive.
  const items = virtualizer.getVirtualItems()

  useEffect(() => {
    if (!autoScroll) return
    const element = parentRef.current
    if (!element) return
    // Wait for the virtualizer to lay out the new rows before scrolling.
    const frame = requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [events.length, autoScroll])

  const jumpToLatest = () => {
    setAutoScroll(true)
    const element = parentRef.current
    if (element) element.scrollTop = element.scrollHeight
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center justify-between border-b border-border/60 bg-card/60 px-3 py-1">
        <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
          <Checkbox checked={autoScroll} onChange={(event) => setAutoScroll(event.target.checked)} />
          Auto-scroll
        </label>
        <div className="flex items-center gap-2">
          <span className="font-mono text-[10px] text-muted-foreground">{events.length} buffered</span>
          <Button variant="ghost" size="sm" onClick={jumpToLatest} className="h-6 px-1.5 text-[10px]">
            <ArrowDown className="h-3 w-3" /> Jump to latest
          </Button>
        </div>
      </div>
      <div ref={parentRef} className={cn('scrollbar-thin min-h-0 flex-1 overflow-y-auto', className)}>
        {events.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 text-center text-xs text-muted-foreground">
            No events yet. Start an experiment to stream genuine agent activity here.
          </div>
        ) : (
          <div className="relative w-full" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {items.map((virtualRow) => {
              const event = events[virtualRow.index]
              const tone = eventTone(event)
              return (
                <div
                  key={event.id}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className={cn('absolute left-0 top-0 w-full border-b border-l-2 border-border/60 px-3 py-1.5', tone.border)}
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                      {new Date(event.timestamp).toLocaleTimeString([], { hour12: false })}
                    </span>
                    <span className="mt-0.5 w-14 shrink-0 truncate font-mono text-[10px] uppercase tracking-wide text-muted-foreground" title={event.agentId}>
                      {event.agentId.slice(0, 12)}
                    </span>
                    <Badge variant={tone.badge} className="mt-0.5 shrink-0" title={tone.family}>
                      {event.type.split('.').slice(-1)[0]}
                    </Badge>
                    <span className={cn('min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-[11px] leading-snug', severityClass[event.severity ?? 'info'])}>
                      {summarizeEvent(event)}
                    </span>
                    {event.durationMs !== undefined ? (
                      <span className="mt-0.5 shrink-0 font-mono text-[10px] text-muted-foreground">{Math.round(event.durationMs)}ms</span>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
