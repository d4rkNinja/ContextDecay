# ContextDecay

A frontend-only research workstation for measuring how AI agents degrade during very long-running sessions. It runs real OpenAI Agents SDK workflows in the browser against a deterministic virtual project, tracks context growth, performs configurable compaction, probes instruction retention behaviorally, and records every failure with evidence.

No backend. No external database. No telemetry. API keys live in memory only.

## What it measures

- **Instruction adherence under context pressure**: pinned rules are re-tested through natural tasks, not memory quizzes.
- **Historical retention and compaction effectiveness**: rules and decisions introduced early must still shape behavior after compaction.
- **Structured tool reliability**: invalid arguments, hallucinated tools, repeated failed operations, raw tool-call leakage.
- **Memory and state consistency**: contradictions with prior decisions or rejected dependencies.
- **Task completion**: deterministic hidden assertions over virtual workspace state.
- **Compaction resilience**: matched probes before and after each cycle.
- **Error recovery**: recovery attempts, assisted recovery, and unrecovered loops.

Derived metrics include **EACW-95/EACW-90** (effective agentic context window), first failure token, first critical failure token, compaction endurance, mean steps before failure, and assisted recovery rate. Category scores carry Wilson confidence intervals in the exported JSON.

## Stack

React 19 · Vite · TypeScript · Tailwind CSS v4 · shadcn-style primitives · OpenAI Agents SDK (`@openai/agents`) · OpenAI JavaScript SDK · Zod · Zustand · Dexie/IndexedDB · Recharts · React Flow · TanStack Virtual · Web Workers · Vitest · Playwright.

## Getting started

```bash
npm install
npm run dev
```

Open the printed local URL. Real benchmark requests need a provider that permits browser-origin (CORS) requests. Enter the key at runtime in **New experiment**.

### Useful commands

```bash
npm run typecheck   # strict TypeScript check
npm test            # Vitest unit + SDK integration tests
npm run test:e2e    # Playwright browser test (builds must exist: npm run build)
npm run build       # production bundle
npm run lint        # oxlint
```

## Using the app

1. **New experiment**: enter an API key, endpoint, model, API integration (Responses or Chat Completions), context window, compaction strategy, budgets and specialist roles. **Workload scale** (1×–5×) multiplies modules, tasks and artifact size so context pressure can actually be reached: 1× is 12 modules / 25 tasks, 3× is 30 modules / 61 tasks, 5× is 60 modules / 121 tasks. **Workload length** can additionally run continuously toward 1,000 / 10,000 / 100,000 tasks: new modules are appended on demand, so memory stays bounded by the work actually reached instead of pre-building the entire workload. Every stopping condition accepts ∞ (stored as 0), meaning no limit for that dimension. Use **Test API compatibility** to verify CORS, streaming, usage and tool support.
2. **Dry-run validation** checks the configuration without executing.
3. **Start benchmark** runs the real provider. **Run demo** uses the deterministic mock provider and is labeled `DEMO` everywhere; demo results are not model evidence.
4. **Live workspace**: three resizable panels for topology and agent status, the virtualized event stream, and context/failure inspection. The stream has an auto-scroll toggle, jump-to-latest, and semantic colors per event family (tool, model, failure, compaction, handoff, lifecycle). Pause, resume, cancel active requests (the experiment continues), force compaction, and stop.
5. **Context analysis**: occupancy, cumulative tokens, compaction reduction, instruction retention by checkpoint, per-agent context, event distribution (indexed in a Web Worker) and the full compaction history.
6. **Failures**: filter by category, severity, recovery, agent, context range and compaction range; expand for evidence; replay the surrounding timeline from stored events with no model calls.
7. **Compare**: up to four experiments, configuration differences surfaced before any comparison, reliability heatmap, advertised vs measured context, latency and cost per successful task.
8. **Downloads**: the overview and live workspace share one download control for JSON results, CSV metrics, JSONL events, Markdown and HTML reports, reproducible configuration, and a **message replay video**. The video is rendered in real time on a canvas and recorded with `MediaRecorder` (WebM, or MP4 where supported), narrating messages, failures, compactions, handoffs, checkpoints and task submissions.

### Reloadable pages and deployment

Navigation is mirrored in the URL hash (`#/live`, `#/failures`, …), so a reload, bookmark or shared link restores the same page. The production build uses relative asset paths and is ready for static hosting. A GitHub Pages workflow is included at `.github/workflows/deploy.yml`; enable Pages with "GitHub Actions" as the source and every push to `main` publishes the app. Video export requires a secure context (HTTPS or localhost) but everything else runs anywhere.

## Architecture

```
src/
  app/            shell + research pages
  engine/         controller, orchestrator, event bus, budgets
  agents/         agent team factory (primary + specialists)
  providers/      OpenAI/compatible runtime, mock runtime for tests+demo
  context/        SDK session, token tracker, compaction engine
  environment/    virtual filesystem + environment state machine
  scenarios/      seeded workload generators and instruction probes
  tools/          Agents SDK tool catalog (Zod schemas)
  evaluation/     failure detectors, scoring, metrics
  telemetry/      stream adapter normalizing SDK events
  storage/        Dexie schema, persistence sink, recovery
  workers/        background event indexing
  reports/        JSON/CSV/JSONL/Markdown/HTML export
  stores/         Zustand UI state
  components/     UI primitives and domain components
```

The UI never drives agent execution directly. `BenchmarkController` owns the `EventBus` and `BenchmarkOrchestrator`; pages subscribe to normalized events and state updates. Events are batched (default 60 ms) before React sees them, and persisted incrementally to IndexedDB.

### Multi-agent design

Specialists (planner, executor, reviewer, recovery, compaction, optional evaluator) are created as genuine SDK `Agent` instances. The primary agent has SDK handoffs plus `asTool()` delegations. Delegated information is recorded as **assisted recovery**, never as the primary agent's natural retention. Each agent has its own SDK session and token accounting entry.

### Deterministic environment

The virtual project has a filesystem, module dependencies, policies, protected files, tasks with dependencies, bug reports, hidden assertions, test results, decisions and shared/agent memory. If a run leaves a task in progress, the task system resumes it instead of deadlocking its dependents, and a genuinely blocked workload is reported as failed rather than completed. Seeded generation makes every model receive an equivalent workload for a given seed. `run_tests` executes deterministic fixture assertions over virtual state, not arbitrary generated JavaScript.

### Context preload

For context-scaling experiments, the configuration can inject a large archival context in one shot before the first request (200K, 500K, 800K, 1M or 2M tokens, estimated at four characters per token). The archive is generated deterministically from the scenario and seed, so the same configuration produces the same material. This puts the agent at the target active-context size immediately instead of creeping up through tool calls. It is re-sent on every request, so it costs real input tokens, and the active-context stop must be set high enough (∞) or the run stops after the first step.

### Compaction modes

- **None**: keep the full history.
- **Provider-native**: `OpenAIResponsesCompactionSession` around the benchmark session (opaque; effectiveness is judged behaviorally).
- **Model-generated**: a dedicated compaction agent rewrites the active history; originals are archived for inspection only (optionally discarded when raw transcript retention is off).
- **Sliding window**: deterministic removal that preserves complete tool-call/result groups.

Triggers: token threshold, percentage of context window, step count, tool-call count, scheduled checkpoints, or manual. The compaction prompt is versioned and part of the experimental condition.

## Security and privacy

- Keys are entered at runtime, kept in memory in the Zustand store, never written to IndexedDB, logs, reports or exports, and excluded from request metadata.
- Reports and configuration exports redact credentials; `redactSecrets` also strips bearer tokens and `sk-` values from exported payloads.
- ContextDecay never proxies requests and never sends data to third-party telemetry.
- Browser-based credential handling is inherently exposed to the page context. Use a dedicated, restricted research key and only browser-compatible endpoints.
- A reload cannot resume an in-flight API stream. Interrupted runs and requests are marked `interrupted`; state-changing tool calls are never replayed automatically, and virtual environment writes are guarded by idempotency keys.

## Experimental validity

Each run records model, provider endpoint, SDK version (verified `0.24.0`), scenario version, prompt hash, tool schema hash, seed, generation parameters, compaction implementation/prompt version, and the context measurement method. Active context comes from provider usage when available; post-compaction or fallback values are labeled as estimates. Provider/API errors are stored separately from behavioral failures. Mock/demo runs are never mixed into real results.

## Known limitations

- Browser CORS support varies by provider; incompatible endpoints produce a clear error rather than a proxy.
- Provider-native compaction is opaque: its internal summary cannot be inspected.
- Context-window occupancy before the first request (and after compaction) is estimated from serialized history; values are marked estimated.
- Cost figures are estimates from user-supplied prices, not billing records.
- One browser tab runs one experiment at a time; long workloads require the tab to stay open.
- Small trial counts produce wide confidence intervals. A single failure is not treated as context collapse; sustained checkpoints are used.
- Real-provider behavior depends on the model's tool-calling support and rate limits.

## Verification status

The deterministic engine, SDK integration with the mock model, persistence, exports, replay-video planning, hash routing and browser demo flow are covered by 55 Vitest tests across 9 files plus a Playwright end-to-end test, and the production build succeeds. A live low-budget run against a real provider requires a user-supplied API key and was not executed in this environment.
