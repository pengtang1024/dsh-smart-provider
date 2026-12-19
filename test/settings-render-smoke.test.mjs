/**
 * 设置页「真执行」冒烟测试 —— 两类崩溃各一条独立用例。
 *
 * 背景：两个真实的 slot.crashed 都发生在运行时（真机日志
 * ~/.dsh/logs/desktop-next-2026-12-03.{5,6}.jsonl），而此前的全部单测都是
 * 对 client.js 做正则/字符串断言，从不执行组件，所以门禁全绿也拦不住。
 *
 *   A. ReferenceError: Cannot access 'overviewPillOpen' before initialization
 *      —— SmartSettingsSection 里 `const costUiVisible = ... overviewPillOpen`
 *         写在了 `const [overviewPillOpen] = useState(false)` 之前（TDZ）。
 *   B. Error: cannot get property "uiState" without inject
 *      —— injected() 里 `smartProvider?.uiState ?? ctx.uiState` 直接读了未注入
 *         的 ctx 属性；Cordis 的 ctx 代理对 inject 白名单外的属性会抛错，而
 *         那个抛错 getter 在 `??` 右侧，左侧的 smartProvider 兜不住。
 *   C. ReferenceError: openExternal is not defined
 *      —— 路由页 `h(PositionCard, { ..., openExternal })` 里那个裸标识符全模块
 *         从未声明。它只在 routing Tab 渲染时求值，所以只看总览页的用例拦不住。
 *
 * 做法：用 node:vm 把**真实的 client.js 全文**跑起来（不是切片、不是正则），
 * 因此堆栈里的行号与 client.js 完全一致；再伪造最小可用的 React 与
 * window.__ModuleLoader__，调用真实的 factory → apply() → 拿到真实注册的
 * 组件与 inject()。这两条用例各自独立：A 用「全能 ctx」（普通对象，无 inject
 * 门禁），B 用 Proxy 复刻 Cordis 的 inject 门禁（白名单外属性必抛）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CLIENT_PATH = join(HERE, '..', 'client.js')
const CLIENT_SRC = readFileSync(CLIENT_PATH, 'utf8')

const NOOP = () => {}

/**
 * 最小 React 桩：只做「让函数体真跑一遍」需要的事。
 * - createElement 立即求值 children（等价于 JSX 的 eager 求值），所以整棵
 *   元素树在一次调用里就被完整构造出来，函数体里所有表达式都被执行。
 * - useEffect **不执行**回调：异步探测/轮询/订阅一律不触发，保证渲染路径
 *   同步且确定（不引 setTimeout、不发请求）。
 * - useState 支持惰性初始化（本组件有 4 处 `useState(() => ...)`）。
 */
function createReactStub() {
  // useEffect 默认只占一个 hook 槽、不跑回调（其余用例要保持同步渲染）。
  // G2 的行为级统计用例按需 enableEffects() + flushEffects()：真执行本轮
  // 注册的 effect（异步读取 fixture），再重渲染看数据落地。
  let effectsEnabled = false
  let pendingEffects = []
  // 每个组件一份 hooks 槽位（帧），而不是全局一条游标：用例 F 要递归执行
  // 子组件，若共享同一条游标，子组件的第一个 useState 会读到上一个组件留下的
  // useRef(null)，表现为「Cannot read properties of null」的假崩溃。
  // React 本来也是按 fiber 保存 hooks，这里按「组件路径」复刻同一语义。
  let frames = [{ cells: [], cursor: 0 }]
  let children = new Map()
  // begin = 一次全新挂载（清空 hooks）；nextRender = 同一挂载的后续渲染
  // （保留 hooks 状态，只把读取游标复位）。两者必须分开：否则重渲染会读不到
  // 更新后的 state，用例 C 的 Tab 切换就永远是空转。
  const begin = () => { frames = [{ cells: [], cursor: 0 }]; children = new Map() }
  const nextRender = () => { for (const frame of frames) frame.cursor = 0 }
  // 递归执行子组件前 enter(path)：同一路径复用上一轮的 state，子组件之间互不串号。
  const enter = key => {
    let frame = children.get(key)
    if (!frame) { frame = { cells: [], cursor: 0 }; children.set(key, frame) }
    frame.cursor = 0
    frames.push(frame)
  }
  const exit = () => { frames.pop() }
  // Tab 切换会卸载整块面板：子组件的挂载态必须丢弃，下一次渲染重新初始化。
  const resetChildren = () => { children = new Map() }
  const cell = () => {
    const frame = frames[frames.length - 1]
    const i = frame.cursor++
    if (frame.cells[i] === undefined) frame.cells[i] = { ready: false, value: undefined }
    return frame.cells[i]
  }
  return {
    begin,
    nextRender,
    enter,
    exit,
    resetChildren,
    enableEffects: () => { effectsEnabled = true },
    /** Run every effect registered since the last flush; await async loaders. */
    flushEffects: async () => {
      const batch = pendingEffects.splice(0)
      for (const fn of batch) await fn()
      // 真 useEffect 里的 load() 是 async：让它的后续 await 落地再返回。
      await new Promise(resolve => setImmediate(resolve))
      return batch.length
    },
    react: {
      createElement: (type, props, ...children) => {
        const out = Object.assign({}, props || {})
        if (children.length === 1) out.children = children[0]
        else if (children.length > 1) out.children = children
        return { type, props: out }
      },
      useState: initial => {
        const c = cell()
        if (!c.ready) {
          c.ready = true
          c.value = typeof initial === 'function' ? initial() : initial
        }
        // 真 setter：用例 C 靠它点真实 Tab 按钮切换页面。cells 不随重渲染清空
        // （只有 begin() 清），所以第二次 component() 会读到更新后的 state。
        return [c.value, next => { c.value = typeof next === 'function' ? next(c.value) : next }]
      },
      useEffect: fn => {
        cell()
        if (effectsEnabled) pendingEffects.push(fn)
      },
      useCallback: fn => { cell(); return fn },
      useRef: initial => {
        const c = cell()
        if (!c.ready) { c.ready = true; c.value = { current: initial === undefined ? null : initial } }
        return c.value
      },
      useReducer: (reducer, initialArg, initFn) => {
        const c = cell()
        if (!c.ready) {
          c.ready = true
          c.value = [typeof initFn === 'function' ? initFn(initialArg) : initialArg, NOOP]
        }
        return c.value
      },
    },
  }
}

/** 把真实的 client.js 全文跑进 vm，返回 factory 与 React 桩。 */
function loadClientModule({ runEffects = false } = {}) {
  const stub = createReactStub()
  if (runEffects) stub.enableEffects()
  // factory 内部是 `const React = require('react')`，必须把同一个桩喂进去，
  // 否则 factory 拿到 null，组件挂不上 hooks。
  CURRENT_REACT = stub.react
  let mod = null
  const window = {
    __ModuleLoader__: {
      load: m => { mod = m },
    },
  }
  const sandbox = {
    window,
    require: id => {
      if (id === 'react') return stub.react
      // 其余 require('zod') 在 client.js 里都在 try/catch 内，抛错即降级。
      throw new Error(`client.js 不应在加载期 require("${id}")`)
    },
    console,
    setTimeout: () => 0,
    clearTimeout: NOOP,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: NOOP,
    AbortController,
  }
  vm.createContext(sandbox)
  // filename 用 client.js ⇒ 抛错的堆栈行号与源文件严格对应。
  vm.runInContext(CLIENT_SRC, sandbox, { filename: 'client.js' })
  assert.ok(mod, 'client.js 未通过 window.__ModuleLoader__.load 注册模块')
  return { mod, stub }
}

function makeSlots(store) {
  return {
    // 真实 slots.inject 会在 slot 声明就绪时执行回调；这里立即执行，
    // 于是注册动作（以及其中的 inject() 闭包）会被真实创建。
    inject: (name, cb) => { cb() },
    // 第二个参数才是真实组件：client.js 里是 `register({...}, SmartSettingsSection)`。
    // 把组件一并存下来，A 用例才能调到真的函数体（而不是拿一个测试自造的替身）。
    register: (spec, component) => {
      store.set(spec.name, spec)
      if (typeof component === 'function') store.set(`${spec.name}#component`, component)
      return NOOP
    },
  }
}

function makeLocale() {
  return { register: NOOP, bind: () => key => key }
}

function makeRemote() {
  return {
    $mount: () => Promise.resolve(() => {}),
    llm: { listProviders: NOOP, listConfigurableProviders: NOOP },
    session: { modelCatalog: NOOP },
    settings: {},
  }
}

/**
 * 「全能 ctx」：普通对象，任何属性都读得到（不模拟 inject 门禁）。
 * 用例 A 用它，保证 A 的失败/通过只与 TDZ 有关，跟 B 的越权访问无关。
 */
function makePermissiveCtx() {
  const store = new Map()
  const remote = makeRemote()
  const ctx = {
    slots: makeSlots(store),
    locale: makeLocale(),
    configForms: { get: () => undefined },
    remote,
    get: () => undefined,
    effect: () => NOOP,
    on: () => NOOP,
    emitter: {},
    logger: console,
    smartProvider: undefined,
    uiState: undefined,
    onUIStateChange: undefined,
  }
  return { ctx, store }
}

/**
 * Cordis inject 门禁的 Proxy 复刻（真机日志里的报错就是它发的）：
 * 白名单外的属性 get 直接抛 `cannot get property "<k>" without inject`。
 *
 * 白名单与 client.js 顶部 inject 数组一致。注意 `remote.llm` 这类带点的条目
 * 只是 inject 声明写法，实际访问是 `ctx.remote.llm`（先取 'remote'，再取
 * 普通对象的 .llm）；所以这里真正过滤的是顶层键，dotted 条目留着只是为了
 * 与声明一一对应、避免测试看起来比现实更宽松。
 */
const INJECT_ALLOWED = new Set([
  'slots', 'locale', 'configForms', 'remote', 'remote.llm',
  'remote.settings', 'get', 'effect', 'on', 'emitter', 'logger',
])

function makeGatedCtx() {
  const store = new Map()
  const target = {
    slots: makeSlots(store),
    locale: makeLocale(),
    configForms: { get: () => undefined },
    remote: makeRemote(),
    get: () => undefined,
    effect: () => NOOP,
    on: () => NOOP,
    emitter: {},
    logger: console,
  }
  const ctx = new Proxy(target, {
    get(t, key) {
      if (typeof key === 'symbol') return undefined
      if (!INJECT_ALLOWED.has(key)) {
        throw new Error(`cannot get property "${key}" without inject`)
      }
      return t[key]
    },
    has(t, key) {
      return INJECT_ALLOWED.has(key)
    },
  })
  return { ctx, store }
}

/** 跑完 factory → apply(ctx)，拿到 settings.section 的真实注册、inject() 与组件。 */
function bootWith(ctx, store, mod) {
  const api = mod.factory(sandboxRequire())
  api.apply(ctx)
  const spec = store.get('settings.section')
  assert.ok(spec, 'client.js 未注册 settings.section')
  assert.equal(typeof spec.inject, 'function', 'settings.section 注册项缺少 inject()')
  const component = store.get('settings.section#component')
  assert.equal(typeof component, 'function', '未取到真实的 SmartSettingsSection 组件')
  return { spec, component }
}

// factory 只需要 require('react')；复用上面 loadClientModule 里同一套桩语义。
function sandboxRequire() {
  return id => {
    if (id === 'react') return CURRENT_REACT
    throw new Error(`client.js 不应在加载期 require("${id}")`)
  }
}
let CURRENT_REACT = null

/** 深度遍历 createElement 产出的元素树（props.children 可能是元素/数组/字符串）。 */
function walkTree(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) { for (const child of node) walkTree(child, visit); return }
  if (typeof node !== 'object') return
  visit(node)
  if (node.props) walkTree(node.props.children, visit)
}

function findElement(root, predicate) {
  let found = null
  walkTree(root, node => { if (found === null && predicate(node)) found = node })
  return found
}

/** walkTree 只看元素，会漏掉作为兄弟节点的纯文本（例如头部状态行）；这里连文本一起收。 */
function deepTexts(node, out = []) {
  if (node === null || node === undefined) return out
  if (Array.isArray(node)) { for (const child of node) deepTexts(child, out); return out }
  if (typeof node !== 'object') { out.push(String(node)); return out }
  if (node.props) deepTexts(node.props.children, out)
  return out
}

/**
 * 极简首屏 + 「详细设置」入口：C/D/E/F 要覆盖的旧三-Tab 完整界面现在下沉到
 * 详细视图里。这个 helper 先渲染新首屏、断言它确实极简，再点开详细设置返回
 * 旧组件树，让那些保护 TDZ/边界/style/子组件的用例继续验证同一批性质。
 */
function enterFullView(component, props, stub) {
  stub.begin()
  let el = component(props)
  assert.equal(el.type, 'div', '极简首屏渲染失败')
  assert.equal(el.props['data-view'], 'pure', '首屏必须是极简视图（data-view=pure）')
  const entry = findElement(el, node => node.type === 'button' && node.props && node.props.children === 'pure.detail')
  assert.ok(entry, '极简首屏缺少「详细设置」入口')
  assert.equal(typeof entry.props.onClick, 'function', '详细设置入口缺少 onClick')
  entry.props.onClick()
  stub.nextRender()
  const wrapper = component(props)
  assert.equal(wrapper.props['data-view'], 'full', '点详细设置后应进入完整视图（data-view=full）')
  // createElement 桩不执行子组件：完整三-Tab 界面在 SmartSettingsSection 的函数体里，
  // 必须显式调用它才能拿到 Tab 按钮/SectionBoundary/旧子组件树。
  const inner = findElement(wrapper, node => typeof node.type === 'function' && node.type.name === 'SmartSettingsSection')
  assert.ok(inner, '完整视图未挂载 SmartSettingsSection 子组件')
  const KEY = 'full>section'
  const renderFull = () => {
    stub.enter(KEY)
    try { return inner.type(inner.props || {}) } finally { stub.exit() }
  }
  return { el: renderFull(), renderFull }
}

test('G: 默认首屏极简——只有 4 个决策项 + 1 个详细入口，没有 Tab/卡片网格', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()

  stub.begin()
  const el = component(props)
  assert.equal(el.props['data-view'], 'pure', '默认必须是极简视图')

  const controls = []
  walkTree(el, node => {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'select' || (node.type === 'input' && node.props?.type === 'checkbox')) controls.push(node)
  })
  // 智能模式 / 思考强度 / 专注推荐 / 对话页显示总额 = 4 个决策项。
  // 花费显示位置下拉只在开关打开时才出现（默认关 → 不渲染）。
  assert.equal(controls.length, 4, `首屏应恰好 4 个决策项（2 下拉 + 2 开关），实际 ${controls.length}`)
  const selects = controls.filter(n => n.type === 'select')
  assert.equal(selects.length, 2, '应有且仅有「智能模式」与「思考强度」两个下拉')
  assert.equal(selects[0].props.value, 'cost-first', '默认策略必须是省钱（cost-first）')
  const checks = controls.filter(n => n.type === 'input')
  assert.equal(checks.length, 2, '应有「专注推荐」与「对话页显示总额」两个开关')
  const labels = checks.map(n => n.props['aria-label'])
  assert.ok(labels.includes('modelPicker.hideOthers') && labels.includes('costPill.enabled'),
    `两个开关的文案标签应齐全，实际：${labels.join(',')}`)

  // 首屏没有 Tab 导航、没有卡片网格（data-advanced 折叠层只存在于详细视图）。
  assert.equal(findElement(el, node => node.type === 'button' && node.props?.children === 'tab.routing'), null,
    '首屏不应有 Tab 导航')
  assert.equal(findElement(el, node => node.type === 'details' && node.props?.['data-advanced'] === 'true'), null,
    '首屏不应有高级折叠层')
  // 唯一逃生口存在。
  assert.ok(findElement(el, node => node.type === 'button' && node.props?.children === 'pure.detail'),
    '首屏应保留「详细设置」入口')

  // 统计二级页：首屏的花费组只给一个入口，点进去是独立页面，返回不丢状态。
  const statsEntry = findElement(el, node => node.type === 'button' && node.props?.children === 'pure.statsDetail')
  assert.ok(statsEntry, '首屏应有「统计详情」入口')
  statsEntry.props.onClick()
  stub.nextRender()
  const statsEl = component(props)
  assert.equal(statsEl.props['data-view'], 'stats', '统计入口应打开二级页面')
  const back = findElement(statsEl, node => node.type === 'button' && node.props?.children === 'pure.back')
  assert.ok(back, '统计二级页应有返回入口')
  back.props.onClick()
  stub.nextRender()
  assert.equal(component(props).props['data-view'], 'pure', '返回后应回到极简首屏')
})

/**
 * G2: 统计二级页的行为级回归。G 只验证 view 切换，这里让真实的
 * SimpleSmartPage 执行 useEffect（异步 fixture），再断言表格数据、条形段
 * 上限与均价分母，最后验证返回后首屏不残留统计 UI。
 */
test('G2: 统计二级页展示 fixture 数据、失败占比不超 100%、均价只按已定价调用，返回后仍是极简首屏', async () => {
  const calls = []
  const fixture = {
    statsSince: async () => {
      calls.push('statsSince')
      return { ok: true, value: {
        // 失败多于成功：旧实现用 free+paid 作分母会算出 400% 的失败段。
        records: 10, freeCount: 1, paidCount: 1, failedCount: 8,
        estimatedCostUsd: 0.5, byProvider: { FixtureProvider: 0.5 },
        since: '2026-12-10T00:00:00.000Z',
      } }
    },
    accountHealth: async () => {
      calls.push('accountHealth')
      return { ok: true, value: { accounts: [{ id: 'fixture-account', state: 'ACTIVE' }] } }
    },
    costDetail: async () => {
      calls.push('costDetail')
      return { ok: true, value: {
        byModel: [{
          provider: 'FixtureProvider', model: 'fixture-model', calls: 100,
          costUsd: 0.5, freeCalls: 2, paidCalls: 3, failedCalls: 95,
        }],
        timeline: [{ day: '2026-12-10', calls: 7, costUsd: 0.5 }],
      } }
    },
    availabilityStatus: async () => {
      calls.push('availabilityStatus')
      return { ok: true, value: { 'fixture-model': { health: 'HEALTHY' } } }
    },
  }

  const { mod, stub } = loadClientModule({ runEffects: true })
  const { ctx, store } = makePermissiveCtx()
  ctx.remote.smartProvider = fixture
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()
  assert.equal(props.smartProvider, fixture, 'fixture 未通过 remote.smartProvider 注入组件')

  stub.begin()
  let el = component(props)
  assert.equal(el.props['data-view'], 'pure', '起始必须是极简首屏')
  await stub.flushEffects()
  stub.nextRender()
  el = component(props)
  assert.ok(calls.includes('statsSince') && calls.includes('accountHealth'),
    `首屏应加载总览数据，实际调用：${calls.join(',')}`)
  assert.ok(!calls.includes('costDetail'), '明细只在二级页打开后加载，不得拖慢首屏')

  const statsEntry = findElement(el, node => node.type === 'button' && node.props?.children === 'pure.statsDetail')
  assert.ok(statsEntry, '首屏缺少统计详情入口')
  statsEntry.props.onClick()
  stub.nextRender()
  el = component(props)
  assert.equal(el.props['data-view'], 'stats', '点统计入口应打开二级页')
  await stub.flushEffects()
  stub.nextRender()
  el = component(props)
  assert.ok(calls.includes('costDetail') && calls.includes('availabilityStatus'),
    `二级页应加载 costDetail/availabilityStatus，实际调用：${calls.join(',')}`)
  assert.equal(el.props['data-view'], 'stats', '数据落地后仍应在二级页')

  const texts = []
  walkTree(el, node => {
    const child = node.props?.children
    if (typeof child === 'string' || typeof child === 'number') texts.push(String(child))
  })
  assert.ok(texts.includes('FixtureProvider'), '提供商表应显示 fixture 的提供商')
  assert.ok(texts.includes('fixture-model'), '模型表应显示 fixture 的模型')
  assert.ok(texts.includes('95'), '表格应显示 fixture 的失败次数')
  // 均价 = costUsd / (freeCalls + paidCalls) = 0.5 / 5 = 0.1，失败调用不得稀释分母。
  assert.ok(texts.includes('$0.1000'), `均价应按已定价的 5 次调用计算，实际文本：${texts.join(' | ')}`)
  assert.ok(!texts.includes('$0.0050'), '均价不得按全部 100 次调用稀释')

  const widths = []
  walkTree(el, node => {
    const width = node.props?.style?.width
    if (typeof width === 'string' && width.endsWith('%')) widths.push(width)
  })
  assert.ok(widths.length >= 3, `渲染树里应有条形段，实际宽度：${widths.join(',')}`)
  for (const width of widths) {
    const pct = parseFloat(width)
    assert.ok(Number.isFinite(pct) && pct >= 0 && pct <= 100,
      `条形段宽度 ${width} 超出 0-100%（失败数 > 成功数时不应出现 >100% 的段）`)
  }

  const back = findElement(el, node => node.type === 'button' && node.props?.children === 'pure.back')
  assert.ok(back, '统计二级页应有返回入口')
  back.props.onClick()
  stub.nextRender()
  const home = component(props)
  assert.equal(home.props['data-view'], 'pure', '返回后应回到极简首屏')
  assert.equal(findElement(home, node => node.type === 'table'), null, '首屏不应残留统计表')
  assert.ok(findElement(home, node => node.type === 'button' && node.props?.children === 'pure.statsDetail'),
    '返回后首屏仍应保留统计详情入口')
})

test('A: SmartSettingsSection 渲染不抛 TDZ（overviewPillOpen 声明顺序）', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()
  assert.equal(typeof props.t, 'function', 'inject() 未提供 t')

  const combos = [
    { label: 'base（无 costService / uiState undefined）', extra: {} },
    { label: 'uiState/onUIStateChange 均为 undefined', extra: { uiState: undefined, onUIStateChange: undefined } },
    { label: 'uiState 已就绪 + onUIStateChange 可用', extra: { uiState: { routingChainsOpen: false }, onUIStateChange: NOOP } },
  ]

  for (const combo of combos) {
    stub.begin()
    let el
    assert.doesNotThrow(() => {
      el = component({ ...props, ...combo.extra })
    }, `[${combo.label}] 渲染抛错（TDZ 未修则此处会抛 Cannot access 'overviewPillOpen' before initialization）`)
    assert.ok(el, `[${combo.label}] 渲染未返回元素`)
    assert.equal(el.type, 'div', `[${combo.label}] 顶层元素不是 div`)
    assert.ok(Array.isArray(el.props.children), `[${combo.label}] 顶层 children 不是数组`)
    assert.ok(el.props.children.length >= 3, `[${combo.label}] children 过少（${el.props.children.length}），疑似提前返回`)
  }
})

test('B: injected() 在 Cordis inject 门禁下不越权访问 ctx.uiState / ctx.onUIStateChange', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makeGatedCtx()
  const { spec, component } = bootWith(ctx, store, mod)

  let props
  assert.doesNotThrow(() => {
    props = spec.inject()
  }, 'injected() 直接读取了 inject 白名单外的 ctx 属性')

  assert.equal(props.uiState, undefined, 'uiState 应降级为 undefined')
  assert.equal(props.onUIStateChange, undefined, 'onUIStateChange 应降级为 undefined')
  assert.equal(props.smartProvider, undefined, 'smartProvider 未挂载时应为 undefined')
  assert.equal(props.costService, undefined, 'costService 未挂载时应为 undefined')
  assert.equal(typeof props.t, 'function', 't 必须始终可用')

  // undefined 的 uiState/onUIStateChange 必须仍能让组件渲染（不崩）。
  // 注意：这一段同时要求 A 已修（渲染必经 TDZ 那一行）；A 未修时本用例已经停在
  // 上面的 inject() 断言，失败原因仍属 B 类，两类症状不会互相顶替。
  stub.begin()
  let el
  assert.doesNotThrow(() => {
    el = component(props)
  }, 'uiState/onUIStateChange 为 undefined 时渲染抛错')
  assert.equal(el.type, 'div')
})

/**
 * C: 详细设置为一列配置组，整棵 full 树一次渲染不抛。
 *
 * 历史崩溃点（openExternal 裸标识符、style: S.badge 未调用）都藏在「只有切到
 * 某页才构造」的实参列表里；现在五组在同一次渲染里全部构造，任何一组的 props
 * 求值抛错都会在这里被抓到。stub 不执行子组件函数，组件本体由 F 递归执行。
 */
test('C: 详细设置是一列配置组，渲染不抛且无 Tab 导航', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()

  const full = enterFullView(component, props, stub)
  stub.nextRender()
  let el = null
  assert.doesNotThrow(() => { el = full.renderFull() }, '详细设置渲染抛错')
  assert.equal(el.type, 'div', '详细视图渲染后顶层不是 div')

  // 没有 Tab 按钮栏，也没有「未保存守卫」文案。
  const tabButtons = []
  walkTree(el, node => {
    if (node?.type === 'button' && typeof node.props?.children === 'string' && node.props.children.startsWith('tab.')) {
      tabButtons.push(node.props.children)
    }
  })
  assert.deepEqual(tabButtons, [], `详细设置不应残留 Tab 按钮: ${tabButtons.join(',')}`)
  assert.equal(findElement(el, node => typeof node.props?.children === 'string' && node.props.children === 'tab.unsavedGuard'), null,
    '详细设置不应残留跨面板草稿守卫')

  // 五个配置组齐全，顺序与标题键固定；标题一律走七语键，不硬编码中文。
  const groups = []
  walkTree(el, node => {
    if (node?.type === 'details' && node.props?.['data-detail-group']) groups.push(node.props['data-detail-group'])
  })
  const expected = ['ranking', 'routing', 'chains', 'accounts', 'advanced']
  assert.deepEqual(groups, expected, `配置组顺序/数量不对: ${groups.join(',')}`)
  for (const id of expected) {
    assert.ok(findElement(el, node => node.type === 'span' && node.props?.children === `detail.group.${id}`),
      `配置组 ${id} 缺少标题 ${'detail.group.' + id}`)
  }

  // 反空转：预设、高级层与五个配置组件都在同一棵树里构造出来。
  assert.ok(findElement(el, node => node.type === 'button' && node.props?.children === 'preset.balanced'), '缺少排序预设按钮')
  assert.ok(findElement(el, node => node.type === 'button' && node.props?.children === 'preset.legacy'), '缺少兼容旧行为预设按钮')
  const advancedLayer = findElement(el, node => node.type === 'details' && node.props?.['data-advanced'] === 'true')
  assert.ok(advancedLayer, '高级参数组缺少 data-advanced 标记')
  for (const name of ['RankingForm', 'RoutingForm', 'ChainsTab', 'AccountsTab', 'AdvancedSettingsCard']) {
    assert.ok(findElement(el, node => typeof node.type === 'function' && node.type.name === name), `详细设置未挂载 ${name}`)
  }

  // 只读描述已请出本页：没有统计/定位表格，也没有旧三 Tab 的组件节点。
  assert.equal(findElement(el, node => node.type === 'table'), null, '详细设置不应残留只读统计表')
  for (const name of ['Overview', 'CostHealthTab', 'PositionCard']) {
    assert.equal(findElement(el, node => typeof node.type === 'function' && node.type.name === name), null,
      `只读组件 ${name} 不应出现在详细设置`)
  }
})

/**
 * D: Tab 内容必须被 SectionBoundary 包住，错误在边界内消化并上报诊断。
 *
 * 为什么这条治的是「切 Tab 整块空白」：宿主 SlotCore 对 single slot
 * （settings.section）只给一次机会——错误一旦越过条目边界
 * （reportEntryError + info.abdicate），整个注册就被一次性摘除，此后余生
 * 不再渲染、也不再报错，所以真机日志里既没有新的 slot.crashed，页面却永远
 * 空白。自带边界后异常在本组件内被接住，section 不会被摘除。
 *
 * 桩的 createElement 不执行子组件，也没有 React.Component / 错误传播语义，
 * 因此这里按 React 的调用契约手工驱动（抛错 → getDerivedStateFromError →
 * render 出卡片 → componentDidCatch 上报），而不是用 doesNotThrow 假装覆盖。
 */
function findBoundary(root) {
  return findElement(root, node => typeof node.type === 'function' && typeof node.type.getDerivedStateFromError === 'function')
}

test('D: 详细设置内容被 SectionBoundary 包住，渲染错误不越界并留下诊断', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const warned = []
  // 必须先装捕获 logger 再 boot：diagSink 在 apply() 里接上 ctx.logger。
  ctx.logger = { warn: m => warned.push(String(m)), error: m => warned.push(String(m)) }
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()

  // 0) 诊断通道自身可用（真机排查只靠这一行落进 renderer.client/log）。
  assert.ok(warned.some(line => line.includes('[smart-provider] apply')), `apply 未接通诊断通道: ${JSON.stringify(warned)}`)

  const full = enterFullView(component, props, stub)
  let el = full.el

  const boundary = findBoundary(el)
  assert.ok(boundary, '详细设置内容没有被 SectionBoundary 包住（宿主仍会一次性摘除整个 section）')
  assert.equal(boundary.props.where, 'detail', `边界未标注详细设置: ${boundary.props.where}`)
  // 边界只接一列配置组，这里只要求确实包住了内容。
  const kids = boundary.props.children
  assert.ok(kids !== null && kids !== undefined && typeof kids === 'object', '边界没有包住 Tab 内容')

  const inst = new boundary.type(boundary.props)
  // 1) 无错误时原样透传 children，正常渲染路径不被包装改变。
  assert.equal(inst.render(), boundary.props.children, '边界在无错误时改写了 children')

  // 2) 失败路径：按 React 的契约手工驱动，卡片必须显示消息+堆栈。
  const boom = new Error('boom-from-tab-body')
  inst.state = { ...inst.state, ...boundary.type.getDerivedStateFromError(boom) }
  assert.doesNotThrow(() => {
    inst.componentDidCatch(boom, { componentStack: '\n    in BrokenChild\n    in SmartSettingsSection' })
  }, 'componentDidCatch 自身抛错（诊断路径不能二次崩溃）')
  const card = inst.render()
  assert.equal(card.type, 'div', '失败态没有渲染成可见卡片')
  const text = JSON.stringify(card.props.children)
  assert.match(text, /boom-from-tab-body/, '失败卡片未显示错误消息')
  // 卡片必须带真实堆栈帧（真机里第一帧就是 client.js 的行号）；这里用通用的
  // 「at ...」帧标记断言，避免把用例绑死在本测试自身的文件路径上。
  assert.match(text, /at [^\\"]+/, '失败卡片未显示堆栈（无法定位崩溃点）')

  // 3) 上报内容必须带位置与组件栈——这是宿主日志里唯一能查到的线索。
  const hit = warned.find(line => line.includes('crash where=detail'))
  assert.ok(hit, `componentDidCatch 未上报诊断: ${JSON.stringify(warned)}`)
  assert.match(hit, /boom-from-tab-body/)
  assert.match(hit, /BrokenChild/)
})

/**
 * E: 渲染树里任何节点的 `style` 都不能是函数。
 *
 * 为什么这条独立成用例：React 对 `style` 要求「映射对象」，传函数会抛
 * `Minified React error #62`（真机 2026-12-03T08:44:31Z 的 slot.crashed 就是它）。
 * 崩点在路由页的 `style: S.badge`——S 里的 badge/btn 是**工厂函数**（badge(color)、
 * btn(active,danger,disabled)），少写一对括号就把函数塞进了 style。
 *
 * 上面的 A/B/C/D 都拦不住它：桩的 createElement 不做 prop 类型校验，React 也只在
 * 真渲染时才报 #62。所以这里对「桩自己构造出的元素树」做一次静态类型检查——
 * 只要有一条 style 是函数，就等价于真机必崩。
 */
/**
 * E: `style` 位置不得塞进未调用的 S 工厂，且渲染树里 style 不能是函数。
 *
 * 为什么这条独立成用例：React 对 `style` 要求「映射对象」，传函数会抛
 * `Minified React error #62`（真机 2026-12-03T08:44:31Z 的 slot.crashed 就是它）。
 * 崩点是路由页的 `style: S.badge`——S 里 badge/btn/tab/pill/choiceBtn 都是
 * **工厂函数**（badge(color)、btn(active,danger,disabled)），少写一对括号就把
 * 函数塞进了 style。
 *
 * 为什么不能只靠渲染树扫描：本文件的 React 桩不执行子组件（case C 的注释同理），
 * `ChainsTab` 的函数体不会被调用，所以那个函数 prop 永远进不了元素树——
 * 反向验证证明「只扫树」在 S.badge 未调用时仍然全绿（空转）。因此这里补一条
 * 源码级判据：解析出 S 里所有函数值的路径，再断言 `style: S.x` 形式的引用
 * 一律带调用括号。两条判据互补：源码级抓「忘写括号」，树扫描抓「别的来源
 * 把函数塞进 style」。
 */

/**
 * 解析 `const S = {...}` 里所有「值是函数」的键的路径（含嵌套，如 costPill.btn）。
 * 手写一遍大括号走查而不是正则：S 里既有对象键也有工厂键（btn 在两处含义不同，
 * 顶层 btn 是对象、costPill.btn 才是函数），正则分不清作用域就会误报。
 */
function styleFactoryPaths(src) {
  const start = src.indexOf('const S = {')
  assert.ok(start > 0, '未找到 const S = {')
  let i = src.indexOf('{', start)
  const fns = new Set()
  const scopeKeys = [null]
  let depth = 0
  let inStr = null
  while (i < src.length) {
    const ch = src[i]
    if (inStr) {
      if (ch === '\\') { i += 2; continue }
      if (ch === inStr) inStr = null
      i += 1
      continue
    }
    if (ch === "'" || ch === '"' || ch === '`') { inStr = ch; i += 1; continue }
    // 跳过 // 行注释与 /* */ 块注释：注释里的 '{' 会污染层级。
    if (ch === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e + 1; continue }
    if (ch === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i); i = e < 0 ? src.length : e + 2; continue }
    if (ch === '{') { depth += 1; scopeKeys[depth] = null; i += 1; continue }
    if (ch === '}') {
      if (depth === 0) break
      depth -= 1
      if (depth === 0) break
      i += 1
      continue
    }
    if (ch !== ':') { i += 1; continue }
    let j = i - 1
    while (j > 0 && /\s/.test(src[j])) j -= 1
    let k = j
    while (k > 0 && /[\w$]/.test(src[k])) k -= 1
    const key = src.slice(k + 1, j + 1)
    if (!/^[A-Za-z_$][\w$]*$/.test(key)) { i += 1; continue }
    let v = i + 1
    while (v < src.length && /\s/.test(src[v])) v += 1
    const rest = src.slice(v, v + 240)
    const isFn = /^\([^)]*\)\s*=>/.test(rest) || /^[A-Za-z_$][\w$]*\s*=>/.test(rest)
    if (isFn) {
      const path = []
      for (let d = 0; d < depth; d += 1) if (scopeKeys[d]) path.push(scopeKeys[d])
      path.push(key)
      fns.add(path.join('.'))
    }
    scopeKeys[depth] = key
    i += 1
  }
  return fns
}

test('E: style 里不得出现未调用的 S 工厂，渲染树里 style 也不能是函数', () => {
  // 0) 源码级判据：`style: S.<factory>` 必须带括号。
  const factories = styleFactoryPaths(CLIENT_SRC)
  // 反向证明解析器有效：顶层 btn 是对象（不该进集合），costPill.btn 是函数（必须进）。
  assert.ok(factories.has('costPill.btn'), `解析器漏了嵌套工厂 costPill.btn: ${[...factories].join(',')}`)
  assert.ok(!factories.has('btn'), '解析器把顶层对象 btn 误判成工厂')
  assert.ok(factories.has('badge'), `解析器漏了工厂 badge: ${[...factories].join(',')}`)

  const offenders = []
  // 只认 `style: S.x` / `style: S.x.y` 这种整值是引用的写法；`S.x(...)` 与
  // `{ ...S.x }` 都合法（后者展开的是对象）。
  const re = /style:\s*S\.([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?\s*(?=[,}\n])/g
  for (const m of CLIENT_SRC.matchAll(re)) {
    const full = m[2] ? `${m[1]}.${m[2]}` : m[1]
    if (factories.has(full)) {
      const line = CLIENT_SRC.slice(0, m.index).split('\n').length
      offenders.push(`client.js:${line} style: S.${full}（工厂未调用）`)
    }
  }
  assert.deepEqual(offenders, [], `style 拿到了函数值，真机必抛 React #62:\n${offenders.join('\n')}`)

  // 源码级补充（比只看 style 更宽）：工厂函数在任何位置都不该以「裸引用」出现。
  // 裸引用只可能是漏写括号——例如把 `S.badge` 当作值传进 props（历史崩点
  // client.js:4179 的同类形态）。样式对象（顶层 btn / primary / card 等）不在
  // factories 集合里，因此不会被误报。
  const bareRefs = []
  const refRe = /\bS\.([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?/g
  for (const m of CLIENT_SRC.matchAll(refRe)) {
    const full = m[2] ? `${m[1]}.${m[2]}` : m[1]
    if (!factories.has(full)) continue
    let i = m.index + m[0].length
    while (i < CLIENT_SRC.length && /\s/.test(CLIENT_SRC[i])) i += 1
    if (CLIENT_SRC[i] === '(') continue
    const line = CLIENT_SRC.slice(0, m.index).split('\n').length
    bareRefs.push(`client.js:${line} S.${full}（工厂未调用）`)
  }
  assert.deepEqual(bareRefs, [], `工厂函数被当作值裸引用，渲染期必崩:\n${bareRefs.join('\n')}`)

  /** 收集渲染树里 style 为函数的节点；返回的数组必须为空。 */
  const collect = root => {
    const bad = []
    walkTree(root, node => {
      if (typeof node !== 'object' || node === null) return
      const style = node.props ? node.props.style : undefined
      if (typeof style === 'function') {
        bad.push(`${String(node.type)}: style 是函数 ${style.name || '(anonymous)'}`)
      }
    })
    return bad
  }
  // 反向证明检查器本身有效：一个函数 style 必须被抓到。
  assert.equal(collect({ type: 'div', props: { style: active => ({ color: active }) } }).length, 1,
    '检查器空转：函数 style 没被抓到')

  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()

  const full = enterFullView(component, props, stub)
  const el = full.el

  // 五组已在同一棵树里，扫一次就覆盖全部配置域，不再需要切 Tab。
  const bad = collect(el)
  assert.deepEqual(bad, [], `详细设置出现函数 style（真机会抛 React #62）：${bad.join(' | ')}`)
  let styled = 0
  walkTree(el, node => {
    if (node && node.props && node.props.style && typeof node.props.style === 'object') styled += 1
  })
  assert.ok(styled >= 20, `扫描面过小（仅 ${styled} 个对象 style），用例接近空转`)
})

/**
 * F: 递归执行详细设置里五个配置组的子组件本体，而不是只构造元素树。
 *
 * 前面 A-E 都只让 SmartSettingsSection 自己的函数体跑一遍；桩的 createElement
 * 不会调用子组件，因此 ChainsTab / AccountsTab / AdvancedSettingsCard /
 * RankingForm / RoutingForm 的崩溃（历史：choices is not defined、S.badge 未调用）
 * 只会在真机展开对应配置组时炸。本用例把真实数据喂进 form 快照，对一次完整
 * 渲染递归执行组件函数体/类组件 render，任何一组抛错都会点名组件。
 */
function makeDataForm(opts = {}) {
  const value = {
    // 默认仍是两条完整链（用例 F 的数据分支）；用例 H 可注入空链 / 自定义链。
    chains: opts.chains !== undefined ? opts.chains
      : { smart: [{ provider: 'route-a', model: 'model-x' }, { provider: 'route-b', model: 'model-y' }] },
    accounts: [
      { id: 'acct-1', provider: 'route-a', models: ['model-x'], ranking: { tier: 'premium', speedTier: 'fast', priority: 0 } },
      { id: 'acct-2', provider: 'route-a', models: ['model-y'], ranking: { tier: 'backup', poolStrategy: 'rotate' } },
    ],
    ranking: {
      enabled: true, strategy: 'balanced',
      weights: { cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 },
      routing: { enabled: true, strategy: 'balanced', tierPolicy: 'soft' },
      probeEnabled: true,
    },
    health: { enabled: true },
    defaultEffort: 'auto',
    costEnabled: true,
    costPillEnabled: true,
    costPillPosition: 'conversation.input.right',
    costPillRefreshMs: 60000,
    timeoutMs: 30000,
    fallbackMaxAttempts: 32,
    fallbackBudgetMs: 60000,
  }
  return {
    getSnapshot: () => ({ status: 'ready', writable: true, revision: 3, value }),
    subscribe: () => NOOP,
    // 用例 H 传入 spy 记录 ops；其余用例保持「永远成功」的默认行为。
    mutate: typeof opts.mutate === 'function' ? opts.mutate : async () => true,
  }
}

function makeDataCtx(opts = {}) {
  const store = new Map()
  const remote = makeRemote()
  remote.llm = {
    listProviders: async () => ({ ok: true, value: [{ id: 'route-a', name: 'A' }] }),
    listConfigurableProviders: async () => ({ ok: true, value: [] }),
  }
  remote.session = {
    modelCatalog: async () => ({ ok: true, value: { groups: [{ id: 'route-a', models: [{ id: 'model-x', name: 'X' }] }] } }),
  }
  const ctx = {
    slots: makeSlots(store),
    locale: makeLocale(),
    configForms: { get: () => makeDataForm(opts) },
    remote,
    get: () => undefined,
    effect: () => NOOP,
    on: () => NOOP,
    emitter: {},
    logger: console,
    smartProvider: undefined,
    uiState: undefined,
    onUIStateChange: undefined,
  }
  return { ctx, store }
}

/**
 * 深度执行：函数组件调用本体、类组件 new + render，返回执行到的 div 数。
 * 失败不抛，收集成 "tab>组件: 消息" 由用例统一断言（一次跑完所有 Tab）。
 */
function runDeep(root, failures, tab, stub, seen = null) {
  const LIMIT = 40
  const visit = (node, depth, path) => {
    if (node === null || node === undefined) return 0
    if (Array.isArray(node)) {
      let count = 0
      for (const child of node) count += visit(child, depth, path)
      return count
    }
    if (typeof node !== 'object') return 0
    let count = node.type === 'div' ? 1 : 0
    if (typeof node.type === 'function') {
      if (depth > LIMIT) return count
      const name = node.type.name || 'Anon'
      const key = `${path}>${name}`
      seen?.add(name)
      stub.enter(key)
      try {
        const isClass = node.type.prototype && typeof node.type.prototype.render === 'function'
        const out = isClass ? new node.type(node.props || {}).render() : node.type(node.props || {})
        stub.exit()
        count += visit(out, depth + 1, key)
      } catch (error) {
        stub.exit()
        failures.push(`${tab} ${key}: ${String(error?.message ?? error)}`)
      }
      return count
    }
    return count + visit(node.props ? node.props.children : undefined, depth, path)
  }
  return visit(root, 0, 'root')
}

test('F: 五个配置组的子组件真实执行均不抛（递归渲染，覆盖数据分支）', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makeDataCtx()
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()
  assert.ok(props.form, 'inject() 未透传 form，数据分支无法覆盖')

  const full = enterFullView(component, props, stub)
  const failures = []
  const seen = new Set()
  const count = runDeep(full.el, failures, 'detail', stub, seen)

  assert.deepEqual(failures, [], `配置组子组件渲染抛错：\n${failures.join('\n')}`)
  // 下限防止用例空转：桩不执行子组件时只有个位数 div；五组全部执行远超此值。
  assert.ok(count >= 40, `仅执行 ${count} 个 div，疑似未进入子组件`)
  for (const name of ['RankingForm', 'RoutingForm', 'ChainsTab', 'AccountsTab', 'AdvancedSettingsCard']) {
    assert.ok(seen.has(name), `未递归执行 ${name}（用例未覆盖该配置组）`)
  }
})

test('F2: inject() 透传 models namespace，设置页优先读 remote.models.catalog（0.2.3-alpha.3 迁移）', () => {
  const { mod } = loadClientModule()
  const { ctx, store } = makeDataCtx()
  const models = { catalog: async () => ({ ok: true, value: { groups: [] } }) }
  ctx.remote.models = models
  const { spec } = bootWith(ctx, store, mod)
  const props = spec.inject()
  assert.equal(props.models, models, 'inject() 未透传 models namespace，新宿主模型目录读不到')
  assert.ok(props.session, '旧宿主 session namespace 仍需透传以保证回退可用')
})

test('F3: 模型目录双兼容——新宿主优先 models.catalog()，老宿主回退 session.modelCatalog()', async () => {
  const setup = async withModels => {
    const { mod, stub } = loadClientModule({ runEffects: true })
    const { ctx, store } = makeDataCtx()
    const calls = { models: 0, session: 0 }
    ctx.remote.session.modelCatalog = async () => {
      calls.session++
      return { ok: true, value: { groups: [{ id: 'route-a', models: [{ id: 'session-model', name: 'S' }] }] } }
    }
    if (withModels) {
      ctx.remote.models = {
        catalog: async () => {
          calls.models++
          return { ok: true, value: { groups: [{ id: 'route-a', models: [{ id: 'models-model', name: 'M' }] }] } }
        },
      }
    }
    const { spec, component } = bootWith(ctx, store, mod)
    const props = spec.inject()
    enterFullView(component, props, stub)
    await stub.flushEffects()
    return calls
  }

  const newer = await setup(true)
  assert.equal(newer.models, 1, '新宿主应调用 models.catalog()')
  assert.equal(newer.session, 0, '已有 models.catalog() 时不应再调旧接口')

  const older = await setup(false)
  assert.equal(older.session, 1, '老宿主应回退 session.modelCatalog()')
})

/**
 * H: automatic model discovery contract.
 */
test('H: ChainsTab 自动发现——排除保存、重置清空 excludedModels 并清 chains', () => {
  const at = CLIENT_SRC.indexOf('function ChainsTab(')
  assert.notEqual(at, -1, 'ChainsTab 必须存在')
  const src = CLIENT_SRC.slice(at, CLIENT_SRC.indexOf('\n    // Volatile advanced parameters', at))
  assert.match(src, /modelPositions/)
  assert.match(src, /const discovered = posRows\.rows/)
  assert.match(src, /checked: !isExcluded/)
  assert.match(src, /const value = reset \? \[\] : current\.map/)
  assert.match(src, /path: \[\'excludedModels\'\], value/)
  assert.match(src, /if \(reset \|\| legacyChains\) ops\.push\(\{ op: 'set', path: \[\'chains\'\], value: \{\} \}\)/)
  assert.match(src, /t\('chains\.resetDone'\)/)
})

/**
 * I: 懒探测契约。inject() 可能在异步 $mount 完成之前求值，此时 costService 为
 * undefined；组件内的重试不能再直读 remote.smartProvider（Cordis inject 门禁
 * 会抛错，永远拿不到），必须通过 inject() 透传的 probeCostService 走 ctx.get。
 */
test('I: inject() 透传 probeCostService，可在 $mount 之后发现迟到的成本服务', () => {
  const { mod } = loadClientModule()
  const { ctx, store } = makeDataCtx()
  let service
  ctx.get = name => (name === 'remote.smartProvider' ? service : undefined)
  const { spec } = bootWith(ctx, store, mod)

  const first = spec.inject()
  assert.equal(typeof first.probeCostService, 'function', 'inject() 必须透传懒探测函数，否则组件重试无法恢复')
  assert.equal(first.smartProvider, undefined, '服务尚未挂载时应诚实地返回 undefined')

  service = { accountHealth: () => ({ ok: true }) }
  assert.equal(first.probeCostService(), service, '迟到的 smartProvider 必须能被 probeCostService 发现')
  assert.equal(spec.inject().smartProvider, service, '再次 inject 时应直接拿到已挂载的服务')
})

/**
 * J: 数据读取失败的可见性。真机上 accountHealth/statsSince 返回 ok:false 时，
 * 页面过去把 health/stats 留在 null，永远显示「正在了解你的模型…」，既拿不到
 * 数据也看不到原因。这里断言错误码直接进入首屏文案。
 */
test('J: Remote 调用 ok:false 时首屏显示错误码而非永久加载', async () => {
  const failure = { ok: false, error: { code: 'gateway/internal', message: 'boom' } }
  const fixture = {
    accountHealth: async () => failure,
    statsSince: async () => failure,
  }
  const { mod, stub } = loadClientModule({ runEffects: true })
  const { ctx, store } = makePermissiveCtx()
  ctx.remote.smartProvider = fixture
  const { spec, component } = bootWith(ctx, store, mod)
  const props = spec.inject()

  stub.begin()
  let el = component(props)
  await stub.flushEffects()
  stub.nextRender()
  el = component(props)

  const texts = deepTexts(el)
  assert.ok(texts.some(x => x.includes('pure.dataError') && x.includes('gateway/internal')),
    `失败原因必须出现在首屏，实际文案：${texts.join(' | ')}`)
  assert.ok(!texts.includes('pure.starting'), '失败后不得继续显示「正在了解你的模型…」')
})

/**
 * K: $mount 失败的可见性。mountDiag 在 inject() 求值时还是快照，必须经
 * probeMountDiag 在渲染时读取最新值，否则失败后仍停在加载文案。
 */
test('K: $mount 失败后首屏显示实时挂载状态', async () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  ctx.remote.$mount = () => Promise.reject(new Error('bad codec'))
  ctx.effect = (fn, label) => {
    if (label === 'smart-provider: remote cost') Promise.resolve(fn())
    return NOOP
  }
  const { spec, component } = bootWith(ctx, store, mod)
  await new Promise(resolve => setImmediate(resolve))
  const props = spec.inject()
  assert.equal(typeof props.probeMountDiag, 'function', 'inject() 必须透传实时 mountDiag 读取函数')
  assert.equal(props.probeMountDiag(), 'mount-fail:bad codec', '$mount 结果未写入实时状态')

  stub.begin()
  const el = component(props)
  const texts = deepTexts(el)
  assert.ok(texts.some(x => x.includes('pure.mountFail') && x.includes('bad codec')),
    `挂载失败原因必须出现在首屏，实际文案：${texts.join(' | ')}`)
  assert.ok(!texts.includes('pure.starting'), '挂载失败后不得继续显示「正在了解你的模型…」')
})

/**
 * L: DSH 0.3.0 把 remote.session 移出 inject 白名单后，直接读 ctx.remote.session
 * 会抛 `cannot get property "remote.session" without inject`，slot 被永久摘除，
 * 表现为设置页与会话胶囊整块消失。这里复刻被门禁的 remote 代理，要求全链路不抛。
 */
test('L: remote.session 未注入时 inject() 与详细设置渲染都不越权', () => {
  const { mod, stub } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  const sessionFixture = { modelCatalog: NOOP }
  ctx.remote = new Proxy(ctx.remote, {
    get(target, key) {
      if (key === 'session') throw new Error('cannot get property "remote.session" without inject')
      return target[key]
    },
  })
  ctx.get = name => (name === 'remote.session' ? sessionFixture : undefined)
  const { spec, component } = bootWith(ctx, store, mod)

  let props
  assert.doesNotThrow(() => { props = spec.inject() }, 'inject() 不得直接读未注入的 remote.session')
  assert.equal(props.session, sessionFixture, '软探测应拿到老宿主的 session 服务')
  assert.equal(typeof props.probeSession, 'function', '详细设置需要同一条软探测通道')
  assert.doesNotThrow(() => enterFullView(component, props, stub), '详细设置渲染不得读被门禁的 remote.session')
})

/**
 * M: $mount 描述符的 strict codec 三件套。宿主 DSH 0.3.0-rc.3 的 validateCodec
 * 对非 src-json 的 codec 读 codec.typeSymbol.length，漏 typeSymbol 时抛
 * `Cannot read properties of undefined (reading 'length')`，整个命名空间挂不上，
 * 首屏只能显示「数据服务未就绪: mount-fail:…」。这里直接校验真实贡献项。
 */
test('M: $mount 贡献项里每个 strict codec 都有非空 typeSymbol 与 create()', async () => {
  const { mod } = loadClientModule()
  const { ctx, store } = makePermissiveCtx()
  let contribution
  ctx.remote.$mount = value => { contribution = value; return Promise.resolve(() => {}) }
  ctx.effect = (fn, label) => {
    if (label === 'smart-provider: remote cost') Promise.resolve(fn())
    return NOOP
  }
  bootWith(ctx, store, mod)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(contribution?.descriptors?.length, '$mount 必须收到真实贡献项')

  const codecs = []
  for (const descriptor of contribution.descriptors) {
    codecs.push([`${descriptor.id} result`, descriptor.result])
    for (const parameter of descriptor.parameters ?? []) {
      codecs.push([`${descriptor.id} parameter ${parameter.name}`, parameter.codec])
    }
  }
  for (const [subject, codec] of codecs) {
    if (codec.mode === 'src-json') continue
    assert.equal(codec.mode, 'strict', `${subject} 必须是 strict codec`)
    assert.equal(typeof codec.typeSymbol, 'string', `${subject} 缺少 typeSymbol（宿主会读 undefined.length）`)
    assert.ok(codec.typeSymbol.length > 0, `${subject} 的 typeSymbol 不能为空`)
    assert.equal(typeof codec.create, 'function', `${subject} 缺少 create() 工厂`)
  }
})
