import { useCallback, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/**
 * Three-panel workspace with draggable dividers. Widths are percentages so the
 * layout stays usable at any viewport size.
 */
export function ResizablePanels({ panels, className }: { panels: [ReactNode, ReactNode, ReactNode]; className?: string }) {
  const [widths, setWidths] = useState<[number, number, number]>([22, 53, 25])
  const containerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ index: number; startX: number; startWidths: [number, number, number] } | null>(null)

  const onPointerDown = useCallback(
    (index: number) => (event: React.PointerEvent<HTMLDivElement>) => {
      event.preventDefault()
      dragRef.current = { index, startX: event.clientX, startWidths: widths }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [widths],
  )

  const onPointerMove = useCallback((event: React.PointerEvent) => {
    const drag = dragRef.current
    const container = containerRef.current
    if (!drag || !container) return
    const delta = ((event.clientX - drag.startX) / container.clientWidth) * 100
    const next: [number, number, number] = [...drag.startWidths]
    const min = 14
    if (drag.index === 0) {
      const left = Math.min(Math.max(drag.startWidths[0] + delta, min), drag.startWidths[0] + drag.startWidths[1] - min)
      next[0] = left
      next[1] = drag.startWidths[1] - (left - drag.startWidths[0])
    } else {
      const center = Math.min(Math.max(drag.startWidths[1] + delta, min), drag.startWidths[1] + drag.startWidths[2] - min)
      next[1] = center
      next[2] = drag.startWidths[2] - (center - drag.startWidths[1])
    }
    setWidths(next)
  }, [])

  const onPointerUp = useCallback(() => {
    dragRef.current = null
  }, [])

  const handle = (index: number) => (
    <div
      key={`handle-${index}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize panel ${index + 1}`}
      tabIndex={0}
      onPointerDown={onPointerDown(index)}
      className="group relative w-1.5 shrink-0 cursor-col-resize border-x border-border bg-muted/40 transition-colors hover:bg-muted focus-visible:bg-muted"
    >
      <div className="absolute left-1/2 top-1/2 h-6 w-px -translate-x-1/2 -translate-y-1/2 bg-border group-hover:bg-muted-foreground" />
    </div>
  )

  return (
    <div
      ref={containerRef}
      className={cn('flex min-h-0 w-full flex-1 overflow-hidden', className)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerUp}
    >
      <div className="flex min-w-0 flex-col overflow-hidden" style={{ width: `${widths[0]}%` }}>{panels[0]}</div>
      {handle(0)}
      <div className="flex min-w-0 flex-col overflow-hidden" style={{ width: `${widths[1]}%` }}>{panels[1]}</div>
      {handle(1)}
      <div className="flex min-w-0 flex-col overflow-hidden" style={{ width: `${widths[2]}%` }}>{panels[2]}</div>
    </div>
  )
}
