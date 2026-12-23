/**
 * Incremental window loader for the cost ledger.
 *
 * The activation path used to read the WHOLE `cost.jsonl` on every start: at
 * ~10 MB/day a year is ~3.4 GB, and the cost grows linearly forever. This module
 * keeps the evidence window (7 days by default) in memory across activations:
 *
 *   - daily shards (`cost-<YYYYMMDD>.jsonl`) are listed and read tail-first;
 *   - the legacy `cost.jsonl` is still read (never rewritten/deleted);
 *   - the aggregate snapshot + each file's consumed BYTE OFFSET are persisted
 *     next to the ledger, so the next activation reads only the new tail;
 *   - rows keep their real timestamps and cache fields, so the 24h decay is
 *     recomputed at load time (never a frozen weighted quantile);
 *   - truncation / rotation / offset mismatch is detected with inode + size +
 *     head/tail probes and falls back to a FULL rebuild — never silent bad data.
 *
 * No row is dropped from disk: this module only decides what is READ. Retention
 * is the user's call (see the manual commands in the README).
 */
import { createReadStream } from 'node:fs'
import { open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LEDGER_READ_CAP_BYTES } from './cost-meter.js'
import { listLedgerFilesSync } from './ledger-shard.js'
import { archivedAggregates, archivedSummaries } from './ledger-archive.js'
import {
  HOUR_MS, SNAPSHOT_VERSION, addRowToHours, accumulateTokens, emptyState,
  emptyTokenTotals, flattenHours, oldestHourStart, pruneHours, rowTime,
} from './ledger-snapshot.js'

export const SNAPSHOT_NAME = 'cost-aggregate.json'
export const PROBE_BYTES = 128
// Rewriting the snapshot costs O(window). Amortize it: only persist once the
// UNPERSISTED tail is big enough. Skipping is safe — the on-disk offsets stay
// old, so the next activation re-reads the same small tail and recomputes the
// same state (never a duplicate row, never wrong evidence).
export const SNAPSHOT_SAVE_THRESHOLD_BYTES = 16 * 1024 * 1024

/** In-process serialization per snapshot path (tests may call concurrently). */
const locks = new Map()

const LOCK_SUFFIX = '.lock'
/** How long one activation may wait for the other process before going on. */
const LOCK_RETRY_BUDGET_MS = 5_000
/** A lock file older than this belongs to a crashed process. */
const LOCK_STALE_MS = 5 * 60_000
const LOCK_RETRY_MS = 25

/**
 * Best-effort cross-process lock around one snapshot read/write cycle.
 *
 * The in-process Map only serializes THIS process. Two DSH processes (desktop +
 * CLI) share `~/.dsh/smart-provider`, and last-writer-wins offsets let one of
 * them re-read rows the other had already consumed, double-counting tokens and
 * evidence. A crashed holder is detected by mtime and removed; if the lock
 * cannot be had within the retry budget the work still runs unlocked -
 * availability of the evidence path beats strict mutual exclusion.
 */
async function withCrossProcessLock(target, run) {
  const file = `${target}${LOCK_SUFFIX}`
  const deadline = Date.now() + LOCK_RETRY_BUDGET_MS
  let handle
  for (;;) {
    try {
      handle = await open(file, 'wx')
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') return run()
      const info = await stat(file).catch(() => null)
      if (!info || Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await unlink(file).catch(() => {})
        continue
      }
      if (Date.now() >= deadline) return run()
      await new Promise(resolve => setTimeout(resolve, LOCK_RETRY_MS))
    }
  }
  try {
    return await run()
  } finally {
    await handle.close().catch(() => {})
    await unlink(file).catch(() => {})
  }
}

function withLock(key, run) {
  const previous = locks.get(key) ?? Promise.resolve()
  const next = previous.then(
    () => withCrossProcessLock(key, run),
    () => withCrossProcessLock(key, run),
  )
  locks.set(key, next.catch(() => {}))
  return next
}

export function snapshotPathOf(dir) {
  return join(dir, SNAPSHOT_NAME)
}

function statFile(filePath) {
  return stat(filePath).catch(() => null)
}

async function readRange(filePath, start, length) {
  if (!(length > 0)) return ''
  let handle
  try {
    handle = await open(filePath, 'r')
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } catch {
    return ''
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}

function headProbe(filePath) {
  return readRange(filePath, 0, PROBE_BYTES)
}

function tailProbe(filePath, offset) {
  const start = Math.max(0, offset - PROBE_BYTES)
  return readRange(filePath, start, offset - start)
}

function validTotals(raw) {
  const totals = emptyTokenTotals()
  if (!raw || typeof raw !== 'object') return totals
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    const value = Number(raw[key])
    if (Number.isFinite(value) && value >= 0) totals[key] = value
  }
  const samples = Number(raw.samples)
  if (Number.isFinite(samples) && samples >= 0) totals.samples = samples
  return totals
}

async function loadState(filePath) {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8'))
    if (!parsed || parsed.version !== SNAPSHOT_VERSION) return null
    if (!parsed.files || typeof parsed.files !== 'object') return null
    if (!parsed.hours || typeof parsed.hours !== 'object') return null
    parsed.tokens = validTotals(parsed.tokens)
    parsed.totalRows = Number.isFinite(parsed.totalRows) ? parsed.totalRows : 0
    return parsed
  } catch {
    return null
  }
}

async function saveState(filePath, state) {
  const temp = `${filePath}.tmp-${process.pid}-${Date.now()}`
  try {
    await writeFile(temp, JSON.stringify(state), 'utf8')
    await rename(temp, filePath)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

/**
 * Stream one JSONL range, calling `onRow` for every COMPLETE line. A trailing
 * fragment without a newline is never consumed, so an in-flight append cannot
 * poison the saved offset.
 *
 * @returns {Promise<{offset:number,bytesRead:number,truncated:boolean}>}
 */
function consumeFile(filePath, start, size, onRow, { dropFirstLine = false } = {}) {
  return new Promise(resolve => {
    if (start >= size) {
      resolve({ offset: start, bytesRead: 0, truncated: false })
      return
    }
    const stream = createReadStream(filePath, { start, end: size - 1 })
    let pending = Buffer.alloc(0)
    let pendingBase = start
    let consumed = start
    let firstLine = true
    let settled = false
    const finish = error => {
      if (settled) return
      settled = true
      resolve({ offset: consumed, bytesRead: size - start, truncated: false, error })
    }
    stream.on('data', chunk => {
      const buffer = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk
      let lineStart = 0
      let newline = buffer.indexOf(0x0a, lineStart)
      while (newline !== -1) {
        const lineBuffer = buffer.subarray(lineStart, newline)
        const absoluteEnd = pendingBase + newline + 1
        const skip = firstLine && dropFirstLine
        firstLine = false
        consumed = absoluteEnd
        if (!skip) {
          try { onRow(lineBuffer.toString('utf8')) } catch { /* one bad row never aborts */ }
        }
        lineStart = newline + 1
        newline = buffer.indexOf(0x0a, lineStart)
      }
      pending = buffer.subarray(lineStart)
      pendingBase += lineStart
    })
    stream.on('error', error => finish(error))
    stream.on('end', () => finish())
  })
}

/**
 * Decide whether a saved snapshot still matches the files on disk.
 *
 * `hints` is an output bag: `staleArchived` says the snapshot still references
 * an archived shard (persist once so the next activation stops re-verifying
 * every archive), and `archived` carries the already-validated summaries so a
 * rebuild never gunzips the same archives twice.
 */
async function rebuildReasonFor(state, files, { windowMs, dir, hints }) {
  if (!state) return 'no-snapshot'
  if (Number.isFinite(state.windowMs) && windowMs > state.windowMs) return 'window-grew'
  const present = new Map(files.map(file => [file.name, file]))
  // Verified archive summaries cost a read+gunzip per archive: resolve them
  // only when a snapshot file is actually missing from disk, never on every
  // activation (the manifest can span a year of shards).
  for (const [name, meta] of Object.entries(state.files)) {
    const file = present.get(name)
    if (!file) {
      hints.archived ??= archivedSummaries(dir)
      if (hints.archived.has(name)) { hints.staleArchived = true; continue }
      return 'file-missing'
    }
    const info = await statFile(file.path)
    if (!info) return 'file-missing'
    if (meta.ino != null && info.ino != null && meta.ino !== info.ino) return 'rotation'
    if (meta.dev != null && info.dev != null && meta.dev !== info.dev) return 'rotation'
    if (info.size < meta.offset) return 'truncated'
    // Append-only: the saved head is a PREFIX of what is on disk now. Strict
    // equality rebuilt the whole index forever once a file outgrew the probe
    // window (a short snapshot head never equals a longer later read).
    if (!(await headProbe(file.path)).startsWith(meta.head)) return 'head-changed'
    if ((await tailProbe(file.path, meta.offset)) !== meta.tail) return 'offset-mismatch'
  }
  return null
}

/**
 * Load the evidence window incrementally.
 *
 * @param {string} dir ledger directory
 * @param {{now?:number,windowMs?:number,halfLifeMs?:number,snapshotFile?:string,
 *   maxBytes?:number}} [opts]
 * @returns {Promise<{rows:object[],tokenTotals:object,tokenSamples:number,
 *   diagnostics:{mode:string,reason:string|null,files:number,bytesRead:number,
 *   rowsRead:number,windowRows:number,totalRows:number}}>}
 */
export async function loadLedgerWindow(dir, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0 ? opts.windowMs : 0
  const halfLifeMs = Number.isFinite(opts.halfLifeMs) && opts.halfLifeMs > 0 ? opts.halfLifeMs : 0
  const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes >= 0
    ? opts.maxBytes : LEDGER_READ_CAP_BYTES
  const snapshotFile = opts.snapshotFile ?? snapshotPathOf(dir)
  return withLock(snapshotFile, async () => {
    const files = listLedgerFilesSync(dir)
    const saved = await loadState(snapshotFile)
    // Output bag for the reason check (validated archives, stale references).
    const hints = { staleArchived: false, archived: undefined }
    const reason = await rebuildReasonFor(saved, files, { windowMs, dir, hints })
    const state = reason ? emptyState({ windowMs, halfLifeMs }) : saved
    /** name -> validated summary; set only on a rebuild that needs it. */
    let archived
    if (reason) {
      state.tokens = emptyTokenTotals()
      state.totalRows = 0
      // Reuse the summaries the reason check already validated (if any).
      archived = hints.archived ?? archivedSummaries(dir)
      const aggregate = archivedAggregates(dir, archived)
      state.totalRows = aggregate.rows
      state.tokens = aggregate.tokens
    }
    state.windowMs = windowMs
    state.halfLifeMs = halfLifeMs

    const cutoff = windowMs > 0 ? now - windowMs : -Infinity
    let bytesRead = 0
    let rowsRead = 0
    let truncated = false
    let coldBudget = maxBytes >= 0 ? maxBytes : Infinity
    const nextFiles = {}

    // NEWEST FIRST: a cold read of an oversized history stops once the byte
    // budget is spent, exactly like the old single-file reader (which read only
    // the tail of `cost.jsonl`). Older shards beyond the budget are marked as
    // consumed without reading. An incremental read ignores the budget: new
    // bytes must never be skipped.
    for (const file of [...files].reverse()) {
      const info = await statFile(file.path)
      if (!info) continue
      if (archived?.has(file.name)) {
        // Its content is already in the manifest aggregates above (the unlink
        // failed or the process died between manifest and unlink). Record it as
        // consumed so a later incremental load cannot count it a second time.
        nextFiles[file.name] = {
          offset: info.size, size: info.size, ino: info.ino, dev: info.dev,
          mtimeMs: info.mtimeMs, head: await headProbe(file.path),
          tail: await tailProbe(file.path, info.size), legacy: file.legacy, day: file.day,
        }
        continue
      }
      const savedMeta = reason ? undefined : state.files[file.name]
      let start = savedMeta && Number.isFinite(savedMeta.offset) ? savedMeta.offset : 0
      let dropFirstLine = false
      if (!savedMeta) {
        const budget = Math.max(0, Math.min(info.size, coldBudget))
        if (budget < info.size) {
          start = info.size - budget
          dropFirstLine = start > 0
          truncated = true
        }
        coldBudget -= budget
      }
      const result = await consumeFile(file.path, start, info.size, line => {
        let row
        try { row = JSON.parse(line) } catch { return }
        if (!row || typeof row !== 'object' || Array.isArray(row)) return
        rowsRead += 1
        state.totalRows += 1
        accumulateTokens(state.tokens, row)
        const at = rowTime(row)
        if (Number.isFinite(at) && at < cutoff) return
        addRowToHours(state.hours, row)
      }, { dropFirstLine })
      bytesRead += result.bytesRead
      const offset = Math.max(start, result.offset)
      nextFiles[file.name] = {
        offset,
        size: info.size,
        ino: info.ino,
        dev: info.dev,
        mtimeMs: info.mtimeMs,
        head: await headProbe(file.path),
        tail: await tailProbe(file.path, offset),
        legacy: file.legacy,
        day: file.day,
      }
    }

    state.files = nextFiles
    pruneHours(state.hours, cutoff)
    state.windowMs = windowMs
    state.halfLifeMs = halfLifeMs
    state.savedAt = now
    const windowRows = flattenHours(state.hours)
    // Rebuilds always persist. An incremental load persists only when enough
    // new bytes have accumulated to amortize the O(window) rewrite.
    // staleArchived: the snapshot still names an archived shard. Persisting
    // once drops those names, so the next activation stops gunzipping every
    // archive just to decide the snapshot is fine.
    if (reason || hints.staleArchived || bytesRead >= SNAPSHOT_SAVE_THRESHOLD_BYTES) {
      try {
        await saveState(snapshotFile, state)
      } catch {
        // A failed snapshot write costs the next activation a re-read, never
        // correctness: the returned rows are already complete.
      }
    }
    return {
      rows: windowRows,
      tokenTotals: state.tokens,
      tokenSamples: state.tokens.samples,
      diagnostics: {
        mode: reason ? 'rebuild' : 'incremental',
        reason: reason ?? null,
        files: files.length,
        bytesRead,
        rowsRead,
        truncated,
        windowRows: windowRows.length,
        totalRows: state.totalRows,
        oldestRetainedMs: oldestHourStart(state.hours),
        hourBucket: HOUR_MS,
      },
    }
  })
}

export default { loadLedgerWindow, snapshotPathOf, SNAPSHOT_NAME, PROBE_BYTES }
