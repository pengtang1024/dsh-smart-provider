import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

// 成本趋势图在天数增多时曾用 flex:1 平分宽度，柱子被压扁并撑破卡片。
// 这里锁住修复后的两条不变量：外层横向滚动、每列有最小宽度。
const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
const timelineBlock = source.slice(source.indexOf("// ② 时间趋势"))

test('cost timeline scrolls horizontally instead of squeezing columns', () => {
  assert.match(timelineBlock, /overflowX: 'auto'/)
})

test('cost timeline keeps a per-day minimum column width', () => {
  assert.match(timelineBlock, /flex: '1 0 46px'/)
  assert.match(timelineBlock, /minWidth: 46/)
})

test('cost timeline derives track width from the day count', () => {
  assert.match(timelineBlock, /timeline\.length \* 56/)
})
