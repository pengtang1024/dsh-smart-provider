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

test('CE-1: the one-click button exists in both group heads and reads modelPositions', () => {
  // Data source: the real @Remote projection, never a fabricated list.
  assert.match(chains, /costService\?\.modelPositions\?\.\(\)/,
    'ChainsTab must read modelPositions() through the cost service')
  assert.match(chains, /res\?\.ok === true/, 'only an ok result may be trusted')
  assert.match(chains, /value\.enabled === true && Array\.isArray\(value\.rows\)/,
    'rows must come from the Host snapshot, gated by enabled')
  assert.match(client, /h\(ChainsTab, \{ t, form, revision, mutate, config, pi, costService: activeCostService,/,
    'the chains call site must pass the live cost service')

  // Single-chain: one generate button in the only chain head; no group delete control.
  const generateUses = (client.match(/renderGenerateBtn\((gi|chainIndex)\)/g) ?? []).length
  assert.equal(generateUses, 1, 'single chain head must offer the generate button')
  assert.doesNotMatch(chains, /deleteGroup|renderGroupDelete/,
    'single-chain editor must not expose group deletion')
  assert.match(chains, /t\('chains\.generateAll'\)/, 'the button is labelled through i18n')
  assert.match(chains, /canGenerate \? 'pointer' : 'default'/, 'the button style follows availability')
  assert.match(chains, /disabled: !canGenerate/, 'an unavailable data source disables the button')
  assert.match(chains, /t\('chains\.generateDisabled'\)/,
    'unavailable data must be explained in muted text instead of guessed')
  // Two-step confirm before overwriting a hand-written order.
  assert.match(chains, /arm\(`gen\$\{gi\}`\)/, 'the generate action must arm a confirm key first')
  assert.match(chains, /t\('chains\.generateConfirm'\)/, 'the confirm step has its own label')
  assert.match(chains, /generateHops\(gi\)/, 'only the confirmed click replaces the hops')
})

test('CE-2: generation output is de-duplicated, deterministically sorted, never saved', () => {
  const rows = [
    { id: 'zeta', group: 'beta' },
    { id: 'alpha', group: 'alpha' },
    { id: 'zeta', group: 'beta' }, // duplicate provider+model
    { id: 'gamma', group: 'alpha' },
    { id: 'alpha', group: 'zzz' },
    { id: '', group: 'alpha' }, // unconfirmed row: no model id
    { id: 'orphan' }, // unconfirmed row: no provider
    { id: 'gamma', group: 'alpha' }, // duplicate again
  ]
  const hops = plain(buildAllModelHops(rows))
  assert.deepEqual(hops.map(x => `${x.provider}/${x.model}`), [
    'alpha/alpha',
    'alpha/gamma',
    'beta/zeta',
    'zzz/alpha',
  ], 'sorted by group then id, one entry per provider+model, empty rows skipped')

  // Determinism does not depend on the Host's row order.
  const reversed = plain(buildAllModelHops([...rows].reverse()))
  assert.deepEqual(reversed, hops, 'the same rows in any order produce the same chain')
  // Also independent of the input order for an already-distinct row list.
  const distinct = [{ group: 'a', id: 'one' }, { group: 'a', id: 'two' }, { group: 'b', id: 'one' }]
  assert.deepEqual(plain(buildAllModelHops([...distinct].reverse())), plain(buildAllModelHops(distinct)))

  // Degenerate inputs never invent a hop.
  assert.deepEqual(plain(buildAllModelHops([])), [])
  assert.deepEqual(plain(buildAllModelHops(undefined)), [])
  assert.deepEqual(plain(buildAllModelHops([null, 42, 'x'])), [])

  // Behaviour: generation only mutates the draft; the ONLY write is save().
  assert.match(chains, /const generateHops = gi => \{[\s\S]{0,400}?update\(gi, g => \(\{ \.\.\.g, hops: allModelHops\.map\(/,
    'generation replaces the group hops from the modelPositions projection')
  const generateBlock = chains.slice(chains.indexOf('const generateHops = gi => {'),
    chains.indexOf('// 批量添加：'))
  assert.doesNotMatch(generateBlock, /mutate\(/, 'generation must never write to the Host')
  assert.match(chains, /const save = async \(\) => \{[\s\S]{0,900}?mutate\(\[\{ op: 'set', path: \['chains'\]/,
    'the persisted write stays in save()')
})

test('CE-3: model search narrows candidates case-insensitively (real behaviour)', () => {
  assert.equal(filterModelOptions(MODEL_OPTS, '').length, MODEL_OPTS.length,
    'an empty query keeps every candidate')
  assert.equal(filterModelOptions(MODEL_OPTS, '   ').length, MODEL_OPTS.length,
    'whitespace is not a filter')
  assert.deepEqual(plain(filterModelOptions(MODEL_OPTS, 'FLASH')).map(o => o.v),
    ['deepseek-v4.1-flash', 'glm-5.3-flash', 'mimo-v2.6-flash'],
    'uppercase must match the lowercase model id')
  assert.deepEqual(plain(filterModelOptions(MODEL_OPTS, 'kimi')).map(o => o.v), ['kimi-k2'],
    'model id matching')
  assert.deepEqual(plain(filterModelOptions(MODEL_OPTS, 'MiMo V2')).map(o => o.v), ['mimo-v2.6-flash'],
    'the display name participates in the match')
  assert.deepEqual(plain(filterModelOptions(MODEL_OPTS, 'no-such-model')), [],
    'no match = empty list, never the unfiltered list')
  assert.deepEqual(plain(filterModelOptions(undefined, 'x')), [], 'a missing option list is safe')

  // A filtered-out but still-selected model stays in the list, otherwise the
  // <select> silently renders the first option while the hop keeps the old id.
  assert.deepEqual(plain(withSelected(MODEL_OPTS, 'glm-5.3-flash')).map(o => o.v).includes('glm-5.3-flash'), true,
    'an already-listed value is not duplicated')
  const filtered = plain(filterModelOptions(MODEL_OPTS, 'kimi'))
  const rescued = plain(withSelected(filtered, 'glm-5.3-flash', 'glm-5.3-flash'))
  assert.deepEqual(rescued.map(o => o.v), ['kimi-k2', 'glm-5.3-flash'],
    'the selected model is appended so the dropdown never shows a different row')
  assert.deepEqual(plain(withSelected(MODEL_OPTS, '')).length, MODEL_OPTS.length,
    'an empty value adds nothing')
  assert.equal(new Set(rescued.map(o => o.v)).size, rescued.length, 'no duplicate options')

  // The hop row really feeds the search box into the model dropdown.
  assert.match(chains, /withSelected\(\s*filterModelOptions\(narrowByProvider\(modelOpts, hop\.provider\), query\),/,
    'each hop row must filter its own model dropdown (keeping the selected value)')
  assert.match(chains, /select\(rowOpts, hop\.model,/, 'the dropdown renders the filtered candidates')
  assert.match(chains, /onChange: e => setHopQuery\(p => \(\{ \.\.\.p, \[selKey\(gi, hi\)\]: e\.target\.value \}\)\)/,
    'the search box drives per-hop state')
  // Search text must not dirty the draft (it is not part of groups).
  assert.match(chains, /const \[hopQuery, setHopQuery\] = useState\(\{\}\)/)
  assert.doesNotMatch(chains, /hopQuery[\s\S]{0,200}?\.\.\.x, hops/, 'search never rewrites hops')
})

test('CE-4: provider narrowing keys off the hop provider, never an extra control', () => {
  const go = plain(narrowByProvider(MODEL_OPTS, 'opencode-go'))
  assert.deepEqual(go.map(o => o.v), ['deepseek-v4.1-flash', 'glm-5.3-flash'],
    'only that provider\u2019s models remain')
  assert.deepEqual(plain(narrowByProvider(MODEL_OPTS, 'xiaomi-token-plan-cn')).map(o => o.v),
    ['mimo-v2.6-flash', 'kimi-k2'])
  assert.equal(narrowByProvider(MODEL_OPTS, '').length, MODEL_OPTS.length,
    'no provider = no narrowing')
  assert.equal(narrowByProvider(MODEL_OPTS, 'unlisted-provider').length, MODEL_OPTS.length,
    'an unknown provider keeps the full list so the dropdown can never go empty')
  assert.deepEqual(plain(narrowByProvider([], 'x')), [])

  // Composition order: provider first, then the free-text search.
  assert.deepEqual(
    plain(filterModelOptions(narrowByProvider(MODEL_OPTS, 'xiaomi-token-plan-cn'), 'KIMI')).map(o => o.v),
    ['kimi-k2'],
  )
  // Only ONE provider control exists in a hop row: the existing provider select.
  assert.equal((chains.match(/select\(provOpts, hop\.provider/g) ?? []).length, 1,
    'the hop keeps exactly one provider dropdown (no second filter control)')
})

test('CE-5: bulk add / bulk delete exist and delete keeps the two-step confirm', () => {
  // Bulk add area is collapsible and offers select-all / clear / apply.
  assert.match(chains, /const \[batchOpen, setBatchOpen\] = useState\(\{\}\)/)
  assert.match(chains, /const batchCandidates = gi => filterModelOptions\(modelOpts, batchQuery\[gi\]\)/,
    'bulk candidates follow the same search filter')
  assert.match(chains, /t\('chains\.batchSelectAll'\)/, 'select-all exists')
  assert.match(chains, /t\('chains\.batchClear'\)/, 'clear exists')
  assert.match(chains, /'chains\.batchAddConfirm'/, 'the apply button carries the count')
  assert.match(chains, /const addPicked = gi => \{[\s\S]{0,700}?hops: \[\.\.\.g\.hops, \.\.\.picked\.map\(/,
    'picked candidates are appended as hops')
  assert.match(chains, /type: 'checkbox', checked: obj\(batchPick\[gi\]\)\[o\.v\] === true/,
    'each candidate has its own checkbox')

  // Bulk delete: row checkbox + a "delete selected" button behind a confirm arm.
  assert.match(chains, /const deleteSelected = gi => \{[\s\S]{0,300}?filter\(\(_, i\) => !selected\[selKey\(gi, i\)\]\)/,
    'bulk delete removes exactly the checked rows')
  assert.match(chains, /arm\(`b\$\{gi\}`\)/, 'bulk delete arms its own confirm key')
  assert.match(chains, /confirmKey === `b\$\{gi\}`/, 'the confirm branch renders the red confirm button')
  assert.match(chains, /fmt\(t, 'chains\.confirmDeleteSelected', \{ n: selectedCount \}\)/,
    'the confirm wording carries the selected count')
  assert.match(chains, /disabled: selectedCount === 0/, 'an empty selection cannot be deleted')
  // A structural change clears the selection so stale indices never delete the wrong row.
  assert.match(chains, /const clearSelection = \(\) => setSelected\(\{\}\)/)
  for (const handler of ['moveHop', 'dropHop', 'deleteHop', 'generateHops']) {
    const at = chains.indexOf('const ' + handler + ' = ')
    assert.notEqual(at, -1, handler + ' must exist')
    const body = chains.slice(at, at + 700)
    assert.match(body, /clearSelection\(\)/, handler + ' must clear the hop selection')
  }
})

test('CE-6: drag reorder works and the ↑ ↓ fallback is preserved', () => {
  assert.match(chains, /draggable: true/, 'hop rows are HTML5-draggable')
  assert.match(chains, /onDragStart: \(\) => setDrag\(\{ gi, hi \}\)/, 'the drag source is recorded')
  assert.match(chains, /onDragOver: e => \{ if \(e && e\.preventDefault\) e\.preventDefault\(\) \}/,
    'dragover must prevent the default to allow a drop')
  assert.match(chains, /onDrop: e => \{ if \(e && e\.preventDefault\) e\.preventDefault\(\); dropHop\(gi, hi\) \}/,
    'drop reorders the target group')
  assert.match(chains, /onDragEnd: \(\) => setDrag\(null\)/, 'the drag state is cleared on drag end')

  // Behaviour of the pure reorder used by both drag and the buttons.
  const hops = [{ model: 'a' }, { model: 'b' }, { model: 'c' }, { model: 'd' }]
  assert.deepEqual(plain(reorderHops(hops, 0, 2)).map(x => x.model), ['b', 'c', 'a', 'd'],
    'moving down lands at the target index')
  assert.deepEqual(plain(reorderHops(hops, 3, 1)).map(x => x.model), ['a', 'd', 'b', 'c'],
    'moving up lands at the target index')
  assert.deepEqual(plain(reorderHops(hops, 1, 1)).map(x => x.model), ['a', 'b', 'c', 'd'], 'no-op move')
  assert.deepEqual(plain(reorderHops(hops, -1, 2)).map(x => x.model), ['a', 'b', 'c', 'd'], 'out of range is ignored')
  assert.deepEqual(plain(reorderHops(hops, 0, 9)).map(x => x.model), ['a', 'b', 'c', 'd'], 'out of range is ignored')
  assert.deepEqual(plain(reorderHops(hops, 0, 1.5)).map(x => x.model), ['a', 'b', 'c', 'd'],
    'non-integer indices are ignored')
  assert.deepEqual(hops.map(x => x.model), ['a', 'b', 'c', 'd'], 'the input array is never mutated')

  // The accessible fallback stays: both arrow buttons on every hop row.
  assert.match(chains, /onClick: \(\) => moveHop\(gi, hi, -1\), title: t\('chains\.moveUp'\) \}, '↑'\)/,
    'the ↑ button is still rendered')
  assert.match(chains, /onClick: \(\) => moveHop\(gi, hi, 1\), title: t\('chains\.moveDown'\) \}, '↓'\)/,
    'the ↓ button is still rendered')
  assert.match(chains, /moveHop = \(gi, hi, dir\) =>/, 'moveHop exists for the buttons')
})

test('CE-7: all new chains.* keys exist in the seven inline dictionaries', () => {
  const lines = client.split('\n')
  const start = lines.findIndex(l => /\bconst\s+zh\s*=\s*\{/.test(l))
  const end = lines.findIndex((l, i) => i > start && /^\s*return\s*\{/.test(l))
  assert.ok(start >= 0 && end > start, 'the inline dictionary block must exist')
  const slice = lines.slice(start, end).join('\n') + '\n;({ zh, en, de, es, fr, pt, ru })'
  const dictionaries = vm.runInNewContext(slice)

  const required = [
    'chains.generateAll', 'chains.generateConfirm', 'chains.generateHint',
    'chains.generateCount', 'chains.generateDisabled', 'chains.generateLoading',
    'chains.searchPlaceholder', 'chains.dragHint', 'chains.moveUp', 'chains.moveDown',
    'chains.selectHop', 'chains.selectClear', 'chains.deleteSelected',
    'chains.confirmDeleteSelected', 'chains.batchAdd', 'chains.batchSelectAll',
    'chains.batchClear', 'chains.batchAddConfirm', 'chains.batchEmpty', 'chains.biasHint',
  ]
  for (const loc of LOCALES) {
    assert.ok(dictionaries[loc], loc + ' dictionary must exist')
    for (const key of required) {
      assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
      assert.ok(dictionaries[loc][key].trim(), loc + '.' + key + ' must not be empty')
    }
  }
  // Same key set across all seven (the I18N-3 gate covers the whole dict; this
  // one fails fast and names the chains.* prefix when a locale is half-filled).
  const base = Object.keys(dictionaries.en).filter(k => k.startsWith('chains.')).sort()
  for (const loc of LOCALES) {
    const keys = Object.keys(dictionaries[loc]).filter(k => k.startsWith('chains.')).sort()
    assert.deepEqual(keys, base, loc + ' must have exactly the en chains.* key set')
  }
  // Placeholders agree across locales.
  for (const key of base) {
    const want = [...new Set(dictionaries.en[key].match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g) ?? [])].sort()
    for (const loc of LOCALES) {
      const got = [...new Set(dictionaries[loc][key].match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g) ?? [])].sort()
      assert.deepEqual(got, want, loc + '.' + key + ' placeholders must match en')
    }
  }
  // The single-chain bias hint is mirrored in locale/*.json as well as inline.
  for (const loc of LOCALES) {
    const json = JSON.parse(readFileSync(join(PKG, 'locale', loc + '.json'), 'utf8'))
    assert.equal(json?.chains?.biasHint, dictionaries[loc]['chains.biasHint'],
      loc + '.json chains.biasHint must mirror the inline dictionary')
  }
})

test('CE-8: single-chain validation, save shape and legacy merge are locked', () => {
  // An incomplete hop (missing provider or model) still blocks the save; a
  // wholly-empty chain no longer blocks — it means auto-discovery.
  assert.match(chains, /const badHop = chain\.hops\.findIndex\(h => !str\(h\.provider\) \|\| !str\(h\.model\)\)/)
  assert.match(chains, /'chains\.errEmptyHop'/, 'an incomplete hop still blocks')
  assert.doesNotMatch(chains, /'chains\.errNoHop'/, 'a hop-less chain must fall back to auto-discovery, not block')
  assert.match(chains, /if \(bad > 0\) \{[\s\S]{0,220}?setMsg\(\{ ok: false, msg: fmt\(t, 'chains\.errBlocked'/,
    'validation failures stop the save and report red text')
  // An empty draft saves as {} (auto-discovery), never as a blocking red error.
  // Scope to save(): an unscoped match is satisfied by clearCustom's identical
  // write, so deleting the whole branch would still keep this assertion green.
  const saveBody = chains.slice(chains.indexOf('const save = async () => {'))
  const emptyBranch = saveBody.match(/if \(!chain\.hops\.length\) \{[\s\S]*?\n        \}/)
  assert.ok(emptyBranch, 'save() must handle an empty chain before validation')
  assert.ok(saveBody.indexOf('if (!chain.hops.length) {') < saveBody.indexOf('const problems = validate()'),
    'the empty-chain branch must short-circuit before validation')
  assert.match(emptyBranch[0], /mutate\(\[\{ op: 'set', path: \['chains'\], value: \{\} \}\]/,
    'an empty chain persists as {} to restore auto-discovery')
  assert.match(saveBody, /const problems = validate\(\)[\s\S]{0,80}?const bad = Object\.keys\(problems\)\.length/,
    'validation must still drive the save decision (no silent write of bad hops)')
  // A persisted empty config is "unconfigured", not the built-in example chain.
  // Otherwise the config-sync effect backfills hops the user never chose.
  assert.match(chains, /const chainsSet = config\?\.chains !== undefined/,
    'an explicit chains config (even {}) must be distinguished from an absent one')
  assert.match(chains, /const displayed = chainsSet \? configured : STATIC_DEFAULT_CHAINS/,
    'only an absent config may fall back to the static example chain')
  // Incomplete hops in a stale config are dropped on load (Host normalizes the
  // same way), so the editor never shows a phantom hop to hand-complete.
  assert.match(client, /if \(!normalized\.provider \|\| !normalized\.model\) continue/,
    'incomplete persisted hops must be filtered out on load')
  // Exactly one fixed smart chain: no tier selector, no add-group button.
  assert.doesNotMatch(chains, /chainKeyOpts/, 'tier dropdown must be gone')
  assert.doesNotMatch(chains, /select\([^\n]*g\.model/, 'chain key must not be editable')
  assert.doesNotMatch(chains, /t\('action\.addChain'\)/, 'group add button must be gone')
  assert.match(chains, /h\('span', \{ style: S\.badge\(.+?\) \}, t\('virtualModel\.smart'\)\)/, 'smart chain is fixed')
  assert.match(chains, /const out = \{ smart: chain\.hops\.map/, 'save writes only chains.smart')
  assert.match(client, /const LEGACY_CHAIN_KEYS = \['balanced', 'cost', 'speed', 'auto'\]/)
  assert.match(client, /addHops\('smart'\)[\s\S]*for \(const key of LEGACY_CHAIN_KEYS\) addHops\(key\)/,
    'legacy tiers are merged smart-first')
  assert.match(client, /hops\.some\(existing => sameHop\(existing, normalized\)\)/, 'duplicate hops are skipped')
})
