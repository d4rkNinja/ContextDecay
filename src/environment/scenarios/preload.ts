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
 * Builds a deterministic archive of project documentation whose size is
 * approximately the requested token count (4 characters per token). Used to
 * load a large context in one shot for context-scaling experiments.
 */
export function generatePreloadDocuments(state: EnvironmentState, seed: number, targetTokens: number): PreloadDocument[] {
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
  return documents
}
