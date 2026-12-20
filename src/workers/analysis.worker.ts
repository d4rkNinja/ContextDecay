/// <reference lib="webworker" />
type WorkerRequest =
  | { id: number; type: 'estimate-tokens'; text: string }
  | { id: number; type: 'index-events'; events: Array<{ type: string; severity?: string; payload?: unknown }> }

type WorkerResponse =
  | { id: number; result: number }
  | { id: number; result: { byType: Record<string, number>; bySeverity: Record<string, number>; total: number; failureEvents: number; compactionEvents: number } }

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const request = event.data
  if (request.type === 'estimate-tokens') {
    const result = Math.ceil(request.text.length / 4)
    self.postMessage({ id: request.id, result } satisfies WorkerResponse)
    return
  }
  const byType: Record<string, number> = {}
  const bySeverity: Record<string, number> = {}
  let failureEvents = 0
  let compactionEvents = 0
  for (const item of request.events) {
    byType[item.type] = (byType[item.type] ?? 0) + 1
    const severity = item.severity ?? 'info'
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1
    if (item.type === 'failure.detected') failureEvents += 1
    if (item.type.startsWith('compaction.')) compactionEvents += 1
  }
  self.postMessage({
    id: request.id,
    result: { byType, bySeverity, total: request.events.length, failureEvents, compactionEvents },
  } satisfies WorkerResponse)
}

export {}
