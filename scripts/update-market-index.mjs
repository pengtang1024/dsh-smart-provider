#!/usr/bin/env node
/**
 * 同步根目录 index.json（插件市场索引 format 1）的版本列表。
 *
 * 从 npm registry 读取本包已发布的稳定版本，按 SemVer 降序重写
 * plugins[].versions；每个版本带真实的 publishTimestamp、npm 来源与
 * engines.dsh。不改其它字段。
 *
 * 用法：
 *   node scripts/update-market-index.mjs            写入
 *   node scripts/update-market-index.mjs --dry-run  只预览
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const INDEX_PATH = path.join(ROOT, 'index.json')
const REGISTRY = 'https://registry.npmjs.org'

function fail(message) {
  console.error(`update-market-index: ${message}`)
  process.exit(1)
}

function parseArgs(argv) {
  const options = { dryRun: false }
  for (const arg of argv) {
    if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/update-market-index.mjs [--dry-run]')
      process.exit(0)
    } else fail(`未知参数 ${arg}`)
  }
  return options
}

/** 稳定版本按 SemVer 降序；预发布版本不进入市场索引。 */
function compareSemverDesc(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pb[i] - pa[i]
  }
  return 0
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: { accept: 'application/json' } })
  if (!response.ok) fail(`${url} → HTTP ${response.status}`)
  return response.json()
}

/** 轻量结构自检；完整校验用 @deepseek-ai/dsh-plugin-market-index 的 parseMarketIndex。 */
function assertIndex(index) {
  if (index.format !== 1) fail('index.json 的 format 必须为 1')
  if (!Array.isArray(index.plugins) || index.plugins.length === 0) fail('index.json 缺少 plugins')
  for (const plugin of index.plugins) {
    if (typeof plugin.name !== 'string' || plugin.name === '') fail('插件条目缺少 name')
    if (!Array.isArray(plugin.versions) || plugin.versions.length === 0) fail(`${plugin.name} 缺少 versions`)
    for (const entry of plugin.versions) {
      if (typeof entry.version !== 'string') fail(`${plugin.name} 有版本条目缺少 version`)
      if (!Number.isInteger(entry.publishTimestamp)) fail(`${plugin.name}@${entry.version} 的 publishTimestamp 必须是整数`)
      if (entry.source?.type !== 'npm' && entry.source?.type !== 'git') fail(`${plugin.name}@${entry.version} 的 source.type 非法`)
    }
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const currentText = fs.readFileSync(INDEX_PATH, 'utf8')
  const index = JSON.parse(currentText)

  // Never fall back to plugins[0]: a renamed package would silently rewrite
  // ANOTHER plugin's version list.
  const plugin = index.plugins.find((entry) => entry.name === pkg.name)
  if (!plugin) fail(`index.json 里没有 ${pkg.name} 的条目`)

  const registry = await fetchJson(`${REGISTRY}/${pkg.name.replace('/', '%2F')}`)
  const time = registry.time ?? {}
  const versions = Object.keys(registry.versions ?? {})
    .filter((version) => !version.includes('-') && time[version])
    .sort(compareSemverDesc)
    .map((version) => {
      const manifest = registry.versions[version]
      const dsh = manifest.engines?.dsh ?? pkg.engines?.dsh
      return {
        version,
        publishTimestamp: Math.floor(Date.parse(time[version]) / 1000),
        source: { type: 'npm' },
        engines: dsh === undefined ? {} : { dsh },
      }
    })
  if (versions.length === 0) fail(`${pkg.name} 在 registry 上没有稳定版本`)

  plugin.versions = versions
  assertIndex(index)

  const nextText = `${JSON.stringify(index, null, 2)}\n`
  if (nextText === currentText) {
    console.log(`index.json 已是最新（${versions.map((entry) => entry.version).join(', ')}）`)
    return
  }
  if (options.dryRun) {
    console.log(`[dry-run] 将写入 ${versions.length} 个版本：${versions.map((entry) => entry.version).join(', ')}`)
    return
  }
  fs.writeFileSync(INDEX_PATH, nextText)
  console.log(`index.json 已更新：${versions.map((entry) => entry.version).join(', ')}`)
}

await main()
