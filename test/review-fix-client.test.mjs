/**
 * review-fix-client: 客户端轨道审查修复的定向回归（P1-5 / P1-6 / 计费 P1-2 / P2-4 / P2-7 / 七语文案）。
 * 用 node:vm 执行真实 client.js；React 桩只提供 hooks 与 createElement，不跑真浏览器。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT = join(HERE, '..', 'client.js')
const SRC = readFileSync(CLIENT, 'utf8')
const NOOP = () => {}

function makeReact() {
  // 每个组件一份 hook 帧：子组件体内联执行时不能共享父组件的游标。
  let frames = [{ cells: [], cursor: 0 }], children = new Map(), effects = [], effectsOn = false
  const cell = () => {
    const f = frames[frames.length - 1]
    const i = f.cursor++
    if (!f.cells[i]) f.cells[i] = { ready: false, value: undefined }
    return f.cells[i]
  }
  return {
    react: {
      createElement: (type, props, ...children) => {
        const o = Object.assign({}, props || {})
        if (children.length === 1) o.children = children[0]
        else if (children.length > 1) o.children = children
        return { type, props: o }
      },
      useState: init => {
        const c = cell()
        if (!c.ready) { c.ready = true; c.value = typeof init === 'function' ? init() : init }
        return [c.value, v => { c.value = typeof v === 'function' ? v(c.value) : v }]
      },
      useEffect: fn => { cell(); if (effectsOn) effects.push(fn) },
      useCallback: fn => { cell(); return fn },
      useRef: init => {
        const c = cell()
        if (!c.ready) { c.ready = true; c.value = { current: init } }
        return c.value
      },
      useReducer: (red, initArg, initFn) => {
        const c = cell()
        if (!c.ready) { c.ready = true; c.value = [typeof initFn === 'function' ? initFn(initArg) : initArg, NOOP] }
        return c.value
      },
    },
    begin: () => { frames = [{ cells: [], cursor: 0 }]; children = new Map(); effects = [] },
    next: () => { for (const f of frames) f.cursor = 0 },
    enter: key => {
      let f = children.get(key)
      if (!f) { f = { cells: [], cursor: 0 }; children.set(key, f) }
      f.cursor = 0
      frames.push(f)
    },
    exit: () => { frames.pop() },
    effectsOn: () => { effectsOn = true },
    flush: async () => {
      const batch = effects.splice(0)
      for (const fn of batch) await fn()
      await new Promise(r => setImmediate(r))
      return batch.length
    },
  }
}

function loadClient(withEffects = false) {
  const stub = makeReact()
  if (withEffects) stub.effectsOn()
  let mod = null
  const sandbox = {
    window: { __ModuleLoader__: { load: m => { mod = m } } },
    require: id => {
      if (id === 'react') return stub.react
      throw new Error('unexpected require: ' + id)
    },
    console,
    setTimeout: () => 0,
    clearTimeout: NOOP,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: NOOP,
    AbortController,
  }
  vm.createContext(sandbox)
  vm.runInContext(SRC, sandbox, { filename: 'client.js' })
  return { mod, stub }
}

function makeForm(value, mutate) {
  return {
    getSnapshot: () => ({ value, revision: 1, writable: true, status: 'ok' }),
    mutate: mutate || (async () => true),
    subscribe: () => NOOP,
  }
}

function makeCtx(form, opts = {}) {
  const store = new Map()
  const remote = {
    $mount: () => Promise.resolve(NOOP),
    llm: {
      listProviders: async () => ({ ok: false }),
      listConfigurableProviders: async () => ({ ok: false }),
    },
    session: { modelCatalog: opts.catalog || (async () => ({ ok: true, value: { groups: [] } })) },
    settings: {},
    smartProvider: opts.costService,
  }
  if (opts.models !== undefined) remote.models = opts.models
  const ctx = {
    slots: {
      inject: (name, cb) => cb(),
      register: (spec, component) => {
        store.set(spec.name, spec)
        if (typeof component === 'function') store.set(spec.name + '#component', component)
        return NOOP
      },
    },
    locale: { register: NOOP, bind: () => key => key },
    configForms: { get: () => form },
    remote,
    get: key => (key === 'smartProvider' || key === 'remote.smartProvider' ? opts.costService : undefined),
    effect: () => NOOP,
    on: () => NOOP,
    emitter: {},
    logger: console,
    smartProvider: opts.costService,
    uiState: undefined,
    onUIStateChange: undefined,
  }
  return { ctx, store }
}

function boot(mod, ctx, react) {
  const api = mod.factory(id => {
    if (id === 'react') return react
    throw new Error('unexpected require: ' + id)
  })
  api.apply(ctx)
}

function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const c of node) walk(c, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  if (node.props) walk(node.props.children, visit)
}
function find(node, pred) {
  let out = null
  walk(node, n => { if (out === null && pred(n)) out = n })
  return out
}
const isGroup = (n, id) => n.type === 'details' && n.props && n.props['data-detail-group'] === id
const isAction = (n, id) => n.type === 'button' && n.props && n.props['data-action'] === id

test('P1-5: costPillEnabled 初始即开启也注册一次 pill（哨兵修复行为级）', () => {
  const { mod, stub } = loadClient()
  const form = makeForm({ costPillEnabled: true, costPillPosition: 'conversation.input.right', costPillRefreshMs: 60000 })
  const { ctx, store } = makeCtx(form)
  boot(mod, ctx, stub.react)
  const pills = [...store.values()].filter(v => v && v.id === 'smart-provider.cost-pill')
  assert.equal(pills.length, 1, '配置初始开启时必须注册恰好一个 cost pill')
  assert.equal(pills[0].name, 'conversation.input.right', '应注册到配置的 slot')
  assert.match(SRC, /let applied = false/)
  assert.match(SRC, /if \(applied && wanted === current && next\.refreshMs === previous\.refreshMs\) return/)
})

function openDetail(mod, stub, ctx, store) {
  const props = store.get('settings.section').inject()
  const Page = store.get('settings.section#component')
  stub.begin()
  let el = Page(props)
  const entry = find(el, n => n.type === 'button' && n.props && n.props.children === 'pure.detail')
  assert.ok(entry, '首屏缺少详细设置入口')
  entry.props.onClick()
  stub.next()
  el = Page(props)
  const sec = find(el, n => typeof n.type === 'function' && n.type.name === 'SmartSettingsSection')
  assert.ok(sec, '未挂载 SmartSettingsSection')
  const render = () => {
    stub.next()
    stub.enter('full>section')
    try { return sec.type(sec.props || {}) } finally { stub.exit() }
  }
  return { props, render }
}

test('P1-6: 改排序权重后排序组内保存按钮调用 mutate 写入 ranking', async () => {
  const { mod, stub } = loadClient()
  const writes = []
  const form = makeForm(
    { ranking: { strategy: 'cost-first', enabled: true, routing: { enabled: true, strategy: 'cost-first' } } },
    async ops => { writes.push(ops); return true },
  )
  const { ctx, store } = makeCtx(form)
  boot(mod, ctx, stub.react)
  const { render } = openDetail(mod, stub, ctx, store)
  let tree = render()
  const rf = find(tree, n => n.type === 'details' && n.props['data-detail-group'] === 'ranking')
  const rankingForm = find(rf, n => typeof n.type === 'function' && n.type.name === 'RankingForm')
  assert.ok(rankingForm, '排序组缺少 RankingForm')
  rankingForm.props.onChange({ strategy: 'speed-first', enabled: true, routing: { enabled: true, strategy: 'speed-first' }, probeEnabled: true })
  tree = render()
  const save = find(tree, n => isGroup(n, 'ranking') ? false : isAction(n, 'save-ranking'))
  assert.ok(save, '排序组应有自己的可见保存入口')
  await save.props.onClick()
  const op = writes.flat().find(o => o && o.path && o.path[0] === 'ranking')
  assert.ok(op, '排序组保存必须触发 mutate 写 ranking')
  assert.equal(op.value.strategy, 'speed-first')
  assert.equal(op.value.enabled, true)
  assert.equal(op.value.routing.enabled, true)
  assert.equal(op.value.probeEnabled, true)
})

test('P1-6: 两层路由组有独立保存入口，改策略后写入 ranking.routing', async () => {
  const { mod, stub } = loadClient()
  const writes = []
  const form = makeForm({ ranking: { routing: { enabled: true, strategy: 'cost-first' } } }, async ops => { writes.push(ops); return true })
  const { ctx, store } = makeCtx(form)
  boot(mod, ctx, stub.react)
  const { render } = openDetail(mod, stub, ctx, store)
  let tree = render()
  const routingGroup = find(tree, n => isGroup(n, 'routing'))
  assert.ok(routingGroup)
  const routingForm = find(routingGroup, n => typeof n.type === 'function' && n.type.name === 'RoutingForm')
  assert.ok(routingForm, '路由组缺少 RoutingForm')
  routingForm.props.onChange({ enabled: true, strategy: 'speed-first' })
  tree = render()
  const g2 = find(tree, n => isGroup(n, 'routing'))
  const save = find(g2, n => isAction(n, 'save-ranking'))
  assert.ok(save, '路由组应有自己的可见保存入口')
  await save.props.onClick()
  const op = writes.flat().find(o => o && o.path && o.path[0] === 'ranking')
  assert.ok(op)
  assert.equal(op.value.routing.strategy, 'speed-first')
})

test('计费 P1-2: 三处 Host 标签一律采信，付费 none 不再被本地弱判覆盖（源码级）', () => {
  assert.equal(SRC.includes("tagged.level !== 'none'"), false, '不得再忽略 Host 的 none 标签')
  assert.match(SRC, /if \(tagged\) return tagged\.free/)
  assert.match(SRC, /if \(tagged\) return tagged/)
  assert.match(SRC, /const sig = tagged \? tagged : freeSignal\(\{/)
})

async function reprobeSetup(providers) {
  const calls = []
  const costService = {
    probeModels: async req => { calls.push(req); return { ok: true, value: { results: [] } } },
    availabilityStatus: async () => ({
      ok: true,
      value: { 'hy4-flash-free': { samples: 0, tier: 'low', confidence: 0, health: 'UNKNOWN', providers } },
    }),
    costDetail: async () => ({ ok: true, value: { byModel: {} } }),
    statsSince: async () => ({ ok: true, value: { since: null } }),
    accountHealth: async () => ({ ok: true, value: { accounts: [] } }),
  }
  const catalog = async () => ({
    ok: true,
    value: { groups: [{ id: 'vendor', models: [{ id: 'hy4-flash-free', name: 'hy4-flash-free' }] }] },
  })
  const form = makeForm({ ranking: { strategy: 'cost-first', probeEnabled: true } })
  const { mod, stub } = loadClient(true)
  const { ctx, store } = makeCtx(form, { catalog, costService })
  boot(mod, ctx, stub.react)
  const { render } = openDetail(mod, stub, ctx, store)
  render()
  await stub.flush()
  let tree = render()
  const routing = find(tree, n => isGroup(n, 'routing'))
  const btn = find(routing, n => isAction(n, 'reprobe'))
  assert.ok(btn, '详细设置路由组应含显式「重新探测」入口')
  return { calls, btn, tree }
}

test('P2-7: 显式重探入口调用 runProbe(candidates, true)', async () => {
  const { calls, btn } = await reprobeSetup({})
  await btn.props.onClick()
  await new Promise(r => setImmediate(r))
  assert.ok(calls.some(c => c.force === true), '手动重探必须以 force=true 调用 probeModels')
})

test('计费 P1-2: Host none 付费否决阻止重探（行为级回归）', async () => {
  const { calls, btn } = await reprobeSetup({ vendor: { free: false, level: 'none', source: 'price' } })
  await btn.props.onClick()
  await new Promise(r => setImmediate(r))
  assert.equal(calls.filter(c => c.force === true).length, 0, 'Host 明确付费时不得向该模型发探测请求')
})

async function catalogSetup(catalogImpl) {
  const calls = { models: 0, session: 0 }
  const sessionCatalog = async () => { calls.session++; return { ok: true, value: { groups: [] } } }
  const form = makeForm({})
  const { mod, stub } = loadClient(true)
  const { ctx, store } = makeCtx(form, {
    catalog: sessionCatalog,
    models: { catalog: async () => { calls.models++; return catalogImpl() } },
  })
  boot(mod, ctx, stub.react)
  const { render } = openDetail(mod, stub, ctx, store)
  render()
  await stub.flush()
  return calls
}

test('P2-4: models.catalog 抛错时回退 session.modelCatalog', async () => {
  const calls = await catalogSetup(() => { throw new Error('boom') })
  assert.equal(calls.models, 1)
  assert.equal(calls.session, 1, '新接口抛错必须回退老宿主调用')
})

test('P2-4: models.catalog 返回 {ok:false} 时回退 session.modelCatalog', async () => {
  const calls = await catalogSetup(() => ({ ok: false, error: { code: 'E_FAIL' } }))
  assert.equal(calls.session, 1, '失败结果不得被当成有效目录')
})

test('P2-4: 新接口返回有效目录时仍只读新接口', async () => {
  const calls = await catalogSetup(() => ({ ok: true, value: { groups: [] } }))
  assert.equal(calls.models, 1)
  assert.equal(calls.session, 0, '有效结果不应重复调旧接口')
  assert.match(SRC, /res\.ok === true && Array\.isArray\(res\.value\?\.groups\)/)
})

test('七语文案: positionExplain 不再指向下方表格/手工填写', () => {
  const lines = SRC.split('\n').filter(l => l.includes("'routing.positionExplain':"))
  assert.equal(lines.length, 7, '七语键必须一一对应')
  for (const line of lines) {
    assert.doesNotMatch(line, /下方逐台表格|per-model table below|Tabelle unten|tabla inferior|tableau ci-dessous|tabela abaixo|Таблица ниже/)
    assert.match(line, /自动推导|derived automatically|automatisch aus seinen Fähigkeiten abgeleitet|deriva automáticamente|déduite automatiquement|derivada automaticamente|определяется автоматически/)
  }
})

test('七语文案: locale meta.description 已从旧三 Tab 改为五组结构', () => {
  for (const lang of ['zh', 'en', 'de', 'es', 'fr', 'pt', 'ru']) {
    const json = JSON.parse(readFileSync(join(HERE, '..', 'locale', lang + '.json'), 'utf8'))
    assert.doesNotMatch(json.meta.description, /总览|overview|Übersicht|resumen|vue d'ensemble|visão geral|обзор/)
    assert.match(json.meta.description, /五个配置组|five configuration groups|fünf Konfigurationsgruppen|cinco grupos de configuración|cinq groupes de configuration|cinco grupos de configuração|пять групп конфигурации/)
  }
})
