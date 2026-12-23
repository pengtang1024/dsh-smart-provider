/**
 * Statistics reset policy and executor (P0: L1 only).
 *
 * This module owns the SUGGESTION and the L1 EXECUTION of a statistics reset.
 * It never writes routing, capability, health, pricing or probe state.
 *
 * Hard invariant (decision neutrality), enforced by construction:
 *   - No call to adapter.reconfigure / health / probe / hopEvidence.
 *   - No mutation of chains, accounts, ranking, pricing, free policy.
 *   - No mutation of cost*.jsonl content: P0 deletes and rewrites no ledger file.
 *   - The only reclaimable resource in P0 is the in-memory cost view cache.
 *
 * Audit trail: one JSON line per evaluation in `reset-events.jsonl` next to the
 * ledger. That name is NOT a ledger file (lib/ledger-shard.js only accepts
 * `cost.jsonl` and `cost-YYYYMMDD.jsonl`), so statistics readers, the window
 * snapshot and shard listings never see it - the audit and the evidence stay
 * physically separate. It is a bounded append-only side file, never the ledger.
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { clearCostStatsCache, costStatsCacheSize } from './cost-stats.js'

export const RESET_EVENTS_NAME = 'reset-events.jsonl'
/** Bumped whenever the event schema or the executed scope changes. */
export const POLICY_VERSION = 'p0-l1-1'

export const DEFAULT_RESET_POLICY = Object.freeze({
  auto: Object.freeze({
    enabled: true,
    maxLevel: 'L1',
    cooldownMs: 6 * 60 * 60 * 1000,
    requireIdle: true,
  }),
  triggers: Object.freeze({
    ageDays: 30,
    totalBytes: 512 * 1024 * 1024,
    recordCount: 2_000_000,
    shardBytes: 64 * 1024 * 1024,
    freeDiskBytes: 2 * 1024 * 1024 * 1024,
    cacheBytes: 64 * 1024 * 1024,
  }),
  retention: Object.freeze({
    archiveBeforeDelete: true,
    deleteAfterArchiveDays: null,
    keepAudit: true,
  }),
  execution: Object.freeze({
    dryRun: false,
    deferWhileBusy: true,
    maxBytesPerRun: null,
  }),
  notify: Object.freeze({
    onSuggested: true,
    onCompleted: true,
    onFailed: true,
  }),
})

const LEVEL_ORDER = Object.freeze({ L0: 0, L1: 1, L2: 2, L3: 3 })
const LEVEL_LABEL = Object.freeze({
  L0: 'view',
  L1: 'cache',
  L2: 'archive',
  L3: 'delete',
})
/** P0 implements exactly this much: the read cache. */
const P0_LEVEL = 'L1'

export function normalizeResetPolicy(raw) {
  const input = isPlainObject(raw) ? raw : {}
  const auto = isPlainObject(input.auto) ? input.auto : {}
  const triggers = isPlainObject(input.triggers) ? input.triggers : {}
  const retention = isPlainObject(input.retention) ? input.retention : {}
  const execution = isPlainObject(input.execution) ? input.execution : {}
  const notify = isPlainObject(input.notify) ? input.notify : {}

  const maxLevel = Object.hasOwn(LEVEL_ORDER, String(auto.maxLevel ?? '').toUpperCase())
    ? String(auto.maxLevel).toUpperCase()
    : DEFAULT_RESET_POLICY.auto.maxLevel

  return {
    auto: {
      // Default ON is the user decision; only an explicit boolean false opts out.
      enabled: typeof auto.enabled === 'boolean' ? auto.enabled : DEFAULT_RESET_POLICY.auto.enabled,
      maxLevel,
      cooldownMs: finitePositive(auto.cooldownMs, DEFAULT_RESET_POLICY.auto.cooldownMs),
      requireIdle: typeof auto.requireIdle === 'boolean' ? auto.requireIdle : DEFAULT_RESET_POLICY.auto.requireIdle,
    },
    triggers: {
      ageDays: finitePositiveOrNull(triggers.ageDays, DEFAULT_RESET_POLICY.triggers.ageDays),
      totalBytes: finitePositiveOrNull(triggers.totalBytes, DEFAULT_RESET_POLICY.triggers.totalBytes),
      recordCount: finitePositiveOrNull(triggers.recordCount, DEFAULT_RESET_POLICY.triggers.recordCount),
      shardBytes: finitePositiveOrNull(triggers.shardBytes, DEFAULT_RESET_POLICY.triggers.shardBytes),
      freeDiskBytes: finitePositiveOrNull(triggers.freeDiskBytes, DEFAULT_RESET_POLICY.triggers.freeDiskBytes),
      cacheBytes: finitePositiveOrNull(triggers.cacheBytes, DEFAULT_RESET_POLICY.triggers.cacheBytes),
    },
    retention: {
      archiveBeforeDelete: typeof retention.archiveBeforeDelete === 'boolean'
        ? retention.archiveBeforeDelete
        : DEFAULT_RESET_POLICY.retention.archiveBeforeDelete,
      deleteAfterArchiveDays: finitePositiveOrNull(retention.deleteAfterArchiveDays, null),
      keepAudit: typeof retention.keepAudit === 'boolean' ? retention.keepAudit : DEFAULT_RESET_POLICY.retention.keepAudit,
    },
    execution: {
      dryRun: typeof execution.dryRun === 'boolean' ? execution.dryRun : DEFAULT_RESET_POLICY.execution.dryRun,
      deferWhileBusy: typeof execution.deferWhileBusy === 'boolean' ? execution.deferWhileBusy : DEFAULT_RESET_POLICY.execution.deferWhileBusy,
      maxBytesPerRun: finitePositiveOrNull(execution.maxBytesPerRun, null),
    },
    notify: {
      onSuggested: typeof notify.onSuggested === 'boolean' ? notify.onSuggested : DEFAULT_RESET_POLICY.notify.onSuggested,
      onCompleted: typeof notify.onCompleted === 'boolean' ? notify.onCompleted : DEFAULT_RESET_POLICY.notify.onCompleted,
      onFailed: typeof notify.onFailed === 'boolean' ? notify.onFailed : DEFAULT_RESET_POLICY.notify.onFailed,
    },
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function finitePositive(value, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return n
}

function finitePositiveOrNull(value, fallback) {
  if (value === null) return null
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return n
}

/** Cap a requested level by the policy's ceiling (never raises it). */
export function effectiveMaxLevel(policy, requestedLevel) {
  const normalized = normalizeResetPolicy(policy)
  const requested = Object.hasOwn(LEVEL_ORDER, String(requestedLevel ?? '').toUpperCase())
    ? String(requestedLevel).toUpperCase()
    : P0_LEVEL
  return LEVEL_ORDER[requested] <= LEVEL_ORDER[normalized.auto.maxLevel]
    ? requested
    : normalized.auto.maxLevel
}

export function levelName(level) {
  return LEVEL_LABEL[String(level ?? '').toUpperCase()] ?? LEVEL_LABEL.L1
}

/**
 * Ledger-size trigger evaluation. Pure: no I/O, no mutation.
 *
 * These six dimensions describe the ON-DISK evidence (age / bytes / records /
 * shard / free disk) plus the read cache. They are the vocabulary the L2/L3
 * phases consume; P0 only records them and never acts on the disk ones, so a
 * satisfied `size` trigger can never be read as "we reclaimed space".
 *
 * @returns {string[]} satisfied trigger ids
 */
export function evaluateTriggers(policy, stats = {}) {
  const p = normalizeResetPolicy(policy)
  const out = []
  if (finitePositive(stats.ageMs, 0) > 0 && finitePositive(p.triggers.ageDays, 0) > 0
      && stats.ageMs >= p.triggers.ageDays * 86_400_000) out.push('age')
  if (finitePositive(stats.totalBytes, 0) > 0 && finitePositive(p.triggers.totalBytes, 0) > 0
      && stats.totalBytes >= p.triggers.totalBytes) out.push('size')
  if (finitePositive(stats.recordCount, 0) > 0 && finitePositive(p.triggers.recordCount, 0) > 0
      && stats.recordCount >= p.triggers.recordCount) out.push('records')
  if (finitePositive(stats.shardBytes, 0) > 0 && finitePositive(p.triggers.shardBytes, 0) > 0
      && stats.shardBytes >= p.triggers.shardBytes) out.push('shard')
  if (finitePositive(stats.freeDiskBytes, Infinity) < Infinity
      && finitePositive(p.triggers.freeDiskBytes, 0) > 0
      && stats.freeDiskBytes <= p.triggers.freeDiskBytes) out.push('disk')
  if (finitePositive(stats.cacheBytes, 0) > 0 && finitePositive(p.triggers.cacheBytes, 0) > 0
      && stats.cacheBytes >= p.triggers.cacheBytes) out.push('cache')
  return out
}

/**
 * Automatic-reset decision. Pure: the caller supplies the clock and the last
 * run instant, so the same inputs always decide the same way.
 *
 * P0 rule: the ONLY thing L1 can reclaim is the in-memory cost view cache, so
 * the only admissible trigger is "the cache currently holds entries". A size /
 * age / disk trigger is recorded but never spent on a cache clear — clearing a
 * cache because the ledger is large would report reclaim work that did not
 * happen, and the disk triggers belong to L2/L3, which P0 does not implement.
 *
 * @param {object} policy raw or normalized reset policy
 * @param {{cacheEntries?:number, now?:number, lastResetAt?:number|null, busy?:boolean}} stats
 * @returns {{run:boolean, reasons:string[], requestedLevel:string, effectiveLevel:string, triggerTypes:string[]}}
 */
export function shouldAutoReset(policy, stats = {}) {
  const p = normalizeResetPolicy(policy)
  const now = Number.isFinite(stats.now) ? stats.now : Date.now()
  const lastResetAt = Number.isFinite(stats.lastResetAt) ? stats.lastResetAt : null
  const cacheEntries = finitePositive(stats.cacheEntries, 0)
  const requestedLevel = P0_LEVEL
  const effectiveLevel = effectiveMaxLevel(p, requestedLevel)
  const deny = reason => ({ run: false, reasons: [reason], requestedLevel, effectiveLevel, triggerTypes: [] })

  if (!p.auto.enabled) return deny('auto-disabled')
  if (effectiveLevel !== P0_LEVEL) return deny('level-not-implemented')
  if (p.execution.dryRun) return deny('dry-run')
  // requireIdle is honoured by the CALLER, which owns the in-flight knowledge.
  if (p.auto.requireIdle && stats.busy === true) return deny('busy')
  if (lastResetAt !== null && now - lastResetAt < p.auto.cooldownMs) return deny('cooldown')
  if (cacheEntries <= 0) return deny('empty-cache')
  return { run: true, reasons: ['cache-non-empty'], requestedLevel, effectiveLevel, triggerTypes: ['cache'] }
}

/**
 * P0 executor: L0 reports intent, L1 clears the cost view cache.
 * L2 (archive) and L3 (delete) are deliberately absent: a caller that asks for
 * them gets the L1 action and an event that says so, never a file deletion.
 *
 * Returns a structured result and never throws. `eventPromise` resolves once the
 * audit line is on disk (or after a recorded failure); callers may ignore it,
 * but a test or an explicit flush can await it.
 */
/**
 * One audit line in the wire shape statusOf() reads. Single source for every
 * reset level (L0/L1/L2/L3), so a level handled outside executeReset cannot
 * invent its own field names.
 */
export function resetAuditEvent(fields = {}) {
  return {
    event_id: randomUUID(),
    timestamp: fields.timestamp ?? new Date().toISOString(),
    policy_version: POLICY_VERSION,
    status: fields.status ?? 'completed',
    reason: fields.reason ?? 'manual',
    trigger_types: Array.isArray(fields.triggerTypes) ? [...fields.triggerTypes] : [],
    requested_level: fields.requestedLevel ?? null,
    effective_level: fields.effectiveLevel ?? null,
    retention_floor_days: Number.isFinite(fields.retentionFloorDays) ? fields.retentionFloorDays : null,
    scope: fields.scope ?? null,
    affected_files: Number(fields.affectedFiles) || 0,
    bytes_reclaimed: Number(fields.bytesReclaimed) || 0,
    records_affected: Number(fields.recordsAffected) || 0,
    cleared_entries: Number(fields.clearedEntries) || 0,
    duration_ms: Number(fields.durationMs) || 0,
    error_code: fields.errorCode ?? null,
    error: fields.error ?? null,
  }
}

export function executeReset(options = {}) {
  const {
    level = P0_LEVEL,
    dryRun = false,
    dir,
    reason = 'manual',
    triggerTypes = [],
    policy,
    busy = false,
    retentionFloorDays = null,
    now = () => new Date(),
    onWarn,
  } = options
  const started = safeDate(now)
  const startedAt = started.toISOString()
  const startedMs = started.getTime()
  const requestedLevel = Object.hasOwn(LEVEL_ORDER, String(level ?? '').toUpperCase())
    ? String(level).toUpperCase()
    : P0_LEVEL
  const normalizedPolicy = normalizeResetPolicy(policy)
  const capped = effectiveMaxLevel(normalizedPolicy, requestedLevel)
  // P0 has no L2/L3 implementation: anything above L1 degrades to L1 here and
  // reports the requested level separately so the audit cannot over-claim.
  const effective = capped === 'L0' ? 'L0' : P0_LEVEL
  const outcome = {
    ok: true,
    level: effective,
    requestedLevel,
    dryRun: Boolean(dryRun),
    startedAt,
    actions: effective === 'L0' ? ['move-stats-since'] : ['clear-cost-stats-cache'],
    bytesReclaimed: 0,
    filesAffected: 0,
    recordsAffected: 0,
    ledgerTouched: false,
    decisionTouched: false,
    status: dryRun ? 'preview' : 'completed',
    reason,
    triggerTypes: Array.isArray(triggerTypes) ? [...triggerTypes] : [],
    busy: busy === true,
  }

  if (effective === P0_LEVEL && !dryRun) {
    // L1: drop the in-memory result cache only. No ledger row, offset, marker
    // or file is read or written by this path.
    try {
      const cleared = costStatsCacheSize()
      clearCostStatsCache()
      outcome.clearedEntries = cleared
    } catch (error) {
      outcome.ok = false
      outcome.status = 'failed'
      outcome.error = String(error?.message ?? error)
    }
  }

  const event = resetAuditEvent({
    timestamp: startedAt,
    status: outcome.status,
    reason,
    triggerTypes: outcome.triggerTypes,
    requestedLevel,
    effectiveLevel: effective,
    retentionFloorDays,
    scope: effective === 'L0' ? 'stats-view' : 'cost-read-cache',
    clearedEntries: outcome.clearedEntries ?? 0,
    durationMs: Math.max(0, safeDate(now).getTime() - startedMs),
    errorCode: outcome.ok ? null : 'EXECUTE_FAILED',
    error: outcome.ok ? null : outcome.error,
  })
  outcome.event = event
  outcome.eventPromise = recordResetEvent(dir, event, onWarn)
  return outcome
}

function safeDate(now) {
  const candidate = typeof now === 'function' ? now() : now
  const at = candidate instanceof Date ? candidate.getTime() : Date.parse(String(candidate))
  return new Date(Number.isFinite(at) ? at : Date.now())
}

/**
 * Append one audit line. Best effort by design: a full disk or a read-only home
 * must never turn a statistics decision into a request failure, so this NEVER
 * rejects. Failures surface through `onWarn` and through the returned value.
 * @returns {Promise<boolean>} true when the line reached the file
 */
export function recordResetEvent(dir, event, onWarn) {
  if (typeof dir !== 'string' || !dir) return Promise.resolve(false)
  const line = `${JSON.stringify(event)}\n`
  return mkdir(dir, { recursive: true })
    .then(() => appendFile(join(dir, RESET_EVENTS_NAME), line, 'utf8'))
    .then(() => true)
    .catch(error => {
      // Recorded, not swallowed: the caller decides whether to surface it.
      try { onWarn?.(`dsh-smart-provider: reset event not recorded: ${error?.message ?? error}`) } catch { /* warn hook is best effort */ }
      return false
    })
}

/**
 * Bounded tail read of the audit trail, newest last. Corrupt lines are skipped
 * (a truncated append must not hide the rest). Missing file -> [].
 * @param {string} dir ledger directory
 * @param {{limit?:number}} [opts]
 * @returns {object[]}
 */
/** Bytes read from the tail of the audit file; enough for the 500-event cap. */
const TAIL_READ_BYTES = 256 * 1024

export function readResetEvents(dir, opts = {}) {
  if (typeof dir !== 'string' || !dir) return []
  const file = join(dir, RESET_EVENTS_NAME)
  if (!existsSync(file)) return []
  const limit = Math.min(500, Math.max(1, Math.floor(finitePositive(opts?.limit, 50))))
  let text = ''
  try {
    // Bounded tail read: the audit file is append-only and grows for the life
    // of the install, so only the last window is ever needed.
    const size = statSync(file).size
    if (size > TAIL_READ_BYTES) {
      const fd = openSync(file, 'r')
      try {
        const buffer = Buffer.alloc(TAIL_READ_BYTES)
        const read = readSync(fd, buffer, 0, TAIL_READ_BYTES, size - TAIL_READ_BYTES)
        text = buffer.subarray(0, read).toString('utf8')
        // The window starts mid-line: drop that partial line.
        const firstNewline = text.indexOf('\n')
        text = firstNewline === -1 ? '' : text.slice(firstNewline + 1)
      } finally { closeSync(fd) }
    } else {
      text = readFileSync(file, 'utf8')
    }
  } catch { return [] }
  const lines = text.split('\n').filter(line => line.trim())
  const tail = lines.slice(-limit)
  const events = []
  for (const line of tail) {
    try {
      const parsed = JSON.parse(line)
      if (isPlainObject(parsed)) events.push(parsed)
    } catch { /* corrupt audit line: skip, keep the rest */ }
  }
  return events
}

export default {
  DEFAULT_RESET_POLICY,
  POLICY_VERSION,
  RESET_EVENTS_NAME,
  normalizeResetPolicy,
  effectiveMaxLevel,
  levelName,
  evaluateTriggers,
  shouldAutoReset,
  executeReset,
  recordResetEvent,
  readResetEvents,
}
