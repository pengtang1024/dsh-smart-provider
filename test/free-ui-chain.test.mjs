/**
 * FX3 end-to-end contract gate (task-32): the Host freeSignal must survive the
 * whole path into the settings UI. client.js is a browser module wrapped in a
 * module loader and cannot be imported under plain Node, so these are honest
 * source-level assertions (same trade as the codec/mirror gates in
 * test/free-policy.test.mjs). They fail on a partial fix: a dropped tag in the
 * merge, a call site that forgets account declarations, a health panel without
 * a pricing column, or a multiplier field hidden in collapse blocks.
 * No @deepseek-ai/* import, no new framework.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { HOP_DIMENSIONS, resolveHopWeights } from '../lib/hop-dimensions.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const client = readFileSync(join(PKG, 'client.js'), 'utf8')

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

const addSample = region('const addSample = (id, samples, tier, hostRow)')
const overview = region('function Overview(')
const accounts = region('function AccountsTab(')
const panel = region('function AccountHealthPanel(')
const costTab = region('function CostHealthTab(')
const root = region('function SmartSettingsSection(')
const declaredOf = region('const accountDeclaredOf = config =>')

test('FX3-1: availability projection merge forwards the Host freeSignal tag', () => {
  // The old addSample wrote only {samples,tier}, silently erasing Host evidence.
  assert.match(addSample, /freeSignal:\s*freeTagOf\(hostRow\)\s*\?\?\s*freeTagOf\(prev\)/,
    'merged rows must keep the Host tag (ledger rows have none)')
  assert.match(root, /addSample\(id,\s*verified \? AVAIL_HIGH_SAMPLES : 0,\s*row\?\.tier,\s*row\)/,
    'the live registry row must be passed into the merge as hostRow')
})

test('FX3-2: all three freeSignal call sites pass account multiplier and cost model', () => {
  // Overview candidate picker, accounts "only free" filter, auto-probe selection.
  const callSites = [
    { src: overview, anchor: 'const isPossiblyFree' },
    { src: accounts, anchor: 'const modelFreeSignal' },
    { src: root, anchor: 'const sig = tagged', taggedBefore: false },
  ]
  for (const { src, anchor, taggedBefore } of callSites) {
    const at = src.indexOf(anchor)
    assert.notEqual(at, -1, 'missing call site: ' + anchor)
    // The auto-probe site declares `tagged` after `sig`; include the lines before.
    const body = taggedBefore === false ? src.slice(at - 200, at + 1200) : src.slice(at, at + 1200)
    assert.match(body, /freeSignal\(\{/, anchor + ' must call freeSignal')
    assert.match(body, /priceMultiplier:\s*obj\(declared\[id\]\)\.priceMultiplier/,
      anchor + ' must pass the account-declared multiplier')
    assert.match(body, /costModel:\s*str\(obj\(declared\[id\]\)\.costModel\)/,
      anchor + ' must pass the account-declared cost model')
    assert.match(body, /priceTier:\s*str\(obj\(availProjection\)\[id\]\?\.tier\)/,
      anchor + ' must keep the projection tier')
    assert.match(body, /const tagged = freeTagOf\(/,
      anchor + ' must prefer the Host tag')
  }
  // Account declarations read the canonical nested ranking block first, with
  // the legacy flat alias as a read-only fallback; otherwise a saved value
  // never reaches the calls (the audit's fake-green assertion checked flat twice).
  assert.match(declaredOf, /const ranking = obj\(a\?\.ranking\)/,
    'the canonical nested ranking block is read first')
  assert.match(declaredOf, /ranking\.priceMultiplier\s*\?\?\s*a\?\.priceMultiplier/,
    'the nested multiplier must win over the flat legacy alias')
  assert.match(declaredOf, /ranking\.costModel\s*\?\?\s*a\?\.costModel/,
    'the nested cost model must win over the flat legacy alias')
})

test('FX3-3: health panel consumes availProjection and renders a pricing column', () => {
  const signature = client.slice(client.indexOf('function AccountHealthPanel('), client.indexOf('function AccountHealthPanel(') + 120)
  assert.match(signature, /availProjection/, 'AccountHealthPanel must receive availProjection')
  assert.match(panel, /accountHealthTag\(availProjection, row\)/,
    'rows must derive the tag from the projection through the shared selector')
  assert.match(panel, /routeHealthTag\(availProjection, row\)/)
  const billingHeaders = panel.match(/t\('health\.billing'\)/g) ?? []
  assert.ok(billingHeaders.length >= 2,
    'both account and route tables must have a translated pricing column header')
  assert.match(panel, /freeTagText\(t,\s*freeForAccount\(row\)\)/)
  assert.match(panel, /freeTagText\(t,\s*freeForRoute\(row\)\)/)
  assert.match(costTab, /availProjection,/, 'CostHealthTab must forward the projection')
})

test('FX3-4: multiplier input sits at account-card top level, one input point', () => {
  const field = accounts.indexOf("h(Field, { label: t('account.priceMultiplier')")
  assert.notEqual(field, -1, 'the account card must render a price multiplier input')
  // No earlier <details> may remain open at the field position.
  const before = accounts.slice(0, field)
  // The field must precede the first collapse block of the account card.
  const detailsAt = accounts.indexOf("h('details'")
  assert.ok(detailsAt === -1 || field < detailsAt,
    'multiplier field must NOT be nested in a collapse block')
  const input = accounts.slice(field, field + 900)
  assert.match(input, /type: 'number', min: 0, step: 'any'/)
  assert.match(input, /aria-label': t\('account\.priceMultiplier'\)/)
  assert.equal(accounts.split("label: t('account.priceMultiplier')").length - 1, 1,
    'there must be exactly one multiplier input point')
})

// BX2: the pill config existed in the schema but no settings control ever
// wrote it, and the old default 'input.right' did not match any real Host
// slot. These gates pin the first-screen controls and slot-name contract.
test('BX2-1: overview first screen exposes all three cost-pill controls with mutate writes', () => {
  // The card is a separate component: inspect its full region from client.
  const at = client.indexOf('function CostPillSettingsCard(')
  assert.notEqual(at, -1, 'a dedicated cost-pill settings card must exist')
  const lines = client.slice(at).split('\n')
  let depth = 0, seen = false, end = 0
  for (let i = 0; i < lines.length; i += 1) {
    for (const ch of lines[i]) { if (ch === '{') { depth += 1; seen = true } else if (ch === '}') depth -= 1 }
    if (seen && depth <= 0) { end = i + 1; break }
  }
  const card = lines.slice(0, end).join('\n')
  for (const key of ['COST_PILL_ENABLED_KEY', 'COST_PILL_POSITION_KEY', 'COST_PILL_REFRESH_KEY']) {
    assert.match(card, new RegExp('save\\(\\[' + key + '\\]'), 'the card must write ' + key)
  }
  assert.match(card, /type: 'checkbox'/, 'an on/off checkbox must be visible')
  assert.match(card, /select\(COST_PILL_SLOTS/, 'a position dropdown must be visible')
  assert.match(card, /type: 'number', min: 1000/, 'a refresh interval input must be visible')
  // Placement: the card is rendered on the overview tab, not inside Advanced.
  // R1: card lives in the overview layer stack (layer 1), still on overview first screen.
  assert.match(root, /tab === 'overview'/, 'overview tab must exist')
  assert.match(root, /h\(CostPillSettingsCard, \{[\s\S]*?bare: true[\s\S]*?active: tab === 'overview' && overviewPillOpen/,
    'the card must mount on the overview first screen in the pill layer')
})

test('BX2-2: pill position default and enum match the real conversation slot names', () => {
  assert.match(client, /const COST_PILL_DEFAULT_POSITION = 'conversation\.input\.right'/,
    'client default must be a real slot name')
  const slots = client.match(/const COST_PILL_SLOTS = \[([^\]]+)\]/)?.[1] ?? ''
  assert.deepEqual(slots.match(/'conversation\.[^']+'/g) ?? [], [
    "'conversation.input.right'",
    "'conversation.session.header.utilities'",
    "'conversation.input.dock'",
  ], 'the three positions must be the Host slot names')
  const schema = readFileSync(join(PKG, 'schema.js'), 'utf8')
  assert.match(schema, /costPillPosition: z\.string\(\)\.default\('conversation\.input\.right'\)/, 
    'schema default must match the client slot')
  for (const f of ['zh', 'en']) {
    const dict = JSON.parse(readFileSync(join(PKG, 'locale', f + '.json'), 'utf8'))
    for (const slot of ['conversation.input.right', 'conversation.session.header.utilities', 'conversation.input.dock']) {
      assert.ok(dict.costPill.pos?.[slot], f + ' locale must label slot ' + slot)
    }
    assert.ok(dict.costPill.cardTitle && dict.costPill.cardHelp, f + ' locale must explain the first-screen card')
  }
})

test('BX2-3: header utilities gets one compact button, never the full multi-child bar', () => {
  const pill = region('function CostPill(')
  assert.match(pill, /function CostPill\(\{[^)]*compact[^)]*\}\)[\s\S]*?const compactMode/,
    'CostPill accepts a compact flag and derives the compact layout before returning')
  assert.match(pill, /if \(compactMode\) \{[\s\S]*?return h\('button'/,
    'compact mode returns ONE single button element, not a wrapper with children')
  assert.match(pill, /title: detail[\s\S]{0,120}?onClick: \(\) => \{ void manualRefresh\(\) \}/,
    'the compact button carries the statistics hint and manual refresh')
  assert.match(pill, /state === 'loading' \? '…' : amountLabel/,
    'the compact button shows the real amount (or a loading marker), never fabricated data')
  assert.match(pill, /compact === true \|\|\s*cfg\.position === 'conversation\.session\.header\.utilities'/,
    'the header utilities seat is always compact even if the flag is missing')
  assert.match(client, /compact: slotName !== 'conversation\.input\.dock'/,
    'only the input dock receives the full multi-child bar')

  // Static proof that no S.costPill.bar/dock root can be produced in compact mode.
  const compactBranch = pill.slice(pill.indexOf('if (compactMode) {'), pill.indexOf("return h(wide ? S.costPill.dock"))
  assert.doesNotMatch(compactBranch, /S\.costPill\.(bar|dock)|h\('span'/,
    'the compact branch must never render the wide bar/dock or span labels')
})

test('FX3-5: version is consistent across package, client and changelog', () => {
  // The invariant is "all three agree", not a specific number: hardcoding the
  // version here made every patch bump edit an unrelated test.
  const pkg = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'))
  const version = pkg.version
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const escaped = version.replace(/\./g, '\\.')
  assert.match(client, new RegExp(`const PLUGIN_VERSION = '${escaped}'`))
  const changelog = readFileSync(join(PKG, 'CHANGELOG.md'), 'utf8')
  assert.match(changelog, new RegExp(`^## ${escaped}$`, 'm'))
  // New entries go on top: the current version must appear before 2.28.1.
  assert.ok(changelog.indexOf(`## ${version}`) < changelog.indexOf('## 2.28.1'))
})

// I18N coverage gate (task-89): the i18n foundation used to drop 18 referenced
// keys from all seven inline dictionaries, so the UI rendered raw dotted keys.
// These gates extract the REAL dictionaries from client.js (vm, no import of
// browser code) and statically scan every literal t(...) / fmt(...) key. Any
// future call site added without its seven translations now fails the gate.
const LOCALES = ['zh', 'en', 'de', 'es', 'fr', 'pt', 'ru']

/** Evaluate the inline dictionary declarations from client.js in an isolated vm. */
function loadDictionaries() {
  const lines = client.split('\n')
  const start = lines.findIndex(l => /\bconst\s+zh\s*=\s*\{/.test(l))
  const end = lines.findIndex((l, i) => i > start && /^\s*return\s*\{/.test(l))
  assert.ok(start >= 0 && end > start, 'client.js locale dictionary block must exist')
  const slice = lines.slice(start, end).join('\n') + '\n;({ zh, en, de, es, fr, pt, ru })'
  try { return vm.runInNewContext(slice) }
  catch (e) { assert.fail('client.js locale dictionaries failed to evaluate: ' + e.message) }
}

const dictionaries = loadDictionaries()
for (const loc of LOCALES) {
  assert.ok(dictionaries[loc] && typeof dictionaries[loc] === 'object', loc + ' dictionary must exist')
}

/** Static call-site keys: literal t('x') / fmt(t,'x') plus template-literal pools. */
function staticCallKeys() {
  const keys = new Set()
  // Literal keys: t('x'), fmt(t, 'x'), t(x, 'x') — quote-bearing first/second arg.
  const literal = /\b(?:t|fmt)\s*\(\s*(?:[^,()]+,\s*)?'([a-z][a-z0-9]*(?:\.[A-Za-z0-9_.]+)*)'/g
  let m
  while ((m = literal.exec(client))) keys.add(m[1])
  // Backtick template calls: t(\`prefix.${key}\`) — expand the pool root from en.
  const tpl = /\bt\s*\(\s*\x60([a-z][a-z0-9_.]*)\.\$\{/g
  while ((m = tpl.exec(client))) {
    const prefix = m[1] + '.'
    let found = false
    for (const k of Object.keys(dictionaries.en)) if (k.startsWith(prefix)) { keys.add(k); found = true }
    // A pool with no concrete keys is itself a gate failure; the required
    // 18-key test below pins these prefixes, so never add a fake prefix key.
  }
  return keys
}

function placeholders(value) {
  return [...new Set(String(value).match(/\{[a-zA-Z][a-zA-Z0-9]*\}/g) ?? [])].sort()
}

test('I18N-1: the 18 previously dropped keys exist in all seven dictionaries', () => {
  const required = [
    'tab.overview', 'tab.routing', 'tab.cost',
    'ranking.w.cost', 'ranking.w.speed', 'ranking.w.tier', 'ranking.w.load',
    'cost.col.time', 'cost.col.model', 'cost.col.tokens', 'cost.col.ttft',
    'cost.col.tps', 'cost.col.cost', 'cost.col.status',
    'health.freeMeasured', 'health.freeMeasuredPrice',
    'health.freeMeasuredProbe', 'health.freeMeasuredBilling',
    'health.freeMeasuredLedger',
  ]
  for (const key of required) {
    for (const loc of LOCALES) {
      assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' dictionary must define ' + key)
      assert.equal(typeof dictionaries[loc][key], 'string', loc + '.' + key + ' must be a string')
      assert.ok(dictionaries[loc][key].trim(), loc + '.' + key + ' must not be empty')
    }
  }
})

test('I18N-2: static t()/fmt() call keys are a subset of every locale dictionary', () => {
  const keys = staticCallKeys()
  assert.ok(keys.size > 0, 'the static scanner must find call-site keys')
  for (const loc of LOCALES) {
    const missing = [...keys].filter(k => !Object.hasOwn(dictionaries[loc], k)).sort()
    assert.deepEqual(missing, [], loc + ' is missing ' + missing.length + ' static call key(s): ' + missing.join(', '))
  }
})

test('I18N-3: all seven dictionaries share the same key set with string values', () => {
  const base = Object.keys(dictionaries.en).sort()
  for (const loc of LOCALES) {
    const keys = Object.keys(dictionaries[loc]).sort()
    assert.deepEqual(keys, base, loc + ' key set must match en (missing/extra keys)')
    for (const [k, v] of Object.entries(dictionaries[loc])) {
      assert.equal(typeof v, 'string', loc + '.' + k + ' must be a string')
    }
  }
})

test('I18N-4: placeholders agree across locales and cost.overviewLine uses plain {total}', () => {
  for (const key of Object.keys(dictionaries.en)) {
    const expected = placeholders(dictionaries.en[key])
    for (const loc of LOCALES) {
      assert.deepEqual(placeholders(dictionaries[loc][key]), expected,
        loc + '.' + key + ' placeholders must match en')
    }
  }
  // The caller passes an amount that already contains $. A literal ${total}
  // in the zh template produced a double dollar sign in the rendered line.
  assert.match(dictionaries.zh['cost.overviewLine'], /\{total\}/,
    'zh cost.overviewLine must use a plain {total} placeholder')
  assert.doesNotMatch(dictionaries.zh['cost.overviewLine'], /\$\{total\}/,
    'zh cost.overviewLine must not double the dollar sign')
})

test('FREE-LEDGER: a measured-free ledger tag resolves to the ledger-specific key', () => {
  // client.js is a browser module; assert at source level and evaluate the pure
  // helper in an isolated vm with a stub t(key) => key (same trade as the gates above).
  const sourceKey = region('const FREE_MEASURED_SOURCE_KEY = {')
  assert.match(sourceKey, /ledger:\s*'health\.freeMeasuredLedger'/,
    'FREE_MEASURED_SOURCE_KEY must map ledger to its own i18n key')
  const freeTagText = region('const freeTagText = (t, tag) => {')
  const tagText = vm.runInNewContext(
    'const str = v => (typeof v === "string" ? v : "")\n' +
      sourceKey + '\n' + freeTagText + '\n' + ';freeTagText',
  )
  const stubT = key => key
  assert.equal(tagText(stubT, { free: true, level: 'measured', source: 'ledger' }),
    'health.freeMeasuredLedger',
    'ledger source must NOT fall back to the generic health.freeMeasured label')
  // Guard the untouched fallback for an unrecognised source.
  assert.equal(tagText(stubT, { free: true, level: 'measured', source: 'unknown' }),
    'health.freeMeasured',
    'unknown source must still fall back to the generic label')
})

test('P1-1: account ranking knobs are written nested and match the Host field names', async () => {
  const { normalizeAccountRanking } = await import('../lib/ranking.js')
  const declared = client.match(/RANKING_ACCOUNT_FIELDS = \[([^\]]+)\]/)
  assert.ok(declared, 'client must declare the nested ranking field list')
  const fields = declared[1].split(',').map(part => part.trim().replace(/^'|'$/g, '')).filter(Boolean)
  const core = ['tier', 'speedTier', 'priceTier', 'costModel', 'quotaCost', 'priority']
  const legacy = ['priceMultiplier', 'weight', 'priceOverrides']
  const pool = ['poolStrategy']
  assert.deepEqual(fields.slice().sort(), [...core, ...legacy, ...pool].sort(),
    'the deletion list covers the six knobs, the old flat aliases and poolStrategy')
  assert.deepEqual(fields.filter(key => core.includes(key)).sort(), core.slice().sort())

  // Host normalizeAccountRanking owns exactly these names.
  const host = normalizeAccountRanking({
    tier: 'premium', speedTier: 'fast', priceTier: 'free',
    costModel: 'subscription', quotaCost: 0.35, priority: 2,
  })
  for (const field of core) {
    assert.ok(Object.hasOwn(host, field), 'Host normalizeAccountRanking must own ' + field)
  }
  for (const field of legacy) {
    assert.ok(!fields.includes(field) || Object.hasOwn(host, field),
      'a kept legacy alias must still be Host-normalized: ' + field)
  }
  assert.ok(Object.hasOwn(normalizeAccountRanking({ poolStrategy: 'rotate' }), 'poolStrategy'),
    'Host normalizeAccountRanking must accept a valid poolStrategy')

  // Save writes the nested block and deletes the legacy flat copies.
  assert.match(accounts, /for \(const key of RANKING_ACCOUNT_FIELDS\) delete row\[key\]/)
  assert.match(accounts, /ranking\.tier = str\(r\.tier\)/)
  assert.match(accounts, /ranking\.costModel = str\(r\.costModel\)/)
  assert.match(accounts, /ranking\.quotaCost = Math\.min\(1, Math\.max\(0, Number\(r\.quotaCost\)\)\)/)
  assert.match(accounts, /row\.ranking = ranking/)
  assert.doesNotMatch(accounts,
    /row\.(tier|speedTier|priceTier|costModel|quotaCost|priority|priceMultiplier|weight|priceOverrides|poolStrategy)\s*=/,
    'no ranking knob (incl. legacy flat multiplier/weight/overrides) may be written at the account top level')

  // Read prefers nested and keeps the flat value only as a migration fallback.
  assert.match(accounts, /const nested = obj\(raw\.ranking\)/)
  assert.match(accounts, /pick\('costModel'\)/)
  assert.match(accounts, /str\(pick\('tier'\)\) \|\| 'standard'/)
})

test('P1-2: chain outer keys are Host-valid virtual tiers, never real model ids', () => {
  const chainsSrc = readFileSync(join(PKG, 'lib', 'chains.js'), 'utf8')
  const hostMatch = chainsSrc.match(/CHAIN_MODEL_KEYS = new Set\(\[([^\]]+)\]\)/)
  assert.ok(hostMatch, 'Host chain-key whitelist must exist')
  const hostKeys = [...hostMatch[1].matchAll(/'([^']+)'/g)].map(m => m[1])
  assert.deepEqual(hostKeys.slice().sort(), ['balanced', 'cost', 'smart', 'speed'])

  const chainsSrcTab = region('function ChainsTab(')
  const staticChains = region('const STATIC_DEFAULT_CHAINS = {')
  const staticKeys = [...staticChains.matchAll(/^\s{6}'?([A-Za-z*-]+)'?:\s*\[/gm)].map(m => m[1])
  assert.deepEqual(staticKeys, ['smart'],
    'the default chain set must contain only the smart chain')

  // Single-chain editor: no tier dropdown, no add-group control, smart fixed.
  assert.doesNotMatch(chainsSrcTab, /chainKeyOpts/, 'tier dropdown must be gone')
  assert.doesNotMatch(chainsSrcTab, /select\([^\n]*g\.model/, 'chain key must not be editable')
  assert.doesNotMatch(chainsSrcTab, /t\('action\.addChain'\)/, 'group add button must be gone')
  assert.match(chainsSrcTab, /h\('span', \{ style: S\.badge\(.+?\) \}, t\('virtualModel\.smart'\)\)/,
    'the only chain head must be the fixed smart tier')
  assert.match(chainsSrcTab, /const out = \{ smart: chain\.hops\.map/,
    'save must write exactly { chains: { smart: hops } }')
  assert.match(client, /const LEGACY_CHAIN_KEYS = \['balanced', 'cost', 'speed', 'auto'\]/)
  assert.match(client, /addHops\('smart'\)[\s\S]*for \(const key of LEGACY_CHAIN_KEYS\) addHops\(key\)/,
    'legacy tiers merge smart-first')
  assert.match(client, /hops\.some\(existing => sameHop\(existing, normalized\)\)/,
    'duplicate legacy hops are skipped')
  assert.match(overview, /chainCount > 0 \? chainCount : t\('status\.autoDiscovery'\)/,
    'an unconfigured Overview must say auto-discovery, not a bogus chain count')
})

test('P2-1: flat ranking residue, health-off empty state and the real dock slot', () => {
  // priceMultiplier (and the never-Host-read flat weight/priceOverrides) must
  // be in the save deletion list, and a legacy flat multiplier is still read.
  const fields = client.match(/RANKING_ACCOUNT_FIELDS = \[([^\]]+)\]/)[1]
  for (const key of ['priceMultiplier', 'weight', 'priceOverrides']) {
    assert.ok(fields.includes(`'${key}'`), `save must delete the flat ${key} alias`)
  }
  assert.match(accounts, /Number\.isFinite\(raw\.priceMultiplier\) \? raw\.priceMultiplier : undefined/,
    'a legacy flat priceMultiplier must still be displayed (migrated on save)')

  // health enabled:false is a dedicated state, not the "0 accounts" empty UI.
  assert.match(overview, /health\.enabled === false/, 'Overview must branch on enabled === false')
  assert.match(overview, /t\('overview\.healthDisabled'\)/)
  assert.match(accounts, /enabled: res\.value\?\.enabled !== false/,
    'AccountsTab must record whether the health layer is enabled')
  const countStart = client.indexOf('const accountCountLine =')
  const countLine = client.slice(countStart, client.indexOf("return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },", countStart))
  const disabledAt = countLine.indexOf('accountState.enabled === false')
  const emptyAt = countLine.indexOf('accountState.count === 0')
  assert.ok(disabledAt >= 0 && emptyAt > disabledAt,
    'the health-off state must come BEFORE the count===0 empty state')
  assert.match(countLine, /t\('accounts\.healthDisabled'\)/)

  // The real cost-pill slot id is conversation.input.dock (legacy kept).
  assert.match(client, /cfg\.position === 'conversation\.input\.dock' \|\| cfg\.position === 'input\.dock'/,
    'the dock layout must key off the real slot id while accepting the legacy one')
})

test('P2-2: ru virtualModel.smart aligned and measured metered evidence reaches the table', () => {
  const ru = JSON.parse(readFileSync(join(PKG, 'locale', 'ru.json'), 'utf8'))
  assert.equal(ru.virtualModel.smart, 'Интеллектуальный',
    'locale/ru.json must match the client inline label')
  assert.match(client, /'virtualModel\.smart': 'Интеллектуальный'/,
    'the client inline Russian label is the source of truth')

  // Drive the REAL call-site helpers (projection -> tag selector -> freeTagText),
  // not freeTagText in isolation: the previous test bypassed the selector and
  // stayed green while the table still rendered "no data".
  const bundle = [
    'const arr = v => (Array.isArray(v) ? v : [])',
    'const obj = v => (v && typeof v === "object" && !Array.isArray(v) ? v : {})',
    'const str = v => (typeof v === "string" ? v : "")',
    region('const freeTagOf = row => {'),
    region('const tupleScope = (projection, id, provider) => {'),
    region('const FREE_LEVEL_RANK = {'),
    region('const tagEvidenceRank = tag => {'),
    region('const bestTag = (projection, tuples) => {'),
    region('const accountHealthTag = (projection, row) =>'),
    region('const routeHealthTag = (projection, row) =>'),
    region('const FREE_MEASURED_SOURCE_KEY = {'),
    region('const freeTagText = (t, tag) => {'),
  ].join('\n')
  const api = vm.runInNewContext(bundle + '\n;({ accountHealthTag, routeHealthTag, freeTagText })')
  const t = key => key

  const projection = {
    'm-paid': { freeSignal: { free: false, level: 'none', source: 'price' } },
    'm-sentinel': { freeSignal: { free: false, level: 'none', source: 'none' } },
    'm-ledger': { freeSignal: { free: true, level: 'measured', source: 'ledger' } },
    'm-declared': { freeSignal: { free: true, level: 'declared' } },
  }
  // The two real call sites (account row and route row) must reach paidMeasured.
  assert.equal(api.freeTagText(t, api.accountHealthTag(projection, { provider: 'p', models: ['m-paid'] })),
    'health.paidMeasured', 'account table: measured paid evidence must say "metered"')
  assert.equal(api.freeTagText(t, api.routeHealthTag(projection, { provider: 'p', modelId: 'm-paid' })),
    'health.paidMeasured', 'route table: measured paid evidence must say "metered"')

  // Sentinel {source:'none'} is not evidence: selector returns null, not a tag.
  assert.equal(api.accountHealthTag(projection, { provider: 'p', models: ['m-sentinel'] }), null,
    'the unknown-row sentinel must not become a tag')
  assert.equal(api.freeTagText(t, api.accountHealthTag(projection, { provider: 'p', models: ['m-sentinel'] })),
    'health.freeNone')
  assert.equal(api.freeTagText(t, { free: false, level: 'none', source: 'none' }), 'health.freeNone')

  // Free paths are unchanged.
  assert.equal(api.freeTagText(t, api.accountHealthTag(projection, { provider: 'p', models: ['m-ledger'] })),
    'health.freeMeasuredLedger')
  assert.equal(api.freeTagText(t, api.accountHealthTag(projection, { provider: 'p', models: ['m-declared'] })),
    'health.freeDeclared')
  assert.equal(api.freeTagText(t, api.accountHealthTag(projection, { provider: 'p', models: ['m-missing'] })),
    'health.freeNone')

  // Provider scoping survives the selector rewrite: another provider's paid tag
  // must not leak into this tuple.
  const scoped = {
    m: {
      freeSignal: { free: false, level: 'none', source: 'price' },
      providers: { p1: { free: true, level: 'weak' } },
    },
  }
  assert.equal(api.freeTagText(t, api.routeHealthTag(scoped, { provider: 'p1', modelId: 'm' })), 'health.freeWeak')
  assert.equal(api.freeTagText(t, api.routeHealthTag(scoped, { provider: 'p2', modelId: 'm' })), 'health.freeNone')

  // And the component's call sites actually use those helpers.
  assert.match(panel, /const freeForAccount = row => accountHealthTag\(availProjection, row\)/)
  assert.match(panel, /const freeForRoute = row => routeHealthTag\(availProjection, row\)/)
  assert.match(panel, /freeTagText\(t,\s*freeForRoute\(row\)\)/)
})

test('I18N-5: strategy/preset/model labels render through t(), never hardcoded Chinese', () => {
  const sliceFrom = (startAnchor, endAnchor) => {
    const at = client.indexOf(startAnchor)
    assert.notEqual(at, -1, 'missing source anchor: ' + startAnchor)
    const end = client.indexOf(endAnchor, at)
    assert.notEqual(end, -1, 'missing end anchor: ' + endAnchor)
    return client.slice(at, end + endAnchor.length)
  }
  const dataRegions = [
    sliceFrom('const STATIC_STRATEGIES = [', '\n    ]'),
    sliceFrom('const ROUTING_PRESETS = [', '\n    ]'),
    sliceFrom('const MODEL_LABELS = {', '\n    }'),
  ]
  for (const src of dataRegions) {
    assert.doesNotMatch(src, /[\u4e00-\u9fff]/,
      'display labels must be i18n keys or neutral brand names, not hardcoded Chinese')
  }
  assert.match(dataRegions[0], /labelKey: 'strategy\./, 'strategies carry i18n label keys')
  assert.match(dataRegions[1], /labelKey: 'routingPreset\./, 'routing presets carry i18n label keys')

  const declared = [...client.matchAll(/(?:labelKey|descKey):\s*'([^']+)'/g)].map(m => m[1])
  assert.ok(declared.length >= 28, 'strategy+preset label/desc keys must all be declared')
  for (const key of declared) {
    for (const loc of LOCALES) {
      assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' dictionary must define ' + key)
    }
  }

  // Render paths go through t(); no Chinese strategy map remains.
  const strategyLine = client.slice(client.indexOf('const strategyName = '),
    client.indexOf('\n', client.indexOf('const strategyName = ')))
  assert.match(strategyLine, /STRATEGY_LABEL_KEYS\[strategy\] \? t\(/)
  assert.match(client, /t\(preset\.labelKey\)/, 'the preset-applied notice uses t()')
  assert.doesNotMatch(client, /\{ balanced: '均衡'/, 'the hardcoded Chinese strategy map is gone')
})

test('P2-7: cost pill has an explicit unavailable state and refresh feedback', () => {
  const pillStart = client.indexOf('function CostPill(')
  const pill = client.slice(pillStart, client.indexOf('function SmartSettingsSection('))
  assert.match(pill, /if \(!costService\?\.statsSince\) \{[\s\S]{0,160}?setState\('unavailable'\)/,
    'a missing statsSince channel must set an explicit unavailable state')
  assert.match(pill, /t\('costPill\.noChannel'\)/, 'the unavailable state has its own copy')
  assert.match(pill, /t\('costPill\.refreshed'\)/, 'manual refresh reports success')
  assert.match(pill, /t\('costPill\.refreshing'\)/)
  assert.match(pill, /disabled: state === 'loading'/, 'the refresh button is disabled while loading')
  for (const key of ['costPill.noChannel', 'costPill.refreshed', 'costPill.refreshing']) {
    for (const loc of LOCALES) assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
  }
})

test('P2-8: visibility restore refreshes immediately before resuming the interval', () => {
  const pillStart = client.indexOf('function CostPill(')
  const pill = client.slice(pillStart, client.indexOf('function SmartSettingsSection('))
  const visStart = pill.indexOf('const onVis = () => {')
  assert.notEqual(visStart, -1, 'CostPill must handle visibility changes')
  const vis = pill.slice(visStart, pill.indexOf('schedule()', visStart + 800) + 20)
  assert.match(vis, /document\.hidden[\s\S]{0,120}?clearTimeout\(timer\)[\s\S]{0,120}?controller\.abort\(\)/,
    'hidden tab pauses the interval and aborts in-flight refresh')
  assert.match(vis, /else if \(!timer\) \{[\s\S]{0,500}?refreshRef\.current\(myController\.signal\)[\s\S]{0,300}?schedule\(\)/,
    'visible restore must refresh immediately, then reschedule the next interval')
  assert.doesNotMatch(vis, /else if \(!timer\) schedule\(\)/,
    'visible restore must not wait a full interval before refreshing')
  assert.match(vis, /controller === myController && !timer/,
    'a stale visibility refresh must not schedule a duplicate timer')
})

test('P2-9/P2-6: injected() probes once and the dead constants are gone', () => {
  const injectedSrc = client.slice(client.indexOf('const injected = () => {'),
    client.indexOf('ctx.slots.inject(', client.indexOf('const injected = () => {')))
  assert.equal((injectedSrc.match(/ctx\.get\?\.\('remote\.smartProvider'\)/g) ?? []).length, 1,
    'the service must be resolved once, not twice')
  assert.match(injectedSrc, /smartProvider,\n\s*costService: smartProvider,/)
  for (const dead of ['VIRTUAL_MODEL_IDS', 'DEFAULT_VIRTUAL_MODEL', 'jsonParse', 'FREE_MODEL_STATUS', 'hasSnapCost', 'snapCost']) {
    assert.doesNotMatch(client, new RegExp('\\b' + dead + '\\b'), dead + ' must be removed (zero runtime references)')
  }
  assert.doesNotMatch(client, /cfg\.cost\b/, 'the schema-less cfg.cost fallback must be removed')
  // Generated candidate lists stay: the generator/validator marker block owns them.
  assert.match(client, /CUSTOM_PROVIDERS/, 'CUSTOM_PROVIDERS is generator-managed, keep it')
})

test('ADV-1: advanced settings card exposes the five volatile keys with safe writes', () => {
  const at = client.indexOf('function AdvancedSettingsCard(')
  assert.notEqual(at, -1, 'an advanced settings card must exist')
  const end = client.indexOf('// ---- accounts + ranking', at)
  const card = client.slice(at, end)
  const keysSrc = client.match(/ADVANCED_VOLATILE_KEYS = \[([^\]]+)\]/)[1]
  const keys = [...keysSrc.matchAll(/'([^']+)'/g)].map(m => m[1])
  assert.deepEqual(keys.sort(), ['costDir', 'costEnabled', 'fallbackBudgetMs', 'fallbackMaxAttempts', 'timeoutMs'],
    'the allowlist must be exactly the five schema volatile keys')

  // Every write goes through the guarded single-key mutation.
  assert.match(card, /ADVANCED_VOLATILE_KEYS\.includes\(key\)/)
  const targets = [...card.matchAll(/saveValue\('([^']+)'/g)].map(m => m[1])
  for (const target of targets) assert.ok(keys.includes(target), 'unexpected write target: ' + target)
  assert.equal((card.match(/path: \[key\]/g) ?? []).length, 1,
    'all writes share one path:[key] mutation (no extra host keys)')

  // Blank / invalid numbers write nothing; out-of-range values are clamped.
  assert.match(card, /if \(raw === ''\) return/)
  assert.match(card, /if \(!Number\.isFinite\(n\)\) return/)
  assert.match(card, /commitNumber\('timeoutMs', draft\.timeoutMs, 1, Number\.MAX_SAFE_INTEGER\)/)
  assert.match(card, /commitNumber\('fallbackMaxAttempts', draft\.fallbackMaxAttempts, 1, 500\)/)
  assert.match(card, /commitNumber\('fallbackBudgetMs', draft\.fallbackBudgetMs, 1000, Number\.MAX_SAFE_INTEGER\)/)
  assert.match(card, /Math\.min\(max, Math\.max\(min, n\)\)/, 'out-of-range values are clamped')
  // Blank costDir writes '' (back to the default dir); a real path is written.
  assert.doesNotMatch(card, /if \(!value\) return/, 'blank must no longer be skipped')
  assert.match(card, /saveValue\('costDir', value\)/,
    'costDir is always written, including the empty string that clears it')
  // costEnabled is a default-on switch.
  assert.match(card, /checked: c\.costEnabled !== false/)
  assert.match(card, /saveValue\('costEnabled', e\.target\.checked\)/)

  // Mounted in the routing tab, using the volatile mutate/revision props.
  assert.match(client, /h\(AdvancedSettingsCard, \{ t, config, revision, mutate \}\)/)

  // i18n: every advancedParams.* key exists in all seven dictionaries; the
  // component itself carries no hardcoded CJK string literal (comments excluded).
  const i18nKeys = [...new Set([...client.matchAll(/'(advancedParams\.[A-Za-z]+)'/g)].map(m => m[1]))]
  assert.equal(i18nKeys.length, 18, '18 advancedParams i18n keys expected')
  for (const key of i18nKeys) {
    for (const loc of LOCALES) assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
  }
  const codeLines = card.split('\n').filter(line => !/^\s*\/\//.test(line))
  assert.doesNotMatch(codeLines.join('\n'), /[\u4e00-\u9fff]/,
    'no hardcoded Chinese in the rendered advanced card code')
})

test('P3-1: cost pill notice auto-clears (4s) and resets before a manual refresh', () => {
  const at = client.indexOf('function CostPill(')
  const pill = client.slice(at, client.indexOf('function SmartSettingsSection('))
  assert.match(pill, /setTimeout\(\(\) => setNotice\(null\), 4000\)/,
    'manual-refresh notice must clear itself after ~4s')
  assert.match(pill, /if \(noticeTimer\.current\) clearTimeout\(noticeTimer\.current\)/,
    'the notice timer must be cleared/replaced')
  assert.match(pill, /return \(\) => \{ if \(noticeTimer\.current\) clearTimeout\(noticeTimer\.current\) \}/,
    'unmount must cancel the notice timer (no leak)')
  assert.match(pill, /setNotice\(null\) \/\/ never let a stale notice survive/,
    'a new manual refresh clears the previous notice first')
})

test('P3-3: locale/*.json mirrors the inline dictionaries', () => {
  const ns = ['nav', 'costPill', 'virtualModel', 'virtualEffort']
  const flat = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => {
    const path = prefix ? prefix + '.' + key : key
    return value && typeof value === 'object' && !Array.isArray(value)
      ? flat(value, path)
      : [[path, value]]
  })
  let previousSet = null
  for (const loc of LOCALES) {
    const json = JSON.parse(readFileSync(join(PKG, 'locale', loc + '.json'), 'utf8'))
    const rows = Object.fromEntries(flat(json))
    for (const key of Object.keys(dictionaries[loc])) {
      if (!ns.some(n => key === n || key.startsWith(n + '.'))) continue
      assert.ok(Object.hasOwn(rows, key), loc + '.json must mirror inline key ' + key)
      assert.equal(rows[key], dictionaries[loc][key], loc + '.json must match the inline value for ' + key)
    }
    const set = Object.keys(rows).sort()
    if (previousSet) assert.deepEqual(set, previousSet, 'all seven locale JSON files share one key set')
    previousSet = set
  }
})

test('ADV-2: a blur during an in-flight save is replayed, not dropped', () => {
  const at = client.indexOf('function AdvancedSettingsCard(')
  const end = client.indexOf('// ---- accounts + ranking', at)
  const card = client.slice(at, end)
  // Single-flight guard moved to a ref so the replay path cannot see stale busy;
  // the old useState busy (never read, only triggered re-renders) is gone.
  assert.doesNotMatch(card, /const \[busy, setBusy\] = useState\(false\)/,
    'the dead busy useState must be removed')
  assert.doesNotMatch(card, /\bsetBusy\(/, 'no setBusy call may remain')
  assert.match(card, /const busyRef = useRef\(false\)/)
  assert.match(card, /const pendingRef = useRef\(null\)/)
  assert.match(card, /if \(busyRef\.current\) \{[\s\S]{0,160}?pendingRef\.current = \{ key, value \}/,
    'a second write while busy is stored as pending')
  assert.match(card, /await mutate\(\[\{ op: 'set', path: \[key\], value \}\]/)
  // Exactly one mutate per save attempt (no concurrent content writes).
  assert.equal((card.match(/await mutate\(/g) ?? []).length, 1)
  // The pending value is replayed only when it differs from the saved value.
  assert.match(card, /if \(pending && \(pending\.key !== key \|\| pending\.value !== value\)\) \{/)
  assert.match(card, /void saveValue\(pending\.key, pending\.value\)/)
  // Freshest revision is used for each attempt.
  assert.match(card, /const revisionRef = useRef\(revision\)/)
  assert.match(card, /revisionRef\.current = revision/)
})

test('R1: settings section uses three-layer progressive disclosure skeleton', () => {
  const secStart = client.indexOf('function SmartSettingsSection(')
  const secEnd = client.indexOf('function SmartSectionIcon(', secStart)
  const sec = client.slice(secStart, secEnd)

  // Tab ids unchanged.
  assert.match(client, /const TABS = \[\s*\{ id: 'overview'/)
  assert.match(client, /\{ id: 'routing'/)
  assert.match(client, /\{ id: 'cost'/)

  // Layer primitive and style tokens.
  assert.match(client, /function Layer\(\{ title, hint, defaultOpen, children, advanced \}\)/)
  assert.match(client, /layerStack:/)
  assert.match(client, /layerSummary:/)
  assert.match(client, /layerChevron:/)
  assert.match(client, /data-layer-chevron/)

  // Default closed layer states in settings section.
  assert.match(sec, /const \[overviewModelsOpen, setOverviewModelsOpen\] = useState\(false\)/)
  assert.match(sec, /const \[overviewPillOpen, setOverviewPillOpen\] = useState\(false\)/)
  assert.match(sec, /const \[routingChainsOpen, setRoutingChainsOpen\] = useState\(false\)/)
  assert.match(sec, /const \[routingAccountsOpen, setRoutingAccountsOpen\] = useState\(false\)/)
  assert.match(sec, /const \[routingAdvancedOpen, setRoutingAdvancedOpen\] = useState\(false\)/)

  // R2: Overview first screen has honest status, four presets, default-effort one-line.
  const ov = client.slice(client.indexOf('function Overview('), client.indexOf('function CostPillSettingsCard('))
  assert.match(ov, /overview\.healthLoading/)
  assert.match(ov, /overview\.healthNoChannel|overview\.healthDisabled|overview\.healthLine/)
  assert.match(ov, /overview\.healthRetry/)
  assert.match(ov, /overview\.errorLastOk/)
  assert.match(ov, /overview\.defaultEffortLine/)
  assert.match(ov, /overview\.change/)
  assert.match(ov, /onOpenDefaultEffort/)
  for (const id of ['balanced', 'cost-first', 'speed-first', 'legacy']) {
    assert.match(ov, new RegExp("id: '" + id + "'"), 'Overview preset choices must include ' + id)
  }
  assert.match(ov, /S\.choiceBtn\(rankingOn && strategy === c\.id\)/, 'active preset must be marked')
  // Six-tier radios stay in Layer1 via DefaultEffortSettingsCard, not in Overview first screen.
  assert.doesNotMatch(ov, /VIRTUAL_EFFORT_IDS\.map\(id => \(/, 'six-tier effort radios must not be in Overview first screen')
  // First screen returns heroCard, presetCard, defaultEffortLine.
  assert.match(ov, /heroCard,[\s\S]*?presetCard,[\s\S]*?defaultEffortLine/)

  // R3: only the routing advanced <details> is marked with the data-advanced prop.
  const advCount = (sec.match(/'data-advanced': 'true'/g) || []).length
  assert.equal(advCount, 1, 'only routing advanced layer should carry data-advanced="true"')
  assert.match(sec, /routingAdvancedOpen[\s\S]*?'data-advanced': 'true'|'data-advanced': 'true'[\s\S]*?routingAdvancedOpen/)

  // Collapsed timer gating: CostPill/AccountHealthPanel accept active and gate timers.
  const pill = client.slice(client.indexOf('function CostPill('), client.indexOf('function SmartSettingsSection('))
  assert.match(pill, /active = true/)
  assert.match(pill, /if \(!active \|\| costService\) return/)
  assert.match(pill, /if \(!active \|\| !cfg\.enabled \|\| !costService\?\.statsSince \|\| cfg\.refreshMs <= 0\) return/)
  const ahp = client.slice(client.indexOf('function AccountHealthPanel('), client.indexOf('function CostHealthTab('))
  assert.match(ahp, /active = true/)
  assert.match(ahp, /if \(!active\) return/)

  // Cost tab passes active.
  assert.match(sec, /active: tab === 'cost'/)
  // Layer1 pill keeps active gating tied to overviewPillOpen.
  assert.match(sec, /active: tab === 'overview' && overviewPillOpen/)

  // R1+R2 i18n keys exist in all seven inline locales.
  const r1Keys = [
    'overview.layerModels', 'overview.layerPill',
    'routing.layerChains', 'routing.layerAccounts', 'routing.layerAdvanced',
    'routing.summaryAuto', 'routing.summaryCustom',
    'routing.editChains', 'routing.summaryReadFailed', 'routing.summaryDiscovering',
    'cost.layerDetail', 'cost.layerHealth',
    'overview.healthRetry', 'overview.errorLastOk', 'overview.defaultEffortLine', 'overview.change',
    'preset.legacy', 'preset.legacySub',
  ]
  for (const key of r1Keys) {
    for (const loc of LOCALES) assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
  }
})

test('R3: routing page is a read-only summary plus two collapsed professional layers', () => {
  const secStart = client.indexOf('function SmartSettingsSection(')
  const secEnd = client.indexOf('function SmartSectionIcon(', secStart)
  const sec = client.slice(secStart, secEnd)
  const accountsStart = client.indexOf('function AccountsTab(')
  const accountsEnd = client.indexOf('function RankingForm(', accountsStart)
  const accountsTab = client.slice(accountsStart, accountsEnd > -1 ? accountsEnd : accountsStart + 18000)

  // R3-1: the invalid `chains.default` criterion is gone. Health comes from the
  // snapshot and the effective chains from normalizeChainKeys, never a write.
  assert.doesNotMatch(sec, /config\?\.chains\?\.default/, 'summary must not use the invalid chains.default key')
  assert.match(sec, /normalizeChainKeys\(config\?\.chains\)/, 'summary must read effective chains')
  assert.match(sec, /str\(snap\.status\) === 'failed'/, 'read failure must be its own health state')
  assert.match(sec, /t\('routing\.summaryReadFailed'\)/)
  assert.match(sec, /t\('routing\.summaryDiscovering'\)/)
  assert.match(sec, /t\('routing\.summaryAuto'\)/)
  assert.match(sec, /t\('routing\.summaryCustom'\)/)
  assert.match(sec, /onClick: editRoutingChains/, 'summary has a read-only entry into chains')
  assert.match(sec, /setRoutingChainsOpen\(true\)/)
  assert.ok(sec.includes("onUIStateChange?.({ ...uiState, routingChainsOpen: true, routingAccountsOpen: false, routingAdvancedOpen: false })"))
  assert.match(sec, /requestAnimationFrame/)
  assert.match(sec, /routingChainsTitleRef/)
  assert.match(sec, /scrollIntoView/)
  assert.match(sec, /\.querySelector\('summary'\)/)
  assert.match(sec, /\.focus\(\)/)

  // R3-2: ranking and routing forms were moved into the advanced layer.
  assert.doesNotMatch(accountsTab, /h\(RankingForm,/, 'RankingForm must leave AccountsTab')
  assert.doesNotMatch(accountsTab, /h\(RoutingForm,/, 'RoutingForm must leave AccountsTab')
  const advAt = sec.indexOf("h('details', { style: S.layer, open: routingAdvancedOpen")
  assert.notEqual(advAt, -1, 'advanced layer anchor is missing')
  const advanced = sec.slice(advAt)
  for (const name of ['AdvancedSettingsCard', 'RankingForm', 'RoutingForm', 'PositionCard']) {
    assert.match(advanced, new RegExp('h\\(' + name + ','), 'advanced layer must render ' + name)
  }
  assert.match(advanced, /t\('account\.generateAll'\)/, 'generate all remains available in advanced layer')
  assert.match(advanced, /t\('preset\.balanced'\)/, 'batch presets remain available in advanced layer')

  // R3-3: ranking dirty/save/reset semantics survive the lift out of AccountsTab.
  assert.match(sec, /const configuredRanking = obj\(config\?\.ranking\)/)
  assert.match(sec, /const rankingBaseline = stableSig\(configuredRanking\)/)
  assert.match(sec, /const \[rankingDraft, setRankingDraft\] = useState/)
  assert.match(sec, /setRankingDraft\(clone\(configuredRanking\) \|\| \{\}\)/)
  assert.match(accountsTab, /const dirty = stableSig\(\{ rows, ranking: rankingDraft \}\) !== accountsBaseline/)
  assert.match(accountsTab, /if \(stableSig\(rankingDraft\) !== rankingBaseline\)/)
  assert.match(sec, /rankingDraft\.probeEnabled === undefined && config\?\.probeEnabled !== undefined \? \{ \.\.\.rankingDraft, probeEnabled: config\.probeEnabled \} : rankingDraft/)
  assert.match(sec, /h\(AccountsTab, \{[\s\S]*?rankingDraft, setRankingDraft/)
})

test('v2.24: account card exposes the pool strategy and writes ranking.poolStrategy', () => {
  const cardStart = client.indexOf("h(Field, { label: t('account.poolStrategy')")
  assert.notEqual(cardStart, -1, 'the pool strategy select must exist')
  const card = client.slice(cardStart, cardStart + 900)
  for (const value of ["v: ''", "v: 'auto'", "v: 'rotate'", "v: 'failover'", "v: 'cost-perf'"]) {
    assert.ok(card.includes(value), 'missing pool strategy option ' + value)
  }
  assert.match(card, /update\(i, x => \(\{ \.\.\.x, poolStrategy: v \}\)\)/,
    'the select must write the draft poolStrategy')

  // Save maps only the four valid values into account.ranking and removes the
  // key for follow-global/invalid, so no host-unknown state is written.
  assert.match(accounts, /POOL_STRATEGY_VALUES = \['auto', 'rotate', 'failover', 'cost-perf'\]/)
  assert.match(accounts, /if \(POOL_STRATEGY_VALUES\.includes\(poolStrategy\)\) ranking\.poolStrategy = poolStrategy/)
  assert.match(accounts, /else delete ranking\.poolStrategy/)
  assert.match(accounts, /poolStrategy: str\(pick\('poolStrategy'\)\)/,
    'reading prefers the nested ranking value')

  // priority help must describe the hard layer above the total score.
  for (const loc of LOCALES) {
    assert.match(dictionaries[loc]['account.priorityHelp'], /hard/i,
      loc + ' priority help must mention the hard mode layer')
    assert.doesNotMatch(dictionaries[loc]['account.priorityHelp'], /只影响同等级内部|only orders accounts inside the same tier|ne classe que les comptes d’un même niveau|ordena apenas contas do mesmo nível|solo ordena cuentas dentro del mismo nivel|wirkt nur innerhalb derselben Stufe|влияет только на порядок аккаунтов внутри одного уровня/i,
      loc + ' priority help must not claim the old same-tier-only semantics')
  }
  const poolKeys = ['account.poolStrategy', 'account.poolStrategyHelp', 'account.poolFollowGlobal',
    'account.poolAuto', 'account.poolRotate', 'account.poolFailover', 'account.poolCostPerf']
  for (const key of poolKeys) {
    for (const loc of LOCALES) assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
  }
  assert.match(dictionaries.zh['account.poolStrategyHelp'], /quotaCost/,
    'cost-perf must explain the subscription quotaCost basis')
})

test('RANK-12: the client hop-weight mirror matches lib/hop-dimensions.js', () => {
  // The settings sliders cannot import the registry (browser module table), so
  // client.js mirrors the 12 ids and the four preset vectors. Evaluate that
  // mirror and compare it to the Host truth: a drift would silently rewrite a
  // user's weights the moment they touch a slider.
  const at = client.indexOf('const HOP_DIMENSION_IDS = [')
  const end = client.indexOf('const HOP_LABEL_KEYS =')
  assert.notEqual(at, -1, 'missing hop dimension mirror')
  assert.notEqual(end, -1, 'missing hop label mirror')
  const mirror = vm.runInNewContext(
    '(() => {\n' + client.slice(at, end) + '\nreturn { HOP_DIMENSION_IDS, HOP_WEIGHT_PRESETS }\n})()')
  const registryIds = HOP_DIMENSIONS.map(dim => dim.id)
  // vm returns arrays from another realm: their prototype is not this realm's
  // Array.prototype, so strict deepEqual would fail even when values match.
  assert.deepEqual([...mirror.HOP_DIMENSION_IDS], registryIds, 'dimension ids must match the registry')
  for (const strategy of ['balanced', 'cost-first', 'speed-first', 'tier-first']) {
    const host = resolveHopWeights(strategy)
    for (const id of registryIds) {
      assert.ok(Math.abs(mirror.HOP_WEIGHT_PRESETS[strategy][id] - host[id]) < 1e-12,
        strategy + '.' + id + ' drifted from lib/hop-dimensions.js')
    }
  }
  // Slider labels are rendered through a key map, so the static i18n scanner
  // cannot see them: assert them here instead.
  for (const id of registryIds) {
    for (const loc of LOCALES) {
      assert.ok(Object.hasOwn(dictionaries[loc], 'hopDim.' + id), loc + ' must define hopDim.' + id)
    }
  }
  for (const key of ['ranking.hopWeights', 'ranking.hopWeightsHelp', 'ranking.hopWeightsReset']) {
    for (const loc of LOCALES) assert.ok(Object.hasOwn(dictionaries[loc], key), loc + ' must define ' + key)
  }
})
