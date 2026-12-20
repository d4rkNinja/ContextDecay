import { db } from './db'

export interface RecoveryReport {
  interruptedRuns: number
  interruptedRequests: number
  interruptedExperiments: number
}

/**
 * Reconciles state after a reload. In-flight model requests and runs cannot be
 * resumed transparently, so they are marked interrupted. State-changing tool
 * calls are never replayed automatically.
 */
export async function bootstrapRecovery(): Promise<RecoveryReport> {
  const report: RecoveryReport = { interruptedRuns: 0, interruptedRequests: 0, interruptedExperiments: 0 }
  const now = Date.now()
  const runs = await db.runs.filter((run) => run.status === 'running').toArray()
  for (const run of runs) {
    run.status = 'interrupted'
    run.endedAt = run.endedAt ?? now
    run.stopReason = run.stopReason ?? 'browser-session-interrupted'
    await db.runs.put(run)
    report.interruptedRuns += 1
  }
  const requests = await db.model_requests.filter((request) => request.status === 'started').toArray()
  for (const request of requests) {
    request.status = 'interrupted'
    request.completedAt = request.completedAt ?? now
    request.error = request.error ?? 'Browser session ended before request completion.'
    await db.model_requests.put(request)
    report.interruptedRequests += 1
  }
  const experiments = await db.experiments.filter((experiment) => experiment.status === 'running').toArray()
  for (const experiment of experiments) {
    experiment.status = 'interrupted'
    experiment.endedAt = experiment.endedAt ?? now
    await db.experiments.put(experiment)
    report.interruptedExperiments += 1
  }
  return report
}
