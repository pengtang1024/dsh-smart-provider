/**
 * Non-blocking JSONL cost meter.
 *
 * Each finished call enqueues one flat record; a single background flusher
 * batches records and appends them with one `fs.appendFile` per batch. The
 * stream hot path never awaits I/O — enqueue is an in-memory push only. Writes
 * are best-effort: a disk failure is reported through `onError` and never
 * propagates into the LLM stream.
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { appendFileSync, createReadStream, mkdirSync, readFileSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { estimateCost } from './pricing.js'

const DEFAULT_DIR = join(homedir(), '.dsh', 'smart-provider')

/** Required JSONL fields (the leading nine named by the task). */
// REQUIRED fields: every row this build writes carries them, so the writer
// filter can reject partial records. Kept separate from FIELDS below.
const REQUIRED_FIELDS = [
  'timestamp', 'outer_model', 'actual_provider', 'actual_model',
  'input_tokens', 'output_tokens', 'estimated_cost_usd', 'hop_index',
  'failure_code',
  // task-50 diagnostic: sanitized upstream failure message (nullable). Kept as
  // a required field so a record written by this build always carries the key
  // (null for success), making the ledger schema self-describing.
  'failure_message',
]

// FIELDS = the known ledger schema (required + optional dimensions). Optional
// keys are failure-only and OMITTED when absent so old/other callers keep their
// byte shape; readers must tolerate their absence.
const OPTIONAL_FIELDS = ['attempt_index', 'retry_after_ms', 'cooldown_until_ms']
const FIELDS = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]

/**
 * P2 (task-1): derive the optional latency block for one ledger record.
 *
 * All inputs are wall-clock ms from the adapter's REAL stream timeline — a
 * missing timestamp simply omits the fields, no 0-fake. ISO timestamps are
 * stored alongside the millisecond deltas so a human can read the ledger and
 * a scorer can skip the parse.
 *
 * @param {{startedAt?:number, firstTokenAt?:number, finishedAt?:number}} [latency]
 * @param {object|undefined} usage token usage (needed for tokens_per_second)
 * @returns {object} a spreadable object; empty when there is no data
 */
function latencyFields(latency, usage) {
  if (!latency || typeof latency !== 'object') return {}
  const { startedAt, firstTokenAt, finishedAt } = latency
  const out = {}
  if (Number.isFinite(startedAt) && startedAt > 0) out.started_at = new Date(startedAt).toISOString()
  if (Number.isFinite(firstTokenAt) && firstTokenAt > 0) out.first_token_at = new Date(firstTokenAt).toISOString()
  if (Number.isFinite(finishedAt) && finishedAt > 0) out.finished_at = new Date(finishedAt).toISOString()
  // ttft: first visible content chunk minus request start. Both endpoints must
  // exist and be ordered, otherwise the number would be meaningless.
  if (Number.isFinite(startedAt) && Number.isFinite(firstTokenAt) && firstTokenAt >= startedAt) {
    out.ttft_ms = Math.round(firstTokenAt - startedAt)
  }
  // duration: total wall time of the streaming attempt.
  if (Number.isFinite(startedAt) && Number.isFinite(finishedAt) && finishedAt >= startedAt) {
    out.duration_ms = Math.round(finishedAt - startedAt)
    // Generation throughput: output tokens over the whole attempt duration.
    // We deliberately use the full duration (not finishedAt - firstTokenAt):
    // DSH's usage chunk carries only a token COUNT, not a per-token timeline,
    // and inventing a finer window would be fabrication.
    const outputTokens = tokenCount(usage?.outputTokens)
    if (usage != null && outputTokens > 0 && out.duration_ms > 0) {
      out.tokens_per_second = Number((outputTokens / (out.duration_ms / 1000)).toFixed(3))
    }
  }
  return out
}

/**
 * Hard cap for the cold-start ledger scan: 256 MB. At the current ~10 MB/day
 * growth that covers ~25 days, while the evidence window is 3 days, so a
 * bigger file is read from its TAIL only and the caller warns about it.
 */
export const LEDGER_READ_CAP_BYTES = 256 * 1024 * 1024

/** Token counts must be finite non-negative numbers. Math.max(0, NaN) is NaN
 * (serialized as null), so every token field goes through this guard. */
function tokenCount(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.max(0, n) : 0
}

/**
 * Files at or below this size are read + parsed in one synchronous pass inside
 * readLedgerRows() (≈19 ms at this size on the reference machine, safely under
 * the 50 ms activation budget). The effect still returns its cleanup
 * synchronously and loads asynchronously; a small ledger simply finishes
 * before the first I/O turn, while bigger files take the streaming path so
 * today's 70 MB ledger never blocks the main thread for its 323 ms read+parse.
 */
const LEDGER_SYNC_READ_BYTES = 4 * 1024 * 1024

/**
 * Read cost.jsonl with a BOUNDED, STREAMING scan (never blocks the activation
 * path on a 70 MB+ readFileSync + split).
 *
 * - `start` is the byte offset that leaves at most `maxBytes` to read;
 * - when the file is capped, the first line is discarded because it may be a
 *   half line cut by `start`;
 * - every line is JSON.parse'd independently; a malformed line is skipped;
 * - a missing file is a normal cold start -> empty result.
 *
 * @param {string} dir ledger directory (the file is `<dir>/cost.jsonl`)
 * @param {{maxBytes?:number,smallSyncBytes?:number}} [opts] `smallSyncBytes` is
 *   a test seam: 0 forces the async path for a small fixture.
 * @returns {Promise<{rows:object[],truncated:boolean,bytesRead:number}>}
 */
export async function readLedgerRows(dir, {
  maxBytes = LEDGER_READ_CAP_BYTES,
  // Test seam: tests set this to 0 to force the ASYNC path without building a
  // 4 MB fixture. Production callers keep the default.
  smallSyncBytes = LEDGER_SYNC_READ_BYTES,
} = {}) {
  const file = join(dir, 'cost.jsonl')
  let size
  try {
    // statSync is microseconds and keeps this sync branch FREE of await; the
    // caller still awaits one microtask before injecting evidence. Only the
    // actual read of a large file is asynchronous.
    size = statSync(file).size
  } catch {
    return { rows: [], truncated: false, bytesRead: 0 }
  }
  const cap = Number.isFinite(maxBytes) && maxBytes >= 0 ? maxBytes : LEDGER_READ_CAP_BYTES
  // Clamp the injectable threshold to the SYNC-READ BUDGET (not the 256MB read
  // cap): any oversized caller value must still keep a >4MB ledger off the
  // synchronous path.
  const syncLimit = Math.min(Math.max(0, Number(smallSyncBytes) || 0), LEDGER_SYNC_READ_BYTES)
  // Small ledger that fits the cap: one synchronous pass (bounded by
  // smallSyncBytes) is faster than a stream round-trip.
  if (size <= cap && size < syncLimit) {
    const text = readFileSync(file, 'utf8')
    const smallRows = []
    for (const line of text.split('\n')) {
      if (!line) continue
      try {
        smallRows.push(JSON.parse(line))
      } catch {
        // Corrupt line: skip it, keep the rest.
      }
    }
    return { rows: smallRows, truncated: false, bytesRead: size }
  }
  const start = Math.max(0, size - cap)
  const truncated = start > 0
  const rows = []
  await new Promise((resolve, reject) => {
    const stream = createReadStream(file, { start, encoding: 'utf8' })
    const lines = createInterface({ input: stream, crlfDelay: Infinity })
    let first = true
    lines.on('line', line => {
      if (first) {
        first = false
        // start>0 means the stream began mid-file: the first chunk may be a
        // partial line, so it is never trusted.
        if (truncated) return
      }
      if (!line) return
      try {
        rows.push(JSON.parse(line))
      } catch {
        // A corrupt line is not evidence; skip it and keep reading.
      }
    })
    lines.on('close', resolve)
    lines.on('error', reject)
    stream.on('error', reject)
  })
  return { rows, truncated, bytesRead: Math.max(0, size - start) }
}

export class CostMeter {
  /**
   * @param {object} [opts]
   * @param {string} [opts.dir] output directory (default ~/.dsh/smart-provider)
   * @param {number} [opts.batchSize] records per flush (default 16)
   * @param {number} [opts.flushIntervalMs] max batch age in ms (default 2000)
   * @param {(error: Error) => void} [opts.onError] error sink (must not throw)
   */
  constructor(opts = {}) {
    this.dir = opts.dir ?? DEFAULT_DIR
    this.file = join(this.dir, 'cost.jsonl')
    this.batchSize = Math.max(1, Math.floor(opts.batchSize ?? 16))
    this.flushIntervalMs = Math.max(50, Math.floor(opts.flushIntervalMs ?? 2000))
    this.onError = typeof opts.onError === 'function' ? opts.onError : () => {}
    this.queue = []
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this.timer
    this.flushing = false
    this.closed = false
    // closeSync() arrived while an async flush was in flight: defer the drain
    // to that flush's finally block so rows land in seq order.
    this.closePending = false
    this.seq = 0
  }

  /** Ensure the directory exists before the first flush. Lazy, non-blocking. */
  #ensureDir() {
    if (!this.#dirReady) {
      this.#dirReady = mkdir(this.dir, { recursive: true }).catch(error => {
        this.onError(error)
      })
    }
    return this.#dirReady
  }

  /** @type {Promise<void>|undefined} */
  #dirReady

  /**
   * Enqueue one record from a finished hop. Synchronous and allocation-only.
   * @param {object} args
   */
  record({
    outerModel,
    actualProvider,
    actualModel,
    accountId,
    usage,
    hopIndex,
    failureCode = null,
    failureMessage = null,
    latency,
    timeoutTruncated = false,
    requestId,
    attemptIndex,
    retryAfterMs,
    cooldownUntilMs,
  }) {
    if (this.closed) return
    // Distinguish "the adapter never sent a usage chunk" from "usage was
    // reported but genuinely zero" — both otherwise look like 0 tokens.
    const usageComplete = usage !== undefined && usage !== null && typeof usage === 'object'
    const { estimatedCostUsd, known } = estimateCost(usage, actualProvider, actualModel)
    const record = {
      timestamp: new Date().toISOString(),
      outer_model: String(outerModel ?? ''),
      actual_provider: String(actualProvider ?? ''),
      actual_model: String(actualModel ?? ''),
      // Account-level attribution from the pool (implicit hop id when no pool
      // is configured). Optional so legacy/in-flight records still pass the
      // required-field filter below.
      account_id: accountId == null ? null : String(accountId),
      input_tokens: tokenCount(usage?.inputTokens),
      output_tokens: tokenCount(usage?.outputTokens),
      estimated_cost_usd: Number(estimatedCostUsd.toFixed(12)),
      hop_index: Number(hopIndex ?? 0),
      failure_code: failureCode == null ? null : String(failureCode),
      // Sanitized + truncated upstream message; adapter owns masking (task-50).
      failure_message: failureMessage == null ? null : String(failureMessage),
      // Our own budget-capped deadline is not route evidence; the adapter marks
      // such rows so observedOutcomes skips them. Ordinary rows keep their old
      // byte shape — the key is omitted unless the flag is exactly true.
      ...(timeoutTruncated === true ? { timeout_truncated: true } : {}),
      // Extra diagnostic fields; the query script ignores unknown keys.
      cache_read_tokens: tokenCount(usage?.cacheReadTokens),
      cache_write_tokens: tokenCount(usage?.cacheWriteTokens),
      usage_complete: usageComplete,
      price_known: known,
      // P2 latency metrics (task-1). Timestamps come from the adapter's real
      // stream timeline; derivations are omitted entirely when the required
      // inputs are missing — never written as 0 to fake completeness. Older
      // ledger rows simply lack these keys, which every reader tolerates.
      ...latencyFields(latency, usageComplete ? usage : undefined),
      // One id per REQUEST (adapter-generated) so the attempts of one request
      // can be grouped on re-read; a missing/empty id keeps the historical
      // one-row-one-uuid behaviour.
      request_id: requestId == null || requestId === '' ? randomUUID() : String(requestId),
      // Pool/failover dimensions (v2.24). Optional: only meaningful values are
      // written, so successful rows keep the historical shape.
      ...(Number.isInteger(attemptIndex) && attemptIndex > 0 ? { attempt_index: attemptIndex } : {}),
      ...(failureCode != null && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? { retry_after_ms: Math.trunc(retryAfterMs) } : {}),
      ...(failureCode != null && Number.isFinite(cooldownUntilMs) && cooldownUntilMs > 0
        ? { cooldown_until_ms: Math.trunc(cooldownUntilMs) } : {}),
      seq: ++this.seq,
    }
    this.queue.push(record)
    if (this.queue.length >= this.batchSize) {
      // Fire-and-forget: never block the stream on the write.
      void this.flush()
    } else if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = undefined
        void this.flush()
      }, this.flushIntervalMs)
      this.timer.unref?.()
    }
  }

  /** Flush the current batch. Safe to call concurrently; writes are serialized. */
  /**
   * Write every queued record synchronously in ONE append (best effort).
   * Shared by closeSync and the pending-close drain. Never throws.
   */
  #drainQueueSync() {
    if (this.queue.length === 0) return
    const batch = this.queue.splice(0, this.queue.length)
    const lines = batch
      .filter(record => REQUIRED_FIELDS.every(field => Object.hasOwn(record, field)))
      .map(record => JSON.stringify(record))
      .join('\n') + '\n'
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      appendFileSync(this.file, lines, 'utf8')
    } catch (error) {
      this.onError(error instanceof Error ? error : new Error(String(error)))
    }
  }

  async flush() {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.flushing || this.queue.length === 0) return
    this.flushing = true
    const batch = this.queue.splice(0, this.queue.length)
    try {
      await this.#ensureDir()
      const lines = batch
        .filter(record => REQUIRED_FIELDS.every(field => Object.hasOwn(record, field)))
        .map(record => JSON.stringify(record))
        .join('\n') + '\n'
      await appendFile(this.file, lines, 'utf8')
    } catch (error) {
      this.onError(error instanceof Error ? error : new Error(String(error)))
    } finally {
      this.flushing = false
      // A closeSync() that arrived mid-flight deferred its drain until now, so
      // the queued rows are appended AFTER this in-flight batch (seq order).
      if (this.closePending) {
        this.closePending = false
        this.#drainQueueSync()
        return
      }
      // Records may have arrived while we were writing.
      if (this.queue.length >= this.batchSize) void this.flush()
      else if (this.queue.length > 0 && !this.timer) {
        this.timer = setTimeout(() => {
          this.timer = undefined
          void this.flush()
        }, this.flushIntervalMs)
        this.timer.unref?.()
      }
    }
  }

  /**
   * SYNCHRONOUS best-effort drain for dispose/process exit: the plugin cannot
   * await the async close() there, and a lost 16-record batch is permanent.
   * Writes the remaining queue in ONE appendFileSync, clears the flush timer
   * and marks the meter closed (later record() calls are ignored). Never
   * throws: disk errors go to onError, like the async flusher.
   */
  closeSync() {
    this.closed = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    // An async flush is mid-write: writing our batch now would put it BEFORE
    // that batch in the file (seq order breaks). Defer to its finally block.
    if (this.flushing) {
      this.closePending = true
      return
    }
    this.closePending = false
    this.#drainQueueSync()
  }

  /** Flush remaining records and stop accepting new ones. */
  async close() {
    this.closed = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    // Drain in case multiple batches accumulated.
    while (this.queue.length > 0 || this.flushing) {
      await this.flush()
      if (this.flushing) await new Promise(resolve => setImmediate(resolve))
    }
  }
}

/** @type {CostMeter|undefined} process-wide meter shared by the adapter */
let shared
/** @returns {CostMeter} lazily-created shared meter */
export function sharedMeter(opts) {
  if (!shared) shared = new CostMeter(opts)
  return shared
}
