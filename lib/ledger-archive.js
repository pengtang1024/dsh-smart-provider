/**
 * Ledger shard archiving (L2 reclaim).
 *
 * Why an explicit manifest exists: lib/ledger-store.js treats a file listed in
 * its snapshot but missing on disk as 'file-missing' and does a FULL rebuild.
 * A rebuild resets the running token totals, which feed the observed token mix
 * — i.e. a plain `unlink` of an old shard would silently change a routing
 * input. That is exactly what the statistics reclaim must never do.
 *
 * So every archived shard is recorded here first, and the loader treats a
 * manifest-listed missing file as EXPECTED (offset dropped, totals kept).
 *
 * Safety rules (all enforced here, not by the caller):
 *   - never the legacy `cost.jsonl` (it predates sharding and holds the oldest
 *     rows a user may still need);
 *   - only day shards strictly older than the retention floor;
 *   - never today's shard, never a shard written in the last `minAgeMs`;
 *   - the gzip copy is verified (round-trip byte length + line count) BEFORE the
 *     original is removed;
 *   - the manifest is written atomically and BEFORE any unlink.
 *
 * Pure Node, no DSH dependency.
 */
import {
  existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { listLedgerFilesSync, localDayOf } from './ledger-shard.js'
import { accumulateTokens, emptyTokenTotals } from './ledger-snapshot.js'

export const ARCHIVE_DIR_NAME = 'archive'
export const ARCHIVE_MANIFEST_NAME = 'archive-manifest.json'
export const ARCHIVE_MANIFEST_VERSION = 1
/** A shard touched this recently may still be being appended to. */
export const DEFAULT_MIN_AGE_MS = 10 * 60 * 1000
/** The automatic path never removes something the user may still want to read. */
export const MIN_RETENTION_FLOOR_DAYS = 7

/**
 * Retention floor: never archive inside the evidence window the router reads.
 * `evidenceWindowDays` is the live ranking.evidenceWindowDays (default 3).
 * @param {number} evidenceWindowDays
 * @returns {number} whole days, at least MIN_RETENTION_FLOOR_DAYS
 */
export function retentionFloorDays(evidenceWindowDays) {
  const days = Number(evidenceWindowDays)
  const safe = Number.isFinite(days) && days > 0 ? Math.floor(days) : 0
  return Math.max(MIN_RETENTION_FLOOR_DAYS, safe + 1)
}

export function archiveDirOf(dir) {
  return join(dir, ARCHIVE_DIR_NAME)
}

export function archivePathOf(dir, name) {
  return join(archiveDirOf(dir), name + '.gz')
}

/**
 * Read the archive manifest. A missing/corrupt file degrades to an empty
 * manifest: the loader then behaves exactly as it did before this module
 * existed (a missing file means rebuild), which is the safe direction.
 * @returns {{version:number, entries:Record<string, object>}}
 */
export function readArchiveManifest(dir) {
  const empty = { version: ARCHIVE_MANIFEST_VERSION, entries: {} }
  if (typeof dir !== 'string' || !dir) return empty
  const file = join(dir, ARCHIVE_MANIFEST_NAME)
  if (!existsSync(file)) return empty
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
    const entries = parsed.entries && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries)
      ? parsed.entries : {}
    return { version: ARCHIVE_MANIFEST_VERSION, entries }
  } catch { return empty }
}

/** Atomic manifest replace: temp file + rename, never a half-written JSON. */
export function writeArchiveManifest(dir, manifest) {
  const file = join(dir, ARCHIVE_MANIFEST_NAME)
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, `.${ARCHIVE_MANIFEST_NAME}.${process.pid}.${Date.now()}.tmp`)
  writeFileSync(temp, JSON.stringify({ version: ARCHIVE_MANIFEST_VERSION, entries: manifest.entries ?? {} }), 'utf8')
  renameSync(temp, file)
}

/**
 * Validated summary of ONE manifest entry, or null. The archive is gunzipped
 * and cross-checked against the recorded sizes/rows/tokens: a corrupt archive
 * must never seed aggregates or hide a live shard.
 */
function validatedArchiveSummary(dir, name, entry) {
  if (typeof name !== 'string' || !name || name.includes('/') || name.includes('\\')) return null
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  let packed
  let restored
  try {
    packed = readFileSync(archivePathOf(dir, name))
    restored = gunzipSync(packed).toString('utf8')
  } catch {
    return null
  }
  const summary = summarizeRows(restored)
  if (Number(entry.bytes) !== Buffer.byteLength(restored, 'utf8')
    || Number(entry.archivedBytes) !== packed.length
    || Number(entry.records) !== summary.rows
    || Number(entry.rows) !== summary.rows) return null
  const recorded = entry.tokens
  if (!recorded || typeof recorded !== 'object' || Array.isArray(recorded)) return null
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'samples']) {
    if (Number(recorded[key]) !== summary.tokens[key]) return null
  }
  return summary
}

/**
 * Every archived shard whose manifest entry still matches its content, as
 * name -> summary. One gunzip per archive: callers that need both the names
 * and the aggregate must take this ONCE instead of validating twice.
 */
export function archivedSummaries(dir) {
  const out = new Map()
  for (const [name, entry] of Object.entries(readArchiveManifest(dir).entries)) {
    const summary = validatedArchiveSummary(dir, name, entry)
    if (summary) out.set(name, summary)
  }
  return out
}

/** Shard names the manifest says are already archived and fully verified. */
export function archivedShardNames(dir) {
  return new Set(archivedSummaries(dir).keys())
}

/**
 * Fold an archived shard's lines into the running full-history aggregates.
 *
 * The loader keeps a token mix over the WHOLE ledger, not just the evidence
 * window. Once a shard is compressed away it is never read again, so its
 * contribution is recorded here at archive time; a later full rebuild replays
 * these numbers instead of silently shrinking the token totals (which would
 * move a routing input).
 *
 * @returns {{rows:number, tokens:object}}
 */
function summarizeRows(text) {
  const tokens = emptyTokenTotals()
  let rows = 0
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    rows += 1
    accumulateTokens(tokens, row)
  }
  return { rows, tokens }
}

/**
 * Full-history aggregates contributed by every archived shard. The loader seeds
 * a rebuilt state with these so an archive never lowers tokenTotals/totalRows.
 */
export function archivedAggregates(dir, summaries = archivedSummaries(dir)) {
  const tokens = emptyTokenTotals()
  let rows = 0
  for (const summary of summaries.values()) {
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      tokens[key] += summary.tokens[key]
    }
    tokens.samples += summary.tokens.samples
    rows += summary.rows
  }
  return { rows, tokens }
}

/**
 * Work out what L2 WOULD do, without touching anything. Used by both the
 * preview API and the executor, so what is shown and what is done cannot drift.
 *
 * @param {object} opts
 * @param {string} opts.dir ledger directory
 * @param {number} [opts.now] epoch ms
 * @param {number} [opts.evidenceWindowDays] live ranking window
 * @param {number} [opts.minAgeMs] skip recently-written shards
 * @param {number} [opts.maxBytes] byte budget for one run
 * @param {number} [opts.floorDays] explicit floor override (tests)
 * @returns {{floorDays:number,today:string,files:Array<object>,eligible:Array<object>,
 *   bytesEligible:number,recordsEligible:number,skipped:Array<object>}}
 */
export function planArchive(opts = {}) {
  const dir = opts.dir
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const floorDays = Number.isFinite(opts.floorDays)
    ? Math.max(1, Math.floor(opts.floorDays))
    : retentionFloorDays(opts.evidenceWindowDays)
  const minAgeMs = Number.isFinite(opts.minAgeMs) ? Math.max(0, opts.minAgeMs) : DEFAULT_MIN_AGE_MS
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : Infinity
  const today = localDayOf(now)
  const archived = archivedShardNames(dir)
  const files = []
  const eligible = []
  const skipped = []
  let budget = maxBytes

  for (const file of typeof dir === 'string' && dir ? listLedgerFilesSync(dir) : []) {
    let stat
    try { stat = statSync(file.path) } catch { continue }
    const day = file.legacy ? null : file.day
    const entry = {
      name: file.name, day, path: file.path, bytes: stat.size, mtimeMs: stat.mtimeMs,
      legacy: file.legacy === true,
    }
    files.push(entry)
    if (file.legacy) { skipped.push({ ...entry, reason: 'legacy-file' }); continue }
    if (!day) { skipped.push({ ...entry, reason: 'undated' }); continue }
    if (day >= today) { skipped.push({ ...entry, reason: 'today-or-newer' }); continue }
    if (now - stat.mtimeMs < minAgeMs) { skipped.push({ ...entry, reason: 'recently-written' }); continue }
    const cutoffDay = localDayOf(now - floorDays * 86_400_000)
    if (day >= cutoffDay) { skipped.push({ ...entry, reason: 'inside-retention-floor' }); continue }
    if (archived.has(file.name)) { skipped.push({ ...entry, reason: 'already-archived' }); continue }
    if (stat.size > budget) { skipped.push({ ...entry, reason: 'byte-budget' }); continue }
    budget -= stat.size
    eligible.push(entry)
  }

  return {
    floorDays,
    today,
    files,
    eligible,
    skipped,
    bytesEligible: eligible.reduce((sum, f) => sum + f.bytes, 0),
    recordsEligible: eligible.length,
  }
}

/**
 * Archive one planned shard: gzip, verify, record, then unlink.
 * @returns {{ok:boolean, name:string, bytes:number, archivedBytes:number, records:number, error?:string}}
 */
export function archiveOneShard(dir, entry, now) {
  const at = new Date(Number.isFinite(now) ? now : Date.now()).toISOString()
  let text
  try { text = readFileSync(entry.path, 'utf8') } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: 0, records: 0, error: String(error?.message ?? error) }
  }
  const summary = summarizeRows(text)
  let packed
  try { packed = gzipSync(Buffer.from(text, 'utf8')) } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: 0, records: summary.rows, error: String(error?.message ?? error) }
  }
  // Round-trip verification BEFORE the original is removed: a corrupt archive
  // plus a deleted source is unrecoverable, and this is user data.
  let restored
  try {
    restored = gunzipSync(packed).toString('utf8')
  } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: 0, records: summary.rows, error: 'gzip-verify-failed: ' + String(error?.message ?? error) }
  }
  if (restored !== text) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: 0, records: summary.rows, error: 'gzip-roundtrip-mismatch' }
  }

  const target = archivePathOf(dir, entry.name)
  try {
    mkdirSync(archiveDirOf(dir), { recursive: true })
    const temp = target + '.' + process.pid + '.' + Date.now() + '.tmp'
    writeFileSync(temp, packed)
    renameSync(temp, target)
  } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: 0, records: summary.rows, error: String(error?.message ?? error) }
  }

  const manifest = readArchiveManifest(dir)
  manifest.entries[entry.name] = {
    // The bytes actually archived, not the size plan() stat'ed earlier: a
    // concurrent append would otherwise make this entry fail verification
    // forever (and a failed entry silently drops from every aggregate).
    archivedAt: at, day: entry.day, bytes: Buffer.byteLength(text, 'utf8'), archivedBytes: packed.length,
    records: summary.rows, rows: summary.rows,
    tokens: {
      input: summary.tokens.input, output: summary.tokens.output,
      cacheRead: summary.tokens.cacheRead, cacheWrite: summary.tokens.cacheWrite,
      samples: summary.tokens.samples,
    },
  }
  try { writeArchiveManifest(dir, manifest) } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: packed.length, records: summary.rows, error: 'manifest-write-failed: ' + String(error?.message ?? error) }
  }

  try { unlinkSync(entry.path) } catch (error) {
    return { ok: false, name: entry.name, bytes: entry.bytes, archivedBytes: packed.length, records: summary.rows, error: 'unlink-failed: ' + String(error?.message ?? error) }
  }
  return { ok: true, name: entry.name, bytes: entry.bytes, archivedBytes: packed.length, records: summary.rows }
}

/**
 * Execute L2: archive every eligible shard. Never throws; each shard reports
 * its own outcome so a single failure cannot abort the rest.
 *
 * @returns {{ok:boolean, dryRun:boolean, floorDays:number, archived:Array<object>,
 *   failed:Array<object>, bytesReclaimed:number, recordsArchived:number, filesAffected:number}}
 */
export function archiveExpiredShards(opts = {}) {
  const dryRun = opts.dryRun === true
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const plan = planArchive({ ...opts, now })
  if (dryRun) {
    return {
      ok: true, dryRun: true, floorDays: plan.floorDays,
      archived: plan.eligible.map(entry => ({ ...entry, ok: true, dryRun: true })),
      failed: [], bytesReclaimed: 0, recordsArchived: 0, filesAffected: 0,
    }
  }
  const archived = []
  const failed = []
  for (const entry of plan.eligible) {
    const result = archiveOneShard(opts.dir, entry, now)
    if (result.ok) archived.push(result)
    else failed.push(result)
  }
  return {
    ok: failed.length === 0,
    dryRun: false,
    floorDays: plan.floorDays,
    archived,
    failed,
    bytesReclaimed: archived.reduce((sum, r) => sum + r.bytes, 0),
    recordsArchived: archived.reduce((sum, r) => sum + r.records, 0),
    filesAffected: archived.length,
  }
}

export default {
  ARCHIVE_DIR_NAME,
  ARCHIVE_MANIFEST_NAME,
  ARCHIVE_MANIFEST_VERSION,
  DEFAULT_MIN_AGE_MS,
  MIN_RETENTION_FLOOR_DAYS,
  retentionFloorDays,
  archiveDirOf,
  archivePathOf,
  readArchiveManifest,
  writeArchiveManifest,
  archivedSummaries,
  archivedShardNames,
  archivedAggregates,
  planArchive,
  archiveOneShard,
  archiveExpiredShards,
}
