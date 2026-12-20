import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export function MetricCard({
  label,
  value,
  sub,
  tone = 'default',
  mono = true,
}: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'default' | 'success' | 'warning' | 'destructive' | 'info'
  mono?: boolean
}) {
  const toneClass = {
    default: 'text-foreground',
    success: 'text-success',
    warning: 'text-warning',
    destructive: 'text-destructive',
    info: 'text-info',
  }[tone]
  return (
    <div className="rounded-[3px] border border-border bg-card px-4 py-3">
      <div className="text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">{label}</div>
      <div className={cn('mt-1 text-2xl leading-tight tracking-tight', mono && 'font-mono', toneClass)}>{value}</div>
      {sub ? <div className="mt-1 text-[11px] text-muted-foreground">{sub}</div> : null}
    </div>
  )
}
