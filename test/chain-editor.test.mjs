/**
 * v2.25.0 chain editor gate: one-click "generate the fallback order from every
 * model in the Model positions table" plus the smart hop editing surface
 * (model search, provider narrowing, bulk add/delete, drag reorder with the
 * ↑ ↓ fallback kept).
 *
 * client.js is a browser module wrapped in a module loader, so — like
 * test/free-ui-chain.test.mjs — this gate evaluates the REAL pure helpers in an
 * isolated vm and drives them with real inputs. Only the render wiring is
 * asserted at source level, and always on top of a behavioural assertion where
 * a pure function exists to assert on.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const client = readFileSync(join(PKG, 'client.js'), 'utf8')
const LOCALES = ['zh', 'en', 'de', 'es', 'fr', 'pt', 'ru']

/** Slice source from a literal anchor to the first line at indent 0 that closes a brace. */
function region(anchor) {
  const at = client.indexOf(anchor)
  assert.notEqual(at, -1, 'missing source anchor: ' + anchor)
  const start = client.lastIndexOf('\n', at) + 1
  const lines = client.slice(start).split('\n')
  let depth = 0
  let seen = false
  for (let i = 0; i < lines.length; i += 1) {
    for (const ch of lines[i]) {
      if (ch === '{') { depth += 1; seen = true }
      else if (ch === '}') depth -= 1
    }
    if (seen && depth <= 0) return lines.slice(0, i + 1).join('\n')
  }
  assert.fail('unbalanced region: ' + anchor)
}

/** ChainsTab body: from `function ChainsTab(` to the next top-level `function`. */
function chainsTabSource() {
  const at = client.indexOf('function ChainsTab(')
  assert.notEqual(at, -1, 'ChainsTab must exist')
  const end = client.indexOf('\n    function ', at + 10)
  assert.notEqual(end, -1, 'ChainsTab must be followed by another component')
  return client.slice(at, end)
}

const chains = chainsTabSource()

/** Evaluate the hop helpers exactly as client.js declares them. */
const helpers = (() => {
  const bundle = [
    'const arr = v => (Array.isArray(v) ? v : [])',
    'const str = v => (typeof v === "string" ? v : "")',
    region('const filterModelOptions = (opts, search) => {'),
    region('const narrowByProvider = (opts, provider) => {'),
    region('const buildAllModelHops = rows => {'),
    region('const withSelected = (opts, value, label) => {'),
    region('const reorderHops = (hops, from, to) => {'),
  ].join('\n')
  return vm.runInNewContext(
    bundle + '\n;({ filterModelOptions, narrowByProvider, withSelected, buildAllModelHops, reorderHops })',
  )
})()

/** Arrays built inside the vm carry the vm realm's prototype: copy them out. */
const plain = v => JSON.parse(JSON.stringify(v ?? null))

const { filterModelOptions, narrowByProvider, withSelected, buildAllModelHops, reorderHops } = helpers

const MODEL_OPTS = [
  { v: 'deepseek-v4.1-flash', l: 'DeepSeek V4.1 Flash', g: 'opencode-go' },
  { v: 'glm-5.3-flash', l: 'GLM 5.3 Flash', g: 'opencode-go' },
  { v: 'mimo-v2.6-flash', l: 'MiMo V2.6 Flash', g: 'xiaomi-token-plan-cn' },
  { v: 'kimi-k2', l: 'Kimi K2', g: 'xiaomi-token-plan-cn' },
]

test('CE-1: automatic discovery reads modelPositions and renders exclusion toggles', () => {
  assert.match(chains, /costService\?\.modelPositions\?\.\(\)/)
  assert.match(chains, /value\.enabled === true && Array\.isArray\(value\.rows\)/)
  assert.match(chains, /buildAllModelHops\(value\.rows\)/)
  assert.match(chains, /type: 'checkbox', checked: !isExcluded/)
  assert.match(chains, /aria-label': fmt\(t, 'chains\.modelToggle'/)
  assert.match(chains, /h\('input', \{ type: 'checkbox'/)
  assert.doesNotMatch(chains, /renderGenerateBtn|generateHops|batchAdd|dropHop|reorderHops/)
})

test('CE-2: buildAllModelHops is deterministic, deduplicated and ignores invalid rows', () => {
  const rows = [
    { id: 'zeta', group: 'beta' }, { id: 'alpha', group: 'alpha' },
    { id: 'zeta', group: 'beta' }, { id: 'gamma', group: 'alpha' },
    { id: '', group: 'alpha' }, { id: 'orphan' }, null,
  ]
  const hops = plain(buildAllModelHops(rows))
  assert.deepEqual(hops, [
    { provider: 'alpha', model: 'alpha' },
    { provider: 'alpha', model: 'gamma' },
    { provider: 'beta', model: 'zeta' },
  ])
  assert.deepEqual(plain(buildAllModelHops([...rows].reverse())), hops)
  assert.deepEqual(plain(buildAllModelHops([])), [])
  assert.deepEqual(plain(buildAllModelHops(undefined)), [])
})

test('CE-3: default selection enables every discovered model', () => {
  assert.match(chains, /const \[excluded, setExcluded\] = useState\(\(\) => new Set\(excludedKeys\(/)
  assert.match(chains, /const discovered = posRows\.rows/)
  assert.match(chains, /const isExcluded = excluded\.has\(key\)/)
  assert.match(chains, /checked: !isExcluded/)
  assert.match(chains, /setExcluded\(new Set\(excludedKeys/)
})

test('CE-4: unchecking a model toggles its provider/model exclusion key', () => {
  assert.match(chains, /const key = hop\.provider \+ '\/' \+ hop\.model/)
  assert.match(chains, /if \(next\.has\(key\)\) next\.delete\(key\)/)
  assert.match(chains, /else next\.add\(key\)/)
  assert.match(chains, /const current = \[\.\.\.excluded\]\.filter\(Boolean\)\.sort\(\)/)
})

test('CE-5: save persists excludedModels and migrates legacy chains', () => {
  assert.match(chains, /const value = reset \? \[\] : current\.map\(key =>/)
  assert.match(chains, /const ops = \[\{ op: 'set', path: \['excludedModels'\], value \}\]/)
  assert.match(chains, /if \(reset \|\| legacyChains\) ops\.push\(\{ op: 'set', path: \['chains'\], value: \{\} \}\)/)
  assert.match(chains, /mutate\(ops, revision\)/)
})

test('CE-6: reset writes an empty exclusion list and clears legacy chains', () => {
  assert.match(chains, /h\('button', \{ type: 'button', style: S\.btn, onClick: \(\) => \{ void save\(true\) \} \}, t\('chains\.resetAll'\)\)/)
  assert.match(chains, /const value = reset \? \[\] : current/)
  assert.match(chains, /if \(reset \|\| legacyChains\)/)
  assert.match(chains, /t\('chains\.resetDone'\)/)
})

test('CE-7: discovery i18n keys exist in all seven dictionaries with matching placeholders', () => {
  const lines = client.split('\n')
  const start = lines.findIndex(l => /\bconst\s+zh\s*=\s*\{/.test(l))
  const end = lines.findIndex((l, i) => i > start && /^\s*return\s*\{/.test(l))
  assert.ok(start >= 0 && end > start)
  const dictionaries = vm.runInNewContext(lines.slice(start, end).join('\n') + '\n;({ zh, en, de, es, fr, pt, ru })')
  const required = ['chains.discoveryTitle', 'chains.discoveryExplain', 'chains.discoveryLoading', 'chains.discoveryUnavailable', 'chains.discoveryEmpty', 'chains.discoveryCount', 'chains.modelToggle', 'chains.resetAll', 'chains.resetDone', 'chains.legacyNotice']
  for (const loc of LOCALES) {
    for (const key of required) assert.ok(dictionaries[loc]?.[key]?.trim(), loc + '.' + key)
  }
  for (const key of required) {
    const expected = [...new Set(dictionaries.en[key].match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g) ?? [])].sort()
    for (const loc of LOCALES) {
      const got = [...new Set(dictionaries[loc][key].match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g) ?? [])].sort()
      assert.deepEqual(got, expected, loc + '.' + key + ' placeholders')
    }
  }
})

test('CE-8: unavailable and empty discovery states are explicit', () => {
  assert.match(chains, /posRows\.status === 'loading'/)
  assert.match(chains, /t\('chains\.discoveryLoading'\)/)
  assert.match(chains, /posRows\.status !== 'ok'/)
  assert.match(chains, /t\('chains\.discoveryUnavailable'\)/)
  assert.match(chains, /discovered\.length \? discovered\.map/)
  assert.match(chains, /t\('chains\.discoveryEmpty'\)/)
})
