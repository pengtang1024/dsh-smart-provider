/**
 * Canonical ledger (cost.jsonl) field names — single source for the JSONL
 * contract between the writer (lib/cost-meter.js) and every reader
 * (lib/cost-stats.js, lib/ranking.js, lib/health-persistence.js, index.js,
 * lib/account-health.js).
 *
 * Why: the field names used to be repeated as string literals on both sides.
 * Renaming a column silently produced rows no reader could match, with no
 * compile-time or test signal. Writers/readers now reference these constants.
 *
 * Pure module: no imports, no I/O, frozen exports.
 */

/** Every field this build may write, keyed by a stable symbol-like constant. */
export const LEDGER_FIELDS = Object.freeze({
  TIMESTAMP: 'timestamp',
  OUTER_MODEL: 'outer_model',
  ACTUAL_PROVIDER: 'actual_provider',
  ACTUAL_MODEL: 'actual_model',
  ACCOUNT_ID: 'account_id',
  INPUT_TOKENS: 'input_tokens',
  OUTPUT_TOKENS: 'output_tokens',
  ESTIMATED_COST_USD: 'estimated_cost_usd',
  HOP_INDEX: 'hop_index',
  FAILURE_CODE: 'failure_code',
  FAILURE_MESSAGE: 'failure_message',
  TIMEOUT_TRUNCATED: 'timeout_truncated',
  CACHE_READ_TOKENS: 'cache_read_tokens',
  CACHE_WRITE_TOKENS: 'cache_write_tokens',
  USAGE_COMPLETE: 'usage_complete',
  PRICE_KNOWN: 'price_known',
  STARTED_AT: 'started_at',
  FIRST_TOKEN_AT: 'first_token_at',
  FINISHED_AT: 'finished_at',
  TTFT_MS: 'ttft_ms',
  DURATION_MS: 'duration_ms',
  TOKENS_PER_SECOND: 'tokens_per_second',
  REQUEST_ID: 'request_id',
  ATTEMPT_INDEX: 'attempt_index',
  RETRY_AFTER_MS: 'retry_after_ms',
  COOLDOWN_UNTIL_MS: 'cooldown_until_ms',
  // Task classification of the REQUEST (classifyTask result), never its
  // content: only the enum + the signal tags (image/tools/longctx/...).
  TASK_KIND: 'task_kind',
  TASK_SIGNALS: 'task_signals',
  SEQ: 'seq',
})

/**
 * Fields every row this build writes carries; the writer's partial-record
 * filter rejects a record missing any of them.
 */
export const REQUIRED_LEDGER_FIELDS = Object.freeze([
  LEDGER_FIELDS.TIMESTAMP,
  LEDGER_FIELDS.OUTER_MODEL,
  LEDGER_FIELDS.ACTUAL_PROVIDER,
  LEDGER_FIELDS.ACTUAL_MODEL,
  LEDGER_FIELDS.INPUT_TOKENS,
  LEDGER_FIELDS.OUTPUT_TOKENS,
  LEDGER_FIELDS.ESTIMATED_COST_USD,
  LEDGER_FIELDS.HOP_INDEX,
  LEDGER_FIELDS.FAILURE_CODE,
  LEDGER_FIELDS.FAILURE_MESSAGE,
])

/** Failure-only / dimensional fields omitted when absent (readers tolerate absence). */
export const OPTIONAL_LEDGER_FIELDS = Object.freeze([
  LEDGER_FIELDS.ATTEMPT_INDEX,
  LEDGER_FIELDS.RETRY_AFTER_MS,
  LEDGER_FIELDS.COOLDOWN_UNTIL_MS,
  LEDGER_FIELDS.TASK_KIND,
  LEDGER_FIELDS.TASK_SIGNALS,
])
