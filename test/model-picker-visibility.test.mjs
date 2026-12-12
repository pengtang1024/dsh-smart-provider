/**
 * Conversation model picker visibility (schema.js `hideOtherProviders`).
 *
 * client.js is a browser module wrapped in a module loader and cannot be
 * imported under plain Node, so the pure filter and the catalog-store patch
 * are sliced out and executed in a vm (same trade as test/free-ui-chain.mjs).
 * The schema, settings card wiring and seven locale dictionaries are asserted
 * at source level. No @deepseek-ai/* import, no new framework.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const client = readFileSync(join(PKG, 'client.js'), 'utf8')
const schema = readFileSync(join(PKG, 'schema.js'), 'utf8')

/** Slice one source line starting at the anchor. */
function line(anchor) {
  const at = client.indexOf(anchor)
  assert.notEqual(at, -1, 'missing source anchor: ' + anchor)
  return client.slice(at, client.indexOf('\n', at))
}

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

// The real helpers are one-liners; keeping them verbatim in the sandbox means
// the sliced functions run exactly as they do in client.js.
const HELPERS = [
  'const arr = v => (Array.isArray(v) ? v : [])',
  'const obj = v => (v && typeof v === \'object\' && !Array.isArray(v) ? v : {})',
  'const str = v => (typeof v === \'string\' ? v : \'\')',
].join('\n')

const SOURCE = [
  HELPERS,
  'const ENTRY = \'smart-provider\'',
  line('const HIDE_OTHER_PROVIDERS_KEY ='),
  line('const MODEL_PICKER_PROVIDER ='),
  line('const hideOtherProvidersOf ='),
  region('const modelPickerCatalog ='),
  region('const installModelPickerVisibility ='),
].join('\n')

/** Evaluate the sliced client code plus an export expression in a bare vm. */
function load(exportExpression) {
  return vm.runInNewContext(`${SOURCE}\n${exportExpression}`, {})
}

const catalog = () => ({
  default: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
  routableProviders: ['opencode-go', 'smart', 'deepseek-official'],
  groups: [
    { id: 'opencode-go', name: 'OpenCode', models: [{ id: 'deepseek-v4.1-flash' }] },
    { id: 'smart', name: 'Smart', models: [{ id: 'smart' }] },
    { id: 'deepseek-official', name: 'DeepSeek', models: [{ id: 'deepseek-v4' }] },
  ],
  failures: [
    { id: 'opencode-go', name: 'OpenCode', message: 'boom' },
    { id: 'smart', name: 'Smart', message: 'half' },
  ],
})

test('hideOtherProviders defaults to off in the Host schema', () => {
  assert.match(schema, /hideOtherProviders:\s*z\.boolean\(\)\.default\(false\)\.volatile\(\)/,
    'the new key must default to false and stay runtime-editable')
})

test('modelPickerCatalog keeps only the smart provider group', () => {
  const modelPickerCatalog = load('modelPickerCatalog')
  const value = catalog()
  const filtered = modelPickerCatalog(value)
  assert.deepEqual(filtered.groups.map(g => g.id), ['smart'])
  assert.deepEqual(filtered.routableProviders, ['smart'])
  assert.deepEqual(filtered.failures.map(f => f.id), ['smart'])
  assert.deepEqual(filtered.default, value.default, 'the default selection is not rewritten')
})

test('modelPickerCatalog fails open when smart has no group or no model', () => {
  const modelPickerCatalog = load('modelPickerCatalog')
  const missing = catalog()
  missing.groups = missing.groups.filter(g => g.id !== 'smart')
  assert.equal(modelPickerCatalog(missing), missing, 'a missing smart group must not empty the picker')

  const empty = catalog()
  empty.groups = empty.groups.map(g => (g.id === 'smart' ? { ...g, models: [] } : g))
  assert.equal(modelPickerCatalog(empty), empty, 'a smart group without models must not empty the picker')

  const malformed = { groups: 'not-an-array' }
  assert.equal(modelPickerCatalog(malformed), malformed)
})

test('installModelPickerVisibility filters the shared catalog store and restores it', () => {
  const installModelPickerVisibility = load('installModelPickerVisibility')
  const raw = catalog()
  const state = { value: raw, status: 'ready', error: null, pending: null, current: null }
  const store = {
    getSnapshot: () => state,
    set: next => { Object.assign(state, next) },
  }
  const listeners = []
  const form = {
    getSnapshot: () => ({ value: config }),
    subscribe: (fn) => {
      listeners.push(fn)
      return () => { listeners.splice(listeners.indexOf(fn), 1) }
    },
  }
  let config = { hideOtherProviders: true }
  const ctx = { configForms: { get: () => form } }

  const dispose = installModelPickerVisibility(ctx, { catalog: { store } })
  assert.deepEqual(state.value.groups.map(g => g.id), ['smart'])

  // A Host refresh while enabled: the raw catalog is retained, the picker stays filtered.
  const nextRaw = catalog()
  nextRaw.groups.push({ id: 'trae', name: 'Trae', models: [{ id: 'solo' }] })
  store.set({ value: nextRaw, status: 'ready', error: null })
  assert.deepEqual(state.value.groups.map(g => g.id), ['smart'])

  // Toggling the setting off restores the complete catalog without a reload.
  config = { hideOtherProviders: false }
  for (const fn of [...listeners]) fn()
  assert.deepEqual(state.value.groups.map(g => g.id), ['opencode-go', 'smart', 'deepseek-official', 'trae'])

  // Disposal restores the original store method and keeps the raw value.
  dispose()
  assert.equal(state.value, nextRaw)
  const afterDispose = catalog()
  store.set({ value: afterDispose, status: 'ready', error: null })
  assert.equal(state.value, afterDispose, 'a disposed patch must stop filtering')
})

test('the settings card is the only writer; detail settings no longer duplicate it', () => {
  assert.match(client, /function ModelPickerSettingsCard\(\{ t, config, revision, mutate \}\)/)
  assert.match(client, /mutate\(\[\{ op: 'set', path: \[HIDE_OTHER_PROVIDERS_KEY\], value: next \}\], revision\)/)
  // 3.4.1 起该开关由极简首屏承载；3.5.0 的详细设置是纯配置清单，不再复刻首屏卡片。
  const secStart = client.indexOf('function SmartSettingsSection(')
  const secEnd = client.indexOf('function SmartSectionIcon(', secStart)
  assert.doesNotMatch(client.slice(secStart, secEnd), /h\(ModelPickerSettingsCard,/)
})

test('the client mounts the filter over modelDirectories', () => {
  assert.match(client, /injectMethod\.call\(ctx, \['modelDirectories'\], mountPickerVisibility\)/)
  assert.match(client, /installModelPickerVisibility\(scope, directories\)/)
})

test('all seven locale dictionaries carry the picker copy', () => {
  for (const key of ['modelPicker.title', 'modelPicker.hideOthers', 'modelPicker.hideOthersHelp']) {
    const count = (client.match(new RegExp(`'${key.replace('.', '\\.')}':`, 'g')) ?? []).length
    assert.equal(count, 7, `${key} must be translated in all seven dictionaries (found ${count})`)
  }
})
