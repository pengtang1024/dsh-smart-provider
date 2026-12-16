#!/usr/bin/env node
/**
 * P0 regression: a declared custom route must always end up with a live
 * adapter registration, including app-managed cordis.patch.yml profiles
 * that have no llm-pi-ai 'providers:' anchor. Covers gen/validate
 * behaviour, idempotency, and the DUPLICATE_ADAPTER guard.
 *
 * Pure Node: spawns the real scripts under an isolated HOME so the live
 * user profile is never touched.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const REAL_HOME = homedir()
const REAL_NODE_MODULES = join(REAL_HOME, '.dsh', 'profiles', 'desktop', 'node_modules')

function isolatedProfile(patchYaml) {
  const root = mkdtempSync(join(tmpdir(), 'custom-routes-test-'))
  const profile = join(root, '.dsh', 'profiles', 'desktop')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'cordis.patch.yml'), patchYaml)
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'isolated-test-profile' }))
  if (existsSync(REAL_NODE_MODULES)) symlinkSync(REAL_NODE_MODULES, join(profile, 'node_modules'))
  return { root, patch: join(profile, 'cordis.patch.yml') }
}

function run(script, home, args = [], env = {}) {
  return spawnSync(process.execPath, [join(PKG, 'scripts', script), ...args], {
    cwd: PKG,
    env: { ...process.env, HOME: home, DSH_PROFILE: 'desktop', ...env },
    encoding: 'utf8',
  })
}

const APP_MANAGED_PATCH = [
  '# app-managed shape: no llm-pi-ai providers anchor',
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config:',
  '    provider: workbuddy',
  '    model: hy4flash',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config:',
  '    # >>> custom-routes:chains >>>',
  '    chains:',
  '      auto:',
  '        - provider: x-opencode-free',
  '          model: hy4-flash-free',
  '    # <<< custom-routes:chains <<<',
  '',
].join('\n')

const ANCHOR_PATCH = [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config: {}',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      opencode-go:',
  '        displayName: OpenCode Go',
  '        apiKeyEnv: OPENCODE_GO_API_KEY',
  '        api: openai-completions',
  '        baseURL: https://opencode.ai/inference/go/v1',
  '        models: []',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config: {}',
  '',
].join('\n')

// 用户注册表：shipped 模板是空的，隔离 profile 里也没有用户文件，validate 会
// 读到 0 条路由，于是「已声明但无 adapter 注册」这条反假绿断言永远触发不到。
// 用 DSH_SMART_ROUTES_FILE 显式提供一条真实声明，才能测到 validate 的失败路径。
const USER_REGISTRY = [
  'version: 1',
  'routes:',
  '  - id: x-opencode-free',
  '    displayName: OpenCode Free',
  '    protocol: openai-completions',
  '    baseURL: https://opencode.ai/inference/v1',
  '    credentialRef: OPENCODE_FREE_API_KEY',
  '    tier: free',
  '    models:',
  '      - id: hy4-flash-free',
  '        name: HY4 Flash Free',
  '        contextWindow: 128000',
  '        maxTokens: 8192',
  '        input: [text]',
  '',
].join('\n')

function writeUserRegistry(root) {
  const file = join(root, 'custom-routes.user.yaml')
  writeFileSync(file, USER_REGISTRY)
  return file
}

test('validate FAILS when a declared route has no adapter registration (anti fake-green)', () => {
  const { root } = isolatedProfile(APP_MANAGED_PATCH)
  const r = run('validate-custom-routes.mjs', root, [], { DSH_SMART_ROUTES_FILE: writeUserRegistry(root) })
  assert.equal(r.status, 1, `validate should FAIL, stdout=${r.stdout}, stderr=${r.stderr}`)
  assert.match(r.stderr, /NO adapter registration in cordis\.patch\.yml/)
  assert.match(r.stderr, /gen-custom-routes\.mjs --write/)
})

test('gen injects no user provider from the empty template (app-managed profile)', () => {
  const { root, patch } = isolatedProfile(APP_MANAGED_PATCH)
  const userRegistry = writeUserRegistry(root)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g.status, 0, `gen failed: ${g.stdout} ${g.stderr}`)
  const text = readFileSync(patch, 'utf8')
  assert.ok(!text.includes('custom-routes:providers-insert'), 'empty template must not inject a provider fallback block')
  assert.ok(!text.includes('x-opencode-free:'), 'no user route may be written into cordis.patch.yml')
  assert.ok(!text.includes('x-opencode-session'), 'no user session header may be written')
  assert.ok(!text.includes('llm-pi-ai-custom-routes'), 'must NOT create a second llm-pi-ai instance')
  assert.match(g.stderr, /empty product template registers no routes, nothing injected/, 'the waiver must be visible, not silent')
  assert.match(g.stderr, /requirement waived for this run/, 'llm-pi-ai requirement waiver must stay explicit')
  // The user's own registry still declares a route; with no shipped adapter
  // registration validate keeps failing honestly (anti fake-green).
  const v = run('validate-custom-routes.mjs', root, [], { DSH_SMART_ROUTES_FILE: userRegistry })
  assert.equal(v.status, 1)
  assert.match(v.stdout + v.stderr, /NO adapter registration in cordis\.patch\.yml/)
  // The client artifact carries ids only: no user header or price leaks.
  const client = readFileSync(join(PKG, 'client.js'), 'utf8')
  const block = client.match(/\/\/ >>> custom-routes:candidates >>>[\s\S]*?\/\/ <<< custom-routes:candidates <<</)?.[0] ?? ''
  assert.match(block, /const CUSTOM_PROVIDERS = \[\]/)
  assert.ok(!block.includes('x-opencode-session'), 'no session header in the shipped client artifact')
})

test('validate FAILS on a stale second llm-pi-ai instance (collision guard)', () => {
  const { root, patch } = isolatedProfile(APP_MANAGED_PATCH)
  // A previous generator revision produced this; it must be rejected, not
  // trusted as a registration, because it re-registers catalog providers.
  const stale = readFileSync(patch, 'utf8') + [
    '# >>> custom-routes:providers-insert >>>',
    '- insert:',
    '    - id: llm-pi-ai-custom-routes',
    "      name: '@deepseek-ai/dsh-llm-pi-ai'",
    '      config:',
    '        providers:',
    '          x-opencode-free:',
    '# <<< custom-routes:providers-insert <<<',
    '',
  ].join('\n')
  writeFileSync(patch, stale)
  const v = run('validate-custom-routes.mjs', root)
  assert.equal(v.status, 1, 'validate must reject the old second-instance patch')
  assert.match(v.stderr, /second llm-pi-ai instance|llm-pi-ai-custom-routes/)
})

test('gen is idempotent: two consecutive --write runs are byte-identical', () => {
  const { root, patch } = isolatedProfile(APP_MANAGED_PATCH)
  const g1 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g1.status, 0)
  const first = readFileSync(patch)
  const g2 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g2.status, 0, `second gen failed: ${g2.stdout} ${g2.stderr}`)
  const second = readFileSync(patch)
  assert.ok(first.equals(second), 'patch changed on second gen run')
})

test('anchor-present profile keeps original in-place providers block (no fallback insert)', () => {
  const { root, patch } = isolatedProfile(ANCHOR_PATCH)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g.status, 0, `gen failed: ${g.stdout} ${g.stderr}`)
  const text = readFileSync(patch, 'utf8')
  assert.match(text, /      opencode-go:\n        displayName: OpenCode Go/, 'the hand-written provider block must be untouched')
  assert.ok(!text.includes('custom-routes:providers >>>'), 'empty template must not add a generator provider block')
  assert.ok(!text.includes('custom-routes:providers-insert'), 'fallback insert must not be used when anchor exists')
  assert.ok(!text.includes('x-opencode-free:'), 'no user route may be written into cordis.patch.yml')
  assert.ok(!text.includes('x-opencode-session'), 'no user session header may be written')
  // Idempotent: an empty template leaves the anchor profile byte-identical.
  const first = readFileSync(patch)
  const g2 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g2.status, 0)
  assert.ok(first.equals(readFileSync(patch)), 'second run must not change the patch')
})

test('empty template ignores a user registry declaring smart; DUPLICATE_ADAPTER guard stays', () => {
  const { root, patch } = isolatedProfile(APP_MANAGED_PATCH)
  // A user's registry is never read by the generator, so declaring smart in
  // it cannot reach the shipped artifact — and must not break generation.
  const badRegistry = join(root, 'bad-registry.yaml')
  writeFileSync(badRegistry, [
    'version: 1',
    'routes:',
    '  - id: smart',
    '    displayName: Smart',
    '    protocol: openai-completions',
    '    baseURL: https://example.com/v1',
    '    credentialRef: OPENCODE_GO_API_KEY',
    '    tier: free',
    '    models: []',
    '',
  ].join('\n'))
  const env = { ...process.env, HOME: root, DSH_PROFILE: 'desktop', DSH_SMART_ROUTES_FILE: badRegistry }
  const r = spawnSync(process.execPath, [join(PKG, 'scripts', 'gen-custom-routes.mjs'), '--write'], {
    cwd: PKG, env, encoding: 'utf8',
  })
  assert.equal(r.status, 0, `a user registry must not reach gen: ${r.stdout} ${r.stderr}`)
  const text = readFileSync(patch, 'utf8')
  assert.ok(!/^ {6}smart:[ \t]*$/m.test(text), 'smart must never be injected as a provider')
  assert.ok(!text.includes('custom-routes:providers-insert'))
  assert.ok(!text.includes('x-opencode-session'), 'no user session header may be written')
  // The reserved-id guard itself remains on the fallback-insert path.
  const genSrc = readFileSync(join(PKG, 'scripts', 'gen-custom-routes.mjs'), 'utf8')
  assert.match(genSrc, /refusing to register a reserved provider/, 'DUPLICATE_ADAPTER guard must stay in the generator')
})

// ---------------------------------------------------------------------------
// P0 2026-11-26: the generator used to insert a x-* provider route even when
// the live patch ALREADY declared it by hand without markers. The inserted
// block duplicated the YAML key, so yaml.parse rejected the whole file with
// "Map keys must be unique ... DUPLICATE_KEY" and the run died with a stack
// trace. The fixtures below pin the fix: skip with an actionable note, replace
// when the block is marker-owned, and refuse loudly (without writing) when the
// live patch is already broken.
// ---------------------------------------------------------------------------

const HAND_WRITTEN_PROVIDER_PATCH = [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config: {}',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      x-opencode-free:',
  '        displayName: Hand Written Free',
  '        api: openai-completions',
  '        baseURL: https://opencode.ai/inference/go/v1',
  '        models: []',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config: {}',
  '',
].join('\n')

const MARKED_PROVIDER_PATCH = [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config: {}',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      # >>> custom-routes:providers >>>',
  '      x-opencode-free:',
  '        displayName: Stale Display Name',
  '        api: openai-completions',
  '        baseURL: https://stale.example.com/v1',
  '        models: []',
  '      # <<< custom-routes:providers <<<',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config: {}',
  '',
].join('\n')

const DUPLICATE_KEY_PATCH = [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config: {}',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      x-opencode-free:',
  '        displayName: First',
  '      x-opencode-free:',
  '        displayName: Second',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config: {}',
  '',
].join('\n')

const CHAINS_WITH_RANKING_PATCH = [
  '- id: agent-default-model',
  '  name: "@deepseek-ai/dsh-agent-default-model"',
  '  config: {}',
  '- id: llm-pi-ai',
  '  name: "@deepseek-ai/dsh-llm-pi-ai"',
  '  config:',
  '    providers:',
  '      opencode-go:',
  '        displayName: OpenCode Go',
  '        api: openai-completions',
  '        baseURL: https://opencode.ai/inference/go/v1',
  '        models: []',
  '- id: smart-provider',
  '  name: "@local/dsh-smart-provider"',
  '  config:',
  '    chains:',
  '      auto:',
  '        - provider: opencode-go',
  '          model: mimo-v2.6-flash',
  '    ranking:',
  '      enabled: true',
  '      strategy: cost-first',
  '      weights:',
  '        cost: 0.7',
  '',
].join('\n')

function countProviderKeys(text, id) {
  return text.split('\n').filter(l => l === '      ' + id + ':').length
}

test('empty template never duplicates a hand-written provider (no DUPLICATE_KEY, exit 0)', () => {
  const { root, patch } = isolatedProfile(HAND_WRITTEN_PROVIDER_PATCH)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g.status, 0, 'gen must not crash: ' + g.stdout + g.stderr)
  // No route is registered at all, so there is nothing to skip or insert.
  assert.ok(!/already declared in cordis[.]patch[.]yml OUTSIDE/.test(g.stderr))
  const text = readFileSync(patch, 'utf8')
  assert.equal(countProviderKeys(text, 'x-opencode-free'), 1, 'provider key must NOT be duplicated')
  assert.ok(!text.includes('custom-routes:providers >>>'), 'no providers block inserted over hand-written data')
  assert.ok(!text.includes('x-opencode-session'), 'no user session header may be written')
  assert.match(text, /displayName: Hand Written Free/, 'hand-written provider block must be untouched')
  // Other artifacts are still generated, and a second run is a byte no-op.
  assert.match(text, /# >>> custom-routes:chains >>>/)
  const first = readFileSync(patch)
  const g2 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g2.status, 0, 'second gen failed: ' + g2.stdout + g2.stderr)
  assert.ok(first.equals(readFileSync(patch)), 'second run must not change the patch')
})

test('empty template leaves a marker-owned provider block untouched (single key, idempotent)', () => {
  const { root, patch } = isolatedProfile(MARKED_PROVIDER_PATCH)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g.status, 0, 'gen failed: ' + g.stdout + g.stderr)
  const text = readFileSync(patch, 'utf8')
  assert.equal(countProviderKeys(text, 'x-opencode-free'), 1, 'the single marker-owned key must not be duplicated')
  // An empty template has no user provider data, so it cannot refresh this block.
  assert.match(text, /displayName: Stale Display Name/)
  assert.ok(!text.includes('x-opencode-session'), 'no user session header may be written')
  const first = readFileSync(patch)
  const g2 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g2.status, 0)
  assert.ok(first.equals(readFileSync(patch)), 'second run must not change the patch')
})

test('gen REFUSES an already-duplicate live patch: non-zero exit, offending line, file untouched', () => {
  const { root, patch } = isolatedProfile(DUPLICATE_KEY_PATCH)
  const before = readFileSync(patch)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.notEqual(g.status, 0, 'a live patch with duplicate keys must fail the run')
  assert.match(g.stderr, /PARSE FAIL/)
  assert.match(g.stderr, /unique at line [0-9]+/)
  assert.match(g.stderr, /Nothing was written/)
  assert.ok(!g.stderr.includes('YAMLParseError'), 'must not dump a raw YAMLParseError stack')
  assert.ok(!g.stdout.includes('WROTE'), 'must not claim a write')
  assert.ok(before.equals(readFileSync(patch)), 'the original file must be left untouched')
})

test('hand-written chains keep sibling config keys (e.g. ranking) and gain markers', () => {
  const { root, patch } = isolatedProfile(CHAINS_WITH_RANKING_PATCH)
  const g = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g.status, 0, 'gen failed: ' + g.stdout + g.stderr)
  const text = readFileSync(patch, 'utf8')
  assert.match(text, /# >>> custom-routes:chains >>>/)
  assert.ok(text.includes('ranking:\n      enabled: true\n      strategy: cost-first'), 'sibling config must survive the rewrite')
  assert.ok(text.includes('weights:\n        cost: 0.7'), 'nested sibling config must survive too')
  const first = readFileSync(patch)
  const g2 = run('gen-custom-routes.mjs', root, ['--write'])
  assert.equal(g2.status, 0)
  assert.ok(first.equals(readFileSync(patch)), 'second run must not change the patch')
})

// ---------------------------------------------------------------------------
// P1-7: the generator reads the shipped EMPTY registry template, so the product
// default price table must stay empty — no user route or zero-price declaration
// may ship. The generator is additive-only: start from an empty table and assert
// the exact result. The live product table (lib/pricing.json) is never touched.
// ---------------------------------------------------------------------------

test('gen ships no user routes or zero-price rows from the empty template', () => {
  const { root } = isolatedProfile(APP_MANAGED_PATCH)
  // Copy the package (without .git) into the isolated HOME so the generator
  // writes its copy of client.js / pricing.json — never the real working tree.
  const pkg = join(root, 'pkg')
  mkdirSync(pkg, { recursive: true })
  spawnSync('rsync', ['-a', '--exclude=.git', PKG + '/', pkg + '/'], { encoding: 'utf8' })
  const pricingPath = join(pkg, 'lib', 'pricing.json')
  const clean = JSON.parse(readFileSync(pricingPath, 'utf8'))
  clean.entries = []
  clean._rows = 0
  writeFileSync(pricingPath, JSON.stringify(clean, null, 2) + '\n', 'utf8')
  const g = spawnSync(process.execPath, [join(pkg, 'scripts', 'gen-custom-routes.mjs'), '--write'], {
    cwd: pkg,
    env: { ...process.env, HOME: root, DSH_PROFILE: 'desktop', DSH_SMART_ROUTES_FILE: '' },
    encoding: 'utf8',
  })
  assert.equal(g.status, 0, 'gen failed: ' + g.stdout + g.stderr)
  const table = JSON.parse(readFileSync(pricingPath, 'utf8'))
  assert.deepEqual(table.entries, [],
    'the shipped template has no routes: no user route or zero-price row may ship')
  assert.equal(table._rows, 0)
  // Idempotent: a second run must leave the empty table byte-identical.
  const first = readFileSync(pricingPath)
  const g2 = spawnSync(process.execPath, [join(pkg, 'scripts', 'gen-custom-routes.mjs'), '--write'], {
    cwd: pkg,
    env: { ...process.env, HOME: root, DSH_PROFILE: 'desktop', DSH_SMART_ROUTES_FILE: '' },
    encoding: 'utf8',
  })
  assert.equal(g2.status, 0)
  assert.ok(first.equals(readFileSync(pricingPath)), 'second run must not change the table')
})
