import { cn } from '@/lib/utils'

export function Progress({ value, className, tone = 'default' }: { value: number; className?: string; tone?: 'default' | 'success' | 'warning' | 'destructive' }) {
  const clamped = Math.max(0, Math.min(1, value))
  const toneClass = {
    default: 'bg-foreground',
    success: 'bg-success',
    warning: 'bg-warning',
    destructive: 'bg-destructive',
  }[tone]
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-[1px] bg-muted', className)} role="progressbar" aria-valuenow={Math.round(clamped * 100)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn('h-full transition-[width] duration-300', toneClass)} style={{ width: `${clamped * 100}%` }} />
    </div>
  )
}
