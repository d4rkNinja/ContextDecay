import { cn } from '@/lib/utils'

export type StatusTone = 'idle' | 'running' | 'paused' | 'success' | 'warning' | 'error' | 'critical'

const toneClass: Record<StatusTone, string> = {
  idle: 'bg-muted-foreground',
  running: 'bg-info animate-pulse',
  paused: 'bg-warning',
  success: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-destructive',
  critical: 'bg-destructive animate-pulse',
}

const toneLabel: Record<StatusTone, string> = {
  idle: 'Idle',
  running: 'Running',
  paused: 'Paused',
  success: 'Completed',
  warning: 'Warning',
  error: 'Failed',
  critical: 'Critical',
}

export function StatusDot({ tone, label, className }: { tone: StatusTone; label?: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-wide text-muted-foreground', className)}>
      <span className={cn('h-1.5 w-1.5 rounded-full', toneClass[tone])} aria-hidden />
      {label ?? toneLabel[tone]}
    </span>
  )
}
