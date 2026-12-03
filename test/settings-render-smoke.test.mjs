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
  let cells = []
  let cursor = 0
  const begin = () => { cells = []; cursor = 0 }
  const cell = () => {
    const i = cursor++
    if (cells[i] === undefined) cells[i] = { ready: false, value: undefined }
    return cells[i]
  }
  return {
    begin,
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
        return [c.value, NOOP]
      },
      useEffect: () => { cell() },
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
function loadClientModule() {
  const stub = createReactStub()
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
  'slots', 'locale', 'configForms', 'remote', 'remote.llm', 'remote.session',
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
