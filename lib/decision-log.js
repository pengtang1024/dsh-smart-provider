/**
 * Shadow decision log: what the router SAW and SCORED for each routing
 * decision, not just which hop it happened to pick.
 *
 * Why: the cost ledger records attempts, so an offline replay can only
 * reconstruct the hops a request actually tried. A request stops at its first
 * success, which makes the replay oracle degenerate and leaves most
 * decision-level questions unanswerable. This log stores the full scored
 * candidate list at decision time (hop key, final score, per-dimension value /
 * confidence, plus the weight vector once per decision), so accuracy can be
 * evaluated against realized outcomes later WITHOUT a counterfactual.
 *
 * Privacy: provider/model names, scores and timestamps only. Never prompt or
 * response text, never tokens. Same sensitivity class as the cost ledger.
 *
 * Robustness: diagnostics must never break routing. Every write is
 * best-effort (errors go to `onError`), and the file is size-bounded: one
 * rotated generation is kept, older data is dropped on purpose.
 *
 * READ-ONLY counterpart: parseDecisionLog / readDecisionLog are used by the
 * offline accuracy script only; nothing here is imported by the request path
 * except the writer.
 */
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { HOP_DIMENSIONS } from './hop-dimensions.js'

export const DECISION_LOG_FILE = 'decisions.jsonl'
export const DECISION_LOG_BACKUP = 'decisions.1.jsonl'
export const DECISION_LOG_VERSION = 1
export const DECISION_LOG_MAX_BYTES = 10 * 1024 * 1024

/** Fixed dimension order of every `d` array in the file (also in the header). */
export const DECISION_DIMENSION_IDS = Object.freeze(HOP_DIMENSIONS.map(dim => dim.id))

function round4(value) {
  return Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : null
}

function headerLine() {
  return JSON.stringify({ v: DECISION_LOG_VERSION, dims: DECISION_DIMENSION_IDS })
}

/**
 * Turn one ranked candidate list into a loggable record. Pure.
 *
 * Weights are stored ONCE per decision (`w`, aligned with the header dims)
 * because every candidate of one decision shares the same weight vector;
 * repeating them per candidate would double the file for no information.
 *
 * @param {Array<{hopKey:string, score:number, gated?:boolean, dimensions?:object}>} ranked
 *   candidates in final order (index 0 = the chosen hop)
 * @param {{now?:number, strategy?:string, taskKind?:string}} [opts]
 * @returns {null|object} null when there is nothing worth logging
 */
export function decisionEntry(ranked, opts = {}) {
  if (!Array.isArray(ranked)) return null
  const hops = ranked.filter(item =>
    item && typeof item.hopKey === 'string' && !item.hopKey.startsWith('__no_hop_'))
  if (hops.length === 0) return null
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const first = hops[0].dimensions ?? {}
  const weights = DECISION_DIMENSION_IDS.map(id => round4(first[id]?.weight ?? 0))
  const candidates = hops.map(item => {
    const dims = item.dimensions ?? {}
    const entry = {
      k: item.hopKey,
      s: round4(item.score),
      // Every dimension is written, including neutral no-evidence ones
      // (value 0.5, confidence 0): the production scorer iterates all of them,
      // so re-aggregating offline with different weights must see them too.
      d: DECISION_DIMENSION_IDS.map(id => {
        const dim = dims[id]
        if (!dim) return [0.5, 0]
        return [round4(dim.value), round4(dim.confidence)]
      }),
    }
    if (item.gated === true) entry.g = true
    return entry
  })
  const record = { t: now, c: candidates, w: weights }
  if (typeof opts.strategy === 'string' && opts.strategy) record.st = opts.strategy
  if (typeof opts.taskKind === 'string' && opts.taskKind) record.tk = opts.taskKind
  return record
}

/**
 * Best-effort, size-bounded JSONL writer.
 *
 * @param {object} [opts]
 * @param {string|(() => string)} [opts.dir] ledger directory (a function is
 *   re-read on every write so a hot `costDir` edit moves the log with it)
 * @param {number} [opts.maxBytes] rotate after this many bytes
 * @param {(error:Error) => void} [opts.onError]
 * @returns {{record:(entry:object|null)=>void, closeSync:()=>void, file:()=>string}}
 */
export function createDecisionLog({ dir, maxBytes = DECISION_LOG_MAX_BYTES, onError } = {}) {
  const dirOf = typeof dir === 'function' ? dir : () => dir
  const fileOf = () => join(dirOf() ?? '.', DECISION_LOG_FILE)
  const backupOf = () => join(dirOf() ?? '.', DECISION_LOG_BACKUP)
  const fail = error => { try { onError?.(error instanceof Error ? error : new Error(String(error))) } catch { /* never throw */ } }
  /** Cached size of the current file; undefined = needs a stat. */
  let bytes
  /** Directory the cached size belongs to: a hot costDir edit moves the log. */
  let bytesDir

  /**
   * Keep the file bounded: rotate once over budget. Best effort - a read-only
   * or vanished file must not stop the caller.
   */
  function prepare() {
    const dir = dirOf()
    if (dir !== bytesDir) {
      // New directory, new file: the old size would rotate or skip the header
      // on a file that is actually empty.
      bytesDir = dir
      bytes = undefined
    }
    if (bytes === undefined) {
      bytes = statSync(fileOf(), { throwIfNoEntry: false })?.size ?? 0
    }
    if (bytes >= maxBytes) {
      try { renameSync(fileOf(), backupOf()); bytes = 0 } catch { /* nothing to rotate */ }
    }
  }

  return {
    /**
     * Append one decision. SYNCHRONOUS on purpose: a decision happens once per
     * request plan (not once per attempt), the line is ~1-2 KB and the append
     * only touches the page cache - microseconds next to the request itself -
     * while sync writes make ordering, rotation and dispose deterministic.
     */
    record(entry) {
      if (!entry || typeof entry !== 'object') return
      let line
      try { line = JSON.stringify(entry) } catch { return }
      if (!line) return
      try {
        mkdirSync(dirOf(), { recursive: true })
        prepare()
        // A header only makes a fresh file self-describing; an existing file
        // (or a rotated one) already starts with one.
        const text = (bytes === 0 ? headerLine() + '\n' : '') + line + '\n'
        appendFileSync(fileOf(), text, 'utf8')
        bytes += Buffer.byteLength(text)
      } catch (error) {
        fail(error)
      }
    },
    /** Nothing is buffered; kept so dispose code has one shape for both writers. */
    closeSync() {},
    file: fileOf,
  }
}

/**
 * Parse a decision log. Header lines (anywhere: a second process sharing the
 * directory may append its own) update the dimension order; malformed lines
 * are skipped, never thrown on.
 *
 * @param {string} text
 * @returns {{t:number, strategy?:string, taskKind?:string, weights:number[],
 *   candidates:Array<{hopKey:string, score:number, gated:boolean,
 *   dimensions:Object<string,{value:number,confidence:number,weight:number}>}>}[]}
 */
export function parseDecisionLog(text) {
  const entries = []
  let dims = DECISION_DIMENSION_IDS
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue
    let parsed
    try { parsed = JSON.parse(line) } catch { continue }
    if (!parsed || typeof parsed !== 'object') continue
    if (parsed.v != null && Array.isArray(parsed.dims)) {
      dims = parsed.dims.filter(id => typeof id === 'string')
      continue
    }
    if (!Number.isFinite(parsed.t) || !Array.isArray(parsed.c) || parsed.c.length === 0) continue
    const weights = Array.isArray(parsed.w) ? parsed.w.map(Number) : []
    const candidates = []
    for (const cand of parsed.c) {
      if (!cand || typeof cand.k !== 'string' || !cand.k.startsWith('hop:')) continue
      const dimensions = {}
      const values = Array.isArray(cand.d) ? cand.d : []
      dims.forEach((id, index) => {
        const pair = values[index]
        if (!Array.isArray(pair) || pair.length < 2) return
        if (!Number.isFinite(pair[0]) || !Number.isFinite(pair[1])) return
        dimensions[id] = { value: pair[0], confidence: pair[1], weight: weights[index] ?? 0 }
      })
      candidates.push({
        hopKey: cand.k,
        score: Number.isFinite(cand.s) ? cand.s : 0,
        gated: cand.g === true,
        dimensions,
      })
    }
    if (candidates.length === 0) continue
    entries.push({
      t: parsed.t,
      ...(typeof parsed.st === 'string' ? { strategy: parsed.st } : {}),
      ...(typeof parsed.tk === 'string' ? { taskKind: parsed.tk } : {}),
      weights,
      candidates,
    })
  }
  entries.sort((a, b) => a.t - b.t)
  return entries
}

/**
 * Read and parse one decision log file. A missing file is an empty log, not an
 * error (the feature simply has not recorded anything yet).
 *
 * @param {string} file
 * @returns {ReturnType<typeof parseDecisionLog>}
 */
export function readDecisionLog(file) {
  try {
    return parseDecisionLog(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

export default {
  DECISION_LOG_FILE,
  DECISION_LOG_BACKUP,
  DECISION_LOG_VERSION,
  DECISION_LOG_MAX_BYTES,
  DECISION_DIMENSION_IDS,
  decisionEntry,
  createDecisionLog,
  parseDecisionLog,
  readDecisionLog,
}
