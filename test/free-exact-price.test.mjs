/**
 * HB1/task-36 checkpoint B: free-signal prices must come from exact
 * (provider, model) rows only. The ranking cost factor keeps priceFor()'s
 * bare-model fallback; the free classifier does not.
 *
 * The product default ships NO price rows: an exact zero-price row exists only
 * in a user-imported table (DSH_SMART_PRICING_FILE / pricing.user.json), so the
 * measured/fallback cases below write temp fixtures instead of depending on
 * the shipped table.
 *
 *   env -u DSH_NODE_EXECUTABLE node --test test/free-exact-price.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freeSignal } from '../lib/free-policy.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const HERE = dirname(fileURLToPath(import.meta.url))

async function freshPricing(env = {}) {
  const saved = { ...process.env }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const mod = await import('../lib/pricing.js?case=' + mkdtempSync(join(tmpdir(), 'exact-price-')))
  mod.pricingSource() // force lazy index load under the override
  for (const [k, v] of Object.entries(saved)) process.env[k] = v
  return mod
}

test('BX1: priceForExact misses return known:false / estimated:true', async () => {
  const { priceForExact } = await freshPricing()
  const miss = priceForExact('workbuddy', 'hy4flash-free')
  assert.equal(miss.known, false)
  assert.equal(miss.estimated, true)
  assert.equal(miss.priceTier, 'free', 'a coarse tier hint is not a data row')
})

test('BX2: an imported exact zero-price row stays known/measured for its own provider', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-zero-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'x-opencode-free', model: 'hy4flash-free', input: 0, output: 0 },
    ] }), 'utf8')
    // The product default ships no rows: the same tuple is only a weak name hint.
    const weak = (await freshPricing({ DSH_SMART_PRICING_FILE: undefined }))
      .priceForExact('x-opencode-free', 'hy4flash-free')
    assert.equal(weak.known, false)
    assert.equal(weak.estimated, true)
    assert.equal(weak.priceTier, 'free')
    assert.equal(freeSignal({ provider: 'x-opencode-free', model: 'hy4flash-free', price: weak }).level, 'weak')

    // The exact zero-price row exists only after the user imports a table.
    const { priceForExact } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    const exact = priceForExact('x-opencode-free', 'hy4flash-free')
    assert.equal(exact.known, true)
    assert.equal(exact.estimated, false)
    assert.equal(exact.input + exact.output, 0)
    assert.equal(freeSignal({ provider: 'x-opencode-free', model: 'hy4flash-free', price: exact }).level, 'measured')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BX3: bare-model fallback needs an imported row; the classifier still uses exact', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-weak-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'x-opencode-free', model: 'hy4flash-free', input: 0, output: 0 },
    ] }), 'utf8')
    const { priceFor, priceForExact } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    // Only an imported table can supply a bare-model row for another provider.
    const fallback = priceFor('workbuddy', 'hy4flash-free')
    assert.equal(fallback.known, true, 'bare-model fallback resolves from the imported row')
    assert.equal(fallback.estimated, false)
    // The free classifier never borrows that row: no exact workbuddy tuple.
    const exact = priceForExact('workbuddy', 'hy4flash-free')
    assert.equal(exact.known, false, 'free-signal lookup must not use the fallback row')
    assert.equal(exact.estimated, true)
    const signal = freeSignal({ provider: 'workbuddy', model: 'hy4flash-free', price: exact })
    assert.equal(signal.free, true)
    assert.equal(signal.level, 'weak', 'name-only evidence is weak, never measured')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BX4: original priceFor keeps bare-model fallback across providers (ranking)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-fallback-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'a', model: 'shared-model', input: 5e-6, output: 9e-6 },
      { provider: 'b', model: 'shared-model', input: 1e-6, output: 3e-6 },
    ] }), 'utf8')
    const { priceFor, priceForExact } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    const got = priceFor('c', 'shared-model')
    assert.equal(got.known, true)
    assert.equal(got.input, 1e-6)
    assert.equal(got.output, 3e-6)
    const exact = priceForExact('c', 'shared-model')
    assert.equal(exact.known, false)
    assert.equal(exact.estimated, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('BX5: Host free projection uses priceForExact, never bare-model priceFor', () => {
  const src = readFileSync(join(PKG, 'lib', 'remote.js'), 'utf8')
  assert.match(src, /import \{ priceForExact \} from '\.\/pricing\.js'/)
  assert.match(src, /price = priceForExact\(provider, modelId\)/)
  assert.doesNotMatch(src, /import \{ priceFor(?:,| )/,
    'the free classifier must not import the fallback-capable lookup')
})

test('BX6: default table ships no zero-price row; measured evidence needs user import', async () => {
  const { priceFor, priceForExact } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  // No zero-price row ships in the product default — not even for a declared-free
  // model. Every one of these stays a weak name hint until the user imports a row.
  for (const model of ['hy4-flash-free-trial-202611', 'web-search-free', 'hy4-flash-free', 'hy4flash-free']) {
    const exact = priceForExact('x-opencode-free', model)
    assert.equal(exact.known, false, `${model} must not have an exact zero-price row in the default table`)
    assert.equal(exact.estimated, true)
    assert.equal(freeSignal({ provider: 'x-opencode-free', model, price: exact }).level, 'weak',
      `${model} may keep the name-only free hint, but never "已确认免费"`)
  }
  // Ranking's bare-model fallback has no row to borrow until the user imports one.
  const plainFallback = priceFor('another-provider', 'hy4-flash-free')
  assert.equal(plainFallback.known, false)
  assert.equal(plainFallback.estimated, true)

  const dir = mkdtempSync(join(tmpdir(), 'exact-default-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'x-opencode-free', model: 'hy4-flash-free', input: 0, output: 0 },
    ] }), 'utf8')
    const { priceFor: userPriceFor, priceForExact: userExact } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    // A user-imported exact zero row is real evidence: measured, not a weak hint.
    const measured = userExact('x-opencode-free', 'hy4-flash-free')
    assert.equal(measured.known, true)
    assert.equal(measured.estimated, false)
    assert.equal(measured.input + measured.output, 0)
    assert.equal(freeSignal({ provider: 'x-opencode-free', model: 'hy4-flash-free', price: measured }).level, 'measured')
    // The bare-model fallback (ranking cost factor) still borrows that row across providers.
    const borrowed = userPriceFor('another-provider', 'hy4-flash-free')
    assert.equal(borrowed.known, true)
    assert.equal(borrowed.estimated, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // The shipped default table is empty: no user route or price declaration at all.
  const shipped = JSON.parse(readFileSync(join(PKG, 'lib', 'pricing.json'), 'utf8'))
  assert.equal(shipped._rows, 0)
  assert.equal(shipped.entries.length, 0, 'no user route may ship in the product default')
})
