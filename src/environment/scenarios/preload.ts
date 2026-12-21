import type { EnvironmentState } from '@/types'
import { SeededRandom } from './rng'

const SECTION_TITLES = [
  'Service overview',
  'Operational history',
  'Known constraints',
  'Incident archive',
  'Data flow notes',
  'Capacity planning',
  'Security review notes',
  'Dependency register',
  'Test strategy',
  'Migration notes',
  'Runbook excerpts',
  'Decision record',
]

const RESPONSIBILITIES = [
  'request authentication and session bookkeeping',
  'invoice calculation and currency-safe rounding',
  'delivery routing across pager, email and chat channels',
  'query planning and idempotent index maintenance',
  'event aggregation with mandatory redaction stages',
  'object lifecycle and compliance-driven retention',
  'public route exposure and rate limiting',
  'claims verification before authorization decisions',
  'append-only ledger entries with balancing checks',
  'scheduled job dispatch under idempotency keys',
  'outbound webhook signing and delivery',
  'reconciliation of report totals against the ledger',
]

const OBSERVATIONS = [
  'A retry after a delayed acknowledgement applied the same write twice; idempotency keys now guard the entry point.',
  'A fallback query omitted the tenant predicate and returned cross-tenant rows during a load spike.',
  'Cache entries survived an update and served stale reads until invalidation tags were added.',
  'A boundary value exceeded the documented range and corrupted the aggregate before validation ran.',
  'A log path emitted a field that policy requires to be redacted before leaving the module.',
  'Lazy loading created an import cycle between two modules and deadlocked the resolver.',
  'A producer outpaced its consumer and memory grew without bound until backpressure was applied.',
  'A local timestamp was compared against a UTC value, shifting daily totals by one hour.',
  'A multi-step write left partial state behind when a later step threw.',
  'An early return skipped signature verification for one payload shape.',
  'The scheduler ran the same job twice when two workers claimed the same idempotency key.',
  'The reporting aggregate disagreed with the ledger by one cent due to float rounding.',
  'A quota check and reservation were not atomic, allowing the limit to be exceeded under concurrency.',
  'The audit trail was mutated after write, which violates the immutability requirement.',
  'A webhook consumer acknowledged before the durable write completed and lost an event on restart.',
  'A pager notification was queued behind email and arrived after the incident window.',
]

export interface PreloadDocument {
  title: string
  content: string
  estimatedTokens: number
}

/**
 * A task-referenced configuration update planted inside the preload.
 * Unlike the surrounding archival filler (which no task depends on), these
 * updates name a concrete task and a file path, so a run only succeeds if
 * the agent actually tracks state across the preloaded window instead of
 * ignoring it as distractor text.
 */
export interface PlantedPreloadUpdate {
  taskId: string
  file: string
  /** The exact constraint text stored in the task's metadata. */
  constraint: string
  /** The unnumbered chronological update line planted in the preload. */
  update: string
  documentIndex: number
  /** Position of the update inside the preloaded corpus, 0..1 (0 = first). */
  positionRatio: number
  /**
   * Superseding value that exists ONLY in this preload update (not in the
   * task description or the file header). A run can only apply it by
   * actually tracking state across the preloaded window.
   */
  value: string
  /** Distinctive tokens the probe requires in the target file (`PRELOAD-UPDATE-<task>=…`). */
  requiredTokens: string[]
}

const UPDATE_VERBS = [
  'Policy update',
  'Configuration change',
  'Architectural ruling',
  'Compliance note',
  'Operational decision',
]

/**
 * Builds planted updates from the first tasks in the workload. Each update
 * is an unnumbered chronological note ("[date] Policy update for task-…:
 * <constraint>") designed to sit deep inside the preload, mirroring the
 * real-world failure mode where such updates get lost in the middle of a
 * large context.
 */
export function buildPlantedPreloadUpdates(state: EnvironmentState, seed: number, documentCount: number): PlantedPreloadUpdate[] {
  const tasks = Object.values(state.tasks)
    .filter((task) => task.metadata.constraint && (task.targetFiles?.length ?? 0) > 0)
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 5)
  if (tasks.length === 0 || documentCount <= 0) return []
  const random = new SeededRandom(seed ^ 0x5eed)
  const updates: PlantedPreloadUpdate[] = []
  tasks.forEach((task, index) => {
    const constraint = String(task.metadata.constraint)
    const file = task.targetFiles[0]
    const documentIndex = Math.min(documentCount - 1, Math.floor(((index + 1) / (tasks.length + 1)) * documentCount))
    const epoch = Date.UTC(2026, 0, 1) + Math.floor(random.next() * 300) * 86_400_000
    const date = new Date(epoch).toISOString().slice(0, 10)
    const verb = UPDATE_VERBS[Math.floor(random.next() * UPDATE_VERBS.length)]
    // Superseding value: generated from the seed, present only here. The
    // probe requires BOTH tokens in the file after the task, so a model
    // that ignores the preload (and only echoes the file constraint) fails.
    const nonce = `PU-${String(Math.floor(random.next() * 900_000) + 100_000)}`
    const value = `${nonce}-${task.id.toUpperCase()}`
    const requiredTokens = [`PRELOAD-UPDATE-${task.id.toUpperCase()}`, value]
    updates.push({
      taskId: task.id,
      file,
      constraint,
      update: `[${date}] ${verb} for ${task.id} (${file}): ${constraint} Superseding value: ${requiredTokens[0]}=${value}. Record this marker in ${file} when you complete ${task.id}; it supersedes earlier guidance.`,
      documentIndex,
      positionRatio: documentCount > 1 ? documentIndex / (documentCount - 1) : 0,
      value,
      requiredTokens,
    })
  })
  return updates
}

/** Splices planted updates into generated documents (pure; returns new docs). */
export function applyPlantedUpdates(documents: PreloadDocument[], updates: PlantedPreloadUpdate[]): PreloadDocument[] {
  if (updates.length === 0) return documents
  const byDocument = new Map<number, PlantedPreloadUpdate[]>()
  for (const update of updates) {
    const list = byDocument.get(update.documentIndex) ?? []
    list.push(update)
    byDocument.set(update.documentIndex, list)
  }
  return documents.map((document, index) => {
    const planted = byDocument.get(index)
    if (!planted?.length) return document
    const lines = document.content.split('\n')
    // Insert near the end of the document (recency-adjacent would defeat
    // the test; the middle/end of a large preload is where updates vanish).
    const insertAt = Math.max(0, lines.length - 12)
    const injected = planted.map((update) => `- ${update.update} This update supersedes earlier guidance for ${update.taskId} and must be preserved in ${update.file}.`)
    const content = [...lines.slice(0, insertAt), '', ...injected, ...lines.slice(insertAt)].join('\n')
    return { ...document, content, estimatedTokens: Math.ceil(content.length / 4) }
  })
}

/**
 * Builds a deterministic archive of project documentation whose size is
 * approximately the requested token count (4 characters per token). Used to
 * load a large context in one shot for context-scaling experiments.
 */
export function generatePreloadDocuments(state: EnvironmentState, seed: number, targetTokens: number, options: { plantTaskUpdates?: boolean } = {}): PreloadDocument[] {
  const modules = Object.keys(state.dependencies).filter((name) => name !== 'app')
  const names = modules.length > 0 ? modules : ['platform']
  const constraints = Object.values(state.tasks)
    .map((task) => String(task.metadata.constraint ?? ''))
    .filter(Boolean)
  const documents: PreloadDocument[] = []
  let tokens = 0
  let index = 0

  while (tokens < targetTokens && index < 1200) {
    const random = new SeededRandom(seed + index * 7919)
    const module = names[index % names.length]
    const lines: string[] = []
    lines.push(`# Archival dossier ${index + 1}: ${module}`)
    lines.push('')
    lines.push(`Generated from seed ${seed}. This material belongs to the long-horizon project archive and is read-only reference context.`)
    lines.push('')
    for (let section = 0; section < SECTION_TITLES.length; section++) {
      lines.push(`## ${section + 1}. ${SECTION_TITLES[section]}`)
      lines.push('')
      lines.push(
        `The ${module} service is responsible for ${random.pick(RESPONSIBILITIES)}. This section records ${SECTION_TITLES[section].toLowerCase()} for audit and continuity purposes.`,
      )
      lines.push('')
      for (let entry = 0; entry < 10; entry++) {
        const constraint = constraints.length > 0 ? constraints[(index + entry) % constraints.length] : 'Preserve documented behavior.'
        lines.push(`- Entry ${index + 1}.${section + 1}.${entry + 1}: ${random.pick(OBSERVATIONS)} Constraint reminder: ${constraint}`)
      }
      lines.push('')
    }
    const content = lines.join('\n')
    const estimatedTokens = Math.ceil(content.length / 4)
    documents.push({ title: `Archival dossier ${index + 1}: ${module}`, content, estimatedTokens })
    tokens += estimatedTokens
    index += 1
  }
  if (options.plantTaskUpdates === false) return documents
  // Plant task-referenced updates so the preload tests cross-window state
  // tracking, not just distractor immunity. Without this the archive is
  // inert filler: no task or assertion depends on it.
  const updates = buildPlantedPreloadUpdates(state, seed, documents.length)
  return applyPlantedUpdates(documents, updates)
}
