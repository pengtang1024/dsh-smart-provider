/**
 * Guards for the implicit coupling that used to exist between modules.
 *
 * These are source-level / behavioral assertions (no browser, no DSH runtime):
 * modules that carry a top-level await or a browser wrapper cannot be imported
 * under plain Node, so the contract is pinned by reading the shipped source.
 * They fail when a future edit reintroduces a silent drift:
 *   - a second adapter.reconfigure() caller bypassing commitLateState
 *   - client.js PLUGIN_VERSION out of sync with package.json
 *   - a @Remote method added/renamed on one side only
 *   - a broken/duplicated generated-marker pair
 *   - a ledger field the writer emits that the schema does not declare
 *   - account-health importing the optional L1 layer (would make L2 -> L1 cyclic)
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CostMeter } from '../lib/cost-meter.js'
import {
  LEDGER_FIELDS, REQUIRED_LEDGER_FIELDS, OPTIONAL_LEDGER_FIELDS,
} from '../lib/ledger-schema.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const read = rel => readFileSync(join(PKG, rel), 'utf8')

const indexSrc = read('index.js')
const clientSrc = read('client.js')
const remoteSrc = read('lib/remote.js')
const adapterSrc = read('lib/adapter.js')
const accountHealthSrc = read('lib/account-health.js')
const genSrc = read('scripts/gen-custom-routes.mjs')
const registryLibSrc = read('registry/registry-lib.mjs')
const patchSrc = read('cordis.patch.yml')
const pkg = JSON.parse(read('package.json'))

test('adapter state is mutated only through explicit setters (no field writes in index.js)', () => {
  for (const method of ['setRoutes', 'setProbe', 'setMeter', 'applyHealthDeps']) {
    assert.match(adapterSrc, new RegExp(`\\b${method}\\s*\\(`), `adapter must expose ${method}()`)
  }
  assert.match(adapterSrc, /applyHealthDeps\(health\)\s*\{/, 'applyHealthDeps must exist')
  assert.match(indexSrc, /adapter\.setRoutes\(routes\)/, 'index must call setRoutes()')
  assert.match(indexSrc, /adapter\.setProbe\(/, 'index must call setProbe()')
  assert.match(indexSrc, /adapter\.setMeter\(meter\)/, 'index must call setMeter()')
  // Direct writes to the coupled adapter fields must not come back.
  const forbidden = [
    /adapter\.probe\s*=/, /adapter\.routes\s*=/, /adapter\.meter\s*=/,
    /adapter\.health\s*=/, /adapter\.healthSingleCooldown\s*=/,
    /adapter\.availabilityRegistry\s*=/, /adapter\.accountHealth\s*=/,
    /adapter\.virtualProviders\s*=/,
  ]
  for (const re of forbidden) assert.doesNotMatch(indexSrc, re, 'index.js must not write ' + re)
})

test('late chains/accounts/ranking are committed through ONE reconfigure call', () => {
  const calls = indexSrc.match(/adapter\.reconfigure\(\{/g) ?? []
  assert.equal(calls.length, 1, 'all late state must go through commitLateState()')
  assert.match(indexSrc, /const commitLateState = /, 'commitLateState helper must exist')
  assert.match(indexSrc, /adapter\.reconfigure\(\{ chains: lateChains, accounts: lateAccounts, ranking: lateRanking/,
    'the single caller must pass the merged late state')
})

test('client PLUGIN_VERSION stays in lockstep with package.json', () => {
  const match = /const PLUGIN_VERSION = '([^']+)'/.exec(clientSrc)
  assert.ok(match, 'client.js must declare PLUGIN_VERSION')
  assert.equal(match[1], pkg.version, 'client PLUGIN_VERSION and package.json version drifted')
})

test('cordis.patch.yml row name matches package.json name (scoped rename guard)', () => {
  // Host resolves the plugin row's `name` as an ESM package specifier. A scoped
  // rename in package.json that is not mirrored here makes the row unloadable
  // with ERR_MODULE_NOT_FOUND — and a local `link:` alias can mask it until a
  // market install removes that alias. Pin the two together at test time.
  const nameLines = patchSrc.split('\n').filter(line => /^\s*name:/.test(line))
  assert.equal(nameLines.length, 1, 'cordis.patch.yml must declare exactly one plugin row name')
  assert.ok(nameLines[0].includes(pkg.name),
    `patch row name must equal package.json name "${pkg.name}"; got: ${nameLines[0].trim()}`)
})

test('client __ModuleLoader__.load id matches package.json name (scoped rename guard)', () => {
  // client-modules resolves a boot graph entry by its id (the package name),
  // then checks that the bundle registered a factory under that same id. If
  // package.json is renamed without updating the load id, the bundle executes
  // but registration is missing: "loaded without registering ... via
  // __ModuleLoader__.load". Pin the two together at test time.
  const loadAt = clientSrc.indexOf('window.__ModuleLoader__.load(')
  assert.notEqual(loadAt, -1, 'client.js must register via __ModuleLoader__.load')
  const head = clientSrc.slice(loadAt, loadAt + 600)
  const match = /id:\s*['"]([^'"]+)['"]/.exec(head)
  assert.ok(match, 'client.js load() must declare an id')
  assert.equal(match[1], pkg.name,
    `client module id must equal package.json name "${pkg.name}"; got: ${match[1]}`)
})

test('client @Remote method set equals the Host SmartProviderRemote method set', () => {
  const clientMethods = new Set([...clientSrc.matchAll(/method:\s*'([^']+)'/g)].map(m => m[1]))
  const classAt = remoteSrc.indexOf('class SmartProviderRemote')
  assert.notEqual(classAt, -1, 'SmartProviderRemote class must exist')
  const body = remoteSrc.slice(classAt)
  const hostMethods = new Set(
    [...body.matchAll(/^ {2}([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm)]
      .map(m => m[1])
      .filter(name => name !== 'constructor'),
  )
  assert.deepEqual([...clientMethods].sort(), [...hostMethods].sort(),
    'client method names and Host @Remote methods must match')
  assert.deepEqual([...hostMethods].sort(), [
    'accountHealth', 'availabilityStatus', 'clearStats', 'cost', 'costDetail',
    'modelPositions', 'probeModels', 'resetPreview', 'resetStats', 'resetStatus',
    'statsSince',
  ])
})

test('generated marker blocks stay paired and single', () => {
  // 候选块 marker 的单一来源是 registry-lib.mjs 导出的 CLIENT_CANDIDATES；
  // 生成器 import 它，client.js 的成对块必须与它一致。仍按源码校验，避免给
  // 这个纯 Node 守卫引入对 DSH profile / yaml 的运行时依赖。
  const exported = /export const CLIENT_CANDIDATES\s*=\s*\{[\s\S]*?\bbegin:\s*['"]([^'"]+)['"][\s\S]*?\bend:\s*['"]([^'"]+)['"]/.exec(registryLibSrc)
  assert.ok(exported, 'registry-lib.mjs must export CLIENT_CANDIDATES {begin,end}')
  const [, begin, end] = exported
  assert.equal(begin, '// >>> custom-routes:candidates >>>', 'candidates BEGIN marker drifted')
  assert.equal(end, '// <<< custom-routes:candidates <<<', 'candidates END marker drifted')
  assert.match(genSrc, /from\s+['"]\.\.\/registry\/registry-lib\.mjs['"]/,
    'generator must import the shared registry library')
  assert.match(genSrc, /\bCLIENT_CANDIDATES\.begin\b/, 'generator must use CLIENT_CANDIDATES.begin')
  assert.match(genSrc, /\bCLIENT_CANDIDATES\.end\b/, 'generator must use CLIENT_CANDIDATES.end')
  assert.doesNotMatch(genSrc, /custom-routes:candidates/,
    'generator must not restate candidate markers; they come from CLIENT_CANDIDATES')
  assert.equal(clientSrc.split(begin).length - 1, 1, 'client candidates BEGIN must appear once')
  assert.equal(clientSrc.split(end).length - 1, 1, 'client candidates END must appear once')
  assert.ok(clientSrc.indexOf(begin) < clientSrc.indexOf(end), 'client candidate markers must be ordered')

  for (const name of ['custom-routes:providers', 'custom-routes:chains', 'custom-routes:providers-insert']) {
    const b = patchSrc.split('>>> ' + name + ' >>>').length - 1
    const e = patchSrc.split('<<< ' + name + ' <<<').length - 1
    assert.equal(b, e, `cordis.patch.yml marker ${name} is unbalanced (${b} begin / ${e} end)`)
  }
  for (const literal of [
    "'      # >>> custom-routes:providers >>>'",
    "'    # >>> custom-routes:chains >>>'",
  ]) {
    assert.ok(genSrc.includes(literal), 'gen-custom-routes marker constant drifted: ' + literal)
  }
})

test('ledger schema covers every field the writer emits', () => {
  const declared = new Set(Object.values(LEDGER_FIELDS))
  for (const field of [...REQUIRED_LEDGER_FIELDS, ...OPTIONAL_LEDGER_FIELDS]) {
    assert.ok(declared.has(field), 'schema constants must contain ' + field)
  }
  const coreReads = [
    'failure_code', 'ttft_ms', 'actual_provider', 'actual_model', 'outer_model',
    'estimated_cost_usd', 'input_tokens', 'output_tokens', 'hop_index',
    'account_id', 'request_id', 'timestamp',
  ]
  for (const field of coreReads) assert.ok(declared.has(field), 'readers need schema field ' + field)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-ledger-schema-'))
  const meter = new CostMeter({ dir, batchSize: 1024, onError: error => { throw error } })
  meter.record({
    outerModel: 'smart', actualProvider: 'p', actualModel: 'm',
    usage: { inputTokens: 1, outputTokens: 2 }, hopIndex: 0,
    failureCode: null, failureMessage: null, requestId: 'req-1',
  })
  meter.closeSync()
  const ledgerFiles = readdirSync(dir).filter(name => name === 'cost.jsonl' || /^cost-\d{8}\.jsonl$/.test(name))
  assert.equal(ledgerFiles.length, 1, 'the meter must write exactly one ledger file (legacy or a day shard)')
  const row = JSON.parse(readFileSync(join(dir, ledgerFiles[0]), 'utf8').trim().split('\n')[0])
  for (const field of REQUIRED_LEDGER_FIELDS) assert.ok(Object.hasOwn(row, field), 'writer omitted ' + field)
  for (const key of Object.keys(row)) assert.ok(declared.has(key), 'writer emitted undeclared field ' + key)
})

test('account-health never imports the optional L1 availability layer', () => {
  assert.doesNotMatch(accountHealthSrc, /from\s+['"]\.\/availability\.js['"]/,
    'account-health must not import availability.js (L2 -> L1 must stay a hook, not an import)')
  assert.doesNotMatch(accountHealthSrc, /require\(\s*['"]\.\/availability\.js['"]/,
    'account-health must not require availability.js')
  assert.match(accountHealthSrc, /from\s+['"]\.\/health-taxonomy\.js['"]/,
    'account-health must derive its constants from the canonical taxonomy')
  // The duplicated tables must be gone.
  for (const name of ['ACCOUNT_STATES', 'STATE_WEIGHTS', 'KIND_ALIASES', 'BASE_COOLDOWN_MS']) {
    assert.doesNotMatch(accountHealthSrc, new RegExp(`^(export )?const ${name} = `, 'm'),
      'account-health must not restate ' + name)
  }
  assert.doesNotMatch(adapterSrc, /^const COOLDOWN_MS = /m,
    'adapter must import COOLDOWN_MS from health-taxonomy instead of restating it')
})
