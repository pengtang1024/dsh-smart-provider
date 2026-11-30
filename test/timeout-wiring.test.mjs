/**
 * Config wiring tests for the P0-1 configurable request timeout.
 *
 * Proves the REAL index.js apply() path — not a copy of its logic — passes the
 * user's `timeoutMs` config into SmartAdapter, both at construction and through
 * a `loader/volatile-update` (settings-page edit, no restart).
 *
 * index.js imports DSH packages that live inside the Electron app.asar, so this
 * suite must run under the Electron Node (like test/loading.test.mjs). The full
 * gate already runs every test/*.test.mjs under that runtime:
 *
 *   DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Minimal cordis-shaped ctx that captures the adapter apply() registers and the
 * volatile-update listener. No DSH service is required: optional services are
 * read lazily via ctx.get() and simply return undefined here.
 */
function makeHarness() {
  const handlers = new Map()
  const on = (event, fn) => {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(fn)
    return () => {
      const arr = handlers.get(event) ?? []
      const i = arr.indexOf(fn)
      if (i >= 0) arr.splice(i, 1)
    }
  }
  const emit = (event, payload) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(payload)
  }
  const adapterRef = { current: undefined }
  const runtime = {
    registerAdapter(names, adapter) {
      adapterRef.current = adapter
      return () => {}
    },
    stream: async function* () {},
    listProviders() { return [] },
    listModels() { return [] },
    registerConfigurableProviders() { return () => {} },
  }
  const ctx = {
    llm: runtime,
    on,
    effect(fn) { fn(); return () => {} },
    get() { return undefined },
    // cordis Service (SmartProviderRemote base) registers itself here.
    reflect: { provide() {} },
    logger: { info() {}, warn() {}, error() {} },
  }
  return { ctx, adapterRef, emit }
}

test('apply() passes the user timeoutMs config to the adapter at construction', async () => {
  // Hermetic costDir: a default one would read the user's real ledger.
  const dir = mkdtempSync(join(tmpdir(), 'timeout-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  const { ctx, adapterRef } = makeHarness()
  // timeoutMs is a volatile field: at activation the loader hands it as a
  // {get()} ref, exactly like defaultEffort. index.js must unwrap it.
  const config = { timeoutMs: { get: () => 47_000 }, health: false, costDir: dir }
  apply(ctx, config)

  const adapter = adapterRef.current
  assert.ok(adapter, 'apply() must register a SmartAdapter')
  assert.equal(adapter.timeoutMs, 47_000, 'the user timeout must reach the constructed adapter')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('apply() propagates a timeout-only volatile edit to the live adapter without restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'timeout-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  const { ctx, adapterRef, emit } = makeHarness()
  // Volatile fields are {get()} refs the loader commits into; model a settings
  // page edit by changing what the SAME ref returns, then firing the event.
  const holder = { value: 30_000 }
  const config = { timeoutMs: { get: () => holder.value }, health: false, costDir: dir }
  apply(ctx, config)

  const adapter = adapterRef.current
  assert.equal(adapter.timeoutMs, 30_000)

  holder.value = 90_000
  emit('loader/volatile-update', ['timeoutMs'])
  assert.equal(adapter.timeoutMs, 90_000, 'a timeout-only volatile edit must reach the live adapter')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
