import type { BenchmarkEvent } from '@/types'
import { db } from '@/storage/db'

export type VideoMessageKind = 'message' | 'failure' | 'compaction' | 'task' | 'handoff' | 'checkpoint'

export interface VideoMessage {
  kind: VideoMessageKind
  agentId: string
  text: string
  timestamp: number
}

export interface VideoPlanOptions {
  secondsPerMessage?: number
  maxDurationMs?: number
}

export interface VideoFrame {
  message: VideoMessage
  index: number
  startMs: number
  endMs: number
}

export interface VideoPlan {
  frames: VideoFrame[]
  durationMs: number
  width: number
  height: number
}

/** Turn a stored event log into an ordered narration of what happened. */
export function collectVideoMessages(events: BenchmarkEvent[]): VideoMessage[] {
  const messages: VideoMessage[] = []
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>
    let entry: VideoMessage | null = null
    switch (event.type) {
      case 'agent.message': {
        const text = String(payload.text ?? '').trim()
        if (text) entry = { kind: 'message', agentId: event.agentId, text, timestamp: event.timestamp }
        break
      }
      case 'failure.detected':
        entry = {
          kind: 'failure',
          agentId: event.agentId,
          text: `[${String(payload.category)}] ${String(payload.observedBehavior ?? '')}`,
          timestamp: event.timestamp,
        }
        break
      case 'compaction.completed':
        entry = {
          kind: 'compaction',
          agentId: event.agentId,
          text: `Compaction #${String(payload.cycle)}: ${String(payload.beforeTokens)} → ${String(payload.afterTokens)} tokens`,
          timestamp: event.timestamp,
        }
        break
      case 'task.submitted':
        entry = { kind: 'task', agentId: event.agentId, text: `Task ${String(payload.taskId)} submitted for evaluation`, timestamp: event.timestamp }
        break
      case 'handoff':
        entry = { kind: 'handoff', agentId: event.agentId, text: `${String(payload.from ?? '?')} → ${String(payload.to ?? '?')}`, timestamp: event.timestamp }
        break
      case 'checkpoint.reached':
        entry = {
          kind: 'checkpoint',
          agentId: event.agentId,
          text: `Checkpoint ${String(payload.checkpoint)}: ${String(payload.passed)} passed, ${String(payload.failed)} failed`,
          timestamp: event.timestamp,
        }
        break
      default:
        break
    }
    if (entry && entry.text.trim()) messages.push(entry)
  }
  return messages
}

/** Deterministic timeline used by both the recorder and its tests. */
export function planMessageVideo(messages: VideoMessage[], options: VideoPlanOptions = {}): VideoPlan {
  const width = 1280
  const height = 720
  const maxDurationMs = Math.max(1000, options.maxDurationMs ?? 60_000)
  if (messages.length === 0) return { frames: [], durationMs: 0, width, height }
  const requested = (options.secondsPerMessage ?? 0.9) * 1000
  const perMessage = Math.max(350, Math.min(requested, maxDurationMs / messages.length))
  const frames = messages.map((message, index) => ({
    message,
    index,
    startMs: index * perMessage,
    endMs: (index + 1) * perMessage,
  }))
  return { frames, durationMs: frames.length * perMessage, width, height }
}

export function isVideoExportSupported(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
  )
}

const MIME_CANDIDATES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']

export function videoMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm'
  return MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? 'video/webm'
}

export function videoExtension(mimeType: string): string {
  return mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'
}

export async function loadExperimentEvents(experimentId: string): Promise<BenchmarkEvent[]> {
  return db.benchmark_events.where('experimentId').equals(experimentId).sortBy('sequence')
}

export interface RenderVideoOptions extends VideoPlanOptions {
  title?: string
  subtitle?: string
  signal?: AbortSignal
}

export interface RenderedVideo {
  blob: Blob
  mimeType: string
  durationMs: number
  messageCount: number
}

/**
 * Records a real-time canvas replay of the message log into a WebM/MP4 blob.
 * This is the only browser-dependent part; planning is pure and tested.
 */
export async function renderMessageVideo(events: BenchmarkEvent[], options: RenderVideoOptions = {}): Promise<RenderedVideo> {
  if (!isVideoExportSupported()) {
    throw new Error('Video export requires a browser with canvas capture and MediaRecorder support.')
  }
  const messages = collectVideoMessages(events)
  if (messages.length === 0) throw new Error('No messages are available to record for this experiment.')
  const plan = planMessageVideo(messages, options)
  const mimeType = videoMimeType()

  const canvas = document.createElement('canvas')
  canvas.width = plan.width
  canvas.height = plan.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D rendering is unavailable.')

  const stream = canvas.captureStream(30)
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 })
  const chunks: BlobPart[] = []
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }))
    recorder.onerror = () => reject(new Error('The browser video recorder failed.'))
  })

  recorder.start(250)
  const startedAt = performance.now()
  try {
    await new Promise<void>((resolve, reject) => {
      const draw = () => {
        if (options.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'))
          return
        }
        const elapsed = performance.now() - startedAt
        drawVideoFrame(context, plan, elapsed, options)
        if (elapsed >= plan.durationMs) {
          resolve()
          return
        }
        requestAnimationFrame(draw)
      }
      requestAnimationFrame(draw)
    })
    // Hold the final frame briefly so the last message stays readable.
    await new Promise((resolve) => setTimeout(resolve, 400))
  } finally {
    recorder.stop()
    stream.getTracks().forEach((track) => track.stop())
  }
  const blob = await stopped
  return { blob, mimeType, durationMs: plan.durationMs, messageCount: messages.length }
}

const KIND_COLORS: Record<VideoMessageKind, string> = {
  message: '#fafafa',
  failure: '#ef4444',
  compaction: '#60a5fa',
  task: '#a1a1aa',
  handoff: '#f59e0b',
  checkpoint: '#60a5fa',
}

function drawVideoFrame(context: CanvasRenderingContext2D, plan: VideoPlan, elapsedMs: number, options: RenderVideoOptions) {
  const { width, height, frames } = plan
  context.fillStyle = '#09090b'
  context.fillRect(0, 0, width, height)

  context.fillStyle = 'rgba(250,250,250,0.06)'
  for (let x = 16; x < width; x += 24) {
    for (let y = 16; y < height; y += 24) context.fillRect(x, y, 1, 1)
  }

  context.fillStyle = '#fafafa'
  context.font = '600 22px ui-monospace, SFMono-Regular, Consolas, monospace'
  context.fillText('ContextDecay', 56, 64)
  context.fillStyle = '#a1a1aa'
  context.font = '13px ui-monospace, SFMono-Regular, Consolas, monospace'
  context.fillText(options.subtitle ?? 'Agent message replay', 56, 88)

  const progress = plan.durationMs > 0 ? Math.min(1, elapsedMs / plan.durationMs) : 1
  context.fillStyle = '#27272a'
  context.fillRect(56, 108, width - 112, 2)
  context.fillStyle = '#fafafa'
  context.fillRect(56, 108, (width - 112) * progress, 2)

  const frame = frames.find((candidate) => elapsedMs >= candidate.startMs && elapsedMs < candidate.endMs) ?? frames.at(-1)
  if (!frame) return
  const local = Math.min(1, (elapsedMs - frame.startMs) / Math.max(1, frame.endMs - frame.startMs))
  const accent = KIND_COLORS[frame.message.kind]

  context.fillStyle = '#0c0c0e'
  context.strokeStyle = '#27272a'
  context.lineWidth = 1
  roundRect(context, 56, 140, width - 112, height - 240, 3)
  context.fill()
  context.stroke()
  context.fillStyle = accent
  context.fillRect(56, 140, 3, height - 240)

  context.font = '600 12px ui-monospace, SFMono-Regular, Consolas, monospace'
  context.fillStyle = accent
  context.fillText(frame.message.kind.toUpperCase(), 84, 178)
  const kindWidth = context.measureText(frame.message.kind.toUpperCase()).width
  context.fillStyle = '#71717a'
  context.font = '12px ui-monospace, SFMono-Regular, Consolas, monospace'
  context.fillText(
    `${frame.message.agentId} · ${new Date(frame.message.timestamp).toLocaleTimeString([], { hour12: false })}`,
    84 + kindWidth + 16,
    178,
  )

  context.globalAlpha = Math.min(1, local * 3)
  context.fillStyle = '#fafafa'
  context.font = '20px ui-monospace, SFMono-Regular, Consolas, monospace'
  const lines = wrapText(context, frame.message.text, width - 200)
  const maxLines = Math.floor((height - 330) / 30)
  lines.slice(0, maxLines).forEach((line, index) => {
    context.fillText(line, 84, 232 + index * 30)
  })
  if (lines.length > maxLines) {
    context.fillStyle = '#71717a'
    context.fillText('…', 84, 232 + maxLines * 30)
  }
  context.globalAlpha = 1

  context.fillStyle = '#71717a'
  context.font = '12px ui-monospace, SFMono-Regular, Consolas, monospace'
  context.fillText(`${frame.index + 1} / ${frames.length}`, 56, height - 48)
  if (options.title) {
    context.fillText(options.title, width - 56 - context.measureText(options.title).width, height - 48)
  }
}

function wrapText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = []
  for (const paragraph of text.replace(/\r/g, '').split('\n')) {
    if (!paragraph.trim()) {
      lines.push('')
      continue
    }
    let current = ''
    for (const word of paragraph.split(/\s+/)) {
      const candidate = current ? `${current} ${word}` : word
      if (context.measureText(candidate).width <= maxWidth) {
        current = candidate
      } else {
        if (current) lines.push(current)
        current = word.length > 120 ? `${word.slice(0, 120)}…` : word
      }
    }
    if (current) lines.push(current)
  }
  return lines
}

function roundRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number) {
  context.beginPath()
  context.moveTo(x + radius, y)
  context.arcTo(x + width, y, x + width, y + height, radius)
  context.arcTo(x + width, y + height, x, y + height, radius)
  context.arcTo(x, y + height, x, y, radius)
  context.arcTo(x, y, x + width, y, radius)
  context.closePath()
}
