import * as React from 'react'
import { cn } from '@/lib/utils'

export function Checkbox({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      type="checkbox"
      className={cn('h-3.5 w-3.5 shrink-0 cursor-pointer appearance-none rounded-[2px] border border-border bg-card checked:border-primary checked:bg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-info', className)}
      {...props}
    />
  )
}
