/**
 * Config schema for dsh-smart-provider.
 *
 * Loads @deepseek-ai/schemastery through a manifest anchor on real disk, the
 * same way dsh-bifrost-watch/schema.js does — a bare import from a symlinked
 * workspace bundle fails with ERR_MODULE_NOT_FOUND.
 */

import { loadDshPackageAsync } from './lib/dsh.js'

/**
 * schemastery is resolved through the SAME manifest anchors as every other DSH
 * package this bundle loads (lib/dsh.js). Keeping one anchor list means
 * schema.js cannot drift back to a stale hard-coded install path, and a linked
 * workspace bundle works in any profile — not only the one that happens to ship
 * the package as a direct dependency.
 */
async function loadSchemastery() {
  const loaded = await loadDshPackageAsync('@deepseek-ai/schemastery')
  for (const candidate of [loaded, loaded?.default]) {
    if (candidate && typeof candidate.object === 'function') return candidate
  }
  throw new Error('dsh-smart-provider: @deepseek-ai/schemastery resolved without a usable object() builder')
}

// Top-level await: Config must be fully built before the Host evaluates this
// module, otherwise plugin activation races ahead of the schema (Node 24
// ERR_REQUIRE_ESM_RACE_CONDITION). Mirrors dsh-quick-phrases/index.js.
const z = await loadSchemastery()

export const Config = z.object({
  /** Switch chains; each key is an outer model id, each hop {provider, model}. */
  chains: z.any().default(undefined).volatile(),
  /** Models omitted from automatic discovery; legacy chains remain authoritative. */
  excludedModels: z.any().default(undefined).volatile(),
  /**
   * Account pool: an array of {id, provider(route), credentialRef, models[]}.
   * Multiple accounts of one model enable account-level failover + cooldown.
   * When absent/empty, behavior is byte-for-byte the legacy per-hop chain.
   */
  accounts: z.any().default(undefined).volatile(),
  /**
   * Account ranking config (see lib/ranking.js §8). Volatile so the settings
   * page can edit it and changes take effect without a restart.
   */
  ranking: z.any().default(undefined).volatile(),
  /**
   * Account/model health controls (see lib/health-setup.js). Volatile so the
   * settings page can discover and edit it without a restart. Declaration only:
   * parsing semantics (the four opt-out shapes) stay in health-setup.js.
   */
  health: z.any().default(undefined).volatile(),
  /**
   * P2 two-layer routing (default ON with the cost-first preset; explicitly
   * disableable). Nested under ranking by convention: ranking.routing =
   * {enabled, strategy, tierPolicy, weights, positionOverrides, tierLimit}.
   * Kept in the same volatile object so the settings page can edit it without
   * a restart. Absent = DEFAULT_RANKING_CONFIG.routing (enabled:true,
   * cost-first, .7/.05/.1/.15); explicit enabled:false = byte-for-byte legacy.
   */
  routing: z.any().default(undefined).volatile(),
  /**
   * 新建会话默认思考强度：auto=按虚拟模型与任务内容动态决定；手动档覆盖自动判断
   * (SPEC §7). Manual ids are the host ReasoningEffortId values; strength is a
   * standalone config key, no longer carried by a model-id suffix. Volatile so
   * the settings page can change it without a restart.
   */
  defaultEffort: z.union([
    z.const('auto'),
    z.const('off'),
    z.const('low'),
    z.const('medium'),
    z.const('high'),
    z.const('max'),
  ]).default('auto').volatile(),
  /** Enable the JSONL cost meter (volatile: editable without restart). */
  costEnabled: z.boolean().default(true).volatile(),
  /** Output directory for cost.jsonl; empty = ~/.dsh/smart-provider. */
  costDir: z.string().default('').volatile(),
  /**
   * Statistics reset policy. Volatile so settings can edit it without restart.
   * Auto defaults to ON but caps at L1 in P0; L2/L3 require explicit opt-in.
   */
  statsReset: z.any().default(undefined).volatile(),
  costBatchSize: z.number().default(16),
  costFlushIntervalMs: z.number().default(2000),
  /**
   * Conversation cost-pill controls (CF-2/CF-3). Volatile so the settings page
   * toggles them without restart. The statistics start marker is NOT a config
   * key: clearStats() persists it in stats-state.json next to cost.jsonl.
   */
  costPillEnabled: z.boolean().default(false).volatile(),
  costPillPosition: z.string().default('conversation.input.right').volatile(),
  costPillRefreshMs: z.number().default(60000).volatile(),
  /**
   * Conversation model picker: when true, the composer and /model dropdowns
   * list only this plugin's `smart` provider. Other providers stay configured
   * and keep participating in routing, chains and cost accounting; this setting
   * filters the picker only. Volatile so the settings page toggles it without a
   * restart. Default off.
   */
  hideOtherProviders: z.boolean().default(false).volatile(),
  /**
   * P0-1: per-attempt request timeout (ms). A bare number applies to every
   * call (default 30_000); an object {default, interactive, background} allows
   * per-tier overrides (interactive 15_000 / background 120_000 recommended).
   * Volatile so settings can change it without restart. Any absent/invalid
   * value keeps the conservative default; see lib/adapter.js #timeoutFor.
   */
  timeoutMs: z.any().default(30_000).volatile(),
  /**
   * Last-resort fallback budget: how many discovered routes one request may
   * try after the configured chain is exhausted. The real 2026-11-30 ledger
   * shows two uncapped rounds walking 298/304 routes (~58s) for a single
   * context-limit rejection; 32 keeps the useful breadth while bounding that
   * wait. Volatile so the settings page can tune it without a restart.
   */
  fallbackMaxAttempts: z.number().default(32).volatile(),
  /**
   * Wall-clock budget for the last-resort fallback round (ms). The attempt cap
   * bounds HOW MANY routes are tried, not how long the user waits: with the
   * default 30s per-attempt timeout, 32 attempts can burn ~16 minutes when the
   * upstream is hung (the ledger has 300s TIMEOUT tails). The clock starts at
   * the FIRST fallback attempt; once the budget is reached the round stops and
   * keeps the last failure. Invalid/zero falls back to 60s (never "disabled").
   * Volatile so the settings page can tune it without a restart.
   */
  fallbackBudgetMs: z.number().default(60_000).volatile(),
})
