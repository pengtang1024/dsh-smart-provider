#!/usr/bin/env node
/**
 * One entry point for the package's verification gate.
 *
 * Discovery, not registration (task-8 rev 4). Three tasks in a row hit the same
 * trap: a new suite sat on disk while nobody added it to a hardcoded array, so
 * the gate stayed green while the new tests never ran — a fake green. The full
 * gate now runs every test/*.test.mjs it finds, and the discovery guard below
 * turns "exists but never runs" into a hard failure that names the file.
 *
 * Several suites must load the REAL DSH packages (SmartAdapter extends
 * LlmAdapter from @deepseek-ai/dsh-llm), and those live inside the Electron
 * app.asar — only Electron's Node can read that archive. --unit therefore runs
 * an explicit pure-logic subset and prints the suites it is leaving out.
 *
 * Usage:
 *   node scripts/run-tests.mjs            # syntax check + every discovered suite
 *   node scripts/run-tests.mjs --unit     # pure-logic subset only, any Node
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, existsSync } from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const TEST_DIR = join(PKG, 'test')
const TEST_SUFFIX = '.test.mjs'
const UNIT_ONLY = process.argv.includes('--unit')

/**
 * The --unit whitelist: every suite that runs under plain Node, i.e. imports
 * nothing from @deepseek-ai/* and never reads the Electron app.asar. Keeping
 * this list exhaustive (not just the three original suites) is the point —
 * a pure-logic suite left out of --unit is a real gate gap. Verify per file
 * with `env -u DSH_NODE_EXECUTABLE -u DSH_PROFILE_DIR -u DSH_HOME -u DSH_PROFILE
 * node --test <file>` so a suite that silently reaches a locally-installed DSH
 * profile is not mistaken for pure logic: config.test.mjs (schema.js →
 * @deepseek-ai/schemastery) and pricing.test.mjs (spawn path → yaml from
 * ~/.dsh/profiles/desktop/node_modules) pass only with a local DSH runtime.
 * Both are therefore excluded here, still run by the full gate, and --unit
 * prints them as not covered.
 */
const UNIT_TESTS = [
  'test/health.test.mjs',
  'test/ranking.test.mjs',
  'test/query-cost.test.mjs',
  'test/cost-stats-cache.test.mjs',
  'test/stats-reset.test.mjs',
  'test/reset-remote.test.mjs',
  'test/routing-tier.test.mjs',
  'test/chain-tier.test.mjs',
  'test/tier-ids.test.mjs',
  'test/persistence.test.mjs',
  'test/hydration-billing.test.mjs',
  'test/health-snapshot.test.mjs',
  'test/remote-surface.test.mjs',
  'test/probe.test.mjs',
  'test/health-taxonomy.test.mjs',
  'test/cooldown-consistency.test.mjs',
  'test/note-failure-override.test.mjs',
  'test/free-policy.test.mjs',
  'test/free-ui-chain.test.mjs',
  'test/stats-host.test.mjs',
  'test/speed-sla.test.mjs',
  'test/evidence-recency.test.mjs',
  'test/ledger-read.test.mjs',
  // Daily shards + incremental window snapshot: pure Node (ledger files in a
  // temp dir, no DSH imports), so it belongs in the any-Node subset.
  'test/ledger-incremental.test.mjs',
  // Electron-only wiring suite: imports index.js (DSH app.asar). It is
  // registered here so --unit never silently misses it; under plain Node its
  // cases self-skip, and the full gate always runs them with the real runtime.
  'test/d1d2-wiring.test.mjs',
  // Electron-only fallback-round suite: its two pure ledger/normalization
  // cases run under any Node, while the 18 SmartAdapter cases need the DSH
  // app.asar runtime and self-skip otherwise. Registered for the same reason:
  // --unit must never silently miss it, and the full gate always runs all 20.
  'test/fallback-intelligence.test.mjs',
  // Dead-route eviction (task-4): all cases construct a SmartAdapter, so they
  // self-skip under plain Node and only the full gate exercises them. It is
  // registered here so --unit never silently misses the suite.
  'test/dead-route-skip.test.mjs',
  // Failure classification (task-3): 410 Gone / model-not-in-plan must reach
  // OFFLINE, not P4 UNKNOWN. Pure logic, runs under any Node.
  'test/model-gone.test.mjs',
  // Evidence-ranked smart chain (task-7): deriveEvidenceChain() is a PURE
  // function in lib/chains.js (no fs / no ctx / no clock), so the whole suite
  // runs under any Node. Registered so --unit cannot silently miss it.
  'test/evidence-chain.test.mjs',
  // Implicit-pool ranking (task-8): AccountPool.plan() reorder for `accounts: []`
  // is pure logic (no @deepseek-ai/*, no fs, no clock). Registered so --unit
  // cannot silently miss the regression gate that keeps the legacy path intact.
  'test/implicit-ranking.test.mjs',
  // Task-aware route ordering (task-9): rankRoutesForTask() is PURE logic, so
  // its ordering/regression cases run under any Node. The three end-to-end
  // cases build the real SmartAdapter and self-skip without the DSH runtime,
  // exactly like the other Electron-only suites — registered for the same
  // reason: --unit must never silently miss this suite.
  'test/task-rank.test.mjs',
  // Implicit-coupling guards: pure source-text / ledger-schema assertions, no
  // DSH imports, so they belong in the any-Node subset.
  'test/implicit-coupling.test.mjs',
  // Failure matrix: pure adapter/taxonomy assertions, no DSH runtime needed.
  'test/failure-matrix.test.mjs',
  // Hop evidence + extensible scoring registry (P2): pure ledger aggregation
  // and registry scoring, no DSH imports — runs under any Node.
  'test/hop-scoring.test.mjs',
  'test/accuracy-panel.test.mjs',
  // Shadow decision log: pure JSONL writer/parser, panel join and decision
  // metrics (temp dirs only, no DSH imports) - runs under any Node.
  'test/decision-log.test.mjs',
  // Cross-adapter thinking replay guard: pure history projection, no DSH imports.
  'test/history-projection.test.mjs',
  // Cache affinity, task-kind weights, quota pacing degradation (pure).
  'test/affinity.test.mjs',
  // Ledger task_kind: optional metadata, sanitization, old-row tolerance.
  'test/ledger-task-kind.test.mjs',
  // Task-kind weight shrinkage: monotone λ, tiny samples ~ global, gated activation.
  'test/task-shrink.test.mjs',
  // Conversation model picker visibility: the filter and catalog-store patch
  // are sliced out of client.js and executed in a vm; schema and locale counts
  // are source-level. No DSH imports, runs under any Node.
  'test/model-picker-visibility.test.mjs',
  // Discovery fallback timer: imports index.js (DSH app.asar), self-skips under
  // plain Node and runs under Electron in the full gate.
  'test/discovery-refresh.test.mjs',
  // v3.5.2 review fixes: pure-logic regressions for routing wiring, billing
  // exact-price/since contracts, client slot/save paths and package hygiene.
  'test/review-fix-routing.test.mjs',
  'test/review-fix-billing.test.mjs',
  'test/review-fix-client.test.mjs',
  'test/review-fix-packaging.test.mjs',
  'test/price-evidence.test.mjs',
  'test/ledger-archive.test.mjs',
  'test/model-discovery-exclusions.test.mjs',
  'test/cost-timeline-layout.test.mjs',
  // Pure-logic suites that were green under plain Node but missing here, i.e.
  // never ran in the publish gate (prepublishOnly / release.yml use --unit).
  'test/hop-cost-tier.test.mjs',
  'test/efficiency-pool.test.mjs',
  'test/free-exact-price.test.mjs',
  'test/free-signal-tuple.test.mjs',
  'test/health-ui.test.mjs',
  'test/chain-editor.test.mjs',
  'test/settings-render-smoke.test.mjs',
  // DSH runtime compatibility gate: manifest range consistency is pure; the
  // evaluatePluginCompatibility check self-skips without the Electron runtime.
  'test/dsh-compat-manifest.test.mjs',
]

/** Every source file worth a syntax check (client.js is browser code too). */
function sourceFiles() {
  const out = ['index.js', 'schema.js', 'client.js']
  for (const dir of ['lib', 'scripts', 'registry', 'test']) {
    const abs = join(PKG, dir)
    if (!existsSync(abs)) continue
    for (const entry of readdirSync(abs)) {
      if (['.js', '.mjs'].includes(extname(entry))) out.push(join(dir, entry))
    }
  }
  return out
}

/**
 * Every suite the full gate runs: all test/*.test.mjs, sorted so the order is
 * stable across machines and diffable between runs.
 */
function discoverSuites() {
  if (!existsSync(TEST_DIR)) return []
  return readdirSync(TEST_DIR)
    .filter(name => name.endsWith(TEST_SUFFIX))
    .sort()
    .map(name => `test/${name}`)
}

/**
 * Files in test/ the full gate would never execute: a typo'd name, the wrong
 * extension, a helper parked among the suites. With registration gone this is
 * the only way left to ship tests that never run, so it must be fatal.
 */
function undiscoveredFiles() {
  if (!existsSync(TEST_DIR)) return []
  const suites = new Set(discoverSuites().map(rel => rel.slice('test/'.length)))
  return readdirSync(TEST_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && !suites.has(entry.name))
    .map(entry => entry.name)
    .sort()
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: PKG,
    stdio: 'inherit',
    env: { ...process.env, ...env },
  })
  return result.status ?? 1
}

const suites = discoverSuites()
const ignored = undiscoveredFiles()
const unitSuites = UNIT_TESTS.filter(rel => existsSync(join(PKG, rel)))
const skipped = suites.filter(rel => !unitSuites.includes(rel))

// ---- discovery guard (runs in both modes) --------------------------------
console.log('== discovery guard ==')
console.log(`test dir: ${TEST_DIR} (pattern *${TEST_SUFFIX})`)
for (const rel of suites) console.log(`found ${rel}`)
if (suites.length === 0) {
  console.error(`\nFAIL: no *${TEST_SUFFIX} file under ${TEST_DIR} — the gate would pass without running anything.`)
  process.exit(1)
}
if (ignored.length > 0) {
  console.error(`\nFAIL: ${ignored.length} file(s) under test/ are never executed by the full gate:`)
  for (const name of ignored) console.error(`  test/${name}`)
  console.error(`Rename it to <name>${TEST_SUFFIX} (or move it out of test/) so it actually runs.`)
  process.exit(1)
}
for (const rel of UNIT_TESTS) {
  if (!unitSuites.includes(rel)) console.warn(`[warn] UNIT_TESTS lists ${rel}, which does not exist — the unit subset silently shrank`)
}

if (UNIT_ONLY) {
  if (unitSuites.length === 0) {
    console.error('\nFAIL: the UNIT_TESTS subset is empty, --unit would verify nothing.')
    process.exit(1)
  }
  console.log('\n== unit suites (pure logic, any Node) ==')
  console.log(`node --test ${unitSuites.join(' ')}`)
  if (skipped.length > 0) {
    console.log(`\n[note] ${skipped.length} discovered suite(s) are NOT in the --unit subset`)
    console.log('       (these need the DSH runtime from app.asar; only the full gate runs them):')
    for (const rel of skipped) console.log(`  ${rel}`)
  }
  process.exit(run(process.execPath, ['--test', ...unitSuites]))
}

let failed = false
console.log('\n== syntax check ==')
for (const file of sourceFiles()) {
  const status = run(process.execPath, ['--check', file])
  if (status !== 0) {
    console.error(`FAIL: ${file}`)
    failed = true
  } else {
    console.log(`ok   ${file}`)
  }
}
if (failed) process.exit(1)

const electron = process.env.DSH_NODE_EXECUTABLE
const useElectron = typeof electron === 'string' && electron && existsSync(electron)

if (useElectron) {
  console.log(`\n== full suite (${suites.length} discovered, DSH runtime via ELECTRON_RUN_AS_NODE) ==`)
  console.log(`ELECTRON_RUN_AS_NODE=1 ${electron} --test ${suites.join(' ')}`)
  process.exit(run(electron, ['--test', ...suites], { ELECTRON_RUN_AS_NODE: '1' }))
}

console.warn(
  '\n[warn] DSH_NODE_EXECUTABLE is not set (or points nowhere), so suites that load\n'
  + '       @deepseek-ai/* from app.asar cannot run. Falling back to the --unit subset;\n'
  + '       these discovered suites are SKIPPED:',
)
for (const rel of skipped) console.warn(`       skipped: ${rel}`)
console.warn('       Export DSH_NODE_EXECUTABLE to run the full gate.\n')
console.log(`node --test ${unitSuites.join(' ')}`)
process.exit(run(process.execPath, ['--test', ...unitSuites]))
