/**
 * Decision layer for the statistics-reset @Remote surface (resetPreview /
 * resetStats / resetStatus).
 *
 * Why a separate pure module: lib/remote.js top-level-awaits the Typert base
 * class, so it cannot be imported outside the Electron runtime - a behaviour
 * test on it is impossible by construction (see test/remote-surface.test.mjs).
 * The mapping rules (which mode maps to which level, what a preview reports,
 * what an L3 request does) therefore live here, importable and testable, while
 * lib/remote.js stays a thin forwarder over the injected directory and policy
 * readers.
 *
 * Hard invariants, inherited from the reset design doc:
 *   - a preview NEVER touches a file (it only reads the plan);
 *   - view mode only moves the stats-state marker (clearStats), L1 only drops
 *     the in-memory cost cache, L2 only archives shards outside the retention
 *     floor, and L3 is refused outright;
 *   - nothing here calls adapter.reconfigure / health / probe / ranking, so a
 *     reset can never change a decision input;
 *   - every returned payload is plain JSON: no Promise and no function crosses
 *     the wire (executeReset's eventPromise is awaited internally and never
 *     forwarded).
 */
import { normalizeResetPolicy, executeReset, readResetEvents, recordResetEvent, resetAuditEvent } from './stats-reset.js'
import { planArchive, archiveExpiredShards, retentionFloorDays } from './ledger-archive.js'

/** Levels the reset surface understands. */
export const RESET_LEVELS = Object.freeze(['L0', 'L1', 'L2', 'L3'])
/** Deepest level this surface executes: L3 deletion needs its own opt-in. */
export const MAX_SUPPORTED_LEVEL = 'L2'

/**
 * Explicit level for a request. view mode is L0 by definition; a reclaim
 * request defaults to L1 (cache only) so a caller that omits level can never
 * trigger the archiving path by accident.
 */
export function resolveRequestedLevel(mode, level) {
  if (mode === 'view') return 'L0'
  const raw = String(level ?? '').toUpperCase()
  return RESET_LEVELS.includes(raw) ? raw : 'L1'
}

function finite(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

/**
 * L2 plan: what archiving WOULD do, reported without touching a file.
 * Returns plain JSON; a read failure is reported as ok:false with the floor
 * still derived from the live evidence window, never as a silent empty plan.
 */
export function planReset(options = {}) {
  const policy = normalizeResetPolicy(options.policy)
  try {
    const plan = planArchive({
      dir: options.dir,
      now: options.now,
      maxBytes: finite(options.maxBytes),
      evidenceWindowDays: finite(options.evidenceWindowDays),
      floorDays: finite(options.floorDays),
      minAgeMs: finite(options.minAgeMs),
    })
    return {
      ok: true,
      mode: 'reclaim',
      level: 'L2',
      dryRun: true,
      // G1 visible on the wire: the floor that actually governed this plan.
      floorDays: plan.floorDays,
      files: plan.eligible,
      skipped: plan.skipped,
      eligibleFiles: plan.eligible.length,
      bytes: plan.bytesEligible,
      records: plan.recordsEligible,
      policy,
    }
  } catch (error) {
    return {
      ok: false,
      mode: 'reclaim',
      level: 'L2',
      dryRun: true,
      floorDays: retentionFloorDays(options.evidenceWindowDays),
      files: [],
      skipped: [],
      eligibleFiles: 0,
      bytes: 0,
      records: 0,
      policy,
      error: String(error?.message ?? error),
    }
  }
}

/**
 * Execute (or preview) one reset request.
 *
 * level mapping: view -> L0 (marker only), reclaim+L1 -> cache clear,
 * reclaim+L2 -> shard archiving, reclaim+L3 -> refused (not degraded).
 * clearStats is injected so this module never writes the marker itself.
 */
export async function runReset(options = {}) {
  const policy = normalizeResetPolicy(options.policy)
  const mode = options.mode === 'reclaim' ? 'reclaim' : 'view'
  const requestedLevel = resolveRequestedLevel(mode, options.level)
  const dryRun = options.dryRun === true
  const reason = typeof options.reason === 'string' && options.reason ? options.reason : 'manual'

  // L3 deletes archived shards: not implemented, and it needs an explicit user
  // opt-in that does not exist yet. Refuse instead of degrading - a silent
  // downgrade would let a UI promise a deletion it never performs.
  if (requestedLevel === 'L3') {
    // Every level is audited, including a refusal: statusOf() reads only this
    // file, and the doc requires an independent audit line per reset request.
    await recordResetEvent(options.dir, resetAuditEvent({
      status: 'rejected',
      reason,
      requestedLevel,
      effectiveLevel: null,
      errorCode: 'L3_NOT_SUPPORTED',
      error: 'L3 deletion is not implemented; use L2 archiving',
    }))
    return {
      ok: false,
      status: 'rejected',
      mode: 'reclaim',
      level: null,
      requestedLevel,
      errorCode: 'L3_NOT_SUPPORTED',
      message: 'L3 deletion is not implemented; use L2 archiving',
    }
  }

  if (requestedLevel === 'L0') {
    // Restart counting: the ledger is never touched, only the start marker.
    let result = { ok: false, since: null }
    try { result = options.clearStats?.() ?? result } catch { /* marker write is best effort */ }
    await recordResetEvent(options.dir, resetAuditEvent({
      status: dryRun ? 'preview' : (result?.ok === false ? 'failed' : 'completed'),
      reason,
      requestedLevel,
      effectiveLevel: 'L0',
      scope: 'stats-view',
      retentionFloorDays: finite(options.floorDays),
      errorCode: result?.ok === false ? 'EXECUTE_FAILED' : null,
    }))
    return { ...result, mode: 'view', level: 'L0', requestedLevel, dryRun }
  }

  if (requestedLevel === 'L2') {
    const archived = archiveExpiredShards({
      dir: options.dir,
      dryRun,
      now: options.now,
      maxBytes: finite(options.maxBytes),
      evidenceWindowDays: finite(options.evidenceWindowDays),
      floorDays: finite(options.floorDays),
      minAgeMs: finite(options.minAgeMs),
    })
    await recordResetEvent(options.dir, resetAuditEvent({
      status: dryRun ? 'preview' : (archived.ok ? 'completed' : 'failed'),
      reason,
      requestedLevel,
      effectiveLevel: 'L2',
      scope: 'ledger-shards',
      retentionFloorDays: archived.floorDays,
      affectedFiles: archived.filesAffected,
      bytesReclaimed: archived.bytesReclaimed,
      recordsAffected: archived.recordsArchived,
      errorCode: archived.ok ? null : 'ARCHIVE_FAILED',
    }))
    return {
      ok: archived.ok,
      status: dryRun ? 'preview' : 'completed',
      mode: 'reclaim',
      level: 'L2',
      requestedLevel,
      dryRun,
      floorDays: archived.floorDays,
      files: archived.archived,
      failed: archived.failed,
      filesAffected: archived.filesAffected,
      bytesReclaimed: archived.bytesReclaimed,
      recordsArchived: archived.recordsArchived,
      policy,
      reason,
    }
  }

  // L1: in-memory cost view cache only. Await the audit line so a subsequent
  // statusOf() sees it on disk; the Promise itself never crosses the wire.
  const executed = executeReset({
    level: 'L1',
    dryRun,
    dir: options.dir,
    reason,
    policy,
    retentionFloorDays: finite(options.floorDays) ?? null,
  })
  try { await executed.eventPromise } catch { /* audit failure is already reported */ }
  return {
    ok: executed.ok,
    status: executed.status,
    mode: 'reclaim',
    level: executed.level,
    requestedLevel,
    dryRun,
    actions: executed.actions,
    clearedEntries: executed.clearedEntries ?? 0,
    filesAffected: executed.filesAffected,
    bytesReclaimed: executed.bytesReclaimed,
    recordsAffected: executed.recordsAffected,
    ledgerTouched: executed.ledgerTouched,
    decisionTouched: executed.decisionTouched,
    error: executed.error ?? null,
    event: executed.event ?? null,
  }
}

/**
 * Latest audit event plus the policy that governs the next run. Read-only.
 */
export function statusOf(options = {}) {
  const policy = normalizeResetPolicy(options.policy)
  let events = []
  try { events = readResetEvents(options.dir, { limit: finite(options.limit) ?? 20 }) } catch { events = [] }
  const latest = events.length > 0 ? events[events.length - 1] : (options.lastResult ?? null)
  return { ok: true, policy, events, latest }
}

export default {
  RESET_LEVELS,
  MAX_SUPPORTED_LEVEL,
  resolveRequestedLevel,
  planReset,
  runReset,
  statusOf,
}
