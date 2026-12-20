import { useState } from 'react'
import { Download, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { buildExport, type ExportFormat } from '@/reports/export'
import { loadExperimentEvents, renderMessageVideo, videoExtension } from '@/reports/message-video'
import type { BenchmarkEvent } from '@/types'
import { cn } from '@/lib/utils'

type ControlFormat = ExportFormat | 'video'

const FORMATS: Array<{ id: ControlFormat; label: string }> = [
  { id: 'json', label: 'JSON results' },
  { id: 'csv', label: 'CSV metrics' },
  { id: 'jsonl', label: 'JSONL events' },
  { id: 'markdown', label: 'Markdown report' },
  { id: 'html', label: 'HTML report' },
  { id: 'config', label: 'Reproducible config' },
  { id: 'video', label: 'Message replay video' },
]

export function ExportControls({
  experimentId,
  events,
  className,
  compact = false,
}: {
  experimentId: string
  events?: BenchmarkEvent[]
  className?: string
  compact?: boolean
}) {
  const [format, setFormat] = useState<ControlFormat>('json')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const run = async () => {
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      if (format === 'video') {
        setMessage('Recording the replay in real time. Keep this tab visible until the download starts.')
        const sourceEvents = events && events.length > 0 ? events : await loadExperimentEvents(experimentId)
        const rendered = await renderMessageVideo(sourceEvents, { title: experimentId.slice(0, 34) })
        downloadBlob(rendered.blob, `${experimentId}-replay.${videoExtension(rendered.mimeType)}`)
        setMessage(`Replay recorded: ${rendered.messageCount} messages over ${(rendered.durationMs / 1000).toFixed(1)}s.`)
      } else {
        const artifact = await buildExport(experimentId, format)
        downloadBlob(new Blob([artifact.content], { type: artifact.mime }), artifact.filename)
        setMessage(`Downloaded ${artifact.filename}.`)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Select
          value={format}
          onChange={(event) => setFormat(event.target.value as ControlFormat)}
          className={cn('h-8', compact ? 'w-40' : 'w-48')}
          disabled={busy}
          aria-label="Download format"
        >
          {FORMATS.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.label}</option>
          ))}
        </Select>
        <Button size="sm" variant="outline" onClick={() => void run()} disabled={busy || !experimentId}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
          {busy ? 'Working…' : 'Download'}
        </Button>
      </div>
      {format === 'video' && !busy ? (
        <p className="text-[10px] leading-snug text-muted-foreground">
          Records a real-time canvas replay of messages, failures, compactions, handoffs and checkpoints. Duration is capped at 60 seconds.
        </p>
      ) : null}
      {message ? <p className="text-[10px] leading-snug text-muted-foreground">{message}</p> : null}
      {error ? <p className="text-[10px] leading-snug text-destructive">{error}</p> : null}
    </div>
  )
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 500)
}
