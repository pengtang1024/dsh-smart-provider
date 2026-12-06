/**
 * Ledger shard naming + file discovery.
 *
 * The ledger used to be ONE `cost.jsonl`. It grows ~10 MB/day, so a year is
 * ~3.4 GB and every cold activation paid for the whole history. New writes now
 * go to one shard per LOCAL calendar day (`cost-YYYYMMDD.jsonl`); the legacy
 * file is still read, never rewritten or deleted. Shard names use the user's
 * local day for the same reason the cost timeline does (a UTC+8 00:30 call must
 * belong to today, not yesterday).
 *
 * Pure except for the two directory-listing helpers. No ledger row parsing here.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

export const LEGACY_LEDGER_NAME = 'cost.jsonl'
const SHARD_RE = /^cost-(\d{4})(\d{2})(\d{2})\.jsonl$/

/**
 * Calendar day (YYYY-MM-DD) of a ledger timestamp in the LOCAL timezone.
 *
 * Date-only rows carry no timezone and pass through unchanged; an unparsable
 * timestamp stays the honest 'unknown' bucket. `offsetMinutes` (east of UTC,
 * e.g. 480 for UTC+8) is injectable; when omitted the offset OF THAT INSTANT is
 * used, so a ledger spanning a DST change still buckets each row under its own
 * local day.
 *
 * @param {unknown} ts ISO timestamp / epoch ms / date-only string
 * @param {number} [offsetMinutes]
 * @returns {string} YYYY-MM-DD, or 'unknown'
 */
export function localDayOf(ts, offsetMinutes) {
  const text = typeof ts === 'string' ? ts.trim() : ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const at = typeof ts === 'number' ? ts : Date.parse(text)
  if (!Number.isFinite(at)) return 'unknown'
  const offset = Number.isFinite(offsetMinutes) ? offsetMinutes : -new Date(at).getTimezoneOffset()
  const local = new Date(at + offset * 60000)
  const month = String(local.getUTCMonth() + 1).padStart(2, '0')
  const day = String(local.getUTCDate()).padStart(2, '0')
  return `${local.getUTCFullYear()}-${month}-${day}`
}

/** `2026-12-06` -> `cost-20261206.jsonl` (unknown/invalid -> null). */
export function shardNameForDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  return `cost-${day.replace(/-/g, '')}.jsonl`
}

/** `cost-20261206.jsonl` -> `2026-12-06`; anything else -> null. */
export function shardDayOf(name) {
  const match = SHARD_RE.exec(String(name ?? ''))
  return match ? `${match[1]}-${match[2]}-${match[3]}` : null
}

/** Is this a ledger file we read? (legacy `cost.jsonl` or a day shard) */
export function isLedgerFileName(name) {
  return name === LEGACY_LEDGER_NAME || shardDayOf(name) !== null
}

/**
 * Ledger files in `dir`, oldest first. The legacy file is ordered by its own
 * `day` when it has one, otherwise it sorts before every shard (it predates
 * sharding in every real deployment).
 *
 * @param {string} dir
 * @returns {Array<{name:string,path:string,day:string|null,legacy:boolean}>}
 */
export function listLedgerFilesSync(dir) {
  let names = []
  try { names = readdirSync(dir) } catch { return [] }
  const files = []
  for (const name of names) {
    const day = shardDayOf(name)
    if (name === LEGACY_LEDGER_NAME) {
      files.push({ name, path: join(dir, name), day: null, legacy: true })
    } else if (day !== null) {
      files.push({ name, path: join(dir, name), day, legacy: false })
    }
  }
  files.sort((a, b) => {
    if (a.legacy !== b.legacy) return a.legacy ? -1 : 1
    return String(a.day ?? '').localeCompare(String(b.day ?? ''))
  })
  return files
}
