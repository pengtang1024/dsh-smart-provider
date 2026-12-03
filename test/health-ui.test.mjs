/**
 * 回归测试：设置页「账号健康 / 冷却」账号表每个账号恰好一行。
 *
 * 背景：账号单元格里曾有第二个 block div 渲染 provider，视觉上产生一条
 * 只有账号列有字的「残缺行」（截图里「账号池 1」却出现两行）。这个测试
 * 不依赖 React / 浏览器环境，直接对 client.js 源码做结构断言：
 *   1. 每个账号只生成一个 <tr>（accounts.map → 单个 h('tr')）；
 *   2. ID <td> 内只有一个 block div，provider 若有则作为 inline span 跟随；
 *   3. 隐式账号（id = hop:provider/model）不重复渲染 provider 文本。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const client = readFileSync(join(PKG, 'client.js'), 'utf8')

/** 抽取账号表 tbody：从 accounts.map 起到该 tbody 的 map 结束标记。 */
function accountTbody() {
  const start = client.indexOf("h('tbody', null, accounts.map((a, i) => {")
  assert.notEqual(start, -1, 'client.js must contain the account table tbody renderer')
  // 表格后面紧接路由表的 <details>；截取两者之间即为账号表渲染段落。
  const end = client.indexOf("h('details', { style: S.card, open: abnormal }", start)
  assert.notEqual(end, -1, 'account table section must be followed by the route table section')
  return client.slice(start, end)
}

/** 抽取账号 td：从 idCell 的 <td> 起到下一个 <td> 之前。 */
function accountIdCell(section) {
  const start = section.indexOf("h('td', { style: idCell }")
  assert.notEqual(start, -1, 'account row must render an ID cell with idCell style')
  const end = section.indexOf("h('td', { style: S.td }", start)
  assert.notEqual(end, -1, 'ID cell must be followed by the state cell')
  return section.slice(start, end)
}

test('账号表：每个账号只渲染一个 tr（map 回调内只有一个 h("tr")）', () => {
  const section = accountTbody()
  const trs = section.match(/\bh\('tr'/g) || []
  assert.equal(trs.length, 1, `accounts.map 回调内应只有一个 h('tr')，实际 ${trs.length} 个`)
})

test('账号 ID 单元格只有一个 block div，provider 仅作为 inline span（无副行 div）', () => {
  const cell = accountIdCell(accountTbody())
  const divs = cell.match(/\bh\('div'/g) || []
  assert.equal(divs.length, 1, `ID 单元格应只有一个 block div，实际 ${divs.length} 个`)

  assert.match(cell, /shownId/, 'ID 显示为 shownId（displayId 去前缀后的结果）')
  assert.match(cell, /h\('span', \{ style: S\.muted \}, ' · ' \+ inlineProvider\)/,
    'provider 必须是同一行内的 inline span（前缀 " · "），不得是新的 block div')
  assert.doesNotMatch(cell, /h\('div', \{ style: S\.muted \}/,
    '不得再出现独立的 muted block div（那会造成视觉假行）')
})

test('隐式账号 id 含 provider 时不重复渲染，显式账号仍能看到 provider', () => {
  // displayId 与隐式账号 id 的生成契约：hop:provider/model → provider/model。
  assert.match(client, /const inlineProvider = provider && !shownId\.startsWith\(provider \+ '\/'\) \? provider : ''/,
    'provider 在 shownId 已含 "provider/" 前缀时必须省略，避免重复')
  const implicitAccountId = requireImplicitAccountId()
  assert.equal(implicitAccountId('x-opencode-free', 'hy4-flash-free'), 'hop:x-opencode-free/hy4-flash-free')
})

/**
 * 结论数字口径回归：分子必须是「可调度账号数」而不是「刚好 ACTIVE 的账号数」。
 *
 * 现场：4 个隐式账号全部处于 HALF_OPEN / COOLING（最近证据是历史 QUOTA 失败），
 * 旧口径只数 ACTIVE → 显示 0/4，看起来像整池不可用；但 HALF_OPEN 冷却已到期、
 * UNKNOWN 无样本，二者都能被 isDispatchable() 选中（STATE_WEIGHTS 0.5 / 0.8），
 * 只有 COOLING 被挡。因此口径改成「非 COOLING」，标题相应改为「可用账号数」。
 */
test('可用账号统计：排除 COOLING，不把半开/暂无数据算成不可用', () => {
  assert.match(
    client,
    /const healthAvailable = healthAccounts\.filter\(a => str\(a\?\.state\)\.toUpperCase\(\) !== 'COOLING'\)\.length/,
    '分子必须统计非 COOLING 的可调度账号（旧实现只数 ACTIVE）',
  )
  assert.doesNotMatch(client, /healthActive/, '不得再残留只认 ACTIVE 的旧统计变量')
  assert.match(
    client,
    /fmt\(t, 'cost\.healthAccountsValue', \{ available: healthAvailable, total: healthTotal \}\)/,
    '展示值必须用 available/total 注入，不能仍用 active',
  )
  assert.match(client, /'cost\.statHealthAccounts': '可用账号数'/, '中文标题须与「可调度」口径一致')
  assert.doesNotMatch(client, /\{active\}\/\{total\}/, '占位符已改名，残留 {active} 会原样显示在 UI 上')
  // 7 个语种都必须改用 available 占位符，漏一个就会在对应语言显示字面量。
  const templates = client.match(/'cost\.healthAccountsValue': '\{available\}\/\{total\}'/g) || []
  assert.equal(templates.length, 7, `7 个语种的模板都应使用 {available}/{total}，实际 ${templates.length} 个`)
})

/** 直接读取 lib/account-pool.js 的 implicitAccountId 契约（纯字符串拼接）。 */
function requireImplicitAccountId() {
  const source = readFileSync(join(PKG, 'lib/account-pool.js'), 'utf8')
  const start = source.indexOf('export function implicitAccountId(provider, model) {')
  assert.notEqual(start, -1, 'lib/account-pool.js must define implicitAccountId')
  const end = source.indexOf('\n}', start)
  const fn = source.slice(start, end + 2).replace('export function ', 'function ')
  return new Function(`${fn}; return implicitAccountId;`)()
}
