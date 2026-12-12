/**
 * Regression for "provider self-update was not applied until restart".
 *
 * A provider can refresh its own model catalog without emitting either
 * llm/adapters-updated or llm/models-updated (real case: dsh-opencode-go's
 * GoCatalogManager onRefresh -> registration.replace(), whose host commit()
 * sees sameRoutes and notifies nobody). The discovery effect therefore installs
 * a low-frequency fallback poll that re-reads the LIVE registry. This test
 * captures that timer, mutates the registry, fires it, and asserts the router's
 * route cache picks up the change WITHOUT any event.
 *
 * index.js imports DSH packages from the Electron app.asar, so this suite must
 * run under the Electron Node (same as p1-wiring.test.mjs).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ELECTRON_RUN_AS_NODE is global in this shell, so process.versions.electron is
// the only reliable signal — plain Node (--unit) skips rather than failing to
// resolve @deepseek-ai/* from the app.asar.
const electronOnly = process.versions.electron
  ? {}
  : { skip: 'needs Electron runtime (DSH app.asar) to import index.js' }

/** Same minimal cordis-shaped ctx as p1-wiring, but capturing setInterval. */
function makeTimerHarness({ listProviders, listModels }) {
  const handlers = new Map()
  const on = (event, fn) => {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(fn)
    return () => {}
  }
  const infos = []
  const reconfigureCalls = []
  const adapters = []
  const runtime = {
    registerAdapter(_names, adapter) {
      adapters.push(adapter)
      const original = adapter.reconfigure.bind(adapter)
      adapter.reconfigure = arg => { reconfigureCalls.push(arg); return original(arg) }
      return () => {}
    },
    stream: async function* () {},
    listProviders,
    listModels,
    registerConfigurableProviders() { return () => {} },
  }
  const ctx = {
    llm: runtime,
    on,
    effect(fn) { fn(); return () => {} },
    get() { return undefined },
    reflect: { provide() {} },
    logger: {
      info: (...args) => infos.push(args.map(String).join(' ')),
      warn: (...args) => infos.push(args.map(String).join(' ')),
      error() {},
    },
  }
  async function settle({ timeoutMs = 10_000 } = {}) {
    const deadline = Date.now() + timeoutMs
    let previous = -1
    let stable = 0
    while (stable < 3 && Date.now() <= deadline) {
      await new Promise(resolve => setTimeout(resolve, 1))
      const seen = reconfigureCalls.length
      stable = seen === previous ? stable + 1 : 0
      previous = seen
    }
  }
  return { ctx, adapters, reconfigureCalls, infos, settle }
}

test('fallback timer applies a provider catalog change with no llm/* event', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'discovery-timer-'))
  const realSetInterval = globalThis.setInterval
  let captured
  try {
    globalThis.setInterval = (fn, ms) => {
      captured = { fn, ms }
      return { unref() {} }
    }
    const { apply, DISCOVERY_REFRESH_MS } = await import('../index.js')
    let providers = ['p-alpha']
    const { ctx, adapters, settle } = makeTimerHarness({
      listProviders: () => providers,
      listModels: p => (p === 'p-alpha' ? ['a-1'] : ['b-1']),
    })
    apply(ctx, { health: false, costDir: dir })
    await settle()

    assert.ok(captured, 'discovery effect must install the fallback timer')
    assert.equal(captured.ms, DISCOVERY_REFRESH_MS, 'timer cadence matches the exported constant')
    assert.deepEqual(adapters[0].routes.map(r => r.provider), ['p-alpha'])

    // Provider refreshes its catalog on its own; NO llm/* event is emitted.
    providers = ['p-beta']
    captured.fn()
    await settle()

    assert.deepEqual(adapters[0].routes.map(r => r.provider), ['p-beta'],
      'the fallback poll must apply the new provider list without any event')
  } finally {
    globalThis.setInterval = realSetInterval
    rmSync(dir, { recursive: true, force: true })
  }
})
