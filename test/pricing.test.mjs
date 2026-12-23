/**
 * Unit tests for lib/pricing.js — 落地规格 C3 acceptance list.
 * Run: node --test test/pricing.test.mjs   (pure logic, any Node)
 *
 * Self-contained: the "user table" cases write a temp JSON file into os.tmpdir()
 * and delete it afterwards; nothing is left in the repo.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync, mkdirSync as mkDir, readFileSync, readdirSync, symlinkSync, writeFileSync,
  mkdtempSync, rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const HERE = new URL('.', import.meta.url).pathname
const EXAMPLE_PATH = join(HERE, '..', 'lib', 'pricing.example.json')
const DEFAULT_PATH = join(HERE, '..', 'lib', 'pricing.json')

// lib/pricing.js caches INDEX per process, so each scenario needs a fresh
// module instance — load it with a per-case query string.
async function freshPricing(env = {}) {
  const saved = { ...process.env }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const mod = await import(`../lib/pricing.js?case=${encodeURIComponent(mkdtempSync(join(tmpdir(), 'pricing-')))}`)
  mod.pricingSource() // force the lazy INDEX load while the env override is active
  for (const [k, v] of Object.entries(saved)) process.env[k] = v
  return mod
}

/** A minimal user table with one real price, one zero row, one null-cache row. */
function writeUserTable(dir) {
  const file = join(dir, 'pricing.user.json')
  writeFileSync(file, JSON.stringify({
    _note: 'test fixture',
    entries: [
      { provider: 'acme', model: 'paid-model', input: 2e-6, output: 8e-6, cacheRead: 5e-7, cacheWrite: null },
      { provider: 'acme', model: 'free-model', input: 0, output: 0, cacheRead: null, cacheWrite: null },
      { provider: 'bare', model: 'shared-model', input: 1e-6, output: 3e-6 },
    ],
  }), 'utf8')
  return file
}

// ---------------------------------------------------------------------------
// C3-1: the example export is never auto-loaded
// ---------------------------------------------------------------------------

test('C3-1: product default never loads pricing.example.json', async () => {
  const example = JSON.parse(readFileSync(EXAMPLE_PATH, 'utf8'))
  assert.equal(example._example, true, 'example file must be explicitly marked _example:true')

  const { priceFor, pricingSource, priceCount, pricingHasRealPrices } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  assert.equal(pricingSource(), 'default')
  assert.equal(pricingHasRealPrices(), false, 'default table must not carry real vendor prices')
  // A model that exists ONLY in the author's example export resolves to a
  // tier estimate, never to the author's historical price.
  const priced = example.entries.find(e => (e.input ?? 0) > 0 || (e.output ?? 0) > 0)
  assert.ok(priced, 'example export must contain at least one priced row for this test')
  const got = priceFor(priced.provider, priced.model)
  assert.equal(got.known, false)
  assert.equal(got.estimated, true)
  assert.ok(['free', 'low', 'mid', 'high'].includes(got.priceTier))
  assert.notEqual(got.input, priced.input)
  assert.notEqual(got.output, priced.output)
  // And the loaded row count equals the DEFAULT table, not the 151-row export.
  const def = JSON.parse(readFileSync(DEFAULT_PATH, 'utf8'))
  assert.equal(priceCount(), def.entries.length)
})

// ---------------------------------------------------------------------------
// C3-2: no user table -> coarse tier estimate, never throws
// ---------------------------------------------------------------------------

test('C3-2: unknown model -> estimated tier guess with known:false', async () => {
  const { priceFor, estimateCost } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  const est = priceFor('no-such', 'model-xyz')
  assert.equal(est.known, false)
  assert.equal(est.estimated, true)
  assert.ok(['free', 'low', 'mid', 'high'].includes(est.priceTier))
  assert.ok(est.input >= 0 && est.output >= 0)
  // estimateCost propagates the flags and never throws on empty usage.
  const cost = estimateCost({ inputTokens: 1000, outputTokens: 100 }, 'no-such', 'model-xyz')
  assert.equal(cost.known, false)
  assert.equal(cost.estimated, true)
  assert.equal(cost.priceTier, est.priceTier)
  // Unknown price is NOT zero: no money figure exists until a real row does.
  assert.equal(cost.estimatedCostUsd, null)
})

test('C3-2b: free-suffixed unknown model guesses tier "free" (zero estimate)', async () => {
  const { priceFor } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  const est = priceFor('some-gw', 'tiny-free')
  assert.equal(est.known, false)
  assert.equal(est.estimated, true)
  assert.equal(est.priceTier, 'free')
  assert.equal(est.input + est.output, 0)
})

test('C3-2c: default table ships no rows; models resolve to tier estimates', async () => {
  const { priceFor } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  const def = JSON.parse(readFileSync(DEFAULT_PATH, 'utf8'))
  assert.equal(def._rows, 0, 'default table must not ship any price row')
  assert.equal(def.entries.length, 0, 'default table must not carry user routes')
  // The old x-opencode-free zero-price rows no longer ship: every model —
  // including a formerly "free" one — is a coarse estimate, never a real row.
  for (const [provider, model] of [
    ['x-opencode-free', 'hy4flash-free'],
    ['workbuddy', 'hy4flash-free'],
    ['acme', 'paid-model'],
  ]) {
    const got = priceFor(provider, model)
    assert.equal(got.known, false)
    assert.equal(got.estimated, true)
    assert.ok(['free', 'low', 'mid', 'high'].includes(got.priceTier))
  }
})

// ---------------------------------------------------------------------------
// C3-3: explicit user table -> exact prices (same behavior as before)
// ---------------------------------------------------------------------------

test('C3-3: DSH_SMART_PRICING_FILE -> exact prices, exact/fallback resolution', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pricing-user-'))
  try {
    const file = writeUserTable(dir)
    const { priceFor, pricingSource, pricingHasRealPrices } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    assert.equal(pricingSource(), 'user')
    assert.equal(pricingHasRealPrices(), true)
    const paid = priceFor('acme', 'paid-model')
    assert.equal(paid.known, true)
    assert.equal(paid.input, 2e-6)
    assert.equal(paid.output, 8e-6)
    assert.equal(paid.cacheRead, 5e-7)
    assert.equal(paid.cacheWrite, 2e-6, 'cacheWrite:null falls back to input')
    const free = priceFor('acme', 'free-model')
    assert.equal(free.known, true)
    assert.equal(free.input + free.output, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C3-3b: bare-model fallback picks cheapest entry and degrades malformed table', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pricing-user-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, '{ this is not json', 'utf8')
    const { pricingSource, priceFor } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    // Malformed user table -> degrade to product default, never throw.
    assert.equal(pricingSource(), 'default')
    assert.equal(priceFor('x', 'whatever').estimated, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C3-3c: bare-model fallback across providers picks the cheapest', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pricing-user-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'a', model: 'shared-model', input: 5e-6, output: 9e-6 },
      { provider: 'b', model: 'shared-model', input: 1e-6, output: 3e-6 },
    ] }), 'utf8')
    const { priceFor } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    const got = priceFor('c', 'shared-model') // provider c missing -> bare-model fallback
    assert.equal(got.known, true)
    assert.equal(got.input, 1e-6, 'must pick the cheapest combined price')
    assert.equal(got.output, 3e-6)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('C3-3d: a malformed rate is rejected, never a NaN/negative known price', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pricing-user-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'acme', model: 'nan-model', input: 'abc', output: 1e-6 },
      { provider: 'acme', model: 'negative-model', input: -1, output: 1e-6 },
    ] }), 'utf8')
    const { priceFor, estimateCost } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    for (const model of ['nan-model', 'negative-model']) {
      const price = priceFor('acme', model)
      assert.equal(price.known, false, `${model}: an unusable row must fall back to a tier estimate`)
      const est = estimateCost({ inputTokens: 1000, outputTokens: 100 }, 'acme', model)
      assert.equal(est.estimatedCostUsd, null, `${model}: unknown cost is null, never NaN or negative`)
      assert.equal(est.known, false)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// C3-4: reasoning/cacheOutput missing-field degradation (ranking parity)
// ---------------------------------------------------------------------------

test('C3-4: missing reasoning/cacheOutput fields still degrade to output (ranking resolveEffectivePrice parity)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pricing-user-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'acme', model: 'paid-model', input: 2e-6, output: 8e-6, cacheRead: 5e-7, cacheWrite: null },
    ] }), 'utf8')
    const { priceFor } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    const paid = priceFor('acme', 'paid-model')
    // The table has no reasoning/cacheOutput key at all; ranking's fallback
    // chain (reasoning->output, cacheOutput->output) must still see a price.
    assert.equal(paid.reasoning, undefined)
    assert.ok(paid.output > 0, 'output rate present for reasoning fallback')
    assert.ok(paid.cacheWrite > 0, 'cacheWrite null resolved to input inside priceFor')
    // priceFor itself never invents reasoning keys — the degradation lives in ranking.
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// C3-5: gen-custom-routes anchor degrade + original path (spawn, pure node)
// ---------------------------------------------------------------------------

const { spawnSync } = await import('node:child_process')
const { mkdtempSync: mkTmp2, mkdirSync, writeFileSync: wFile, rmSync: rmDir } = await import('node:fs')
const PKG_ROOT = join(HERE, '..')

/**
 * registry-lib loads the real `yaml` package from a DSH profile anchor. The
 * generated tests used to point DSH_HOME at the developer's real ~/.dsh, which
 * breaks under an empty temporary HOME (the audit's hermetic-gate requirement).
 * Build a throwaway DSH_HOME that anchors the REAL yaml package (located from
 * DSH_NODE_EXECUTABLE / known install roots, NOT from $HOME), so the suite is
 * hermetic in both environments.
 */
function findYamlPackage() {
  const candidates = []
  // 1) DSH install root derived from the running executable (Linux + macOS
  //    layouts). This is the canonical anchor: it ships the yaml dependency and
  //    works under an empty HOME as long as the DSH install is present.
  const exes = [process.execPath, process.env.DSH_NODE_EXECUTABLE]
    .filter(raw => typeof raw === 'string' && raw !== '')
  const appRoots = new Set()
  for (const exe of exes) {
    const binDir = dirname(exe)
    appRoots.add(binDir)
    appRoots.add(dirname(binDir))
  }
  for (const root of appRoots) {
    candidates.push(join(root, 'resources', 'app.asar.unpacked', 'node_modules', 'yaml'))
    candidates.push(join(root, 'resources', 'app.asar', 'node_modules', 'yaml'))
    candidates.push(join(root, 'Resources', 'app.asar.unpacked', 'node_modules', 'yaml'))
    candidates.push(join(root, 'Resources', 'app.asar', 'node_modules', 'yaml'))
    candidates.push(join(root, 'node_modules', 'yaml'))
  }
  // 2) Known install roots (last resort for non-standard launch commands).
  candidates.push('/opt/DSH NEXT/resources/app.asar.unpacked/node_modules/yaml')
  candidates.push('/opt/DSH NEXT/resources/app.asar/node_modules/yaml')
  candidates.push('/usr/lib/dsh-next/resources/app.asar.unpacked/node_modules/yaml')
  candidates.push('/usr/lib/dsh-next/resources/app.asar/node_modules/yaml')
  // 3) The current profile is a convenience for a plain-Node run; never a
  //    passwd-home lookup (that made the empty-HOME gate machine-dependent).
  if (process.env.HOME) candidates.push(join(process.env.HOME, '.dsh', 'profiles', 'desktop', 'node_modules', 'yaml'))
  return candidates.find(candidate => existsSync(join(candidate, 'package.json')))
}

const YAML_PKG = findYamlPackage()
// When the install ships no discoverable yaml, the gen cases are honestly
// skipped instead of hitting an unrelated machine's profile.
const FIXTURE_DSH_HOME = mkdtempSync(join(tmpdir(), 'gen-dsh-home-'))
const FIXTURE_PROFILE = join(FIXTURE_DSH_HOME, 'profiles', 'desktop')
mkDir(join(FIXTURE_PROFILE, 'node_modules'), { recursive: true })
writeFileSync(join(FIXTURE_PROFILE, 'package.json'),
  '{"name":"dsh-smart-provider-test-fixture","private":true}\n', 'utf8')
/** Copy a directory tree with plain fs reads — the asar virtual FS supports
 *  readdirSync/readFileSync but NOT symlinked directories (createRequire would
 *  fail with MODULE_NOT_FOUND), so an install inside app.asar must be copied. */
function copyTree(src, dst) {
  mkDir(dst, { recursive: true })
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = join(src, entry.name)
    const to = join(dst, entry.name)
    if (entry.isDirectory()) copyTree(from, to)
    else writeFileSync(to, readFileSync(from))
  }
}

/** Install (or re-install) the yaml package into the fixture profile. */
function installFixtureYaml() {
  const dest = join(FIXTURE_PROFILE, 'node_modules', 'yaml')
  if (YAML_PKG.includes('.asar')) copyTree(YAML_PKG, dest)
  else symlinkSync(YAML_PKG, dest, 'dir')
}

// A fresh anchor filename per retry: Node caches FAILED resolution lookups per
// parent path, so re-probing through the same package.json after installing
// would keep answering "not found". The anchor is only a resolution base.
let yamlAnchorSeq = 0
let yamlAnchor = join(FIXTURE_PROFILE, 'package.json')

function yamlLoads(anchor = yamlAnchor) {
  try {
    createRequire(anchor)('yaml')
    return true
  } catch {
    return false
  }
}

/**
 * Make sure the fixture can actually `require('yaml')`. A copy out of app.asar
 * is validated, not assumed: if it is missing or broken it is rebuilt once.
 */
function ensureFixtureYaml() {
  if (yamlLoads()) return true
  if (!YAML_PKG) return false
  const dest = join(FIXTURE_PROFILE, 'node_modules', 'yaml')
  try { rmSync(dest, { recursive: true, force: true }) } catch { /* best effort */ }
  try {
    installFixtureYaml()
    yamlAnchorSeq += 1
    yamlAnchor = join(FIXTURE_PROFILE, `package-retry-${yamlAnchorSeq}.json`)
    writeFileSync(yamlAnchor, '{"name":"dsh-yaml-anchor","private":true}\n', 'utf8')
    return yamlLoads()
  } catch {
    return false
  }
}

// Install BEFORE any require probe: a probed-and-missing package would poison
// the resolution cache for the fixture parent path.
try { if (YAML_PKG) installFixtureYaml() } catch { /* genTest skips below */ }
after(() => rmSync(FIXTURE_DSH_HOME, { recursive: true, force: true }))

// When the install ships no discoverable yaml (or the asar copy cannot be
// loaded), the gen cases are honestly skipped instead of relying on a
// machine's profile; the check runs per test so a transient failure skips too.
const genTest = (name, fn) => test(name, context => {
  if (!ensureFixtureYaml()) {
    context.skip('yaml package not available')
    return
  }
  return fn(context)
})


// ---------------------------------------------------------------------------
// task-40: buildPricing() must not synthesize a zero-price row for a route
// explicitly marked status:unavailable (a badge id / top-level plugin, not a
// working model). Otherwise the free classifier upgrades a name-only weak
// signal to "measured". These are pure-function checks, no file writes.
// ---------------------------------------------------------------------------

test('task-40: buildPricing filters status:unavailable, keeps available zero rows', async () => {
  const { buildPricing } = await import('../registry/registry-lib.mjs')
  const doc = {
    version: 1,
    routes: [{
      id: 'x-test-free', tier: 'free',
      models: [
        { id: 'free-ok', status: 'available' },
        { id: 'free-unverified' },
        { id: 'free-badge', status: 'unavailable' },
        { id: 'free-weak', status: 'unverified' },
      ],
    }],
  }
  const rows = buildPricing(doc)
  assert.deepEqual(rows.map(e => e.model), ['free-ok', 'free-unverified', 'free-weak'])
  for (const row of rows) {
    assert.equal(row.provider, 'x-test-free')
    assert.equal(row.input, 0)
    assert.equal(row.output, 0)
  }
})

test('task-40: an unavailable row with a real m.price is also excluded', async () => {
  const { buildPricing } = await import('../registry/registry-lib.mjs')
  const rows = buildPricing({ routes: [{ id: 'x-test', tier: 'standard', models: [
    { id: 'paid-unavailable', status: 'unavailable', price: { input: 1e-6, output: 2e-6 } },
    { id: 'paid-ok', price: { input: 1e-6, output: 2e-6 } },
  ] }] })
  assert.deepEqual(rows.map(e => e.model), ['paid-ok'])
})


function makeCordisHome(withAnchors) {
  const home = mkTmp2(join(tmpdir(), 'gen-home-'))
  const profileDir = join(home, '.dsh', 'profiles', 'desktop')
  mkdirSync(profileDir, { recursive: true })
  const body = withAnchors
    ? [
        '# fixture patch',
        '- id: agent-default-model',
        '  name: "@deepseek-ai/dsh-agent-default-model"',
        '  config:',
        '    provider: workbuddy',
        '    model: glm-5.3-flash',
        '- id: smart-provider',
        '  name: "@local/dsh-smart-provider"',
        '  config: {}',
        '- id: llm-pi-ai',
        '  name: "@deepseek-ai/dsh-llm-pi-ai"',
        '  config:',
        '    providers:',
        '      opencode-go:',
        '        models:',
        '          - id: gpt-5.6-luna',
      ].join('\n') + '\n'
    : [
        '# app-managed patch (no llm-pi-ai / smart-provider entries)',
        '- id: agent-default-model',
        '  name: "@deepseek-ai/dsh-agent-default-model"',
        '  config:',
        '    provider: workbuddy',
        '    model: glm-5.3-flash',
      ].join('\n') + '\n'
  wFile(join(profileDir, 'cordis.patch.yml'), body, 'utf8')
  return home
}

function runGen(home) {
  return spawnSync(process.execPath, ['scripts/gen-custom-routes.mjs'], {
    cwd: PKG_ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, HOME: home, DSH_HOME: FIXTURE_DSH_HOME },
  })
}

genTest('C3-5a: gen with anchor-bearing cordis keeps original behavior (exit 0, no degrade warns)', () => {
  const home = makeCordisHome(true)
  try {
    const r1 = runGen(home)
    assert.equal(r1.status, 0, 'gen must exit 0 on the anchored fixture; stderr: ' + (r1.stderr || ''))
    assert.ok(!/WARN providers:/.test(r1.stderr), 'no providers degrade warn expected on the anchored path')
    assert.ok(!/WARN chains:/.test(r1.stderr), 'no chains degrade warn expected on the anchored path')
    assert.ok(/guard: 3 top-level entry ids unchanged/.test(r1.stdout), 'no-deletion guard must pass with all 3 ids')
    // Idempotent: second run byte-identical output.
    const r2 = runGen(home)
    assert.equal(r2.status, 0)
    assert.equal(r2.stdout, r1.stdout, 'gen dry-run output must be byte-identical across runs')
  } finally {
    rmDir(home, { recursive: true, force: true })
  }
})

genTest('C3-5b: gen with anchor-less app-managed cordis degrades honestly (exit 0 + visible warns)', () => {
  const home = makeCordisHome(false)
  try {
    const r = runGen(home)
    assert.equal(r.status, 0, 'anchor-less cordis must degrade to exit 0, never throw; stderr: ' + (r.stderr || ''))
    // console.warn goes to stderr — degrade reasons MUST be visible there.
    assert.ok(/WARN providers:.*no llm-pi-ai "providers:" anchor/.test(r.stderr), 'providers degrade warn must be visible (stderr)')
    assert.ok(/WARN chains:.*no recognizable smart-provider config anchor/.test(r.stderr), 'chains degrade warn must be visible (stderr)')
    assert.ok(/GUARD NOTE: llm-pi-ai, smart-provider not present.*waived/.test(r.stderr), 'guard waiver must be explicit, not silent')
    // Nothing may be injected into the user's patch: file unchanged by dry run.
    const patch = readFileSync(join(home, '.dsh', 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
    assert.ok(!patch.includes('custom-routes:providers'), 'dry run must not write into user cordis')
    assert.ok(!patch.includes('custom-routes:chains'), 'dry run must not write chains into user cordis')
    // Idempotent: second run byte-identical.
    const r2 = runGen(home)
    assert.equal(r2.status, 0)
    assert.equal(r2.stdout, r.stdout, 'degraded dry-run output must be byte-identical across runs')
  } finally {
    rmDir(home, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// P0 regression: a DECLARED zero cache rate is free, not "missing"
// ---------------------------------------------------------------------------
// Bug: resolveEffectivePrice() gated on `price[key] > 0`, so a real free row
// (input/output/cacheRead = 0) fell through to the neutral step and every
// genuinely free route scored the neutral cost factor 0.5 — i.e. "cost
// unknown" — losing to any cheaper-than-median paid route. buildPricing()
// writing cacheRead:0 everywhere made the mirror-image mistake on the billing
// side. Both are pinned here: 0 must mean free, null must mean "fall back".

test('P0: declared cacheRead:0 is a real free declaration, null falls back to input', () => {
  // Child process, same reason as the ordering test below: lib/ranking.js
  // imports lib/pricing.js without a query string, so the default-table module
  // instance is already cached by this point and an in-process env override is
  // invisible to it. A fresh module graph is the honest way to assert this.
  const dir = mkdtempSync(join(tmpdir(), 'pricing-zero-'))
  try {
    const file = join(dir, 'zero.json')
    writeFileSync(file, JSON.stringify({
      entries: [
        // Explicit zero: cache reads are free.
        { provider: 'zero-co', model: 'm', input: 3e-6, output: 1.2e-5, cacheRead: 0 },
        // null: not declared -> bill cache reads at the input rate.
        { provider: 'null-co', model: 'm', input: 3e-6, output: 1.2e-5, cacheRead: null },
        // Fully free row: the free-chain case the bug demoted.
        { provider: 'free-co', model: 'm', input: 0, output: 0, cacheRead: 0 },
      ],
    }), 'utf8')

    const script = `
      const { priceFor, estimateCost } = await import(${JSON.stringify(join(HERE, '..', 'lib', 'pricing.js'))})
      const { resolveEffectivePrice, estimateTypicalCost } = await import(${JSON.stringify(join(HERE, '..', 'lib', 'ranking.js'))})
      const usage = { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 9000, cacheWriteTokens: 0 }
      process.stdout.write(JSON.stringify({
        zeroCache: resolveEffectivePrice({ provider: 'zero-co' }, 'm', 'cacheRead'),
        nullCache: resolveEffectivePrice({ provider: 'null-co' }, 'm', 'cacheRead'),
        zeroCost: estimateCost(usage, 'zero-co', 'm').estimatedCostUsd,
        nullCost: estimateCost(usage, 'null-co', 'm').estimatedCostUsd,
        freeEst: estimateTypicalCost({ provider: 'free-co' }, 'm', {}),
        freeTier: priceFor('free-co', 'm').priceTier,
      }))
    `
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DSH_SMART_PRICING_FILE: file },
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, 'child process must succeed; stderr: ' + (r.stderr || ''))
    const out = JSON.parse(r.stdout)

    // A declared zero must resolve as table data with known:true.
    assert.equal(out.zeroCache.usdPerToken, 0, 'declared cacheRead:0 must stay 0 (free), not fall back to input')
    assert.equal(out.zeroCache.source, 'table')
    assert.equal(out.zeroCache.known, true)

    // A null field must still fall back to the input rate.
    assert.equal(out.nullCache.usdPerToken, 3e-6, 'undeclared cacheRead must fall back to input')
    assert.equal(out.nullCache.source, 'fallback')

    // Billing side must agree with the ranking side (same rule, one source).
    // Float tolerance: the two sides sum in a different order.
    const near = (actual, expected) => Math.abs(actual - expected) <= 1e-12
    assert.ok(near(out.zeroCost, 1000 * 3e-6 + 100 * 1.2e-5),
      'declared cacheRead:0 must bill cache tokens at 0 (got ' + out.zeroCost + ')')
    assert.ok(near(out.nullCost, (1000 + 9000) * 3e-6 + 100 * 1.2e-5),
      'undeclared cacheRead must bill cache tokens at the input rate (got ' + out.nullCost + ')')

    // The free row is rankable and prices at zero (this is what the bug broke).
    assert.equal(out.freeEst.known, true, 'a zero-priced row must be KNOWN, not unknown')
    assert.equal(out.freeEst.rankable, true)
    assert.equal(out.freeEst.usdPerTypicalToken, 0)
    assert.equal(out.freeTier, 'free')
  } finally {
    rmDir(dir, { recursive: true, force: true })
  }
})

test('P0: cost factor puts a genuinely free route first, never the neutral 0.5', () => {
  // Runs in a CHILD PROCESS on purpose: lib/ranking.js imports lib/pricing.js
  // without a query string, so by this point in the file the default-table
  // instance is already cached and an in-process env override cannot reach it.
  // A child gets a clean module graph, which is the only honest way to assert
  // this ordering without weakening the assertion.
  const dir = mkdtempSync(join(tmpdir(), 'pricing-order-'))
  try {
    const file = join(dir, 'tiers.json')
    writeFileSync(file, JSON.stringify({
      entries: [
        { provider: 'free-co', model: 'm', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        { provider: 'cheap-co', model: 'm', input: 3e-7, output: 1.2e-6, cacheRead: 3e-8 },
        { provider: 'mid-co', model: 'm', input: 1e-6, output: 4e-6, cacheRead: 1e-7 },
        { provider: 'high-co', model: 'm', input: 3e-6, output: 1.2e-5, cacheRead: 3e-7 },
      ],
    }), 'utf8')

    const script = `
      const { scoreAccounts } = await import(${JSON.stringify(join(HERE, '..', 'lib', 'ranking.js'))})
      const accounts = ['free-co', 'cheap-co', 'mid-co', 'high-co'].map(provider => ({ id: provider, provider }))
      const scored = scoreAccounts(accounts, 'm', { enabled: true, strategy: 'cost-first' })
      const cost = Object.fromEntries(scored.map(i => [i.account.id, i.factors.cost]))
      const order = [...scored].sort((a, b) => b.score - a.score).map(i => i.account.id)
      process.stdout.write(JSON.stringify({ cost, order }))
    `
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, DSH_SMART_PRICING_FILE: file },
      encoding: 'utf8',
    })
    assert.equal(r.status, 0, 'child process must succeed; stderr: ' + (r.stderr || ''))
    const { cost, order } = JSON.parse(r.stdout)

    assert.equal(order[0], 'free-co', 'a free route must lead a cost-first ranking')
    assert.ok(cost['free-co'] > cost['cheap-co'], 'free must outrank a cheap paid route')
    assert.ok(cost['cheap-co'] > cost['mid-co'], 'cheaper must outrank dearer')
    assert.ok(cost['mid-co'] > cost['high-co'], 'dearer must sink')
    assert.equal(cost['high-co'], 0, 'the dearest route keeps the bottom of the range')
    for (const [id, factor] of Object.entries(cost)) {
      assert.notEqual(factor, 0.5, `${id} must not sit on the neutral cost factor`)
    }
  } finally {
    rmDir(dir, { recursive: true, force: true })
  }
})
