/**
 * dsh-smart-provider — Web Client settings section.
 *
 * Registers a `settings.section` ("Smart 智能路由") with a minimal first
 * screen, a stats detail view and five detail-setting groups: ranking /
 * routing / chains / accounts / advanced.
 *
 * Hard UI rules (dsh-doc practices.md §UI):
 *   - no iframe, no require('@deepseek-ai/dsh-client-ui-primitives')
 *   - only --dsw-alias-* theme tokens for colors
 *   - defensive against missing/empty data (a throwing component blanks the slot)
 *   - never append to document.body
 *
 * Data channels (2026-11-23 direction fix): this client deliberately uses NO
 * command channel. ctx.commands.register() registers SLASH commands (agent-
 * facing, needs an agent), not a remote data API — calling them from the
 * settings page with no agent never worked in a real browser. All data now
 * comes from: (1) STATIC_* constants embedded below, (2) configForms snapshot,
 * (3) runtime status is not queried — the UI states only configured facts.
 */

window.__ModuleLoader__.load({
  // Must equal the scoped package name: client-modules matches the boot graph
  // entry id (the package name) against factory ids registered here. A bare
  // `dsh-smart-provider` loads the bundle but never registers the expected id,
  // producing "loaded without registering ... via __ModuleLoader__.load".
  id: '@pengtang1024/dsh-smart-provider',
  factory: require => {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef, useReducer } = React

    const NS = 'settings.smart-provider'
    const ENTRY = 'smart-provider'
    // 与 package.json 的 version 保持同步（浏览器模块无法 require package.json，
    // 故按本项目 STATIC_* 惯例内联）。改版本时两处都要更新。
    const PLUGIN_VERSION = '3.7.11'

    // Generated custom-route candidate lists must live inside the factory:
    // HMR re-evaluates the module, so top-level consts here would throw
    // "Identifier 'CUSTOM_PROVIDERS' has already been declared" and take the
    // whole settings/pill namespace down. The marker-delimited block below is
    // the generator's canonical slot (see scripts/gen-custom-routes.mjs).
    // >>> custom-routes:candidates >>>
const CUSTOM_PROVIDERS = [];
const CUSTOM_MODELS = [];
// <<< custom-routes:candidates <<<

    // ---- NF3: free-signal weak-signal contract (inline mirror of lib/free-policy.js) --------
    // Browser modules cannot import lib/, so this mirror must stay in lockstep with
    // the Host policy. Rule version is shared verbatim; free-verify (task-26)
    // compares FREE_POLICY_VECTORS + this function against the Host copy.
    const FREE_SIGNAL_RULE_VERSION = 'free-signal-v2'
    // v2.28.2: 20+ 零成本样本（confirmedFree）不再判免费，浏览器镜像同步删除该分支。
    // 2026-12-12: 名称弱信号只认模型名/显示名；provider/group 名信任度最低，剔除。
    // Vectors mirror lib/free-policy.js FREE_POLICY_VECTORS verbatim; free-verify
    // (task-26) compares the two exports. Only {name,input,expected:{free,level}}
    // is checked — evidence/source wording may differ between Host and client.
    const FREE_POLICY_VECTORS = Object.freeze([
      { name: 'name-free', input: { provider: 'x-opencode-free', model: 'hy4-flash-free' }, expected: { free: true, level: 'weak' } },
      { name: 'multiplier-zero', input: { model: 'm', multiplier: 0 }, expected: { free: true, level: 'declared' } },
      { name: 'price-multiplier-zero-alias', input: { model: 'm', priceMultiplier: 0 }, expected: { free: true, level: 'declared' } },
      { name: 'multiplier-string-zero', input: { model: 'm', multiplier: '0' }, expected: { free: false, level: 'none' } },
      { name: 'multiplier-null', input: { model: 'm', multiplier: null }, expected: { free: false, level: 'none' } },
      { name: 'multiplier-missing', input: { model: 'm' }, expected: { free: false, level: 'none' } },
      { name: 'multiplier-negative', input: { model: 'm', multiplier: -1 }, expected: { free: false, level: 'none' } },
      { name: 'cost-model-free', input: { model: 'm', costModel: 'free' }, expected: { free: true, level: 'declared' } },
      { name: 'probe-free', input: { model: 'm', probeVerdict: 'free' }, expected: { free: true, level: 'measured' } },
      { name: 'probe-metered', input: { model: 'm', probeVerdict: 'metered', name: 'free-model', multiplier: 0 }, expected: { free: false, level: 'none' } },
      { name: 'probe-unknown-name-free', input: { model: 'hy4flash-free', probeVerdict: 'unknown' }, expected: { free: true, level: 'weak' } },
      { name: 'probe-unknown-multiplier-zero', input: { model: 'm', probeVerdict: 'unknown', multiplier: 0 }, expected: { free: true, level: 'declared' } },
      { name: 'real-zero-price', input: { model: 'm', price: { known: true, estimated: false, input: 0, output: 0 } }, expected: { free: true, level: 'measured' } },
      { name: 'real-positive-price', input: { model: 'free-model', price: { known: true, estimated: false, input: 1e-6, output: 2e-6 } }, expected: { free: false, level: 'none' } },
      { name: 'estimated-zero-price-not-free', input: { model: 'm', price: { known: false, estimated: true, input: 0, output: 0, priceTier: 'free' } }, expected: { free: false, level: 'none' } },
      { name: 'ledger-positive-cost', input: { model: 'free-model', billing: { costUsd: 0.01 } }, expected: { free: false, level: 'none' } },
      { name: 'ledger-paid-source', input: { model: 'free-model', billing: { billingSource: 'subscription-credit' } }, expected: { free: false, level: 'none' } },
      // v2.28.2: billing 推断 / 零成本样本 / priceTier 声明都不再判免费（Host 同步）。
      { name: 'billing-free-source-not-free', input: { model: 'm', billing: { billingSource: 'free-allowance' } }, expected: { free: false, level: 'none' } },
      { name: 'confirmed-free-samples-not-free', input: { model: 'm', billing: { confirmedFree: 20 } }, expected: { free: false, level: 'none' } },
      { name: 'confirmed-free-samples-paid-veto', input: { model: 'free-model', billing: { confirmedFree: 25 }, price: { known: true, estimated: false, input: 1e-6, output: 2e-6 } }, expected: { free: false, level: 'none' } },
      { name: 'no-price-weak-signal', input: { model: 'm', name: 'free-tier' }, expected: { free: true, level: 'weak' } },
      { name: 'flash-not-free', input: { model: 'deepseek-v4-flash', provider: 'opencode-go' }, expected: { free: false, level: 'none' } },
      { name: 'price-tier-free-not-free', input: { model: 'm', priceTier: 'free' }, expected: { free: false, level: 'none' } },
      { name: 'uppercase-free', input: { provider: 'OPENCODE-GO', model: 'Beam-FREE' }, expected: { free: true, level: 'weak' } },
      // 2026-12-12: provider / group 名是信任度最低的证据，不再授予免费。
      { name: 'provider-name-free-not-signal', input: { provider: 'dsh-opencode-free', model: 'm' }, expected: { free: false, level: 'none' } },
      { name: 'empty-input', input: {}, expected: { free: false, level: 'none' } },
    ])
    // Pure classifier — identical decision tree to lib/free-policy.js.
    // Tier ladder: measured > declared > weak > none. An unknown/absent probe
    // never blocks weak signals; hard paid evidence always wins.
    const freeSignal = input => {
      const i = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
      const verdict = typeof i.probeVerdict === 'string' ? i.probeVerdict : ''
      const b = obj(i.billing)
      const price = obj(i.price)
      const rawMultiplier = i.multiplier === undefined ? i.priceMultiplier : i.multiplier
      const multiplierZero = typeof rawMultiplier === 'number'
        && Number.isFinite(rawMultiplier) && rawMultiplier === 0
      const costModelFree = typeof i.costModel === 'string' && i.costModel.toLowerCase() === 'free'
      const realPrice = price.known === true && price.estimated !== true
      const inputPrice = Number(price.input ?? 0)
      const outputPrice = Number(price.output ?? 0)
      const positive = realPrice && ((Number.isFinite(inputPrice) && inputPrice > 0)
        || (Number.isFinite(outputPrice) && outputPrice > 0))
      const zero = realPrice && Number.isFinite(inputPrice) && Number.isFinite(outputPrice)
        && inputPrice === 0 && outputPrice === 0
      const bs = str(b.billingSource)
      const paidBilling = (Number.isFinite(b.cost) && b.cost > 0)
        || (Number.isFinite(b.costUsd) && b.costUsd > 0)
        || (Number.isFinite(b.estimatedCostUsd) && b.estimatedCostUsd > 0)
        || (Number.isFinite(b.meteredSamples) && b.meteredSamples > 0)
        || (Number.isFinite(b.paidCalls) && b.paidCalls > 0)
        || /paid|meter|subscription|credit|go-plus/i.test(bs)
      // 1. Hard paid evidence beats everything (even a measured free verdict).
      if (verdict === 'metered' || paidBilling || positive) {
        return { free: false, level: 'none',
          source: verdict === 'metered' ? 'probe' : positive ? 'price' : 'billing' }
      }
      // 2. Measured free: probe verdict or a real (non-estimated) zero price.
      if (verdict === 'free' || zero) {
        return { free: true, level: 'measured', source: verdict === 'free' ? 'probe' : 'price' }
      }
      // 2a. v2.28.2: 20+ 零成本样本（confirmedFree）与上游 billing 来源显示免费
      // 都不再判免费；账本只能否决，不能授予 free。
      // 3. User-declared defaults (NOT measured): multiplier=0 / costModel=free.
      if (multiplierZero || costModelFree) return { free: true, level: 'declared', source: 'declared' }
      // 4. Weak MODEL-name signal only. Provider / group names are the least
      // trusted evidence (2026-12-12): 'dsh-opencode-free/<plain-model>' is NOT
      // free on the name alone. 'unknown' probe never blocks a model-name hit.
      if ([i.model, i.name]
        .some(v => typeof v === 'string' && v.toLowerCase().includes('free'))) {
        return { free: true, level: 'weak', source: 'name' }
      }
      // 5. Nothing — never claim free.
      return { free: false, level: 'none', source: 'none' }
    }
    // Host projection row may carry a freeSignal tag; strict codec declares it
    // as a nullable three-field object. A missing tag means "no free evidence".
    const freeTagOf = row => {
      const v = row?.freeSignal
      return v && typeof v === 'object' && typeof v.free === 'boolean'
        ? { free: v.free, level: str(v.level), source: str(v.source) }
        : null
    }
    // HB2: availabilityStatus stays keyed by bare modelId (health display), but
    // each row also carries `providers: { [provider]: freeSignal|null }` with one
    // exact (provider, model) tag per provider. This adapts a projection row to
    // the legacy freeTagOf(row) shape by promoting that provider's exact tag to
    // the top-level key. A PUBLISHED map is authoritative: a missing tuple means
    // "no evidence for this provider", never a fallback to row.freeSignal (the
    // strongest tag across ALL providers). Old Profiles without a map keep using
    // the top-level tag unchanged.
    const tupleScope = (projection, id, provider) => {
      const rows = obj(projection)
      const row = rows[id]
      const map = row?.providers
      if (!provider || !map || typeof map !== 'object' || Array.isArray(map)) return rows
      const key = str(provider)
      if (!key) return rows
      // No entry for this tuple → null, so local weak-signal classification runs
      // instead of leaking another provider's measured tag through the aggregate.
      const exact = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null
      return { ...rows, [id]: { ...row, freeSignal: exact && typeof exact === 'object' ? exact : null } }
    }

    // ---- typed @Remote contribution for real cost data ---------------------
    // The Host registers a `smartProvider/cost` @Remote service (see lib/remote.js).
    // Here we build the matching mountable contribution inlined (the browser
    // module table does not expose dsh-typert-protocol/remote-info to third-party
    // clients). This mirrors createTypertRemoteInfo's descriptor shape 1:1 for a
    // zero-argument direct method with a strict zod result codec. No secrets,
    // no client-side ledger parsing — the Host owns the real numbers.
    const COST_RESULT_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({
        records: z.number(),
        estimatedCostUsd: z.number(),
        freeCount: z.number(),
        paidCount: z.number(),
        failedCount: z.number().optional(),
        byProvider: z.record(z.string(), z.number()),
        source: z.string().optional(),
      })
    })()
    // CF-2: statsSince() returns the SAME summary as cost() plus a canonical
    // `since` instant (ISO string or null when no start marker). Every field
    // the Host returns must be declared here or strict zod strips it on the
    // wire. Missing fields in the degraded catch path still satisfy the codec
    // because they are optional/nullable, matching lib/remote.js verbatim.
    const STATS_SINCE_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({
        records: z.number(),
        estimatedCostUsd: z.number(),
        freeCount: z.number(),
        paidCount: z.number(),
        failedCount: z.number().optional(),
        byProvider: z.record(z.string(), z.number()),
        source: z.string().optional(),
        since: z.string().nullable(),
      })
    })()
    // CF-2: clearStats() writes only the companion stats-state.json; the
    // ledger is never truncated. `ok` says whether the marker was persisted.
    const CLEAR_STATS_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({
        ok: z.boolean(),
        since: z.string().nullable(),
      })
    })()
    // statsSince({since?}) accepts an ISO string, epoch ms, or null/absent
    // (absent = read the state marker). Strict codec needed at mount time.
    const STATS_OPTIONS_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({ since: z.union([z.string(), z.number()]).nullable().optional() })
    })()
    // resetPreview/resetStats take an optional plain options object; the Host
    // filters the fields it knows. Declared explicitly because the gateway
    // rejects any call whose argument count differs from `parameters.length`.
    const RESET_OPTS_SCHEMA = { parse: v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {}) }
    // Detailed ledger view (costDetail) — separate descriptor so cost() keeps
    // its original light structure for older clients. zod strict here must list
    // EVERY field the Host returns or it gets stripped on the wire.
    const COST_DETAIL_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      // Every Host row field must be declared or the strict codec strips it —
      // the latency columns were invisible because ttftMs / tokensPerSecond were
      // missing here. Host shape: lib/cost-stats.js readCostDetail() (P2 latency
      // metrics; old rows carry null, never a fabricated 0).
      const rowSchema = z.object({
        timestamp: z.string(), provider: z.string(), model: z.string(),
        inputTokens: z.number(), outputTokens: z.number(),
        // An unknown price is null, not 0 — see lib/cost-stats.js costOf().
        costUsd: z.number().nullable(),
        // Old Hosts do not send costKnown: optional, so their pages still parse.
        costKnown: z.boolean().optional(),
        failed: z.boolean(), requestId: z.string(),
        ttftMs: z.number().nullable(),
        durationMs: z.number().nullable(),
        tokensPerSecond: z.number().nullable(),
        startedAt: z.string().nullable(),
        firstTokenAt: z.string().nullable(),
        finishedAt: z.string().nullable(),
      })
      // unknownCalls: cost-unknown rows. Optional so an older Host (which does
      // not aggregate them yet) still parses instead of failing the whole page.
      const timelineSchema = z.object({
        day: z.string(), calls: z.number(), costUsd: z.number(),
        unknownCalls: z.number().optional(), failures: z.number(),
      })
      const byModelSchema = z.object({
        provider: z.string(), model: z.string(), calls: z.number(), costUsd: z.number(),
        freeCalls: z.number(), paidCalls: z.number(), failedCalls: z.number(),
        unknownCalls: z.number().optional(),
      })
      const savingSchema = z.object({
        model: z.string(), provider: z.string(), freeCalls: z.number(),
        inputTokens: z.number(), outputTokens: z.number(),
        estimated: z.boolean(), known: z.boolean(),
        source: z.string(), referenceModel: z.string(),
        estimatedUsd: z.number().nullable(),
      })
      return z.object({
        total: z.number(), offset: z.number(), limit: z.number(),
        rows: z.array(rowSchema),
        timeline: z.array(timelineSchema),
        byModel: z.array(byModelSchema),
        savings: z.object({
          estimated: z.boolean(), priceSource: z.string(), note: z.string(),
          models: z.array(savingSchema),
        }),
      })
    })()
    // L5b: Host live registry projection (L1 projectStatus) — ledger + session
    // signals, covers workbuddy routes that never write cost.jsonl. Record<
    // modelId,{health,tier,confidence}>; absent model = zero sample = UNKNOWN.
    const AVAIL_STATUS_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      const freeSignalCodec = z.object({
        free: z.boolean(), level: z.string(), source: z.string(),
      }).nullable()
      return z.record(z.string(), z.object({
        health: z.string(), tier: z.string(), confidence: z.number(),
        // NF3: Host adds a free-signal tag to each projection row. MUST be a
        // required nullable field — strict zod strips undeclared keys, which
        // would silently erase the whole availability projection on the wire.
        freeSignal: freeSignalCodec,
        // HB2: per-(provider,model) tags. Strict codec would strip this map
        // unless declared; optional keeps old Profiles (no map) parseable.
        providers: z.record(z.string(), freeSignalCodec).optional(),
      }))
    })()
    // task-107: minimal probe result/candidates schema. strict codec 三件套
    // (wire/typeSymbol/zod create) mandatory — task-102 proved a non-strict
    // codec kills the WHOLE smartProvider namespace (all methods).
    const PROBE_RESULT_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      const result = z.object({
        provider: z.string(), model: z.string(),
        verdict: z.string(), evidence: z.string(),
        ok: z.boolean(), probedAt: z.number().optional(),
      })
      return z.object({ results: z.array(result), probedAt: z.number() })
    })()
    const PROBE_CANDIDATES_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({
        candidates: z.array(z.object({ provider: z.string(), model: z.string() })),
        force: z.boolean().optional(),
      })
    })()
    // T3a: 账号健康 + 冷却快照（accountHealth）。strict codec 三件套同上，
    // 字段与 Host 契约逐字对齐：Host 缺数据时发 null / 0 / []，从不省略字段，
    // 所以可空字段一律 .nullable()，绝不用 .optional()（否则 null 会被 zod 拒掉）。
    const ACCOUNT_HEALTH_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      const samples = z.object({ success: z.number(), failure: z.number() })
      const account = z.object({
        id: z.string(), provider: z.string(), implicit: z.boolean(),
        models: z.array(z.string()), state: z.string(),
        reason: z.string().nullable(), until: z.number().nullable(),
        remainingMs: z.number(), streak: z.number(), samples,
        usage: z.number(),
        lastSuccessAt: z.number().nullable(), lastFailureAt: z.number().nullable(),
      })
      const route = z.object({
        provider: z.string(), modelId: z.string(),
        health: z.string(), tier: z.string(), confidence: z.number(),
        samples,
        lastSuccessAt: z.number().nullable(), lastFailureAt: z.number().nullable(),
      })
      return z.object({
        enabled: z.boolean(), generatedAt: z.number(),
        accounts: z.array(account), routes: z.array(route),
      })
    })()
    // 逐台定位快照（@Remote modelPositions）。Host 纯投影 adapter.routes，
    // wire 上 tags 只会出现 reasoning/multimodal/tool/longctx/general 五种；
    // 所有字段必填，strict zod 才会原样透传。读不到能力时 Host 返回
    // { enabled:false, rows:[] }，客户端据此显示「未确认」，绝不伪造行。
    const MODEL_POSITIONS_SCHEMA = (() => {
      let zod
      try { zod = require('zod') } catch { return null }
      if (!zod?.object) return null
      const z = zod.z ?? zod
      return z.object({
        enabled: z.boolean(),
        rows: z.array(z.object({
          id: z.string(),
          name: z.string(),
          group: z.string(),
          tags: z.array(z.string()),
          source: z.enum(['auto', 'user', 'mixed']),
        })),
      })
    })()
    // $mount 的真实失败原因会写进这里，随成本页诊断文案一起显示，避免 err=? 静默。
    let mountDiag = 'unmounted'
    // $mount 成功后缓存下来的成本服务实例。注入函数只在 slot 注册/渲染时求值，
    // 若它早于异步 $mount 完成，组件拿到的 costService 就是 undefined；此时组件内
    // 的重试不能再直接读 remote.smartProvider（Cordis inject 门禁会抛错），
    // 只能通过这里缓存的实例或 ctx.get 软探测恢复。
    let mountedCostService = null

    // TEMP-DIAG(section-boundary) —— 排查完可整块删除。
    // 为什么必须有自带边界：宿主 SlotCore 对 single slot（settings.section）只用一次
    // 机会——渲染错误一旦越过条目边界，宿主就把该注册从投影里一次性摘除（abdicated），
    // 此后余生不再渲染也不再报错，于是表现为「一点 Tab 就整块设置页空白、日志无痕」。
    // 在本组件内部接住错误后，异常不再越界 ⇒ section 不被摘除，切 Tab 仍可用，
    // 并把失败原因写进宿主渲染日志（renderer.client/log）供事后定位。
    let diagSink = null
    const uiDiag = text => { try { diagSink?.(String(text)) } catch {} }
    // 测试桩没有 React.Component：降级成能 new/setState 的最小基类，边界语义保持不变。
    const BoundaryBase = typeof React.Component === 'function'
      ? React.Component
      : class { constructor(props) { this.props = props; this.state = {} } setState(next) { this.state = { ...this.state, ...next } } }
    class SectionBoundary extends BoundaryBase {
      constructor(props) { super(props); this.state = { failure: null } }
      static getDerivedStateFromError(error) {
        return { failure: { message: String(error?.message ?? error), stack: String(error?.stack ?? '') } }
      }
      componentDidCatch(error, info) {
        const where = String(this.props?.where ?? '?')
        const trail = String(info?.componentStack ?? '').split('\n').map(s => s.trim()).filter(Boolean).slice(0, 4).join(' < ')
        uiDiag(`crash where=${where} ${String(error?.message ?? error)} :: ${trail}`)
      }
      render() {
        const failure = this.state.failure
        if (!failure) return this.props?.children ?? null
        const head = failure.stack.split('\n').slice(0, 6).join('\n')
        return h('div', { style: { ...S.err, display: 'block', whiteSpace: 'pre-wrap', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 } },
          'Smart Provider 本区块渲染失败（其余设置项不受影响，可切换到其它标签页）：', '\n', failure.message,
          head ? `\n\n${head}` : '',
        )
      }
    }
    // CF-3: config keys/defaults mirror schema.js (volatile, off by default).
    const COST_PILL_ENABLED_KEY = 'costPillEnabled'
    const COST_PILL_POSITION_KEY = 'costPillPosition'
    const COST_PILL_REFRESH_KEY = 'costPillRefreshMs'
    const COST_PILL_DEFAULT_POSITION = 'conversation.input.right'
    const COST_PILL_REFRESH_DEFAULT_MS = 60000
    const COST_PILL_SLOTS = ['conversation.input.right', 'conversation.session.header.utilities', 'conversation.input.dock']
    const costPillPositionOf = value => {
      const pos = str(value)
      return COST_PILL_SLOTS.includes(pos) ? pos : COST_PILL_DEFAULT_POSITION
    }
    // 0 is an explicit opt-out of auto-refresh; other invalid values fall back
    // to the default. The settings card help text promises this contract.
    const costPillRefreshMsOf = value => {
      const ms = Number(value)
      if (ms === 0) return 0
      return Number.isFinite(ms) && ms >= 1000 ? ms : COST_PILL_REFRESH_DEFAULT_MS
    }
    // Volatile config may be absent before the first describe; only an explicit
    // true enables the pill. An absent/0 refresh interval means no monitoring.
    const costPillEnabledOf = config => obj(config)[COST_PILL_ENABLED_KEY] === true
    const makeCostContribution = () => ({
      package: 'dsh-smart-provider',
      descriptors: [{
        id: 'dsh-smart-provider#smartProvider/cost',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'cost',
        description: 'Read the real cost ledger',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          // typert validateCodec() 对非 src-json 的 codec 强制要求非空 typeSymbol；
          // 缺这个字段时 validateNonempty() 抛 TypeError（读 undefined.length），
          // $mount 直接 reject，namespace 永远装不上 → 软探测四次全空。
          // 官方 createTypertRemoteInfo 生成的 descriptor 必带 typeSymbol，1:1 对齐。
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#CostSummary',
          create: () => COST_RESULT_SCHEMA ?? { parse: v => v },
          description: 'cost ledger summary',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.cost(signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/costDetail',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'costDetail',
        description: 'Read paged cost ledger detail with bounded aggregations',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'opts', wire: 'opts', description: 'pagination {offset,limit} with optional since', source: 'json',
          // P0 task-102: src-json codec fails requireStrictCodec() at mount time
          // ("field undefined has no strict codec") — the whole namespace fails
          // to mount, killing cost()/costDetail()/availabilityStatus() together.
          // Mirror official generated strict codec: mode + typeSymbol + create.
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-smart-provider/types#CostDetailOptions',
            create: () => (() => {
              let zod; try { zod = require('zod') } catch { return { parse: v => v } }
              const z = zod.z ?? zod
              return z.object({
                offset: z.number().optional(), limit: z.number().optional(),
                // Same since shape as statsSince(): canonical ISO string or epoch ms.
                since: z.union([z.string(), z.number()]).nullable().optional(),
              })
            })(),
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#CostDetail',
          create: () => COST_DETAIL_SCHEMA ?? { parse: v => v },
          description: 'cost detail page',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          const opts = input && (input.opts ?? input) // named input wrapper or raw
          return receiver.costDetail(opts, signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/availabilityStatus',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'availabilityStatus',
        description: 'Read live availability projection (ledger + session signals)',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#AvailabilityProjection',
          create: () => AVAIL_STATUS_SCHEMA ?? { parse: v => v },
          description: 'model availability projection',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.availabilityStatus(signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/probeModels',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'probeModels',
        description: 'Minimal real probe of candidate models (Host only)',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'opts', wire: 'opts', description: 'candidates to probe', source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-smart-provider/types#ProbeCandidates',
            create: () => PROBE_CANDIDATES_SCHEMA ?? { parse: v => v },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#ProbeResult',
          create: () => PROBE_RESULT_SCHEMA ?? { parse: v => v },
          description: 'probe verdicts',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          const opts = input && (input.opts ?? input)
          return receiver.probeModels(opts, signal)
        },
      }, {
        // T3a: 账号健康 + 冷却快照。零参数 direct 方法；result codec 必须带
        // mode + 非空 typeSymbol + create，漏一项整个 smartProvider 命名空间挂不上。
        id: 'dsh-smart-provider#smartProvider/accountHealth',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'accountHealth',
        description: 'Read live account health + cooldown snapshot',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#AccountHealthSnapshot',
          create: () => ACCOUNT_HEALTH_SCHEMA ?? { parse: v => v },
          description: 'account health snapshot',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.accountHealth(signal)
        },
      }, {
        // 逐台定位快照：零参数 direct，strict codec 三件套缺一整个 namespace 挂不上。
        id: 'dsh-smart-provider#smartProvider/modelPositions',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'modelPositions',
        description: 'Read the per-model position projection (read-only)',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#ModelPositionsSnapshot',
          create: () => MODEL_POSITIONS_SCHEMA ?? { parse: v => v },
          description: 'per-model position rows',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.modelPositions(signal)
        },
      }, {
        // CF-2: statistics total from an explicit start or the persisted
        // marker. Same strict-codec 三件套 rule as every other descriptor:
        // without mode/typeSymbol/create the WHOLE namespace fails to mount.
        id: 'dsh-smart-provider#smartProvider/statsSince',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'statsSince',
        description: 'Read cost summary since a start instant or the saved marker',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'opts', wire: 'opts', description: 'optional {since} (ISO string or epoch ms)', source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-smart-provider/types#StatsSinceOptions',
            create: () => STATS_OPTIONS_SCHEMA ?? { parse: v => v },
          },
        }],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#StatsSinceSummary',
          create: () => STATS_SINCE_SCHEMA ?? { parse: v => v },
          description: 'cost summary plus canonical since instant',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          const opts = input && (input.opts ?? input)
          return receiver.statsSince(opts, signal)
        },
      }, {
        // CF-2: set the statistics start to now. Never deletes cost.jsonl;
        // the Host writes stats-state.json and returns the instant.
        id: 'dsh-smart-provider#smartProvider/clearStats',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'clearStats',
        description: 'Start a new statistics window without deleting the ledger',
        invocation: { kind: 'direct' },
        parameters: [],
        result: {
          mode: 'strict',
          typeSymbol: 'dsh-smart-provider/types#ClearStatsResult',
          create: () => CLEAR_STATS_SCHEMA ?? { parse: v => v },
          description: 'clear acknowledgement with canonical since instant',
        },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.clearStats(signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/resetPreview',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'resetPreview',
        description: 'Preview statistics reclaim plan',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'opts', wire: 'opts', description: 'optional {level, maxBytes, evidenceWindowDays, floorDays, minAgeMs}', source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-smart-provider/types#ResetOptions',
            create: () => RESET_OPTS_SCHEMA,
          },
        }],
        result: { mode: 'strict', typeSymbol: 'dsh-smart-provider/types#ResetPreview', create: () => ({ parse: v => v }), description: 'reset preview' },
        input() { return { create: () => ({ parse: v => v }) } },
      invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          // Same unwrap as statsSince: the wire object carries the parameter by name.
          const opts = input && (input.opts ?? input)
          return receiver.resetPreview(opts, signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/resetStats',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'resetStats',
        description: 'Reclaim statistics',
        invocation: { kind: 'direct' },
        parameters: [{
          name: 'opts', wire: 'opts', description: 'optional {mode, level, dryRun, reason, maxBytes, evidenceWindowDays, floorDays, minAgeMs}', source: 'json',
          codec: {
            mode: 'strict',
            typeSymbol: 'dsh-smart-provider/types#ResetOptions',
            create: () => RESET_OPTS_SCHEMA,
          },
        }],
        result: { mode: 'strict', typeSymbol: 'dsh-smart-provider/types#ResetResult', create: () => ({ parse: v => v }), description: 'reset result' },
        input() { return { create: () => ({ parse: v => v }) } },
      invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          // Same unwrap as statsSince: the wire object carries the parameter by name.
          const opts = input && (input.opts ?? input)
          return receiver.resetStats(opts, signal)
        },
      }, {
        id: 'dsh-smart-provider#smartProvider/resetStatus',
        service: 'smartProvider',
        namespace: 'smartProvider',
        method: 'resetStatus',
        description: 'Statistics reset status',
        invocation: { kind: 'direct' },
        parameters: [],
        result: { mode: 'strict', typeSymbol: 'dsh-smart-provider/types#ResetStatus', create: () => ({ parse: v => v }), description: 'reset status' },
        input() { return { create: () => ({ parse: v => v }) } },
        invoke(remote, input, signal) {
          const receiver = remote.smartProvider
          return receiver.resetStatus(signal)
        },
      }],
    })

    // ---- static fallback data ---------------------------------------------
    // Mirrored from lib/ranking.js + lib/chains.js. The client factory(require)
    // can only resolve browser module-table entries, NOT local ESM files, so
    // these constants are inlined on purpose: presets and default chains must
    // render even when Host commands are unreachable. Host command results
    // (below) override these when available.
    // These are ranking/routing STYLE ids (mirrored from lib/ranking.js), not
    // virtual model tiers: they never enumerate the 4 models or the 6 efforts
    // and must not be read as the retired 3-tier / 9-combination model scheme.
    // Labels/descriptions are i18n KEYS rendered through t(); a literal Chinese
    // label here would leak into every non-Chinese UI (audit P2-4).
    const STATIC_STRATEGIES = [
      { id: 'legacy', labelKey: 'strategy.legacy.label', descKey: 'strategy.legacy.desc', weights: null },
      { id: 'balanced', labelKey: 'strategy.balanced.label', descKey: 'strategy.balanced.desc', weights: { cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 } },
      { id: 'cost-first', labelKey: 'strategy.costFirst.label', descKey: 'strategy.costFirst.desc', weights: { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 } },
      { id: 'speed-first', labelKey: 'strategy.speedFirst.label', descKey: 'strategy.speedFirst.desc', weights: { cost: 0.1, speed: 0.65, tier: 0.1, load: 0.15 } },
      { id: 'tier-first', labelKey: 'strategy.tierFirst.label', descKey: 'strategy.tierFirst.desc', weights: { cost: 0.1, speed: 0.1, tier: 0.65, load: 0.15 } },
      { id: 'custom', labelKey: 'strategy.custom.label', descKey: 'strategy.custom.desc', weights: null },
    ]
    // Overview shows the saved strategy id as a human label; unknown ids stay raw.
    const STRATEGY_LABEL_KEYS = Object.fromEntries(STATIC_STRATEGIES.map(item => [item.id, item.labelKey]))
    // Must mirror lib/ranking.js BALANCED_WEIGHTS exactly: balanced is neutral
    // (0.25 × 4), never cost-biased. A drifted client copy would silently
    // rewrite a user's weights the moment they click a preset.
    const DEFAULT_WEIGHTS = { cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 }
    // One preset selection = one consistent ranking write: both layer keys get
    // the preset weights (legacy/custom fall back to the neutral defaults) and
    // every other explicitly saved field survives. RoutingForm edits only the
    // routing sub-object, so it passes routingOnly.
    const presetWrite = (cfg, id, routingOnly = false) => {
      const current = obj(cfg)
      const preset = STATIC_STRATEGIES.find(s => str(s?.id) === id)
      const weights = preset?.weights ? { ...preset.weights } : { ...DEFAULT_WEIGHTS }
      const next = { ...current, strategy: id, weights }
      return routingOnly ? next : { ...next, routing: { ...obj(current.routing), strategy: id, weights } }
    }
    // Hop-scoring layer, mirrored from lib/hop-dimensions.js for the same
    // reason: the browser module table cannot resolve local ESM files. The Host
    // normalizes whatever it receives, so these are DISPLAY defaults for the 12
    // sliders. Ids and every preset value are asserted against the registry in
    // test/free-ui-chain.test.mjs, so a drift fails the gate instead of
    // silently rewriting a user's weights.
    const HOP_DIMENSION_IDS = [
      'latency', 'output', 'reliability', 'cost', 'cacheHit', 'capability',
      'recovery', 'quotaPace', 'stability', 'errorMix', 'freshness', 'trend',
    ]
    const HOP_WEIGHT_PRESETS = {
      balanced: { latency: 0.15, output: 0.10, reliability: 0.12, cost: 0.18, cacheHit: 0.10, capability: 0.07, recovery: 0.08, quotaPace: 0.06, stability: 0.06, errorMix: 0.04, freshness: 0.02, trend: 0.02 },
      'cost-first': { latency: 0.03, output: 0.02, reliability: 0.09, cost: 0.46, cacheHit: 0.11, capability: 0.04, recovery: 0.06, quotaPace: 0.09, stability: 0.03, errorMix: 0.03, freshness: 0.02, trend: 0.02 },
      'speed-first': { latency: 0.26, output: 0.21, reliability: 0.09, cost: 0.03, cacheHit: 0.07, capability: 0.06, recovery: 0.08, quotaPace: 0.07, stability: 0.06, errorMix: 0.03, freshness: 0.02, trend: 0.02 },
      'tier-first': { latency: 0.05, output: 0.03, reliability: 0.09, cost: 0.07, cacheHit: 0.07, capability: 0.42, recovery: 0.06, quotaPace: 0.08, stability: 0.04, errorMix: 0.03, freshness: 0.02, trend: 0.04 },
    }
    const HOP_LABEL_KEYS = Object.fromEntries(HOP_DIMENSION_IDS.map(id => [id, 'hopDim.' + id]))
    // P2 两层路由的 8 个预设：大白话中文名 + 一句说明，不暴露 tierPolicy 原始字段。
    // id 与 lib/routing.js resolveRoutingPolicy 的预设一一对应。
    const ROUTING_PRESETS = [
      { id: 'balanced', labelKey: 'routingPreset.balanced.label', descKey: 'routingPreset.balanced.desc' },
      { id: 'cost-first', labelKey: 'routingPreset.costFirst.label', descKey: 'routingPreset.costFirst.desc' },
      { id: 'speed-first', labelKey: 'routingPreset.speedFirst.label', descKey: 'routingPreset.speedFirst.desc' },
      { id: 'reasoning-first', labelKey: 'routingPreset.reasoningFirst.label', descKey: 'routingPreset.reasoningFirst.desc' },
      { id: 'longctx-first', labelKey: 'routingPreset.longctxFirst.label', descKey: 'routingPreset.longctxFirst.desc' },
      { id: 'vision-first', labelKey: 'routingPreset.visionFirst.label', descKey: 'routingPreset.visionFirst.desc' },
      { id: 'legacy', labelKey: 'routingPreset.legacy.label', descKey: 'routingPreset.legacy.desc' },
      { id: 'custom', labelKey: 'routingPreset.custom.label', descKey: 'routingPreset.custom.desc' },
    ]
    // 任务识别规则（只读说明，来自 P2 classifyTask 的语义，不含原始字段名）。
    // 文案走 7 语字典；字面 key 便于 i18n 守卫静态扫描，四条说明置顶展示。
    const taskRuleLines = t => [
      `${t('routing.rule.image')} → ${t('routing.rule.multimodal')}`,
      `${t('routing.rule.tool')} → ${t('routing.rule.toolKind')}`,
      `${t('routing.rule.reason')} → ${t('routing.rule.reasoning')}`,
      `${t('routing.rule.long')} → ${t('routing.rule.longctx')}`,
    ]
    // SPEC §5/§7: the default chain key is `smart` (default virtual model),
    // not the retired `auto`. ChainsTab also recognizes a legacy `chains.auto`
    // key when rendering an older saved config.
    // Chain outer keys are the FOUR virtual tier ids the Host accepts
    // (lib/chains.js VALID_CHAIN_KEYS / migrateChainKeys). Real model ids here
    // used to be silently dropped on save, and the key dropdown could not even
    // select the legal tiers. The placeholder default is one `smart` group.
    const CHAIN_KEY_IDS = ['balanced', 'cost', 'speed', 'smart']
    const STATIC_DEFAULT_CHAINS = {
      smart: [
        { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
        { provider: 'opencode-go', model: 'glm-5.3-flash' },
        { provider: 'opencode-go', model: 'mimo-v2.6-flash' },
        { provider: 'xiaomi-token-plan-cn', model: 'mimo-v2.6-flash' },
      ],
    }
    // One chain, one persisted key: the directory exposes only `smart`.
    // Host still compat-reads legacy tiers, so fold them into this single
    // editor on load; the next save writes only `chains.smart`.
    const LEGACY_CHAIN_KEYS = ['balanced', 'cost', 'speed', 'auto']
    const sameHop = (a, b) => a.provider === b.provider && a.model === b.model
    const normalizeChainKeys = src => {
      const source = obj(src)
      const hops = []
      const addHops = key => {
        for (const hop of arr(source[key])) {
          const normalized = { provider: str(hop?.provider), model: str(hop?.model) }
          // Host normalizeChains drops incomplete hops (lib/chains.js:379-381);
          // mirror it here so a stale config never shows a phantom hop that the
          // editor would then force the user to hand-complete.
          if (!normalized.provider || !normalized.model) continue
          if (!hops.some(existing => sameHop(existing, normalized))) hops.push(normalized)
        }
      }
      addHops('smart')
      for (const key of LEGACY_CHAIN_KEYS) addHops(key)
      return hops.length ? { smart: hops } : {}
    }

    // Locale interpolation helper. Uses literal replacement so it works even
    // if a locale binding returns the raw key or ignores the vars argument.
    const fmt = (t, key, vars) => {
      const raw = t(key)
      let out = typeof raw === 'string' ? raw : key
      if (vars) for (const [k, v] of Object.entries(vars)) {
        out = out.split('{' + k + '}').join(String(v))
      }
      return out
    }

    // Human-friendly model names for the beginner view. Unknown models fall
    // back to their raw id, so nothing breaks when new models are added.
    // Proper-noun brand labels only: descriptive Chinese parentheticals used to
    // render in English/German/etc. Unknown ids fall back to the raw id.
    const MODEL_LABELS = {
      'deepseek-v4.1-flash': 'DeepSeek V4.1 Flash',
      'deepseek-v4-flash': 'DeepSeek V4 Flash',
      'deepseek-v4-pro': 'DeepSeek V4 Pro',
      'glm-5.3-flash': 'GLM 5.3 Flash',
      'glm-5.3': 'GLM 5.3',
      'mimo-v2.6-flash': 'MiMo V2.6 Flash',
    }
    // SPEC §2: 4 single-segment virtual models (balanced/cost/speed/smart,
    // default smart) and 6 efforts (auto + off/low/medium/high/max). Names are
    // locale keys rendered through t() — no Chinese free text, so the en UI
    // never shows Chinese. The old "balanced=medium" collision is gone:
    // medium now means 中 and balanced means 均衡. Historical <model>/<effort>
    // ids stay parseable as a display fallback; they are NOT catalog entries
    // and the client never synthesizes 24 combination entries.
    const TIER_LABELS = {
      balanced: 'virtualModel.balanced', cost: 'virtualModel.cost',
      speed: 'virtualModel.speed', smart: 'virtualModel.smart',
    }
    const EFFORT_LABELS = {
      auto: 'virtualEffort.auto', off: 'virtualEffort.off', low: 'virtualEffort.low',
      medium: 'virtualEffort.medium', high: 'virtualEffort.high', max: 'virtualEffort.max',
    }
    const VIRTUAL_EFFORT_IDS = Object.keys(EFFORT_LABELS)
    const DEFAULT_VIRTUAL_EFFORT = 'auto'
    const DEFAULT_EFFORT_KEY = 'defaultEffort' // schema.js config key (SPEC §7)
    const tierIdLabel = (id, t) => {
      const parts = str(id).split('/')
      if (parts.length !== 2 || !TIER_LABELS[parts[0]] || !EFFORT_LABELS[parts[1]]) return null
      return t(TIER_LABELS[parts[0]]) + ' · ' + t(EFFORT_LABELS[parts[1]])
    }
    const modelLabel = (id, t) => TIER_LABELS[str(id)]
      ? t(TIER_LABELS[str(id)])
      : (MODEL_LABELS[str(id)] || tierIdLabel(id, t) || str(id))
    const effortOf = config => VIRTUAL_EFFORT_IDS.includes(str(config?.[DEFAULT_EFFORT_KEY]))
      ? str(config[DEFAULT_EFFORT_KEY])
      : DEFAULT_VIRTUAL_EFFORT

    // ---- tiny helpers -----------------------------------------------------
    const arr = v => (Array.isArray(v) ? v : [])
    const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})
    const str = v => (typeof v === 'string' ? v : '')
    const clone = v => {
      try { return JSON.parse(JSON.stringify(v ?? null)) } catch { return v }
    }
    // 顺序无关的 JSON 指纹：用来区分「用户真的动过这个表单」和「表单只是把
    // Host 默认值渲染出来」。裸 JSON.stringify 在配置往返后键序可能不同，
    // 会产生"幽灵写入"——账号保存过去正是这样把 ranking 整块覆盖掉的。
    const stableSig = v => {
      if (Array.isArray(v)) return '[' + v.map(stableSig).join(',') + ']'
      if (v && typeof v === 'object') {
        return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableSig(v[k])).join(',') + '}'
      }
      return JSON.stringify(v) ?? 'null'
    }
    // ranking 草稿物化：块一旦存在，Host 读 enabled === true、adapter 读
    // routing.enabled === true；勾选框的 `!== false` 判据在保存时写回，
    // 账号保存与排序/路由组保存共用同一实现。
    const withOnDefaults = draft => {
      const d = obj(draft)
      const routing = obj(d.routing)
      return {
        ...d,
        enabled: d.enabled !== false,
        routing: { ...routing, enabled: routing.enabled !== false },
        probeEnabled: d.probeEnabled !== false,
      }
    }

    // ---- conversation model picker visibility -----------------------------
    // DSH's composer and /model popup read ONE shared model catalog
    // (dsh-client-ui-model-selection). The Host has no setting for hiding a
    // provider, so the client filters that catalog after it lands. Only the
    // picker is affected: routing, chains and the settings pages keep reading
    // the full provider list.
    const HIDE_OTHER_PROVIDERS_KEY = 'hideOtherProviders'
    const MODEL_PICKER_PROVIDER = 'smart'
    const hideOtherProvidersOf = config => obj(config)[HIDE_OTHER_PROVIDERS_KEY] === true

    /**
     * Keep only this plugin's provider group in a model catalog value.
     * Fail-open when that provider has no group or no model: an empty picker
     * would leave the user with no way to choose a model at all.
     */
    const modelPickerCatalog = (value, provider = MODEL_PICKER_PROVIDER) => {
      const v = obj(value)
      const kept = arr(v.groups).filter(g => str(g?.id) === provider && arr(g?.models).length > 0)
      if (kept.length === 0) return value
      const keptIds = new Set(kept.map(g => str(g.id)))
      return {
        ...v,
        groups: kept,
        routableProviders: arr(v.routableProviders).filter(id => keptIds.has(str(id))),
        failures: arr(v.failures).filter(f => keptIds.has(str(f?.id))),
      }
    }

    /**
     * Patch the shared catalog store so the picker sees the filtered value
     * while every other consumer keeps the raw one. Returns a disposer that
     * restores both the store and the unfiltered catalog.
     */
    const installModelPickerVisibility = (ctx, directories) => {
      const store = directories?.catalog?.store
      if (!store || typeof store.set !== 'function') return () => {}
      const form = (() => { try { return ctx.configForms.get(ENTRY) } catch { return undefined } })()
      const originalSet = store.set.bind(store)
      let rawValue = store.getSnapshot().value
      let enabled = false
      const apply = () => {
        let next = false
        try { next = hideOtherProvidersOf(obj(form?.getSnapshot?.()).value) } catch { next = false }
        if (next === enabled) return
        enabled = next
        const state = store.getSnapshot()
        originalSet(enabled ? { ...state, value: modelPickerCatalog(state.value) } : { ...state, value: rawValue })
      }
      const installedSet = next => {
        // The shared store may accept an updater FUNCTION: spreading it would
        // hand the store { value: undefined } and wipe the whole catalog.
        if (typeof next === 'function' || !next || typeof next !== 'object') return originalSet(next)
        if (next.value !== undefined) rawValue = next.value
        return originalSet(enabled ? { ...next, value: modelPickerCatalog(next.value) } : next)
      }
      store.set = installedSet
      apply()
      let unsubscribe
      try { unsubscribe = form?.subscribe?.(apply) } catch { unsubscribe = undefined }
      return () => {
        try { unsubscribe?.() } catch {}
        // Restore only our own wrapper: a later plugin may have wrapped it too.
        if (store.set === installedSet) store.set = originalSet
        const state = store.getSnapshot()
        if (state.value !== rawValue) originalSet({ ...state, value: rawValue })
      }
    }

    // ---- styles: only --dsw-alias-* tokens --------------------------------
    const S = {
      // flex column 的 item 默认 min-width:auto = min-content：卡片会被内层表格
      // 的 minWidth 撑破外层，内层 overflowX:auto 因此永远不触发。显式 minWidth:0
      // 才能让它收缩到容器宽度、由 tableScroll 承担横向滚动；boxSizing 保证
      // padding + border 算在分配宽度之内（否则 border-box 还要再外扩约 30px）。
      wrap: {
        display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 0 24px',
        color: 'var(--dsw-alias-label-primary)', fontSize: 13,
        minWidth: 0, maxWidth: '100%', boxSizing: 'border-box',
      },
      tabs: { display: 'flex', gap: 4, borderBottom: '1px solid var(--dsw-alias-border-l2)', paddingBottom: 0, flexWrap: 'wrap' },
      tab: active => ({
        cursor: 'pointer', border: 'none', borderRadius: 'var(--dsw-radius-sm)',
        padding: '8px 14px 10px', marginBottom: -1, fontFamily: 'inherit', fontSize: 13, lineHeight: '20px',
        fontWeight: active ? 600 : 400,
        color: active ? 'var(--dsw-alias-label-primary)' : 'var(--dsw-alias-label-secondary)',
        background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'transparent',
        boxShadow: active ? 'inset 0 -2px 0 var(--dsw-alias-brand-primary-new-colorprimary-new-color)' : 'none',
      }),
      card: {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        padding: 14, background: 'var(--dsw-alias-bg-layer-1)',
        boxShadow: '0 1px 2px var(--dsw-alias-bg-mask-2)',
        minWidth: 0, maxWidth: '100%', boxSizing: 'border-box',
      },
      // 表格滚动外层：flex item 必须显式 minWidth:0，否则 min-content 撑破外层。
      tableScroll: { minWidth: 0, maxWidth: '100%', overflowX: 'auto' },
      sectionTitle: { fontWeight: 600, color: 'var(--dsw-alias-label-primary)', lineHeight: '20px' },
      summary: { cursor: 'pointer', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', padding: '2px 0', lineHeight: '20px' },
      row: { display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0', flexWrap: 'wrap' },
      grow: { flex: 1, minWidth: 120 },
      label: { color: 'var(--dsw-alias-label-secondary)', minWidth: 96 },
      input: {
        background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)',
        padding: '5px 9px', fontFamily: 'inherit', fontSize: 13, minWidth: 80,
        outlineColor: 'var(--dsw-alias-border-selected)',
      },
      select: { fontFamily: 'inherit', fontSize: 13 },
      btn: {
        cursor: 'pointer', fontFamily: 'inherit', fontSize: 13,
        color: 'var(--dsw-alias-label-primary)',
        background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)',
        padding: '5px 11px', outlineColor: 'var(--dsw-alias-border-selected)',
      },
      primary: {
        cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 500,
        color: 'var(--dsw-alias-bg-layer-1)',
        background: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)',
        border: '1px solid var(--dsw-alias-border-selected)', borderRadius: 'var(--dsw-radius-sm)', padding: '5px 14px',
        outlineColor: 'var(--dsw-alias-border-selected)',
      },
      muted: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px' },
      code: { fontFamily: 'var(--ds-font-family-code, monospace)', fontSize: 12, overflowWrap: 'anywhere' },
      err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 },
      ok: { color: 'var(--dsw-alias-state-success-primary)', fontSize: 12 },
      empty: {
        color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, lineHeight: '18px', textAlign: 'center',
        padding: '10px 12px', border: '1px dashed var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
      },
      unsaved: {
        display: 'inline-block', fontSize: 11, lineHeight: '16px', padding: '1px 8px',
        color: 'var(--dsw-alias-state-warn-label)', background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-state-warn-primary)', borderRadius: 'var(--dsw-radius-sm)',
      },
      badge: color => ({
        display: 'inline-flex', alignItems: 'center', fontSize: 12, lineHeight: '18px',
        padding: '1px 8px', color, background: 'var(--dsw-alias-bg-layer-2)',
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)',
        whiteSpace: 'nowrap',
      }),
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', borderBottom: '1px solid var(--dsw-alias-border-l2)', padding: '8px', color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-2)', fontWeight: 500 },
      td: { borderBottom: '1px solid var(--dsw-alias-border-l1)', padding: '8px', verticalAlign: 'top' },
      pill: extra => ({
        display: 'inline-block', borderRadius: 'var(--dsw-radius-sm)', padding: '2px 8px', fontSize: 11,
        // UNKNOWN / unreviewed is not an error: neutral badge, never red.
        color: extra ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-secondary)',
        background: extra ? 'var(--dsw-alias-bg-layer-2)' : 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid ' + (extra ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-border-l2)'),
      }),
      // CF-3: conversation cost pill — colors are --dsw-alias-* only.
      costPill: {
        bar: { display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', color: 'var(--dsw-alias-label-primary)', fontSize: 12 },
        dock: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', width: '100%', boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', padding: '6px 10px', background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', fontSize: 12 },
        // Header utilities is a flex:none, no-wrap row: only ONE tiny control may
        // live there. Never put the multi-child bar/dock into that container.
        compact: {
          cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, lineHeight: '16px',
          color: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)',
          background: 'var(--dsw-alias-bg-layer-2)',
          border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)',
          padding: '2px 7px', whiteSpace: 'nowrap', flexShrink: 0,
          fontVariantNumeric: 'tabular-nums',
        },
        label: { color: 'var(--dsw-alias-label-secondary)' },
        amount: { fontVariantNumeric: 'tabular-nums', fontFamily: 'var(--ds-font-family-code, monospace)', color: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)', fontWeight: 600 },
        muted: { color: 'var(--dsw-alias-label-tertiary)' },
        err: { color: 'var(--dsw-alias-state-error-primary)', fontSize: 11 },
        btn: (active, danger, disabled) => ({
          cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1,
          fontFamily: 'inherit', fontSize: 12,
          color: danger ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-primary)',
          background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-bg-layer-2)',
          border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)', padding: '2px 7px',
        }),
      },
      hero: {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        padding: '18px 20px', background: 'var(--dsw-alias-bg-layer-2)',
        boxShadow: '0 2px 8px var(--dsw-alias-bg-mask-2)',
        display: 'flex', flexDirection: 'column', gap: 8,
      },
      heroTitle: { fontSize: 17, fontWeight: 600, color: 'var(--dsw-alias-label-primary)', lineHeight: '25px' },
      heroText: { fontSize: 13, color: 'var(--dsw-alias-label-secondary)', lineHeight: '22px' },
      // 静态 star 引导链接：只用既有主题 token，不引入新颜色 / 硬编码颜色。
      starLink: { color: 'var(--dsw-alias-label-tertiary)', textDecoration: 'underline', borderRadius: 'var(--dsw-radius-sm)', marginLeft: 6 },
      choiceBtn: active => ({
        cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, lineHeight: '20px',
        padding: '11px 14px', borderRadius: 'var(--dsw-radius-md)', textAlign: 'left',
        border: '1px solid ' + (active ? 'var(--dsw-alias-border-selected)' : 'var(--dsw-alias-border-l2)'),
        color: 'var(--dsw-alias-label-primary)',
        background: active ? 'var(--dsw-alias-interactive-bg-hover)' : 'var(--dsw-alias-bg-layer-1)',
        boxShadow: active ? 'inset 0 0 0 1px var(--dsw-alias-border-selected)' : 'none',
        display: 'flex', flexDirection: 'column', gap: 3, minWidth: 130,
      }),
      choiceTitle: { fontWeight: 600 },
      choiceSub: { fontSize: 11, color: 'var(--dsw-alias-label-tertiary)', lineHeight: '17px' },
      step: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', fontSize: 13, lineHeight: '20px' },
      stepNum: {
        flex: 'none', width: 22, height: 22, borderRadius: '50%',
        background: 'var(--dsw-alias-interactive-bg-hover)', color: 'var(--dsw-alias-label-primary)',
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11,
        border: '1px solid var(--dsw-alias-border-l2)',
      },
      arrow: { color: 'var(--dsw-alias-label-tertiary)', fontSize: 12, paddingLeft: 4 },
      // 链路 hop 编辑器的行内元素：拖动把手 / 批量勾选 / 搜索框。颜色只用 token。
      dragHandle: {
        cursor: 'grab', color: 'var(--dsw-alias-label-tertiary)', flex: 'none',
        userSelect: 'none', fontSize: 13, lineHeight: '20px',
      },
      stepSearch: { minWidth: 110, maxWidth: 180 },
      checkLabel: {
        display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none',
        color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '18px', cursor: 'pointer',
      },
      batchBox: {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)',
        padding: '8px 10px', background: 'var(--dsw-alias-bg-layer-1)', minWidth: 0,
      },
      batchList: {
        display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
        gap: 4, maxHeight: 190, overflowY: 'auto', marginTop: 6,
      },
      layerStack: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 },
      layer: {
        border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
        background: 'var(--dsw-alias-bg-layer-1)', minWidth: 0, overflow: 'clip',
      },
      layerSummary: {
        cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center', gap: 8,
        padding: '10px 14px', color: 'var(--dsw-alias-label-primary)',
        fontSize: 14, fontWeight: 500, lineHeight: '20px', userSelect: 'none',
      },
      layerChevron: {
        flex: 'none', fontSize: 12, color: 'var(--dsw-alias-label-tertiary)',
        transition: 'transform .15s ease', lineHeight: 1,
      },
      layerHint: { fontSize: 12, lineHeight: '18px', color: 'var(--dsw-alias-label-tertiary)', fontWeight: 400 },
      layerBody: {
        padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0,
      },
    }

    function Field({ label, children, help }) {
      return h('div', null,
        h('div', { style: S.row },
          h('span', { style: S.label }, label),
          h('span', { style: S.grow }, children),
        ),
        help ? h('div', { style: { ...S.muted, marginLeft: 96 } }, help) : null,
      )
    }

    function KV({ k, v }) {
      return h('div', { style: S.row },
        h('span', { style: S.label }, k),
        h('span', { style: S.code }, v === undefined || v === null ? '—' : String(v)),
      )
    }

    // Advanced options live in a native <details> that is CLOSED by default:
    // beginners never see JSON/weights/switches unless they deliberately opt in.
    // No state needed — the browser owns the open/closed state.
    function Advanced({ t, children }) {
      return h('details', { style: { borderTop: '1px solid var(--dsw-alias-border-l2)', paddingTop: 10 } },
        h('summary', {
          style: { cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', fontSize: 12, lineHeight: '20px' },
        }, t('advanced.title')),
        h('div', { style: { marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 } }, children),
      )
    }

    // R1 progressive-disclosure layer: default closed, browser-owned state.
    // Advanced layers carry data-advanced="true" for tests and future styling.
    function Layer({ title, hint, defaultOpen, children, advanced }) {
      return h('details', {
        style: S.layer,
        open: defaultOpen === true,
        ...(advanced ? { 'data-advanced': 'true' } : {}),
      },
        h('summary', { style: S.layerSummary },
          h('span', { style: S.layerChevron, 'data-layer-chevron': 'true', 'aria-hidden': true }, '▸'),
          h('span', { style: { flex: 1, minWidth: 0 } }, title),
          hint ? h('span', { style: S.layerHint }, hint) : null,
        ),
        h('div', { style: S.layerBody }, children),
      )
    }

    // 诊断行统一收纳：默认折叠，只有失败时才默认展开。mount/state/code/message
    // 这类内部串一律进这里，不占首屏。
    function DiagDetails({ t, lines, failed, title }) {
      const text = arr(lines).filter(Boolean)
      if (!text.length) return null
      return h('details', { style: { marginTop: 8 }, open: failed === true },
        h('summary', {
          style: {
            cursor: 'pointer', fontSize: 11,
            color: failed === true ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-tertiary)',
          },
        }, title || t('diag.title')),
        ...text.map((line, i) => h('div', {
          key: i,
          style: { ...S.muted, marginTop: 4, fontFamily: 'var(--ds-font-family-code, monospace)', fontSize: 11, overflowWrap: 'anywhere' },
        }, str(line))),
      )
    }

    // ---- overview ---------------------------------------------------------
    // Honest, runtime-free status: this page reads ONLY the configForms
    // snapshot (always reachable) plus static defaults. It never claims a
    // runtime "on/off" state it cannot prove, and it never shows a permanent
    // "checking…" spinner. It states what is CONFIGURED in plain language.
    // Account declarations are a client-side overlay only: the Host owns the
    // real billing evidence, so a declared multiplier/costModel can add a
    // 'declared' free signal but never override probe/ledger hard evidence.
    // Multiple accounts may list the same model id — any one declaring free
    // (multiplier===0 / costModel==='free') wins. Read both the nested ranking
    // field (canonical, lib/ranking.js) and the legacy flat alias.
    const accountDeclaredOf = config => {
      const out = {}
      for (const a of arr(config?.accounts)) {
        // Host reads ONLY account.ranking.*; a legacy flat value is a read-only
        // fallback that the next save migrates into the nested block.
        const ranking = obj(a?.ranking)
        const mul = ranking.priceMultiplier ?? a?.priceMultiplier
        const costModel = str(ranking.costModel ?? a?.costModel)
        for (const model of arr(a?.models)) {
          const id = str(model)
          if (!id) continue
          const prev = obj(out[id])
          out[id] = {
            priceMultiplier: Number.isFinite(mul) ? mul : prev.priceMultiplier,
            costModel: costModel || prev.costModel,
          }
        }
      }
      return out
    }
    function Overview({ t, localConfig, pi, availProjection, probeVerdicts, probeEnabled, probeDiag, onProbe, applyPreset, working, presetNotice, costService, onOpenCost, onOpenDefaultEffort, showDetails = true, detailsOnly = false }) {
      const cfg = obj(localConfig)
      const configuredChains = obj(cfg.chains)
      const chainCount = Object.keys(configuredChains).length
      // Unconfigured means the Host auto-discovers; never imply a user chain.
      const chainsLabel = chainCount > 0 ? chainCount : t('status.autoDiscovery')
      const accounts = arr(cfg.accounts).length
      // 真值只认用户实际写入的 ranking 配置；缺省即"内置均衡默认"，
      // 绝不把代码默认值 balanced 冒充成用户的选择（那是上一版的假状态）。
      const rankingCfg = obj(cfg.ranking)
      const hasRanking = Object.keys(rankingCfg).length > 0
      const rankingOn = hasRanking && rankingCfg.enabled === true
      const strategy = hasRanking ? (str(rankingCfg.strategy) || DEFAULT_RANKING_STRATEGY) : ''
      const strategyName = STRATEGY_LABEL_KEYS[strategy] ? t(STRATEGY_LABEL_KEYS[strategy]) : strategy
      // pi-ai 真实资源（只读，防空）。
      const providerCount = arr(pi?.providers).length
      const modelCount = arr(pi?.models).length
      const piLoaded = pi?.loaded === true
      // 首屏健康三态：null=加载中（骨架占位，固定高度无跳变）；false=读取失败（块内一句 + 上次成功时间 + 重试文字按钮）；
      // 对象=真实快照。缺失值显示 —；区分空/零/读取失败。
      const [health, setHealth] = useState(null)
      const [healthLastOkAt, setHealthLastOkAt] = useState(null)
      const [healthTick, setHealthTick] = useState(0)
      useEffect(() => {
        let alive = true
        const load = async () => {
          let next = false
          try {
            const res = await costService?.accountHealth?.()
            if (res && res.ok) next = res.value ?? false
          } catch { next = false }
          if (alive) {
            setHealth(next)
            if (next !== false) setHealthLastOkAt(Date.now())
          }
        }
        void load()
        return () => { alive = false }
      }, [costService, healthTick])
      const healthAccounts = health && health !== false ? arr(health.accounts) : []
      const coolingCount = healthAccounts.filter(a => {
        const state = str(a?.state).toUpperCase()
        return state === 'COOLING' || state === 'HALF_OPEN'
      }).length
      const healthText = health === null
        ? t('overview.healthLoading')
        : health === false
          ? t('overview.healthNoChannel')
          : health.enabled === false
            ? t('overview.healthDisabled')
            : fmt(t, 'overview.healthLine', { accounts: healthAccounts.length, cooling: coolingCount })
      const healthLastOkText = healthLastOkAt ? new Date(healthLastOkAt).toLocaleString() : '—'
      const defaultEffortValue = effortOf(cfg)
      const defaultEffortName = t(`virtualEffort.${defaultEffortValue}`) || defaultEffortValue || '—'
      // 真值判定：有足够真实成功样本 -> HEALTHY(显示可用)；否则 UNKNOWN。
      // 静态 unavailable 永不作为最终结论 —— "双源零成功"已被证伪。
      const statusOf = id => {
        const observed = obj(availProjection)[id]
        const samples = Number(observed?.samples ?? 0)
        if (samples >= AVAIL_HIGH_SAMPLES) return { key: 'healthy', ok: true, reviewed: true, samples }
        if (samples > 0) return { key: 'unknown', ok: false, reviewed: false, samples }
        return { key: 'unknown', ok: false, reviewed: false, samples: 0 }
      }
      // 账号声明覆盖层：用户填的 priceMultiplier=0 / costModel=free 必须进入
      // 免费判据；declared 只是弱证据，probe metered / 正成本仍由契约函数否决。
      const declared = accountDeclaredOf(cfg)
      // task-106 "可能免费"宽松判据 —— 宁可多列不可漏，任一弱信号命中即入选。
      // 证据：真实免费模型（账本/registry）名字/id 全含 free（hy4-flash-free /
      // hy4flash-free / web-search-free / cat-jam-free / longcat-2.5-preview-free /
      // step-5-preview-free），付费模型（deepseek-v4.1-flash / glm-5.3-flash）不含。
      // 因此 id/name/group 含 free 为主判据，配合 seed + tier=free 投影。
      // 不会塞满 176：付费模型三项都不含 free、不在 seed、tier 非 free → 不命中。
      const isPossiblyFree = m => {
        const id = str(m?.id ?? m), provider = str(m?.group)
        // NF3: one contract for all three free checks. Host freeSignal tag
        // (measured/declared/weak) wins; otherwise classify locally from the
        // probe verdict + available weak signals. Unknown never blocks weak.
        // Host tuple tag first; legacy top-level tag is the fallback.
        const tagged = freeTagOf(obj(tupleScope(availProjection, id, provider))[id])
        // Host 的 none 是付费硬证据，同样一票否决；只有标签缺失才本地弱判。
        if (tagged) return tagged.free
        return freeSignal({
          provider, model: id, name: str(m?.name), group: provider,
          probeVerdict: str(obj(probeVerdicts)[`${provider}/${id}`]),
          priceTier: str(obj(availProjection)[id]?.tier),
          priceMultiplier: obj(declared[id]).priceMultiplier,
          costModel: str(obj(declared[id]).costModel),
        }).free
      }
      // Exclude virtual smart副本: the same free model id appears twice in
      // modelCatalog — a real group entry (keep) and a group==='smart' mirror
      // (drop). Reuse VIRTUAL_PROVIDERS (defined below at module scope; this is
      // a function body so it runs after all module consts are initialized).
      // Smart Gateway itself stays visible above via pi.smartTag — visible ≠ listed.
      // task-105: 去掉静态白名单过滤门槛。旧实现的硬编码 7 条 seed 白名单曾是
      // 准入条件，用户在 DSH 新加的 provider/model 不在表里就被永久
      // 滤掉——与"能发现"产品定调冲突。改为运行时数据驱动：pi.models 里所有
      // 非虚拟模型都列出（虚拟 smart 副本仍过滤），可用性由双源投影如实标注。
      // 无样本的新模型显示"资费未确认（未复核）"，不声称它免费/不可用。
      const nonVirtualModels = arr(pi?.models)
        .filter(m => !VIRTUAL_PROVIDERS.has(str(m?.group)))
      // task-106 二次分区：宽松判据把"可能免费"的挑出来单独区，其余折叠。
      const maybeFreeModels = nonVirtualModels.filter(isPossiblyFree)
      const otherModels = nonVirtualModels.filter(m => !isPossiblyFree(m))
      const choices = [
        { id: 'balanced', title: t('preset.balanced'), sub: t('preset.balancedSub') },
        { id: 'cost-first', title: t('preset.cost'), sub: t('preset.costSub') },
        { id: 'speed-first', title: t('preset.speed'), sub: t('preset.speedSub') },
        { id: 'legacy', title: t('preset.legacy'), sub: t('preset.legacySub') },
      ]
      // R2 首屏：状态一句话 + 四预设 + 默认强度一行。细节收进 R1 Layer1。
      const heroTitle = rankingOn ? t('hero.configured') : t('hero.defaultTitle')
      const heroExplain = rankingOn
        ? fmt(t, 'hero.configuredExplain', { strategy: strategyName })
        : t('hero.defaultExplain')
      const statusText = health === null
        ? t('overview.healthLoading')
        : health === false
          ? t('overview.healthNoChannel')
          : health.enabled === false
            ? t('overview.healthDisabled')
            : fmt(t, 'overview.healthLine', { accounts: healthAccounts.length, cooling: coolingCount })
      const statusBlock = health === null
        ? h('div', { style: { ...S.muted, minHeight: 44, display: 'flex', alignItems: 'center' } }, statusText)
        : health === false
          ? h('div', { style: { ...S.err, minHeight: 44, display: 'flex', flexDirection: 'column', gap: 4, justifyContent: 'center' } },
            h('div', null, statusText),
            h('div', { style: { ...S.muted, fontSize: 12 } },
              fmt(t, 'overview.errorLastOk', { time: healthLastOkText }),
              ' · ',
              h('button', {
                type: 'button',
                onClick: () => setHealthTick(n => n + 1),
                style: { ...S.muted, cursor: 'pointer', padding: 0, border: 'none', background: 'none', textDecoration: 'underline', font: 'inherit', fontSize: 12 },
              }, t('overview.healthRetry')),
            ),
          )
          : h('button', {
            type: 'button', onClick: () => onOpenCost?.(),
            style: { ...S.muted, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', padding: 0, border: 'none', background: 'none', minHeight: 44, display: 'flex', alignItems: 'center' },
          }, `${statusText} ›`)
      const heroCard = h('div', { style: S.hero },
        h('div', { style: S.heroTitle }, heroTitle),
        h('div', { style: S.heroText }, heroExplain),
        statusBlock,
        h('div', { style: { ...S.muted, marginTop: 2 } },
          `v${PLUGIN_VERSION} · `,
          h('a', {
            href: 'https://github.com/pengtang1024/dsh-smart-provider',
            target: '_blank', rel: 'noopener noreferrer',
            style: { ...S.muted, textDecoration: 'none' },
          }, '⭐ ' + t('star.link')),
        ),
        h('div', { style: { ...S.heroText, marginTop: 2 } },
          fmt(t, 'overview.factLine', { chains: chainsLabel, accounts, strategy: rankingOn ? strategyName : t('status.builtinDefault') }),
        ),
      )
      const presetCard = h('div', { style: S.card },
        h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('preset.pick')),
        h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
          choices.map(c => h('button', {
            key: c.id, type: 'button', disabled: !!working,
            style: S.choiceBtn(rankingOn && strategy === c.id),
            onClick: () => applyPreset?.(c.id),
          },
            h('span', { style: S.choiceTitle }, c.title),
            h('span', { style: S.choiceSub }, c.sub),
          )),
        ),
        working ? h('div', { style: { ...S.muted, marginTop: 8 } }, t('preset.applying')) : null,
        presetNotice ? h('div', { style: { ...(presetNotice.ok ? S.ok : S.err), marginTop: 8 } }, presetNotice.msg) : null,
      )
      const defaultEffortLine = h('div', { style: { ...S.card, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        h('span', { style: S.muted }, fmt(t, 'overview.defaultEffortLine', { name: defaultEffortName || '—' })),
        h('button', {
          type: 'button',
          onClick: () => onOpenDefaultEffort?.(),
          style: { ...S.muted, cursor: 'pointer', padding: 0, border: 'none', background: 'none', textDecoration: 'underline', font: 'inherit' },
        }, t('overview.change')),
      )
      const modelsDetail = h('details', { style: S.card },
        h('summary', { style: S.summary },
          piLoaded
            ? fmt(t, 'pi.availableN', { models: modelCount, providers: providerCount })
            : t('pi.available'),
          fmt(t, 'pi.freeCount', { n: maybeFreeModels.length }),
          probeEnabled && maybeFreeModels.length > 0
            ? h('button', {
              type: 'button', style: { ...S.btn },
              onClick: e => { e.preventDefault(); onProbe?.(maybeFreeModels, true) },
            }, t('pi.probeBtn'))
            : null,
        ),
        h('div', { style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 4 } },
          !piLoaded
            ? h('div', { style: S.muted }, t('pi.loading'))
            : (providerCount === 0 && modelCount === 0)
              ? h('div', { style: S.muted }, t('pi.empty'))
              : h('div', null,
                h(KV, { k: t('pi.providers'), v: providerCount }),
                h(KV, { k: t('pi.models'), v: modelCount }),
                providerCount > 0
                  ? h('div', { style: { ...S.muted, marginTop: 4 } },
                    fmt(t, 'pi.providerNames', {
                      names: arr(pi.providers).map(p => {
                        const id = str(p?.id)
                        const name = str(p?.name) || id
                        return id === 'smart' ? t('pi.smartTag') : name
                      }).join('、'),
                    }))
                  : null,
                h('details', { style: { marginTop: 6 } },
                  h('summary', { style: { cursor: 'pointer', fontSize: 12 } }, t('pi.maybeFree')),
                  h('div', { style: { marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: 6 } },
                    maybeFreeModels.length > 0
                      ? maybeFreeModels.map(m => {
                        const id = str(m?.id ?? m)
                        const st = statusOf(id)
                        const tagged = freeTagOf(obj(tupleScope(availProjection, id, str(m?.group)))[id])
                        const probe = str(obj(probeVerdicts)[`${str(m?.group)}/${id}`])
                        const confirmed = tagged?.level === 'measured' || probe === 'free'
                        const label = confirmed ? t('pi.freeConfirmedTag') : t('pi.freePossibleTag')
                        const samples = st.samples ?? 0
                        const dataLabel = st.key === 'healthy' ? t('pi.availableTag')
                          : samples > 0 ? t('pi.unknownTag') : t('health.stateUnknown')
                        return h('span', { key: id, style: S.pill(st.key === 'healthy') },
                          `${str(m?.name) || id} · ${label} · ${dataLabel}`)
                      })
                      : h('div', { style: S.muted }, t('pi.noMaybeFree')),
                  ),
                  h('div', { style: { ...S.muted, marginTop: 4, fontSize: 11 } }, t('pi.freeModelsHint')),
                  otherModels.length > 0
                    ? h('details', { style: { marginTop: 6 } },
                      h('summary', { style: { ...S.summary, fontSize: 12, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' } },
                        fmt(t, 'pi.otherModels', { n: otherModels.length })),
                      h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 } },
                        otherModels.map(m => {
                          const id = str(m?.id ?? m)
                          return h('span', { key: id, style: S.pill(false) }, str(m?.name) || id)
                        })),
                    )
                    : null,
                  h('div', { style: { ...S.muted, marginTop: 2, fontSize: 11 } }, t('pi.otherProvidersHint')),
                ),
              ),
          h(DiagDetails, {
            t,
            title: t('pi.diagnostics'),
            failed: /ok=false|异常|未挂载|失败|err=/.test(str(probeDiag)),
            lines: [
              `pi: ${str(pi?.detail) || '—'}`,
              probeDiag ? `probe: ${probeDiag}` : '',
              `probeEnabled=${probeEnabled === true} verdicts=${Object.keys(obj(probeVerdicts)).length} samples=${Object.keys(obj(availProjection)).length}`,
            ],
          }),
        ),
      )
      if (detailsOnly) return modelsDetail
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
        heroCard,
        presetCard,
        defaultEffortLine,
        ...(showDetails ? [modelsDetail] : []),
      )
    }

    // ---- cost-pill settings card (BX2) ------------------------------------
    // The pill config existed in schema.js but no control ever wrote it, so a
    // beginner could not turn it on. This card owns all three writes and is
    // the regression gate for the pill contract; the first screen carries the
    // two everyday controls, and the refresh interval has its own plain field
    // in detail settings (see CostPillRefreshField). Internal values are the
    // Host's real conversation slot names.
    function CostPillSettingsCard({ t, config, revision, mutate, bare = false, active = true }) {
      const enabled = config?.[COST_PILL_ENABLED_KEY] === true
      const position = costPillPositionOf(config?.[COST_PILL_POSITION_KEY])
      const refreshMs = costPillRefreshMsOf(config?.[COST_PILL_REFRESH_KEY])
      const [draftMs, setDraftMs] = useState(String(refreshMs))
      const [notice, setNotice] = useState(null)
      useEffect(() => { setDraftMs(String(costPillRefreshMsOf(config?.[COST_PILL_REFRESH_KEY]))) }, [config?.[COST_PILL_REFRESH_KEY]])
      const save = useCallback(async (path, value) => {
        setNotice(null)
        const res = await mutate([{ op: 'set', path, value }], revision)
        setNotice(res?.ok === true
          ? { ok: true, msg: t('action.saved') }
          : { ok: false, msg: `${t('error.saveFailed')}${res?.detail ? '（' + res.detail + '）' : ''}` })
      }, [mutate, revision, t])
      const parsedMs = Number(draftMs)
      // Empty is NOT "0": Number('') is 0, and 0 is the explicit opt-out. Clearing
      // the field used to silently disable auto-refresh on blur.
      const validMs = String(draftMs).trim() !== ''
        && (parsedMs === 0 || (Number.isFinite(parsedMs) && parsedMs >= 1000))
      const refreshLabel = refreshMs === 0 ? t('costPill.autoRefresh') + ': off' : `${refreshMs} ms`
      const body = h('div', { style: bare ? null : { marginTop: 8 } },
        h('div', { style: { ...S.muted, marginBottom: 8 } }, t('costPill.cardHelp')),
        h(Field, { label: t('costPill.enabled'), help: t('costPill.enabledHelp') },
          h('input', {
            type: 'checkbox', checked: enabled,
            'aria-label': t('costPill.enabled'),
            onChange: e => { void save([COST_PILL_ENABLED_KEY], e.target.checked) },
          }),
        ),
        h(Field, { label: t('costPill.position'), help: t('costPill.positionHelp') },
          select(COST_PILL_SLOTS.map(v => ({ v, l: t('costPill.pos.' + v) })), position,
            value => { void save([COST_PILL_POSITION_KEY], value) }, t('costPill.position')),
        ),
        h(Field, { label: t('costPill.refreshMs'), help: t('costPill.refreshMsHelp') },
          h('input', {
            type: 'number', min: 1000, step: 1000,
            value: draftMs, 'aria-label': t('costPill.refreshMs'),
            onChange: e => setDraftMs(e.target.value),
            onBlur: () => { if (validMs) void save([COST_PILL_REFRESH_KEY], parsedMs) },
            onKeyDown: e => { if (e.key === 'Enter' && validMs) void save([COST_PILL_REFRESH_KEY], parsedMs) },
            style: S.input,
          }),
        ),
        !validMs ? h('div', { style: { ...S.err, marginLeft: 96 } }, t('costPill.refreshInvalid')) : null,
        notice ? h('div', { style: { ...(notice.ok ? S.ok : S.err), marginTop: 6 } }, notice.msg) : null,
      )
      if (bare) {
        return h('div', { style: S.card },
          h('div', { style: { fontWeight: 500, marginBottom: 8 } },
            `${t('costPill.cardTitle')} · ${enabled ? t('status.yes') : t('status.no')} · ${t('costPill.position')}: ${t('costPill.pos.' + position)} · ${refreshLabel}`,
          ),
          body,
        )
      }
      return h('details', { style: S.card },
        h('summary', { style: { cursor: 'pointer', fontWeight: 500 } },
          `${t('costPill.cardTitle')} · ${enabled ? t('status.yes') : t('status.no')} · ${t('costPill.position')}: ${t('costPill.pos.' + position)} · ${refreshLabel}`,
        ),
        body,
      )
    }

    // The advanced settings group must stay a config list, not a copy of the
    // first-screen card. This field exposes the one remaining tuning knob —
    // the automatic refresh interval — through the same mutate path.
    function CostPillRefreshField({ t, config, revision, mutate }) {
      const key = config?.[COST_PILL_REFRESH_KEY]
      const [draftMs, setDraftMs] = useState(String(costPillRefreshMsOf(key)))
      const [notice, setNotice] = useState(null)
      useEffect(() => { setDraftMs(String(costPillRefreshMsOf(key))) }, [key])
      const parsedMs = Number(draftMs)
      // Same rule as CostPillSettingsCard: empty keeps the current value.
      const validMs = String(draftMs).trim() !== ''
        && (parsedMs === 0 || (Number.isFinite(parsedMs) && parsedMs >= 1000))
      const save = useCallback(async value => {
        setNotice(null)
        const res = await mutate([{ op: 'set', path: COST_PILL_REFRESH_KEY, value }], revision)
        setNotice(res?.ok === true
          ? t('action.saved')
          : `${t('error.saveFailed')}${res?.detail ? '（' + res.detail + '）' : ''}`)
      }, [mutate, revision, t])
      return h('div', { style: { marginTop: 10 } },
        h(Field, { label: t('costPill.refreshMs'), help: t('costPill.refreshMsHelp') },
          h('input', {
            type: 'number', min: 1000, step: 1000, value: draftMs,
            'aria-label': t('costPill.refreshMs'), style: S.input,
            onChange: e => setDraftMs(e.target.value),
            onBlur: () => { if (validMs) void save(parsedMs) },
            onKeyDown: e => { if (e.key === 'Enter' && validMs) void save(parsedMs) },
          }),
        ),
        !validMs ? h('div', { style: { ...S.err, marginLeft: 96 } }, t('costPill.refreshInvalid')) : null,
        notice ? h('div', { style: { ...S.muted, marginTop: 6 } }, notice) : null,
      )
    }

    // ---- default thinking effort (schema.js `defaultEffort`) ---------------
    // SPEC §2/§7: effort is an independent config key, never a model-id suffix.
    // auto = soft bias from the selected virtual model plus classifyTask's
    // task signal; a manual level fully overrides it. Every option label is a
    // virtualEffort.* locale key rendered through t() (no Chinese in en UI).
    function DefaultEffortSettingsCard({ t, config, revision, mutate }) {
      const value = effortOf(config)
      const [notice, setNotice] = useState(null)
      const save = useCallback(async next => {
        setNotice(null)
        const res = await mutate([{ op: 'set', path: [DEFAULT_EFFORT_KEY], value: next }], revision)
        setNotice(res?.ok === true
          ? { ok: true, msg: t('action.saved') }
          : { ok: false, msg: `${t('error.saveFailed')}${res?.detail ? '（' + res.detail + '）' : ''}` })
      }, [mutate, revision, t])
      // auto 默认且推荐；手动档位仍可选但不鼓励（用户口径）。保持低噪声 select，不锁死。
      const options = VIRTUAL_EFFORT_IDS.map(id => ({
        v: id,
        l: id === 'auto' ? (t('defaultEffort.autoOption') || t('virtualEffort.auto')) : t(`virtualEffort.${id}`),
      }))
      return h('div', { style: S.card },
        h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('defaultEffort.title')),
        h(Field, { label: t('defaultEffort.label'), help: t('defaultEffort.help') },
          select(options, value, v => { void save(v) }, t('defaultEffort.label')),
        ),
        notice ? h('div', { style: { ...(notice.ok ? S.ok : S.err), marginTop: 6 } }, notice.msg) : null,
      )
    }

    // ---- conversation model picker visibility (schema.js `hideOtherProviders`) ----
    // The picker filter lives in the client catalog; this card is its only
    // writer. Unlike chains/accounts it saves immediately: a display toggle has
    // no draft worth guarding, and the catalog store re-reads the form.
    function ModelPickerSettingsCard({ t, config, revision, mutate }) {
      const hidden = hideOtherProvidersOf(config)
      const [notice, setNotice] = useState(null)
      const save = useCallback(async next => {
        setNotice(null)
        const res = await mutate([{ op: 'set', path: [HIDE_OTHER_PROVIDERS_KEY], value: next }], revision)
        setNotice(res?.ok === true
          ? { ok: true, msg: t('action.saved') }
          : { ok: false, msg: `${t('error.saveFailed')}${res?.detail ? '（' + res.detail + '）' : ''}` })
      }, [mutate, revision, t])
      return h('div', { style: S.card },
        h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('modelPicker.title')),
        h(Field, { label: t('modelPicker.hideOthers'), help: t('modelPicker.hideOthersHelp') },
          h('input', {
            type: 'checkbox', checked: hidden,
            'aria-label': t('modelPicker.hideOthers'),
            onChange: e => { void save(e.target.checked) },
          }),
        ),
        notice ? h('div', { style: { ...(notice.ok ? S.ok : S.err), marginTop: 6 } }, notice.msg) : null,
      )
    }

    // ---- chains -----------------------------------------------------------
    // Fallback lists are used ONLY when the pi snapshot is empty/not loaded —
    // never the source of truth. The real lists come from the runtime pi snapshot
    // so a user can pick EVERY provider/model DSH actually has (product rule:
    // "may not auto-discover, but must be discoverable because it is selectable").
    const FALLBACK_PROVIDERS = ['opencode-go', 'xiaomi-token-plan-cn', 'xiaomi', 'trae', 'workbuddy', 'opencode-zen', 'qoder']
    const FALLBACK_MODELS = ['deepseek-v4.1-flash', 'deepseek-v4-flash', 'glm-5.3-flash', 'glm-5.3', 'mimo-v2.6-flash']
    // pi.providers = [{id,name}], pi.models = [{id,name,group}]
    // Virtual routing must never be selectable as a hop — that would make the
    // scheduler route to itself (Host already excludes provider==='smart' in
    // chains.js:44 / index.js:161). deepseek-account is excluded at the pi
    // producer (:997). Here we exclude the smart meta-provider specifically;
    // the overview still SHOWS Smart Gateway (pi.smartTag) — visible ≠ selectable.
    const VIRTUAL_PROVIDERS = new Set(['smart'])
    const providerOptions = pi => {
      const list = arr(pi?.providers)
        .map(p => ({ id: str(p?.id), name: str(p?.name) || str(p?.id) }))
        .filter(p => p.id && !VIRTUAL_PROVIDERS.has(p.id))
        .map(p => ({ v: p.id, l: p.name }))
      return list.length ? list : FALLBACK_PROVIDERS.map(v => ({ v, l: v }))
    }
    const modelOptions = (pi, t) => {
      // Exclude models whose catalog group is a virtual provider (smart-only
      // models). Real providers' models remain fully selectable (task-81).
      const list = arr(pi?.models)
        .filter(m => !VIRTUAL_PROVIDERS.has(str(m?.group)))
        .map(m => ({ v: str(m?.id ?? m), l: str(m?.name) || modelLabel(str(m?.id ?? m), t) }))
        .filter(o => o.v)
      return list.length ? list : FALLBACK_MODELS.map(m => ({ v: m, l: modelLabel(m, t) }))
    }
    // 带 provider 归属的模型目录：链路 hop 的 provider 下拉直接用当前 hop 的
    // provider 收窄模型候选（同一个 provider 一台机器一套模型），不需要再加一个
    // 独立的过滤控件。`g` 来自 pi.models[].group；目录缺 group 时保持可见，
    // 否则 pi 未加载时（FALLBACK_MODELS）所有模型都会被隐藏。
    const modelCatalog = (pi, t) => {
      const list = arr(pi?.models)
        .filter(m => !VIRTUAL_PROVIDERS.has(str(m?.group)))
        .map(m => {
          const id = str(m?.id ?? m)
          return { v: id, l: str(m?.name) || modelLabel(id, t), g: str(m?.group) }
        })
        .filter(o => o.v)
      return list.length ? list : FALLBACK_MODELS.map(m => ({ v: m, l: modelLabel(m, t), g: '' }))
    }
    // ≥N real success samples = high enough confidence to show an explicit
    // status (design §7 FREE_LEDGER_SAMPLES). Below that = UNKNOWN/unreviewed.
    const AVAIL_HIGH_SAMPLES = 20
    // Derive a display projection from the Host's real ledger aggregation
    // (costDetail().byModel) — no new @Remote method, no inject, no requests.
    // Shape mirrors design §9 projectStatus: {modelId:{samples,failed}}; the
    // client decides confidence/health honestly from real success samples.
    const projectFromByModel = byModel => {
      const out = {}
      for (const g of arr(byModel)) {
        const id = str(g?.model)
        if (!id || VIRTUAL_PROVIDERS.has(str(g?.provider))) continue
        const success = (Number(g?.freeCalls) || 0) + (Number(g?.paidCalls) || 0)
        const failed = Number(g?.failedCalls) || 0
        const prev = out[id] ?? { samples: 0, failed: 0 }
        prev.samples += success
        prev.failed += failed
        out[id] = prev
      }
      return out
    }
    const select = (opts, value, onChange, ariaLabel) => h('select', {
      value, onChange: e => onChange(e.target.value), style: { ...S.input, ...S.select }, 'aria-label': ariaLabel,
    }, opts.map(o => h('option', { key: str(o.v ?? o), value: str(o.v ?? o) }, str(o.l ?? o))))

    // ---- chain hop pure helpers (also evaluated by the regression gate) -----
    // 下面三个纯函数由 ChainsTab 与 test/chain-editor.test.mjs 共用：测试在 vm
    // 里真实求值它们做行为断言，而不是只 grep 源码。
    // 1) 模型搜索：id / 名称大小写不敏感模糊匹配；空查询 = 不过滤。
    const filterModelOptions = (opts, search) => {
      const q = str(search).trim().toLowerCase()
      if (!q) return arr(opts)
      return arr(opts).filter(o => str(o?.v).toLowerCase().includes(q) || str(o?.l).toLowerCase().includes(q))
    }
    // 2) provider 收窄：选中 provider 有已知归属时才裁剪；目录里没有该 provider
    //    的模型（pi 未加载 / group 缺失）时保持全量，绝不让下拉变空。
    const narrowByProvider = (opts, provider) => {
      const p = str(provider)
      const list = arr(opts)
      if (!p) return list
      const owned = list.filter(o => str(o?.g) === p)
      return owned.length ? owned : list
    }
    // 3) 一键生成顺序：modelPositions() 的全部 rows → 按 group 再按 id 确定性
    //    排序，同 provider+model 只保留一次；空输入 = 空数组（不编造顺序）。
    const buildAllModelHops = rows => {
      const out = []
      const seen = new Set()
      for (const row of arr(rows)) {
        const provider = str(row?.group)
        const model = str(row?.id)
        if (!provider || !model) continue
        const key = provider + '\u0000' + model
        if (seen.has(key)) continue
        seen.add(key)
        out.push({ provider, model })
      }
      out.sort((a, b) => a.provider === b.provider
        ? (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)
        : (a.provider < b.provider ? -1 : 1))
      return out
    }
    // 3b) 保底：当前选中的模型即使在过滤后仍留在下拉里，否则 select 的 value
    //     找不到匹配项会显示成第一项，用户看到的和实际保存值不一致。
    const withSelected = (opts, value, label) => {
      const list = arr(opts)
      const v = str(value)
      if (!v || list.some(o => str(o?.v) === v)) return list
      return [...list, { v, l: str(label) || v, g: '' }]
    }
    // 4) 拖动排序：把 from 位置的 hop 移到 to 位置；越界或原地 = 原顺序。
    const reorderHops = (hops, from, to) => {
      const list = [...arr(hops)]
      const i = Number(from)
      const j = Number(to)
      if (!Number.isInteger(i) || !Number.isInteger(j)) return list
      if (i < 0 || j < 0 || i >= list.length || j >= list.length || i === j) return list
      const [moved] = list.splice(i, 1)
      list.splice(j, 0, moved)
      return list
    }

    // Automatic model discovery editor: the Host owns the catalog and ordering.
    // The user only excludes models; an empty exclusion list means "use everything".
    // Normalized to the SAME key shape as the draft, otherwise the dirty check
    // compares `{provider,model}` objects against plain `provider/model` strings
    // and a freshly loaded config always looks modified.
    const excludedKeys = value => arr(value)
      .map(x => typeof x === 'string' ? x : (str(x?.provider) && str(x?.model) ? str(x.provider) + '/' + str(x.model) : ''))
      .filter(Boolean)
      .sort()
    function ChainsTab({ t, revision, mutate, config, costService, onDirtyChange }) {
      const [posRows, setPosRows] = useState({ status: 'loading', rows: [] })
      const [excluded, setExcluded] = useState(() => new Set(excludedKeys(config?.excludedModels)))
      const [savedSig, setSavedSig] = useState(() => stableSig(excludedKeys(config?.excludedModels)))
      const [msg, setMsg] = useState(null)
      useEffect(() => {
        let alive = true
        const load = async () => {
          let next = { status: 'unavailable', rows: [] }
          try {
            const res = await costService?.modelPositions?.()
            if (res?.ok === true) {
              const value = obj(res.value)
              next = value.enabled === true && Array.isArray(value.rows)
                ? { status: 'ok', rows: buildAllModelHops(value.rows) }
                : { status: 'unavailable', rows: [] }
            }
          } catch { next = { status: 'unavailable', rows: [] } }
          if (alive) setPosRows(next)
        }
        void load()
        return () => { alive = false }
      }, [costService])
      useEffect(() => {
        setExcluded(new Set(excludedKeys(config?.excludedModels)))
        setSavedSig(stableSig(excludedKeys(config?.excludedModels)))
      }, [stableSig(config?.excludedModels ?? [])])
      const discovered = posRows.rows
      const current = [...excluded].filter(Boolean).sort()
      const dirty = stableSig(current) !== savedSig
      useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
      const legacyChains = config?.chains && typeof config.chains === 'object' && Object.keys(config.chains).some(k => arr(config.chains[k]).length)
      const toggle = hop => {
        const key = hop.provider + '/' + hop.model
        setExcluded(prev => {
          const next = new Set(prev)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }
      const save = async (reset = false) => {
        const value = reset ? [] : current.map(key => {
          const slash = key.indexOf('/')
          return { provider: key.slice(0, slash), model: key.slice(slash + 1) }
        })
        const ops = [{ op: 'set', path: ['excludedModels'], value }]
        if (reset || legacyChains) ops.push({ op: 'set', path: ['chains'], value: {} })
        const result = await mutate(ops, revision)
        const ok = result === true || result?.ok === true
        setMsg({ ok, msg: ok ? (reset ? t('chains.resetDone') : t('action.saved')) : t('error.saveFailed') })
        if (ok) {
          setExcluded(new Set(value.map(x => x.provider + '/' + x.model)))
          // `dirty` compares against plain "provider/model" keys, so the
          // baseline must use the same shape or the card stays dirty forever.
          setSavedSig(stableSig(value.map(x => x.provider + '/' + x.model)))
        }
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: S.hero },
          h('div', { style: S.heroTitle }, t('chains.discoveryTitle')),
          h('div', { style: S.heroText }, t('chains.discoveryExplain')),
        ),
        legacyChains ? h('div', { style: { ...S.muted, padding: 8, border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 6 } }, t('chains.legacyNotice')) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--dsw-alias-border-l1)', paddingBottom: 10 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: S.sectionTitle }, t('chains.cardTitle')),
            h('span', { style: S.badge('var(--dsw-alias-label-secondary)') }, t('virtualModel.smart')),
            dirty ? h('span', { style: S.unsaved }, t('card.unsaved')) : null,
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            msg ? h('span', { style: msg.ok ? S.ok : S.err }, msg.msg) : null,
            h('button', { type: 'button', style: S.btn, onClick: () => { void save(true) } }, t('chains.resetAll')),
            h('button', { type: 'button', style: S.primary, disabled: !dirty, onClick: () => { void save(false) } }, t('action.save')),
          ),
        ),
        posRows.status === 'loading' ? h('div', { style: S.muted }, t('chains.discoveryLoading'))
          : posRows.status !== 'ok' ? h('div', { style: S.muted }, t('chains.discoveryUnavailable'))
          : h('div', { style: S.card },
            h('div', { style: { ...S.muted, marginBottom: 8 } }, fmt(t, 'chains.discoveryCount', { n: discovered.length })),
            discovered.length ? discovered.map(hop => {
              const key = hop.provider + '/' + hop.model
              const isExcluded = excluded.has(key)
              return h('label', { key, style: { ...S.row, opacity: isExcluded ? 0.55 : 1, cursor: 'pointer' } },
                h('input', { type: 'checkbox', checked: !isExcluded, onChange: () => toggle(hop), 'aria-label': fmt(t, 'chains.modelToggle', { model: hop.model }) }),
                h('span', { style: { flex: 1 } }, hop.model),
                h('span', { style: S.muted }, hop.provider),
              )
            }) : h('div', { style: S.muted }, t('chains.discoveryEmpty')),
          ),
      )
    }

    // Volatile advanced parameters (schema.js): timeout / fallback cap+budget /
    // cost ledger dir+enabled. They live at the config ROOT, not under
    // ranking.routing — this card writes them through mutate() (volatile: apply
    // immediately, no restart). Blank or invalid input writes nothing so the
    // schema default stays in charge; no key outside this allowlist is touched.
    const ADVANCED_VOLATILE_KEYS = ['timeoutMs', 'fallbackMaxAttempts', 'fallbackBudgetMs', 'costDir', 'costEnabled']
    function AdvancedSettingsCard({ t, config, revision, mutate }) {
      const c = obj(config)
      const busyRef = useRef(false)
      // A blur that lands while a save is in flight must not be dropped: queue
      // the newest value PER KEY and replay them after the current one settles.
      // A single slot silently lost the middle save when three fields blurred
      // in a row against a slow write.
      const pendingRef = useRef(new Map())
      const revisionRef = useRef(revision)
      revisionRef.current = revision
      const [msg, setMsg] = useState(null)
      const [draft, setDraft] = useState(() => ({
        timeoutMs: Number.isFinite(Number(c.timeoutMs)) ? String(c.timeoutMs) : '',
        fallbackMaxAttempts: Number.isFinite(Number(c.fallbackMaxAttempts)) ? String(c.fallbackMaxAttempts) : '',
        fallbackBudgetMs: Number.isFinite(Number(c.fallbackBudgetMs)) ? String(c.fallbackBudgetMs) : '',
        costDir: str(c.costDir),
      }))
      useEffect(() => {
        setDraft({
          timeoutMs: Number.isFinite(Number(c.timeoutMs)) ? String(c.timeoutMs) : '',
          fallbackMaxAttempts: Number.isFinite(Number(c.fallbackMaxAttempts)) ? String(c.fallbackMaxAttempts) : '',
          fallbackBudgetMs: Number.isFinite(Number(c.fallbackBudgetMs)) ? String(c.fallbackBudgetMs) : '',
          costDir: str(c.costDir),
        })
      }, [config])
      const saveValue = useCallback(async (key, value) => {
        if (!ADVANCED_VOLATILE_KEYS.includes(key)) return
        if (busyRef.current) {
          // Single-flight: one pending value per key, newest wins.
          pendingRef.current.set(key, value)
          return
        }
        busyRef.current = true
        let ok = false
        try {
          const res = await mutate([{ op: 'set', path: [key], value }], revisionRef.current)
          ok = res?.ok === true
        } catch { ok = false }
        busyRef.current = false
        setMsg({ ok, msg: ok ? t('advancedParams.saved') : t('advancedParams.saveFailed') })
        const pending = [...pendingRef.current]
        pendingRef.current.clear()
        // Replay only entries that differ from what was just saved (no duplicate write).
        for (const [pendingKey, pendingValue] of pending) {
          if (pendingKey !== key || pendingValue !== value) void saveValue(pendingKey, pendingValue)
        }
      }, [mutate, t])
      // Blank / non-numeric input writes nothing (schema default stays).
      const commitNumber = (key, raw, min, max) => {
        if (raw === '') return
        const n = Number(raw)
        if (!Number.isFinite(n)) return
        const value = Math.min(max, Math.max(min, n))
        void saveValue(key, value)
      }
      const commitCostDir = () => {
        const value = draft.costDir.trim()
        // Blank means "back to the default directory": WRITE '' (the schema
        // default), otherwise a previously saved custom path could never be
        // cleared. The help text ("leave blank for the default") stays true.
        void saveValue('costDir', value)
      }
      return h('div', { style: S.card, 'data-advanced': 'true' },
        h('div', { style: S.sectionTitle }, t('advancedParams.title')),
        h('div', { style: { ...S.muted, marginBottom: 8 } }, t('advancedParams.help')),
        h(Field, { label: t('advancedParams.timeoutLabel'), help: t('advancedParams.timeoutHelp') },
          h('input', {
            type: 'number', min: 1, step: 1000,
            value: draft.timeoutMs,
            placeholder: t('advancedParams.timeoutPh'),
            onChange: e => setDraft(d => ({ ...d, timeoutMs: e.target.value })),
            onBlur: () => commitNumber('timeoutMs', draft.timeoutMs, 1, Number.MAX_SAFE_INTEGER),
            style: S.input, 'aria-label': t('advancedParams.timeoutLabel'),
          })),
        h(Field, { label: t('advancedParams.attemptsLabel'), help: t('advancedParams.attemptsHelp') },
          h('input', {
            type: 'number', min: 1, max: 500, step: 1,
            value: draft.fallbackMaxAttempts,
            placeholder: t('advancedParams.attemptsPh'),
            onChange: e => setDraft(d => ({ ...d, fallbackMaxAttempts: e.target.value })),
            onBlur: () => commitNumber('fallbackMaxAttempts', draft.fallbackMaxAttempts, 1, 500),
            style: S.input, 'aria-label': t('advancedParams.attemptsLabel'),
          })),
        h(Field, { label: t('advancedParams.budgetLabel'), help: t('advancedParams.budgetHelp') },
          h('input', {
            type: 'number', min: 1000, step: 1000,
            value: draft.fallbackBudgetMs,
            placeholder: t('advancedParams.budgetPh'),
            onChange: e => setDraft(d => ({ ...d, fallbackBudgetMs: e.target.value })),
            onBlur: () => commitNumber('fallbackBudgetMs', draft.fallbackBudgetMs, 1000, Number.MAX_SAFE_INTEGER),
            style: S.input, 'aria-label': t('advancedParams.budgetLabel'),
          })),
        h(Field, { label: t('advancedParams.costDirLabel'), help: t('advancedParams.costDirHelp') },
          h('input', {
            type: 'text',
            value: draft.costDir,
            placeholder: t('advancedParams.costDirPh'),
            onChange: e => setDraft(d => ({ ...d, costDir: e.target.value })),
            onBlur: commitCostDir,
            style: S.input, 'aria-label': t('advancedParams.costDirLabel'),
          })),
        h(Field, { label: t('advancedParams.costEnabledLabel'), help: t('advancedParams.costEnabledHelp') },
          h('input', {
            type: 'checkbox', checked: c.costEnabled !== false,
            onChange: e => { void saveValue('costEnabled', e.target.checked) },
          })),
        msg ? h('div', { style: msg.ok ? S.ok : S.err }, msg.msg) : null,
      )
    }

    // ---- accounts + ranking -----------------------------------------------
    function RankingForm({ t, cfg, onChange }) {
      const c = obj(cfg)
      // Strategies are static metadata embedded in this client — no command
      // channel, always available, identical across installs.
      const strategies = STATIC_STRATEGIES
      const strategyId = str(c.strategy) || DEFAULT_RANKING_STRATEGY
      const selected = strategies.find(s => str(s?.id) === strategyId)
      // When weights are not configured, mirror the selected preset's weights so
      // the form is never blank on a fresh install.
      const configuredWeights = obj(c.weights)
      const weights = Object.keys(configuredWeights).length > 0
        ? configuredWeights
        : (selected?.weights ? { ...selected.weights } : DEFAULT_WEIGHTS)
      const set = (key, value) => onChange({ ...c, [key]: value })
      const number = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
      // Hop layer: the 12 scoring dimensions are a DIFFERENT vector from the 4
      // account factors above (lib/hop-scoring.js reads ranking.hopWeights).
      // Until the user edits, the sliders mirror the selected strategy preset.
      const hopConfigured = obj(c.hopWeights)
      const hopHasCustom = Object.keys(hopConfigured).length > 0
      const hopPreset = HOP_WEIGHT_PRESETS[strategyId] ?? HOP_WEIGHT_PRESETS.balanced
      const hopEffective = {}
      for (const id of HOP_DIMENSION_IDS) {
        hopEffective[id] = Number.isFinite(Number(hopConfigured[id]))
          ? Number(hopConfigured[id]) : hopPreset[id]
      }
      const setHop = (id, value) => set('hopWeights', { ...hopEffective, [id]: value })
      const resetHop = () => {
        const next = { ...c }
        delete next.hopWeights
        onChange(next)
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
        h(Field, { label: t('ranking.enabled'), help: t('ranking.enabledHelp') },
          // Host 语义：ranking 块整体缺省 = enabled true；块内 enabled 缺省才是 false。
          // 所以"没设置"必须显示为已开启，只有用户主动取消勾选才写 false。
          h('input', {
            type: 'checkbox', checked: c.enabled !== false,
            onChange: e => set('enabled', e.target.checked),
          }),
        ),
        h(Field, { label: t('ranking.strategy') },
          h('select', {
            value: strategyId,
            // Selecting a preset fills its weights immediately — visible proof
            // the presets are live, not a decorative empty dropdown.
            onChange: e => onChange(presetWrite(c, e.target.value)),
            style: { ...S.input, ...S.select },
          }, strategies.map(s => h('option', { key: str(s.id), value: str(s.id) }, `${str(s.id)} · ${t(s.labelKey)}`))),
        ),
        h('div', { style: { ...S.muted, marginLeft: 96, minHeight: 18 } },
          selected ? t(selected.descKey) : '',
        ),
        ['cost', 'speed', 'tier', 'load'].map(key =>
          h(Field, { key: 'account-' + key, label: t(`ranking.w.${key}`) },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('input', {
                type: 'range', min: 0, max: 1, step: 0.05, value: weights[key] ?? 0,
                onChange: e => {
                  const next = { ...weights, [key]: number(e.target.value, 0) }
                  // The Host ignores custom weights under a preset, so dragging
                  // must also switch to `custom` or the slider would move while
                  // the ranking stayed exactly the same.
                  onChange(strategyId === 'custom'
                    ? { ...c, weights: next }
                    : { ...c, strategy: 'custom', weights: next })
                },
                style: { flex: 1 }, 'aria-label': t(`ranking.w.${key}`),
              }),
              h('span', { style: { ...S.code, minWidth: 32, textAlign: 'right' } }, String(weights[key] ?? 0)),
            ),
          ),
        ),
        h(Field, { label: t('ranking.tierDirection'), help: t('ranking.tierDirectionHelp') },
          h('select', {
            value: str(c.tierDirection) || 'high',
            onChange: e => set('tierDirection', e.target.value),
            style: { ...S.input, ...S.select },
          },
            h('option', { value: 'high' }, t('ranking.tierHigh')),
            h('option', { value: 'low' }, t('ranking.tierLow')),
          ),
        ),
        h(Field, { label: t('ranking.respectHopRoute') },
          h('input', {
            type: 'checkbox', checked: c.respectHopRoute !== false,
            onChange: e => set('respectHopRoute', e.target.checked),
          }),
        ),
        h(Field, { label: t('ranking.priorityMode') },
          h('select', {
            value: str(c.priorityMode) || 'hard',
            onChange: e => set('priorityMode', e.target.value),
            style: { ...S.input, ...S.select },
          },
            h('option', { value: 'hard' }, t('ranking.priorityHard')),
            h('option', { value: 'soft' }, t('ranking.prioritySoft')),
          ),
        ),
        // Hop 打分层的 12 维权重。上面 4 个因子是账号排序层，两者不要混。
        h('div', { style: { ...S.muted, marginTop: 12 } }, t('ranking.hopWeights')),
        h('div', { style: { ...S.muted, marginLeft: 96, minHeight: 18 } }, t('ranking.hopWeightsHelp')),
        ...HOP_DIMENSION_IDS.map(id =>
          h(Field, { key: 'hop-' + id, label: t(HOP_LABEL_KEYS[id]) },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('input', {
                type: 'range', min: 0, max: 1, step: 0.01, value: hopEffective[id],
                onChange: e => setHop(id, number(e.target.value, 0)),
                style: { flex: 1 }, 'aria-label': t(HOP_LABEL_KEYS[id]),
              }),
              h('span', { style: { ...S.code, minWidth: 32, textAlign: 'right' } }, String(hopEffective[id])),
            ),
          ),
        ),
        hopHasCustom
          ? h('button', {
            type: 'button',
            style: { ...S.btn, marginLeft: 96, alignSelf: 'flex-start' },
            onClick: resetHop,
          }, t('ranking.hopWeightsReset'))
          : null,
        // task-107: 探测开关，默认开启（与执行路径 probeSetting !== false 一致）；
        // 只有显式保存 false 才取消勾选。开启后首屏出现"检测未确认模型"按钮。
        h(Field, { label: t('ranking.probeEnabled'), help: t('ranking.probeEnabledHelp') },
          h('input', {
            type: 'checkbox', checked: c.probeEnabled !== false,
            onChange: e => set('probeEnabled', e.target.checked),
          }),
        ),
      )
    }

    // P2 两层路由设置。只陈述 configForms 里真实保存的配置，不声称运行状态。
    // 开关默认启用省钱；策略用大白话预设；定位/识别规则为只读说明，不造假数据。
    function RoutingForm({ t, cfg, onChange }) {
      const c = obj(cfg)
      // 未设置 = 开启（Host 默认 routing.enabled true）；只有显式 false 才是关。
      const enabled = c.enabled !== false
      const strategy = str(c.strategy) || DEFAULT_RANKING_STRATEGY
      const selected = ROUTING_PRESETS.find(p => p.id === strategy)
      const set = (key, value) => onChange({ ...c, [key]: value })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 2 } },
        h(Field, { label: t('routing.enabled'), help: t('routing.enabledHelp') },
          h('input', {
            type: 'checkbox', checked: enabled,
            onChange: e => set('enabled', e.target.checked),
          }),
        ),
        h(Field, { label: t('routing.strategy') },
          h('select', {
            value: strategy,
            onChange: e => onChange(presetWrite(c, e.target.value, true)),
            style: { ...S.input, ...S.select },
          }, ROUTING_PRESETS.map(p => h('option', { key: p.id, value: p.id }, t(p.labelKey)))),
        ),
        h('div', { style: { ...S.muted, marginLeft: 96, minHeight: 18 } },
          selected ? t(selected.descKey) : ''),
      )
    }

    // 置顶只读说明 + 逐台真实定位表。静态说明保持只读（不是可编辑表格）；
    // 逐台数据只认 Host modelPositions()，读不到一律显示「未确认」，绝不造行。
    function AccountsTab({ t, config, revision, mutate, working, pi, costService, rankingDraft, setRankingDraft, availProjection, probeVerdicts, onDirtyChange }) {
      // 账号数三态（loading / ok / error）：不能永远停在「正在读取」，也不能
      // 把读失败说成 0 个账号。数据源与成本页健康面板同一个 accountHealth()。
      const [accountState, setAccountState] = useState({ status: 'loading' })
      const aliveRef = useRef(true)
      useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])
      const loadAccounts = useCallback(async () => {
        setAccountState(prev => (prev.status === 'ok' ? prev : { status: 'loading' }))
        let next
        try {
          const res = await costService?.accountHealth?.()
          next = res && res.ok
            ? {
              status: 'ok',
              enabled: res.value?.enabled !== false,
              count: Array.isArray(res.value?.accounts) ? res.value.accounts.length : 0,
            }
            : { status: 'error', reason: String(res?.error?.code ?? res?.error?.message ?? 'no-channel') }
        } catch (error) {
          next = { status: 'error', reason: String(error?.message ?? error) }
        }
        if (aliveRef.current) setAccountState(next)
      }, [costService])
      useEffect(() => { void loadAccounts() }, [loadAccounts])
      const provOpts = providerOptions(pi)
      const modelOpts = modelOptions(pi, t)
      const configuredAccounts = arr(config?.accounts)
      const blankAccount = () => ({
        id: '', provider: provOpts[0]?.v, credentialRef: '', models: [modelOpts[0]?.v], enabled: true,
        tier: 'standard', speedTier: 'normal', priceTier: 'mid', costModel: 'metered', quotaCost: '', priority: 0,
        poolStrategy: '', priceMultiplier: undefined,
      })
      // 初始化 / config 同步 / dirty 基线共用同一归一化，避免"没动过"被判成脏。
      // 关键：展开原对象再覆盖 UI 编辑的键 —— 账号里未展示的字段
      // （priceMultiplier / weight / priceOverrides / quotaCost 的历史值…）
      // 必须原样保留，否则一次保存就把它们静默删掉。
      // The six ranking knobs live INSIDE account.ranking (Host reads only
      // that block). Reading prefers nested; a legacy flat value is shown and
      // migrated on the next save, so old configs do not silently reset.
      // Legacy flat aliases the Host does NOT read: the six knobs plus the old
      // flat priceMultiplier/weight/priceOverrides. They are deleted on save so
      // the persisted account keeps exactly one real shape (account.ranking).
      const RANKING_ACCOUNT_FIELDS = [
        'tier', 'speedTier', 'priceTier', 'costModel', 'quotaCost', 'priority',
        'priceMultiplier', 'weight', 'priceOverrides', 'poolStrategy',
      ]
      // Mirrors lib/ranking.js POOL_STRATEGIES. Empty string = follow global.
      const POOL_STRATEGY_VALUES = ['auto', 'rotate', 'failover', 'cost-perf']
      const rowsFromConfig = cfgAccounts => arr(cfgAccounts).map(a => {
        const raw = obj(a)
        const nested = obj(raw.ranking)
        const pick = key => (nested[key] !== undefined && nested[key] !== null && nested[key] !== '')
          ? nested[key] : raw[key]
        const quotaRaw = pick('quotaCost')
        const quota = quotaRaw === undefined || quotaRaw === null || quotaRaw === ''
          ? ''
          : (Number.isFinite(Number(quotaRaw)) ? Number(quotaRaw) : '')
        return {
          ...raw,
          id: str(raw.id),
          provider: str(raw.provider) || provOpts[0]?.v,
          credentialRef: str(raw.credentialRef),
          models: arr(raw.models),
          enabled: raw.enabled !== false,
          tier: str(pick('tier')) || 'standard',
          speedTier: str(pick('speedTier')) || 'normal',
          priceTier: str(pick('priceTier')) || 'mid',
          costModel: str(pick('costModel')) || 'metered',
          quotaCost: quota,
          priority: Number.isFinite(Number(pick('priority'))) ? Math.trunc(Number(pick('priority'))) : 0,
          poolStrategy: str(pick('poolStrategy')),
          // priceMultiplier is nested too; keep the block so weight/overrides survive.
          // Nested wins; a legacy flat multiplier is still shown so it is not
          // silently lost, and the next save migrates it into ranking.
          priceMultiplier: Number.isFinite(nested.priceMultiplier)
            ? nested.priceMultiplier
            : (Number.isFinite(raw.priceMultiplier) ? raw.priceMultiplier : undefined),
        }
      })
      // 模型多选的搜索 / 只看免费状态（按账号行索引；不进 config）。
      const [modelQuery, setModelQuery] = useState({})
      const [freeOnly, setFreeOnly] = useState({})
      const [rows, setRows] = useState(() => rowsFromConfig(configuredAccounts))
      // Content signature, not array identity: every successful mutate() of ANY
      // card in this namespace hands back a fresh `accounts` array, and an
      // identity dependency would silently wipe in-progress account drafts.
      // ChainsTab has always used the same guard for `excludedModels`.
      const accountsSig = stableSig(config?.accounts)
      useEffect(() => { setRows(rowsFromConfig(config?.accounts)) }, [accountsSig])
      // Credential choices come ONLY from the configForms snapshot: the
      // reference names already stored on accounts (never secret values), plus
      // the human "use signed-in account" default. No command channel needed.
      const credentialChoices = (() => {
        const seen = new Set(configuredAccounts.map(a => str(a?.credentialRef)).filter(Boolean))
        return ['', ...[...seen].sort()]
      })()
      const configuredRanking = obj(config?.ranking)
      const rankingBaseline = stableSig(configuredRanking)
      const [msg, setMsg] = useState(null)
      const [rowErrors, setRowErrors] = useState({})
      // dirty = 账号草稿 + 择优/路由草稿 vs 打开时快照。rankingDraft 提升到
      // SmartSettingsSection：编辑控件移到路由高级层，保存/重置仍由本卡统一负责。
      const accountsBaseline = stableSig({ rows: rowsFromConfig(config?.accounts), ranking: configuredRanking })
      const dirty = stableSig({ rows, ranking: rankingDraft }) !== accountsBaseline
      useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
      // 删除两步确认：第一次点变红字「确认删除？」，3 秒后自动还原。
      const [confirmKey, setConfirmKey] = useState(null)
      const confirmTimer = useRef(null)
      const arm = useCallback(key => {
        setConfirmKey(key)
        if (confirmTimer.current) clearTimeout(confirmTimer.current)
        confirmTimer.current = setTimeout(() => setConfirmKey(null), 3000)
      }, [])
      useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current) }, [])
      const update = (i, fn) => setRows(prev => prev.map((r, j) => j === i ? fn(r) : r))
      // Row-scoped UI state is keyed by POSITION: after a delete every later
      // index must shift too, or a search term / error follows another account.
      const shiftIndexed = (map, removed) => Object.fromEntries(Object.entries(map)
        .filter(([key]) => Number(key) !== removed)
        .map(([key, value]) => [Number(key) > removed ? String(Number(key) - 1) : key, value]))
      const dropRow = i => {
        setRows(prev => prev.filter((_, j) => j !== i))
        setModelQuery(prev => shiftIndexed(prev, i))
        setFreeOnly(prev => shiftIndexed(prev, i))
        setRowErrors(prev => shiftIndexed(prev, i))
        setConfirmKey(null)
      }
      const toggleModel = (i, m) => update(i, r => ({
        ...r, models: r.models.includes(m) ? r.models.filter(x => x !== m) : [...r.models, m],
      }))
      // 模型多选可用性：搜索 / 只看免费 / 已选始终可见 / 默认最多渲染 60 个。
      const MODEL_RENDER_CAP = 60
      // Account declarations feed the same contract: a config account that
      // lists this model with multiplier 0 / costModel free becomes 'declared'.
      const declared = accountDeclaredOf(config)
      // NF3: "只看免费" uses the same weak-signal contract as the overview and
      // auto-probe: Host tag first, then probe verdict + name/tier/multiplier.
      // A metered verdict or paid billing excludes the model; unknown does not.
      const modelFreeSignal = (id, label) => {
        const group = (arr(pi?.models).find(m => str(m?.id ?? m) === id)?.group) ?? ''
        // Host tuple tag first; legacy top-level tag is the fallback.
        const tagged = freeTagOf(obj(tupleScope(availProjection, id, group))[id])
        // Host 的 none 是付费硬证据，同样一票否决；只有标签缺失才本地弱判。
        if (tagged) return tagged
        return freeSignal({
          provider: str(group), model: id, name: str(label), group: str(group),
          probeVerdict: str(obj(probeVerdicts)[`${str(group)}/${id}`]),
          priceTier: str(obj(availProjection)[id]?.tier),
          priceMultiplier: obj(declared[id]).priceMultiplier,
          costModel: str(obj(declared[id]).costModel),
        })
      }
      const pickerState = i => {
        const selected = new Set(arr(rows[i]?.models).map(str))
        const q = str(modelQuery[i]).trim().toLowerCase()
        const wantsFree = freeOnly[i] === true
        const match = o => {
          const id = str(o.v)
          const hay = `${id} ${str(o.l)}`.toLowerCase()
          if (q && !hay.includes(q)) return false
          if (wantsFree && !modelFreeSignal(id, o.l).free) return false
          return true
        }
        // "Selected is always visible": a saved model that left the catalog (or
        // the catalog failed to load) is still selected, so it must still be
        // rendered - otherwise 全选/清空 silently overwrite an invisible value.
        const known = new Set(modelOpts.map(o => str(o.v)))
        const pinned = [
          ...modelOpts.filter(o => selected.has(str(o.v))),
          ...[...selected].filter(id => !known.has(id)).map(id => ({ v: id, l: id })),
        ]
        const rest = modelOpts.filter(o => !selected.has(str(o.v)) && match(o))
        const room = Math.max(0, MODEL_RENDER_CAP - pinned.length)
        return {
          shown: [...pinned, ...rest.slice(0, room)],
          matched: [...pinned, ...rest],
          hidden: Math.max(0, rest.length - room),
        }
      }
      // 全选 = 选中当前筛选出来的全部模型（不受 60 个渲染上限影响）。
      const selectAllModels = i => {
        const { matched } = pickerState(i)
        update(i, r => ({ ...r, models: [...new Set([...r.models, ...matched.map(o => str(o.v))])] }))
      }
      const clearModels = i => update(i, r => ({ ...r, models: [] }))
      // 重置同时清空账号草稿与提升到外层的 ranking 草稿，保持原语义：
      // dirty 归零，保存不会再带上旧的 ranking/routing 改动。
      const resetAccounts = () => {
        setRows(rowsFromConfig(config?.accounts))
        setRankingDraft(clone(configuredRanking) || {})
        // Back to the saved state: the draft-only UI state must not survive.
        setRowErrors({})
        setModelQuery({})
        setFreeOnly({})
        setConfirmKey(null)
      }
      const save = async () => {
        const problems = {}
        const out = []
        rows.forEach((r, i) => {
          const id = str(r.id).trim()
          const provider = str(r.provider).trim()
          // 过去这两种行被 filter 掉、还提示"已保存"，输入静默消失。
          if (id && !provider) { problems[i] = fmt(t, 'accounts.errNoProvider', { name: id }); return }
          if (!id && provider) { problems[i] = fmt(t, 'accounts.errNoName', { n: i + 1 }); return }
          if (!id) return
          // The Host skips a row without models: it would vanish on reload
          // while the UI still showed it as a usable account.
          if (arr(r.models).length === 0) { problems[i] = t('accounts.errNoModels'); return }
          // 只在用户真的填了引用名时才写 credentialRef（留空 = 用 DSH 已登录账号）。
          const row = { ...obj(r), id, provider, models: r.models }
          row.enabled = r.enabled !== false
          if (r.credentialRef) row.credentialRef = r.credentialRef
          else delete row.credentialRef
          // The Host only reads account.ranking.* (lib/account-pool.js). Write
          // ALL ranking knobs there and delete the legacy flat copies so a save
          // cannot recreate the silently-ignored shape.
          // Copy, never mutate: obj(row.ranking) is the very object the rows
          // state (and the config snapshot) still hold.
          const ranking = { ...obj(row.ranking) }
          // The Host still reads the flat priceOverrides alias: migrate it into
          // ranking BEFORE the flat copies below are deleted, or a legacy
          // account loses its per-model prices on the next save.
          if (row.priceOverrides != null && ranking.priceOverrides === undefined) {
            ranking.priceOverrides = row.priceOverrides
          }
          for (const key of RANKING_ACCOUNT_FIELDS) delete row[key]
          ranking.tier = str(r.tier) || 'standard'
          ranking.speedTier = str(r.speedTier) || 'normal'
          ranking.priceTier = str(r.priceTier) || 'mid'
          ranking.costModel = str(r.costModel) || 'metered'
          ranking.priority = Number.isFinite(Number(r.priority)) ? Math.trunc(Number(r.priority)) : 0
          // v2.24 pool strategy: only the four known values are written; an
          // empty/invalid choice REMOVES the key (= follow the global plan).
          const poolStrategy = str(r.poolStrategy)
          if (POOL_STRATEGY_VALUES.includes(poolStrategy)) ranking.poolStrategy = poolStrategy
          else delete ranking.poolStrategy
          // NF3: priceMultiplier is a NESTED ranking field too. Merge into the
          // existing ranking sub-object so weight/priceOverrides/other keys
          // are never overwritten. Blank = default 1; only finite numbers >=0
          // are accepted (0 is legal); '0'/negative/NaN fall back to 1 AND
          // surface a visible per-row warning (never a silent reset).
          const rawMul = r.priceMultiplier
          const parsedMul = rawMul === '' || rawMul === undefined || rawMul === null
            ? 1 : Number(rawMul)
          const validMul = Number.isFinite(parsedMul) && parsedMul >= 0
          ranking.priceMultiplier = validMul ? parsedMul : 1
          if (!validMul && rawMul !== '' && rawMul !== undefined && rawMul !== null) {
            problems[i] = (problems[i] ? problems[i] + ' ' : '')
              + fmt(t, 'account.priceMultiplierInvalid', { value: str(rawMul) })
          }
          // 额度消耗代价只对订阅制有意义；不订阅就不写这个键。
          if (ranking.costModel === 'subscription' && r.quotaCost !== '' && Number.isFinite(Number(r.quotaCost))) {
            ranking.quotaCost = Math.min(1, Math.max(0, Number(r.quotaCost)))
          } else {
            delete ranking.quotaCost
          }
          row.ranking = ranking
          out.push(row)
        })
        setRowErrors(problems)
        const bad = Object.keys(problems).length
        if (bad > 0) {
          setMsg({ ok: false, msg: fmt(t, 'accounts.errBlocked', { n: bad }) })
          return
        }
        const ops = [{ op: 'set', path: ['accounts'], value: out }]
        // 只有用户真的改过 ranking / routing 才写 ranking；否则只写 accounts，
        // 「加个账号」不会顺手把择优配置改掉。
        if (stableSig(rankingDraft) !== rankingBaseline) {
          ops.push({ op: 'set', path: ['ranking'], value: withOnDefaults(rankingDraft) })
        }
        const r = await mutate(ops, revision)
        const ok = r?.ok === true
        setMsg({ ok, msg: ok ? t('action.saved') : t('error.saveFailed'), detail: ok ? '' : str(r?.detail) })
      }

      // 预设按钮只在总览保留一份；这里不再重复 t('preset.pick')。
      const accountCountLine = accountState.status === 'loading'
        ? h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-tertiary)' } }, t('accounts.countLoading'))
        : accountState.status === 'error'
          ? h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-state-error-primary)' } },
            fmt(t, 'accounts.countError', { reason: accountState.reason }),
            h('button', { type: 'button', style: { ...S.btn, marginLeft: 8 }, onClick: () => { void loadAccounts() } }, t('action.retry')))
          : accountState.enabled === false
            ? h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-tertiary)' } },
              t('accounts.healthDisabled'))
            : accountState.count === 0
              ? h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-tertiary)' } },
                t('accounts.countEmpty'), ' ', t('accounts.addGuide'))
              : h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-tertiary)' } },
                fmt(t, 'accounts.plainCount', { n: accountState.count }))
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: S.hero },
          h('div', { style: S.heroTitle }, t('accounts.plainTitle')),
          h('div', { style: S.heroText }, t('accounts.plainExplain')),
          accountCountLine,
        ),
        // 卡片头：保存入口 + 未保存标记（Advanced 默认折叠也看得见）。
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderBottom: '1px solid var(--dsw-alias-border-l1)', paddingBottom: 10 } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: S.sectionTitle }, t('accounts.cardTitle')),
            dirty ? h('span', { style: S.unsaved }, t('card.unsaved')) : null,
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            msg ? h('span', { style: msg.ok ? S.ok : S.err }, msg.msg) : null,
            h('button', { type: 'button', style: S.btn, onClick: resetAccounts }, t('action.reset')),
            h('button', { type: 'button', style: S.primary, onClick: save }, t('action.save')),
          ),
        ),
        msg && msg.detail ? h(DiagDetails, { t, lines: [`save: ${msg.detail}`], failed: true }) : null,
        h(Advanced, { t },
          ...rows.map((r, i) => h('div', { key: i, style: S.card },
            h('div', { style: S.row },
              h('span', { style: S.label }, t('field.accountName')),
              h('input', {
                type: 'text', value: r.id, placeholder: t('field.accountNamePh'),
                onChange: e => update(i, x => ({ ...x, id: e.target.value })), style: S.input,
              }),
              confirmKey === `a${i}`
                ? h('button', {
                  type: 'button', style: { ...S.btn, color: 'var(--dsw-alias-state-error-primary)' },
                  onClick: () => dropRow(i),
                }, t('action.confirmDelete'))
                : h('button', { type: 'button', style: S.btn, onClick: () => arm(`a${i}`) }, t('action.delete')),
            ),
            h('div', { style: S.row },
              h('span', { style: S.label }, t('field.provider')),
              select(provOpts, r.provider, v => update(i, x => ({ ...x, provider: v })), t('field.provider')),
            ),
            h('div', { style: S.row },
              h('span', { style: S.label }, t('field.credential')),
              h('span', { style: S.grow },
                // 可输入 + datalist 候选（只存引用名，Host 不碰密钥）。
                h('input', {
                  type: 'text', list: `cred-refs-${i}`, value: r.credentialRef,
                  placeholder: t('field.credentialPh'),
                  onChange: e => update(i, x => ({ ...x, credentialRef: e.target.value })),
                  style: S.input, 'aria-label': t('field.credential'),
                }),
                h('datalist', { id: `cred-refs-${i}` },
                  credentialChoices.filter(Boolean).map(c => h('option', { key: c, value: c }))),
              ),
            ),
            h('div', { style: S.row },
              h('span', { style: S.label }, t('account.enabled')),
              h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
                h('input', {
                  type: 'checkbox', checked: r.enabled !== false,
                  onChange: e => update(i, x => ({ ...x, enabled: e.target.checked })),
                }),
                t('account.enabledHelp'),
              ),
            ),
            h('div', { style: { ...S.row, alignItems: 'flex-start' } },
              h('span', { style: S.label }, t('field.models')),
              h('div', { style: { ...S.grow, display: 'flex', flexDirection: 'column', gap: 6 } },
                h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
                  h('input', {
                    type: 'search', value: str(modelQuery[i]), placeholder: t('account.modelSearch'),
                    onChange: e => setModelQuery(q => ({ ...q, [i]: e.target.value })),
                    style: { ...S.input, maxWidth: 200 }, 'aria-label': t('account.modelSearch'),
                  }),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 } },
                    h('input', {
                      type: 'checkbox', checked: freeOnly[i] === true,
                      onChange: e => setFreeOnly(f => ({ ...f, [i]: e.target.checked })),
                    }),
                    t('account.freeOnly'),
                  ),
                  h('span', { style: S.muted }, fmt(t, 'account.selectedCount', { n: r.models.length })),
                  h('button', { type: 'button', style: S.btn, onClick: () => selectAllModels(i) }, t('account.selectAll')),
                  h('button', { type: 'button', style: S.btn, onClick: () => clearModels(i) }, t('account.clear')),
                ),
                h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap', maxHeight: 180, overflowY: 'auto' } },
                  pickerState(i).shown.map(o => h('label', { key: str(o.v), style: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 } },
                    h('input', {
                      type: 'checkbox', checked: r.models.includes(str(o.v)),
                      onChange: () => toggleModel(i, str(o.v)),
                    }),
                    str(o.l),
                  )),
                ),
                pickerState(i).hidden > 0
                  ? h('div', { style: { ...S.muted, fontSize: 11 } }, fmt(t, 'account.moreModels', { n: pickerState(i).hidden }))
                  : null,
              ),
            ),
            h('div', { style: S.row },
              h('span', { style: S.label }, t('field.tier')),
              select(
                [{ v: 'premium', l: t('tier.premium') }, { v: 'standard', l: t('tier.standard') }, { v: 'backup', l: t('tier.backup') }],
                r.tier, v => update(i, x => ({ ...x, tier: v })), t('field.tier'),
              ),
            ),
            // 价格倍率（0 = 免费）放在账号卡顶层：路由设置第一屏可见，
            // 不再藏在「详细设置 + 计费与等级细节」两层折叠里。
            h(Field, { label: t('account.priceMultiplier'), help: t('account.priceMultiplierHelp') },
              h('input', {
                type: 'number', min: 0, step: 'any',
                value: r.priceMultiplier === undefined || r.priceMultiplier === null
                  ? '' : String(r.priceMultiplier),
                placeholder: t('account.priceMultiplierPh'),
                onChange: e => update(i, x => ({ ...x, priceMultiplier: e.target.value })),
                style: S.input, 'aria-label': t('account.priceMultiplier'),
              })),
            // 计费与等级细节：默认折叠，字段语义见 lib/ranking.js
            // ACCOUNT_RANKING_FIELDS；文案用大白话，不暴露原始字段名。
            h('details', { style: { marginTop: 6 } },
              h('summary', { style: { ...S.summary, fontSize: 12, fontWeight: 500, color: 'var(--dsw-alias-label-secondary)' } },
                t('account.detailsTitle')),
              h('div', { style: { marginTop: 8, display: 'flex', flexDirection: 'column', gap: 2 } },
                h(Field, { label: t('account.speedTier'), help: t('account.speedTierHelp') },
                  select(
                    [{ v: 'fast', l: t('account.speedFast') }, { v: 'normal', l: t('account.speedNormal') }, { v: 'slow', l: t('account.speedSlow') }],
                    r.speedTier, v => update(i, x => ({ ...x, speedTier: v })), t('account.speedTier'),
                  )),
                h(Field, { label: t('account.priceTier'), help: t('account.priceTierHelp') },
                  select(
                    [{ v: 'free', l: t('account.priceFree') }, { v: 'low', l: t('account.priceLow') }, { v: 'mid', l: t('account.priceMid') }, { v: 'high', l: t('account.priceHigh') }],
                    r.priceTier, v => update(i, x => ({ ...x, priceTier: v })), t('account.priceTier'),
                  )),
                h(Field, { label: t('account.costModel'), help: t('account.costModelHelp') },
                  select(
                    [{ v: 'metered', l: t('account.costMetered') }, { v: 'subscription', l: t('account.costSubscription') }, { v: 'free', l: t('account.costFree') }],
                    r.costModel, v => update(i, x => ({ ...x, costModel: v })), t('account.costModel'),
                  )),
                r.costModel === 'subscription'
                  ? h(Field, { label: t('account.quotaCost'), help: t('account.quotaCostHelp') },
                    h('input', {
                      type: 'number', min: 0, max: 1, step: 0.05,
                      value: r.quotaCost === '' ? '' : String(r.quotaCost),
                      onChange: e => update(i, x => ({ ...x, quotaCost: e.target.value === '' ? '' : Number(e.target.value) })),
                      style: S.input, 'aria-label': t('account.quotaCost'),
                    }))
                  : null,
                h(Field, { label: t('account.priority'), help: t('account.priorityHelp') },
                  h('input', {
                    type: 'number', step: 1,
                    value: String(r.priority ?? 0),
                    onChange: e => update(i, x => ({ ...x, priority: e.target.value === '' ? '' : Number(e.target.value) })),
                    style: S.input, 'aria-label': t('account.priority'),
                  })),
                h(Field, { label: t('account.poolStrategy'), help: t('account.poolStrategyHelp') },
                  select([
                    { v: '', l: t('account.poolFollowGlobal') },
                    { v: 'auto', l: t('account.poolAuto') },
                    { v: 'rotate', l: t('account.poolRotate') },
                    { v: 'failover', l: t('account.poolFailover') },
                    { v: 'cost-perf', l: t('account.poolCostPerf') },
                  ], r.poolStrategy ?? '', v => update(i, x => ({ ...x, poolStrategy: v })), t('account.poolStrategy'))),
              ),
            ),
            rowErrors[i] ? h('div', { style: S.err }, rowErrors[i]) : null,
          )),
          h('button', { type: 'button', style: S.btn, onClick: () => setRows(p => [...p, blankAccount()]) }, t('action.addAccount')),
        ),
      )
    }

    // ---- cost + health ----------------------------------------------------
    // Real ledger data comes from the Host's typed @Remote service
    // `remote.smartProvider.cost()` (lib/remote.js + the inlined contribution
    // above). The Host reads cost.jsonl directly — one口径 with CostMeter;
    // no client-side parsing, no invented numbers, no fake empty state.
    // Four-dimension detail rendering — all values come from the Host's
    // costDetail() aggregation; never invented. Only --dsw-alias-* tokens.
    function CostDetailBlocks({ t, state, page, setPage, onRetry }) {
      const status = str(state?.status) || 'loading'
      if (status === 'loading') return h('div', { style: S.muted }, t('cost.detailLoading'))
      // 明细读失败 ≠ 没有记录：显示真实原因 + 重试，不把错误说成空。
      if (status === 'error') {
        return h('div', null,
          h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-state-error-primary)' } },
            fmt(t, 'cost.detailFailed', { reason: str(state?.reason) || '?' })),
          h('div', { style: { ...S.row, marginTop: 8 } },
            h('button', { type: 'button', style: S.btn, onClick: () => onRetry?.() }, t('action.retry')),
          ),
          h(DiagDetails, { t, lines: [`costDetail: ${str(state?.reason) || '?'}`], failed: true }),
        )
      }
      const detail = obj(state?.detail)
      const rows = arr(detail.rows)
      const timeline = arr(detail.timeline)
      const byModel = arr(detail.byModel)
      const savings = obj(detail.savings)
      const savingModels = arr(savings.models)
      const maxCalls = Math.max(1, ...timeline.map(x => Number(x.calls) || 0))
      const pages = Math.max(1, Math.ceil(Number(detail.total || 0) / Math.max(1, Number(detail.limit) || 50)))
      // 缺值显示「—」，绝不把 null / 缺失显示成 0（老账本行本来就没有延迟字段）。
      const numOrDash = (v, digits) => {
        if (v === null || v === undefined || v === '') return '—'
        const n = Number(v)
        if (!Number.isFinite(n)) return '—'
        return digits ? n.toFixed(digits) : String(Math.round(n))
      }
      // 账本时间戳是 UTC ISO 串；直接截断会显示 UTC，UTC+8 用户看到的时间早 8
      // 小时。这里按浏览器本地时区现算并自己 pad 拼接 —— 不用 toLocaleString，
      // 各 locale 输出格式不一致（与下方 fmtClock 的 pad 口径一致）。
      const fmtLocalTime = v => {
        const at = Date.parse(str(v))
        if (!Number.isFinite(at)) return '—'
        const d = new Date(at)
        const pad = n => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} `
          + `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
      }
      // 成本列：未知价格显示「—」，绝不显示成 $0（真实免费才写 $0.000000）。
      const fmtCost = r => (r?.costKnown === false || r?.costUsd == null
        ? '—'
        : `$${Number(r.costUsd).toFixed(6)}`)
      // 老账本行没有延迟字段：两列全缺时整组不渲染（远端 v2.6.2 HIG 交互）。
      const hasLatency = rows.some(r => r?.ttftMs != null || r?.tokensPerSecond != null)
      const columns = ['time', 'model', 'tokens', ...(hasLatency ? ['ttft', 'tps'] : []), 'cost', 'status']
      const renderRows = list => h('div', { style: S.tableScroll },
        h('table', { style: { ...S.table, minWidth: hasLatency ? 720 : 540 } },
          h('thead', null, h('tr', null, columns.map(k =>
            h('th', { key: k, style: S.th }, t(`cost.col.${k}`))))),
          h('tbody', null, list.map((r, i) => h('tr', { key: `${str(r?.requestId)}-${i}` },
            [fmtLocalTime(r?.timestamp),
             `${str(r?.provider)}/${str(r?.model)}`,
             `${Number(r?.inputTokens || 0)}+${Number(r?.outputTokens || 0)}`,
             ...(hasLatency ? [numOrDash(r?.ttftMs), numOrDash(r?.tokensPerSecond, 1)] : []),
             fmtCost(r),
             r?.failed ? t('cost.failed') : t('cost.ok'),
            ].map((v, j) => h('td', { key: j, style: S.td }, v)))),
          ),
        ),
      )
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        // ① 逐笔明细
        h('div', { style: S.card },
          h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, fmt(t, 'cost.detailTitle', { n: Number(detail.total || 0) })),
          // 逐笔明细首屏只放 Top 10；其余行与分页收进二级 details（远端 v2.6.2 HIG）。
          rows.length === 0
            ? h('div', { style: S.muted }, t('cost.detailNone'))
            : h('div', null,
              renderRows(rows.slice(0, 10)),
              (rows.length > 10 || pages > 1)
                ? h('details', { style: { marginTop: 8 } },
                  h('summary', { style: { ...S.muted, cursor: 'pointer' } },
                    fmt(t, 'cost.expandAll', { n: Math.max(0, rows.length - 10) || rows.length })),
                  rows.length > 10 ? h('div', { style: { marginTop: 8 } }, renderRows(rows.slice(10))) : null,
                  h('div', { style: { ...S.row, marginTop: 8 } },
                    h('button', { type: 'button', style: S.btn, disabled: page <= 0, onClick: () => setPage(p => Math.max(0, p - 1)) }, t('cost.prevPage')),
                    h('span', { style: S.muted }, ` ${page + 1} / ${pages} `),
                    h('button', { type: 'button', style: S.btn, disabled: page + 1 >= pages, onClick: () => setPage(p => p + 1) }, t('cost.nextPage')),
                  ),
                )
                : h('div', { style: { ...S.row, marginTop: 8 } },
                  h('button', { type: 'button', style: S.btn, disabled: page <= 0, onClick: () => setPage(p => Math.max(0, p - 1)) }, t('cost.prevPage')),
                  h('span', { style: S.muted }, ` ${page + 1} / ${pages} `),
                  h('button', { type: 'button', style: S.btn, disabled: page + 1 >= pages, onClick: () => setPage(p => p + 1) }, t('cost.nextPage')),
                ),
            ),
        ),
        // ② 时间趋势（纯 CSS 柱状图）
        h('div', { style: S.card },
          h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('cost.timelineTitle')),
          timeline.length === 0
            ? h('div', { style: S.muted }, t('cost.detailNone'))
            // 天数多时按列固定最小宽度并允许横向滚动：此前 flex:1 会把柱子压扁、撑破卡片。
            : h('div', { style: { overflowX: 'auto', minHeight: 48 } },
              h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 10, minHeight: 48, minWidth: `${timeline.length * 56}px`, paddingBottom: 2 } },
                timeline.map(b => h('div', { key: str(b?.day), style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flex: '1 0 46px', minWidth: 46 } },
                  h('div', { style: { ...S.muted, fontSize: 11 } }, String(Number(b?.calls) || 0)),
                  h('div', { style: { width: '100%', height: `${Math.max(4, Math.round((Number(b?.calls) || 0) / maxCalls * 36))}px`, background: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)', borderRadius: 'var(--dsw-radius-sm)' } }),
                  h('div', { style: { ...S.muted, fontSize: 11 } }, str(b?.day).slice(5)),
                )),
              ),
            ),
        ),
        // ③ 按模型/提供商分组
        h('div', { style: S.card },
          h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('cost.byModelTitle')),
          byModel.length === 0
            ? h('div', { style: S.muted }, t('cost.detailNone'))
            : byModel.map(g => {
              // 整组成本未知（Host 侧 costUsd 只累加 price_known:true 的行）时显示
              // 「—」，绝不把未知写成 $0.000000 —— 与明细行的 fmtCost 同口径。
              // locale 模板里 "$" 与 {cost} 相邻，未知时把符号一并去掉。
              const calls = Number(g?.calls) || 0
              const groupCost = Number(g?.costUsd) || 0
              const costUnknown = (Number(g?.unknownCalls) || 0) > 0 && groupCost === 0
              return h('div', { key: `${str(g?.provider)}/${str(g?.model)}`, style: { padding: '3px 0' } },
                h(KV, { k: `${str(g?.provider)}/${str(g?.model)}`, v: fmt(t, 'cost.byModelValue', {
                  calls,
                  cost: costUnknown ? '—' : groupCost.toFixed(6),
                }).replace('$—', '—') }))
            }),
        ),
        // ④ 节省账本（诚实标注，绝不编数字）
        h('div', { style: S.card },
          h('div', { style: { ...S.sectionTitle, marginBottom: 8 } }, t('cost.savingsTitle')),
          h('div', { style: { ...S.muted, marginBottom: 8, color: 'var(--dsw-alias-state-warn-label)' } }, t('cost.savingsNotice')),
          savingModels.length === 0
            ? h('div', { style: S.muted }, t('cost.noComparable'))
            : savingModels.map(m => h('div', { key: `${str(m?.provider)}/${str(m?.model)}`, style: { padding: '3px 0' } },
              h(KV, { k: fmt(t, 'cost.savingsModel', { model: str(m?.model) }), v: m?.known && Number.isFinite(Number(m?.estimatedUsd))
                ? fmt(t, 'cost.savingsValue', { usd: `$${Number(m.estimatedUsd).toFixed(2)}` })
                : t('cost.noComparable') })),
            ),
        ),
      )
    }

    // ---- T3b: 账号健康 / 冷却面板 ------------------------------------------
    // 数据源 = Host 实时注册表 smartProvider/accountHealth（服务对象就是已有的
    // costService，不新建注入通道，也绝不把 smartProvider 写进 inject）。
    // 诚实性纪律（本面板的验收核心）：
    //   · 零样本 / 未知状态一律「暂无数据」+ 中性色，绝不显示「不可用」、绝不伪造绿；
    //   · 健康层被配置关闭时明说关闭，不假装正常；
    //   · 倒计时用组件内单一 setTimeout 每秒现算（不用 setInterval，避免泄漏），
    //     卸载/隐藏时清理；保留快照时间 + 手动「重新读取」。
    const HEALTH_SUCCESS_COLOR = 'var(--dsw-alias-state-success-primary)'
    // 冷却/降级用警告色，**绝不用 error 红**。按卡上写法优先 --dsw-alias-state-warning-primary；
    // 实测本构建（DSH NEXT app.asar）里该名定义数为 0，真正存在的是
    // --dsw-alias-state-warn-primary（4 处定义），故链式兜底：
    // warning-primary → warn-primary → label-secondary。任一级缺失都不会落红，
    // 最差也只是退成中性灰，符合「不存在就用 label-secondary」的纪律。
    const HEALTH_WARN_COLOR = 'var(--dsw-alias-state-warning-primary, var(--dsw-alias-state-warn-primary, var(--dsw-alias-label-secondary)))'
    const HEALTH_NEUTRAL_COLOR = 'var(--dsw-alias-label-tertiary)'

    const fmtClock = ms => {
      const n = Number(ms)
      if (!Number.isFinite(n) || n <= 0) return '—'
      const d = new Date(n)
      const pad = v => String(v).padStart(2, '0')
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    }
    // 剩余冷却格式化：<1s「即将到期」；<1h「29 分 12 秒」/「12 秒」；>=1h「1 小时 3 分」。
    const fmtDuration = (t, ms) => {
      const n = Number(ms)
      if (!Number.isFinite(n) || n < 1000) return t('health.soon')
      const total = Math.ceil(n / 1000)
      const hours = Math.floor(total / 3600)
      const mins = Math.floor((total % 3600) / 60)
      const secs = total % 60
      if (hours > 0) return fmt(t, 'health.durationHour', { h: hours, m: mins })
      if (mins > 0) return fmt(t, 'health.durationMinute', { m: mins, s: secs })
      return fmt(t, 'health.durationSecond', { s: secs })
    }
    // 账号状态文案：UNKNOWN / 缺失 / 畸形 一律「暂无数据」，绝不落到「不可用」。
    const accountStateText = (t, state) => {
      const k = str(state).toUpperCase()
      if (k === 'ACTIVE') return t('health.stateActive')
      if (k === 'COOLING') return t('health.stateCooling')
      if (k === 'HALF_OPEN') return t('health.stateHalfOpen')
      return t('health.stateUnknown')
    }
    // 只有 ACTIVE 用绿；COOLING / HALF_OPEN 用警告；UNKNOWN 及一切未知值用中性。
    const accountStateColor = state => {
      const k = str(state).toUpperCase()
      if (k === 'ACTIVE') return HEALTH_SUCCESS_COLOR
      if (k === 'COOLING' || k === 'HALF_OPEN') return HEALTH_WARN_COLOR
      return HEALTH_NEUTRAL_COLOR
    }
    const routeHealthText = (t, health) => {
      const k = str(health).toUpperCase()
      if (k === 'HEALTHY') return t('health.healthHealthy')
      if (k === 'DEGRADED') return t('health.healthDegraded')
      if (k === 'DEPRECATED') return t('health.healthDeprecated')
      return t('health.healthUnknown')
    }
    // 只有 HEALTHY 用绿；DEGRADED / DEPRECATED 用警告；UNKNOWN 及未知值用中性。
    const routeHealthColor = health => {
      const k = str(health).toUpperCase()
      if (k === 'HEALTHY') return HEALTH_SUCCESS_COLOR
      if (k === 'DEGRADED' || k === 'DEPRECATED') return HEALTH_WARN_COLOR
      return HEALTH_NEUTRAL_COLOR
    }
    const tierText = (t, tier) => {
      const k = str(tier).toLowerCase()
      if (k === 'free') return t('health.tierFree')
      if (k === 'metered') return t('health.tierMetered')
      return t('health.tierUnknown')
    }
    // 免费标签白话文案：只认 freeSignal.level，不按模型名/档位猜。
    // none 或没有标签一律「暂无数据」，弱信号绝不写成「已确认免费」。
    // measured 再按证据来源加短后缀：价格表声明（不是调用实测）/ 探测 / 账单。
    // 未知来源退回基础文案；weak / declared / none 三档文案保持不变。
    const FREE_MEASURED_SOURCE_KEY = {
      price: 'health.freeMeasuredPrice',
      probe: 'health.freeMeasuredProbe',
      billing: 'health.freeMeasuredBilling',
      ledger: 'health.freeMeasuredLedger',
    }
    const freeTagText = (t, tag) => {
      if (!tag || tag.free !== true) {
        // level 'none' + a real source is measured PAID evidence (the Host's
        // free-policy returns {free:false, level:'none', source}). Saying
        // "no data" here contradicted the pricing column; only a missing
        // source is genuinely unknown.
        const source = tag ? str(tag.source) : ''
        if (tag && str(tag.level) === 'none' && source && source !== 'none') return t('health.paidMeasured')
        return t('health.freeNone')
      }
      if (str(tag.level) === 'measured') {
        return t(FREE_MEASURED_SOURCE_KEY[str(tag.source)] || 'health.freeMeasured')
      }
      if (str(tag.level) === 'declared') return t('health.freeDeclared')
      if (str(tag.level) === 'weak') return t('health.freeWeak')
      return t('health.freeNone')
    }
    // 投影按 modelId 索引；同一账号可对应多个模型，取证据最强的一档展示。
    // HB2 residual: a lookup is STRICTLY (provider, modelId). Passing a bare
    // modelId made tupleScope see an empty provider and read row.freeSignal —
    // the strongest tag across ALL providers — whose measured rank outranked
    // this tuple's own weak tag (workbuddy/hy4flash-free showed 已确认免费
    // from an x-opencode-free zero-price row). Old Profiles without a `providers`
    // map still read the legacy top-level tag through tupleScope's no-map branch.
    const FREE_LEVEL_RANK = { measured: 3, declared: 2, weak: 1 }
    // Evidence rank for ANY tag, free or not. A measured/declared/weak FREE tag
    // outranks the rest; a measured PAID tag (level 'none' + a real source) is
    // still real evidence and must reach freeTagText(); the Host's unknown-row
    // sentinel {free:false, level:'none', source:'none'} carries no evidence.
    const tagEvidenceRank = tag => {
      if (!tag) return 0
      if (tag.free === true) return FREE_LEVEL_RANK[str(tag.level)] ?? 1
      if (str(tag.level) === 'none') {
        const source = str(tag.source)
        return source && source !== 'none' ? 1 : 0
      }
      return 0
    }
    // Strongest evidence-bearing tag across tuples, free OR measured-paid.
    const bestTag = (projection, tuples) => {
      let best = null
      let bestRank = 0
      for (const tuple of tuples) {
        if (!tuple) continue
        const provider = str(tuple.provider)
        const modelId = str(tuple.modelId)
        if (!modelId) continue
        const tag = freeTagOf(obj(tupleScope(projection, modelId, provider))[modelId])
        const rank = tagEvidenceRank(tag)
        if (rank > bestRank) { best = tag; bestRank = rank }
      }
      return best
    }
    // Call-site helpers (pure, module-level so the contract is testable): the
    // health tables must feed freeTagText() with the best tag, not only a free
    // one — otherwise a measured-paid route is shown as "no data".
    const accountHealthTag = (projection, row) => bestTag(projection,
      arr(row?.models).map(modelId => ({ provider: str(row?.provider), modelId: str(modelId) })))
    const routeHealthTag = (projection, row) => bestTag(projection, [{
      provider: str(row?.provider), modelId: str(row?.modelId),
    }])
    // 零样本 = 暂无数据：字段缺失或 success+failure 全为 0 都算零样本，绝不写「0 / 0」。
    const samplesInfo = samples => {
      const s = obj(samples)
      const ok = Number(s.success) || 0
      const fail = Number(s.failure) || 0
      return { ok, fail, total: ok + fail }
    }
    const samplesText = (t, samples) => {
      const { ok, fail, total } = samplesInfo(samples)
      return total === 0 ? t('health.noSamples') : `${ok} / ${fail}`
    }
    // 可信度阈值与 lib/availability.js CONFIDENCE 对齐：HIGH .95 / MEDIUM .7 / LOW .25。
    const confText = (t, conf) => {
      const n = Number(conf)
      if (!Number.isFinite(n) || n <= 0) return t('health.confUnknown')
      if (n >= 0.95) return t('health.confHigh')
      if (n >= 0.7) return t('health.confMedium')
      if (n >= 0.25) return t('health.confLow')
      return t('health.confUnknown')
    }
    // hop: 前缀只作内部标识，显示层去掉；完整值放 title，长 id 靠 overflowWrap 断行。
    const displayId = raw => {
      const s = str(raw)
      return s.startsWith('hop:') ? s.slice(4) : s
    }
    // 倒计时现算：优先 wire 上的 until - Date.now()；until 缺失退首次生成的 remainingMs 兜底。
    const remainNow = row => {
      const until = Number(row.until)
      if (Number.isFinite(until) && until > 0) return Math.max(0, until - Date.now())
      return Number(row.remainingMs) || 0
    }
    const implicitBadge = { ...S.muted, marginLeft: 6, fontSize: 10, padding: '1px 6px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)' }
    const idCell = { ...S.td, overflowWrap: 'anywhere' }

    function AccountHealthPanel({ t, snapshot, diag, loading, onRefresh, availProjection, active = true }) {
      const snap = obj(snapshot)
      const accounts = arr(snap.accounts)
      const routes = arr(snap.routes)
      const snapAt = Number(snap.generatedAt)
      // 资费证据来自 availProjection（Host freeSignal + 账本合并后的投影），
      // 健康快照本身只带健康/冷却，不带任何资费字段。
      // Account rows own one provider + several models: rank the exact tag of
      // each (account.provider, model) tuple, never the bare model aggregate.
      const freeForAccount = row => accountHealthTag(availProjection, row)
      // Route rows own one (provider, modelId) tuple. Passing the bare modelId
      // here was the residual bug: tupleScope saw an empty provider and read the
      // strongest tag across all providers (x-opencode-free measured → workbuddy).
      const freeForRoute = row => routeHealthTag(availProjection, row)
      // 倒计时用组件内单一 setTimeout 每秒 tick 重绘（不用 setInterval）。
      // tab 隐藏时暂停；卸载时 alive=false + clearTimeout + 摘监听，三重清理防泄漏。
      // R1: layer 折叠时不挂载/不跑无意义 tick，由父层传 active 控制。
      const [, setTick] = useState(0)
      const aliveRef = useRef(true)
      useEffect(() => {
        if (!active) return
        let alive = true
        aliveRef.current = true
        let timer = null
        const schedule = () => {
          if (!alive || (typeof document !== 'undefined' && document.hidden)) return
          timer = setTimeout(() => {
            if (!alive) return
            setTick(v => v + 1)
            schedule()
          }, 1000)
        }
        const onVis = () => {
          if (typeof document === 'undefined' || !alive) return
          if (document.hidden) {
            if (timer) { clearTimeout(timer); timer = null }
          } else if (!timer) schedule()
        }
        schedule()
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
        return () => {
          alive = false
          aliveRef.current = false
          if (timer) clearTimeout(timer)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
        }
      }, [active])

      // 分支顺序即优先级：loading → 无通道 → 健康层关闭 → 无数据 → 两张表。
      let body
      if (loading) {
        body = h('div', { style: S.muted }, t('health.loading'))
      } else if (!snapshot) {
        body = h('div', null,
          h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-secondary)' } }, t('health.noChannel')),
          // 内部串（accountHealth.callable/ok/err）收进折叠诊断，失败时默认展开。
          h(DiagDetails, { t, lines: [`health: ${str(diag) || '—'}`], failed: true }),
        )
      } else if (snap.enabled === false) {
        // 明说被关闭，不假装正常；中性色，不吓人也不冒充健康。
        body = h('div', { style: { ...S.heroText, color: 'var(--dsw-alias-label-secondary)' } }, t('health.disabledExplain'))
      } else if (accounts.length === 0 && routes.length === 0) {
        // 健康层开着但确实没有数据 —— 绝不写成「不可用」。
        body = h('div', { style: S.empty }, t('health.empty'))
      } else {
        // 常显只留摘要行；明细表整体折叠。冷却 / 降级时默认展开（远端 v2.6.2 HIG）。
        const coolingCount = accounts.filter(a => ['COOLING', 'HALF_OPEN'].includes(str(a?.state).toUpperCase())).length
        const degradedCount = routes.filter(r => ['DEGRADED', 'DEPRECATED'].includes(str(r?.health).toUpperCase())).length
        const abnormal = coolingCount > 0 || degradedCount > 0
        const summaryStyle = { color: abnormal ? HEALTH_WARN_COLOR : HEALTH_NEUTRAL_COLOR, fontSize: 12 }
        const tableBlock = { marginTop: 6, paddingTop: 6, borderTop: '1px solid var(--dsw-alias-border-l2)' }
        body = h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { style: { ...S.muted, marginBottom: 6 } }, t('health.billingHint')),
          h('details', { style: S.card, open: abnormal },
            h('summary', { style: { cursor: 'pointer', fontWeight: 500, color: coolingCount > 0 ? HEALTH_WARN_COLOR : undefined } },
              fmt(t, 'health.accountSummary', { n: accounts.length, k: coolingCount })),
            accounts.length === 0
              ? h('div', { style: { ...S.empty, marginTop: 8 } }, t('health.empty'))
              : h('div', { style: { ...S.tableScroll, ...tableBlock } },
                h('table', { style: { ...S.table, minWidth: 500 } },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th, scope: 'col' }, t('health.id')),
                  h('th', { style: S.th, scope: 'col' }, t('health.state')),
                  h('th', { style: S.th, scope: 'col' }, t('health.billing')),
                  h('th', { style: { ...S.th, whiteSpace: 'nowrap' }, scope: 'col' }, t('health.samples')),
                )),
                h('tbody', null, accounts.map((a, i) => {
                  const row = obj(a)
                  const models = arr(row.models).filter(m => typeof m === 'string' && m)
                  const state = str(row.state).toUpperCase()
                  const reason = row.reason === null || row.reason === undefined ? '' : str(row.reason)
                  const cooling = state === 'COOLING' || state === 'HALF_OPEN'
                  const remain = cooling ? remainNow(row) : 0
                  const fullId = str(row.id)
                  const shownId = displayId(fullId) || '—'
                  const provider = str(row.provider)
                  // 隐式账号 id 即 hop:provider/model，displayId() 去前缀后已含 provider，
                  // 不再重复；显式账号 id 是用户自定义名，内联 provider 才能看出路由归属。
                  const inlineProvider = provider && !shownId.startsWith(provider + '/') ? provider : ''
                  const detail = [
                    t('health.provider') + ': ' + (str(row.provider) || '—'),
                    models.length ? fmt(t, 'health.accountModels', { models: models.join(' · ') }) : null,
                    cooling && remain > 0 ? fmt(t, 'health.accountRemain', { remain: fmtDuration(t, remain) }) : null,
                    reason ? `${t('health.coolReason')}: ${reason}` : null,
                    `${t('health.streak')}: ${Number(row.streak) || 0}`,
                    `${t('health.usage')}: ${Number(row.usage) || 0}`,
                    fmt(t, 'health.lastSeen', {
                      ok: row.lastSuccessAt === null || row.lastSuccessAt === undefined ? t('health.never') : fmtClock(row.lastSuccessAt),
                      fail: row.lastFailureAt === null || row.lastFailureAt === undefined ? t('health.never') : fmtClock(row.lastFailureAt),
                    }),
                  ].filter(Boolean).join(' · ')
                  return h('tr', { key: `a:${fullId || i}`, title: detail },
                    h('td', { style: idCell },
                      h('div', { title: fullId || undefined },
                        shownId,
                        row.implicit === true ? h('span', { style: implicitBadge }, t('health.implicit')) : null,
                        inlineProvider ? h('span', { style: S.muted }, ' · ' + inlineProvider) : null,
                      ),
                    ),
                    h('td', { style: S.td },
                      h('div', null,
                        h('span', { style: S.badge(accountStateColor(row.state)) }, accountStateText(t, row.state)),
                        cooling && remain > 0 ? h('span', { style: { ...summaryStyle, marginLeft: 6 } }, fmtDuration(t, remain)) : null,
                      ),
                    ),
                    h('td', { style: S.td }, freeTagText(t, freeForAccount(row))),
                    h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, samplesText(t, row.samples)),
                  )
                })),
                ),
              ),
          ),
          h('details', { style: S.card, open: abnormal },
            h('summary', { style: { cursor: 'pointer', fontWeight: 500, color: degradedCount > 0 ? HEALTH_WARN_COLOR : undefined } },
              fmt(t, 'health.routeSummary', { m: routes.length, j: degradedCount })),
            routes.length === 0
              ? h('div', { style: { ...S.empty, marginTop: 8 } }, t('health.empty'))
              : h('div', { style: { ...S.tableScroll, ...tableBlock } },
                h('table', { style: { ...S.table, minWidth: 480 } },
                h('thead', null, h('tr', null,
                  h('th', { style: S.th, scope: 'col' }, t('health.provider')),
                  h('th', { style: S.th, scope: 'col' }, t('health.model')),
                  h('th', { style: S.th, scope: 'col' }, t('health.health')),
                  h('th', { style: S.th, scope: 'col' }, t('health.billing')),
                )),
                h('tbody', null, routes.map((r, i) => {
                  const row = obj(r)
                  const conf = Number(row.confidence)
                  const detail = [
                    t('health.tier') + ': ' + tierText(t, row.tier),
                    `${t('health.confidence')}: ${confText(t, conf)}${Number.isFinite(conf) ? ' (' + conf.toFixed(2) + ')' : ''}`,
                    `${t('health.samples')}: ${samplesText(t, row.samples)}`,
                  ].join(' · ')
                  return h('tr', { key: `r:${str(row.provider)}::${str(row.modelId)}:${i}`, title: detail },
                    h('td', { style: S.td }, str(row.provider) || '—'),
                    h('td', { style: S.td }, str(row.modelId) || '—'),
                    h('td', { style: S.td },
                      h('span', { style: S.badge(routeHealthColor(row.health)) }, routeHealthText(t, row.health)),
                    ),
                    h('td', { style: S.td }, freeTagText(t, freeForRoute(row))),
                  )
                })),
                ),
              ),
          ),
        )
      }

      return h('div', { style: S.card },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', marginBottom: 8 } },
          h('div', { style: { flex: 1, minWidth: 160 } },
            h('div', { style: { fontWeight: 500 } }, t('health.title')),
            h('div', { style: { ...S.muted, marginTop: 2 } }, t('health.plainExplain')),
          ),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: S.muted }, fmt(t, 'health.snapshotAt', { time: snapshot && Number.isFinite(snapAt) && snapAt > 0 ? fmtClock(snapAt) : '—' })),
            h('button', {
              type: 'button',
              style: { ...S.btn, opacity: loading ? 0.6 : 1, cursor: loading ? 'not-allowed' : undefined },
              disabled: loading,
              'aria-busy': loading ? 'true' : undefined,
              onClick: () => {
                if (loading) return
                try { void onRefresh?.(() => aliveRef.current) } catch { /* 刷新失败由 diag 行自曝 */ }
              },
            }, t('health.refresh')),
          ),
        ),
        body,
      )
    }

    function CostHealthTab({ t, localConfig, remote, costService, costDiag, availProjection, active = true }) {
      const cfg = obj(localConfig)
      // 三个数据源各自三态（loading / ok / error）。刷新保留旧值、只更新新鲜度标记，
      // 不把已有数字清空成 loading；失败保留 lastOkAt 供“上次成功时间”显示。
      const [costState, setCostState] = useState({ status: 'loading' })
      const [costLastOk, setCostLastOk] = useState(null) // { value, at }
      const [costRefreshing, setCostRefreshing] = useState(false)
      const [detailState, setDetailState] = useState({ status: 'loading' })
      const [page, setPage] = useState(0)
      const [reloadKey, setReloadKey] = useState(0)
      const lastReloadKeyRef = useRef(0)
      // T3b: 账号健康快照三态。loading 初值 true —— 首屏必须先显示「正在读取」，
      // 绝不能在拿到数据前就渲染成空表（那会被误读成「没有账号 / 一切正常」）。
      const [healthSnap, setHealthSnap] = useState(null)
      const [healthDiag, setHealthDiag] = useState('')
      const [healthLoading, setHealthLoading] = useState(true)
      const [healthLastOkAt, setHealthLastOkAt] = useState(null)
      const [healthRefreshing, setHealthRefreshing] = useState(false)
      const [healthError, setHealthError] = useState(null)
      const [detailOpen, setDetailOpen] = useState(false)
      const [healthOpen, setHealthOpen] = useState(false)
      const healthRefreshInFlightRef = useRef(false)
      const loadHealth = useCallback(async (isAlive, isRefresh = false) => {
        const live = typeof isAlive === 'function' ? isAlive : () => true
        if (!live()) return
        if (isRefresh) {
          if (healthRefreshInFlightRef.current) return
          healthRefreshInFlightRef.current = true
          setHealthRefreshing(true)
        } else { setHealthLoading(true); setHealthError(null) }
        let d = `accountHealth.callable=${typeof costService?.accountHealth === 'function'}`
        let next = null
        let ok = false
        let err = ''
        try {
          const res = await costService?.accountHealth?.()
          d += ` accountHealth.ok=${res?.ok === true}`
          if (res && res.ok) {
            next = res.value ?? null
            ok = true
            d += ` enabled=${res.value?.enabled === true}`
          } else {
            err = String(res?.error?.code ?? res?.error?.message ?? 'no-channel')
            d += ` accountHealth.err=${err}`
          }
        } catch (error) {
          err = String(error?.message ?? error)
          d += ` accountHealth.throw=${err}`
        }
        if (!live()) { if (isRefresh) healthRefreshInFlightRef.current = false; return }
        if (ok) {
          setHealthSnap(next)
          setHealthLastOkAt(Date.now())
          setHealthError(null)
        } else if (!isRefresh) {
          // 首次读取失败：诚实清空，不保留旧快照冒充当前状态。
          setHealthSnap(null)
          setHealthError(err || 'no-channel')
        } else {
          // refresh 失败保留旧 snap/lastOkAt，只更新错误与 freshness 标记。
          setHealthError(err || 'no-channel')
        }
        setHealthDiag(d)
        setHealthLoading(false)
        setHealthRefreshing(false)
        if (isRefresh) healthRefreshInFlightRef.current = false
      }, [costService])
      const isReloadRefresh = reloadKey !== lastReloadKeyRef.current
      useEffect(() => {
        if (!active) return
        let alive = true
        const isRefresh = isReloadRefresh || !!healthLastOkAt || !!healthSnap
        void loadHealth(() => alive, isRefresh)
        return () => { alive = false }
      }, [active, loadHealth, reloadKey])
      // 总花费 + 节省账本（成本服务）
      useEffect(() => {
        if (!active) return
        let alive = true
        const isRefresh = isReloadRefresh || !!costLastOk
        const load = async () => {
          if (isRefresh) setCostRefreshing(true)
          else setCostState({ status: 'loading' })
          try {
            const res = await costService?.cost?.()
            if (!alive) return
            if (res && res.ok) {
              const value = res.value ?? {}
              setCostState({ status: 'ok', value })
              setCostLastOk({ value, at: Date.now() })
            } else {
              setCostState({ status: 'error', reason: String(res?.error?.code ?? res?.error?.message ?? 'no-channel') })
            }
          } catch (error) {
            if (alive) setCostState({ status: 'error', reason: String(error?.message ?? error) })
          } finally {
            if (alive) setCostRefreshing(false)
          }
        }
        void load()
        return () => { alive = false }
      }, [active, costService, reloadKey])
      // 逐笔明细（分页）
      useEffect(() => {
        if (!active) return
        let alive = true
        const isRefresh = isReloadRefresh || detailState.status === 'ok' || detailState.status === 'error'
        const load = async () => {
          if (!isRefresh) setDetailState({ status: 'loading' })
          try {
            const res = await costService?.costDetail?.({ offset: page * 50, limit: 50 })
            if (!alive) return
            if (res && res.ok && res.value) setDetailState({ status: 'ok', detail: res.value })
            else setDetailState({ status: 'error', reason: String(res?.error?.code ?? res?.error?.message ?? 'no-channel') })
          } catch (error) {
            if (alive) setDetailState({ status: 'error', reason: String(error?.message ?? error) })
          }
        }
        void load()
        return () => { alive = false }
      }, [active, costService, page, reloadKey])
      useEffect(() => { lastReloadKeyRef.current = reloadKey }, [reloadKey])
      const refresh = () => {
        if (costRefreshing || healthRefreshing) return // single-flight：并发点击不重复触发
        setReloadKey(k => k + 1)
      }
      // 三个结论数字的数据源：总花费/免费占比来自 cost()；可用账号数来自 accountHealth()。
      const costOk = costState.status === 'ok' ? obj(costState.value) : null
      const costDisplay = costState.status === 'ok' ? costOk : (costLastOk?.value ? obj(costLastOk.value) : null)
      const records = Number(costOk?.records ?? costDisplay?.records ?? 0)
      const totalUsd = Number(costOk?.estimatedCostUsd ?? costDisplay?.estimatedCostUsd ?? 0)
      const freeCount = Number(costOk?.freeCount ?? costDisplay?.freeCount ?? 0)
      const freeRatioValue = records > 0 ? `${Math.round((freeCount / records) * 100)}%` : '—'
      const healthAccounts = arr(healthSnap?.accounts)
      // 结论数字要回答「现在有几个账号能用」，而不是「最近一次请求恰好成功的账号数」：
      // ACTIVE / HALF_OPEN（冷却到期、可再试一次）/ UNKNOWN（暂无样本但可调度）都能被
      // 路由选中，只有 COOLING 真正被 isDispatchable() 挡在池外。旧口径只数 ACTIVE，
      // 于是 4 个账号全部处于半开/冷却时会显示 0/4，看起来像整池不可用。
      const healthAvailable = healthAccounts.filter(a => str(a?.state).toUpperCase() !== 'COOLING').length
      const healthTotal = healthAccounts.length
      const healthEnabled = !healthSnap ? null : healthSnap.enabled !== false
      const healthHasData = !!healthSnap && healthEnabled !== false && (healthAccounts.length > 0 || arr(healthSnap?.routes).length > 0)
      const healthNoData = !!healthSnap && healthEnabled !== false && !healthHasData
      const failed = costState.status === 'error' || detailState.status === 'error'
      useEffect(() => { if (failed) setDetailOpen(true) }, [failed])
      const diagLines = [
        `costService mount: ${str(costDiag) || '—'}`,
        costState.status === 'error' ? `cost: ${str(costState.reason)}` : '',
        detailState.status === 'error' ? `costDetail: ${str(detailState.reason)}` : '',
        `healthDiag: ${str(healthDiag) || '—'}`,
      ]
      const anyRefreshing = costRefreshing || healthRefreshing
      const StatSkeleton = () => h('div', {
        'aria-hidden': true,
        style: { height: 28, width: '72%', borderRadius: 'var(--dsw-radius-sm)', background: 'var(--dsw-alias-bg-layer-2)', margin: '4px 0' },
      })
      const StatCard = ({ label, status, value, reason, lastOkAt, onRetry }) => {
        const isErr = status === 'error'
        const isLoading = status === 'loading'
        return h('div', {
          style: {
            flex: '1 1 160px', minWidth: 0, padding: '10px 12px',
            border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
            background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
          h('div', { style: { ...S.muted, marginBottom: 4 } }, label),
          isLoading
            ? h(StatSkeleton, null)
            : h('div', {
              style: {
                fontSize: 22, fontWeight: 600, lineHeight: '28px', fontVariantNumeric: 'tabular-nums',
                color: isErr ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
              },
            }, (isErr && !lastOkAt) ? '—' : value),
          isErr ? h('div', { style: { marginTop: 6 } },
            h('div', { style: { ...S.muted, color: 'var(--dsw-alias-state-error-primary)' } },
              fmt(t, 'cost.statReadFailed', { reason: str(reason) || '?' })),
            lastOkAt ? h('div', { style: { ...S.muted, marginTop: 2 } },
              fmt(t, 'cost.statLastOk', { time: fmtClock(lastOkAt) })) : null,
            h('div', { style: { marginTop: 6 } },
              h('button', { type: 'button', style: S.btn, onClick: onRetry }, t('action.retry'))),
          ) : null,
        )
      }
      const HealthStatCard = () => {
        let status = 'ok'
        let value = '—'
        let reason = ''
        let note = ''
        // 先从已有快照计算展示值：刷新失败/进行中时保留旧值，只更新新鲜度标记。
        if (healthSnap && healthEnabled === false) {
          value = '—'
          note = t('cost.statHealthDisabled')
        } else if (healthNoData) {
          value = '—'
          note = t('cost.statHealthEmpty')
        } else if (healthSnap) {
          value = fmt(t, 'cost.healthAccountsValue', { available: healthAvailable, total: healthTotal })
        }
        if (healthLoading && !healthSnap && !healthLastOkAt) {
          status = 'loading'
        } else if (healthError) {
          status = 'error'
          reason = str(healthError)
          if (!healthSnap) note = t('cost.statHealthNoChannel')
        } else if (!healthSnap && !healthLoading) {
          status = 'error'
          reason = str(healthDiag) || 'no-channel'
          note = t('cost.statHealthNoChannel')
        } else if (healthSnap || healthNoData) {
          status = 'ok'
        } else {
          status = 'loading'
        }
        const isErr = status === 'error'
        const isLoading = status === 'loading'
        return h('div', {
          style: {
            flex: '1 1 160px', minWidth: 0, padding: '10px 12px',
            border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)',
            background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
          h('div', { style: { ...S.muted, marginBottom: 4 } }, t('cost.statHealthAccounts')),
          isLoading
            ? h(StatSkeleton, null)
            : h('div', {
              style: {
                fontSize: 22, fontWeight: 600, lineHeight: '28px', fontVariantNumeric: 'tabular-nums',
                color: isErr ? 'var(--dsw-alias-label-tertiary)' : 'var(--dsw-alias-label-primary)',
              },
            }, (isErr && !healthLastOkAt) ? '—' : value),
          note && !isErr && !isLoading ? h('div', { style: { ...S.muted, marginTop: 6 } }, note) : null,
          isErr ? h('div', { style: { marginTop: 6 } },
            h('div', { style: { ...S.muted, color: 'var(--dsw-alias-state-error-primary)' } },
              note || fmt(t, 'cost.statReadFailed', { reason: str(reason) || '?' })),
            healthLastOkAt ? h('div', { style: { ...S.muted, marginTop: 2 } },
              fmt(t, 'cost.statLastOk', { time: fmtClock(healthLastOkAt) })) : null,
            h('div', { style: { marginTop: 6 } },
              h('button', { type: 'button', style: S.btn, onClick: refresh }, t('action.retry'))),
          ) : null,
        )
      }
      const costErrorReason = costState.status === 'error' ? costState.reason : ''
      return h('div', { style: S.layerStack },
        h('div', { style: S.hero },
          h('div', { style: S.heroTitle }, t('cost.title')),
          h('div', { style: S.heroText }, t('cost.plainExplain')),
        ),
        h('div', { style: S.card },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10, flexWrap: 'wrap' } },
            h('span', { style: S.sectionTitle }, t('cost.overviewTitle')),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', {
                style: { ...S.muted, visibility: anyRefreshing ? 'visible' : 'hidden' },
                'aria-live': 'polite',
              }, t('cost.refreshing')),
              h('button', {
                type: 'button',
                style: { ...S.btn, opacity: anyRefreshing ? 0.6 : 1, cursor: anyRefreshing ? 'not-allowed' : undefined },
                disabled: anyRefreshing,
                'aria-busy': anyRefreshing ? 'true' : undefined,
                onClick: refresh,
              }, t('action.refresh')),
            ),
          ),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } },
            h(StatCard, {
              label: t('cost.statTotal'),
              status: costState.status,
              value: `$${totalUsd.toFixed(2)}`,
              reason: costErrorReason,
              lastOkAt: costLastOk?.at,
              onRetry: refresh,
            }),
            h(StatCard, {
              label: t('cost.statFreeRatio'),
              status: costState.status,
              value: freeRatioValue,
              reason: costErrorReason,
              lastOkAt: costLastOk?.at,
              onRetry: refresh,
            }),
            h(HealthStatCard, null),
          ),
          costState.status === 'ok' && records === 0
            ? h('div', { style: { ...S.muted, marginTop: 8 } }, t('cost.detailNone'))
            : null,
        ),
        h('details', {
          style: S.layer, open: detailOpen,
          onToggle: e => setDetailOpen(e.currentTarget.open === true),
        },
          h('summary', { style: S.layerSummary },
            h('span', { style: S.layerChevron, 'data-layer-chevron': 'true' }, '▸'),
            h('span', null, fmt(t, 'cost.detailBlock', { n: records })),
          ),
          h('div', { style: S.layerBody },
            h(CostDetailBlocks, { t, state: detailState, page, setPage, onRetry: refresh }),
          ),
        ),
        h('details', {
          style: S.layer, open: healthOpen,
          onToggle: e => setHealthOpen(e.currentTarget.open === true),
        },
          h('summary', { style: S.layerSummary },
            h('span', { style: S.layerChevron, 'data-layer-chevron': 'true' }, '▸'),
            h('span', null, t('cost.layerHealth')),
          ),
          h('div', { style: S.layerBody },
            h(AccountHealthPanel, {
              t,
              snapshot: healthSnap,
              diag: healthDiag,
              loading: healthLoading || healthRefreshing,
              onRefresh: () => { void loadHealth(() => true, true) },
              availProjection,
              active: active && healthOpen,
            }),
          ),
        ),
        h(DiagDetails, { t, lines: diagLines, failed }),
      )
    }

    // ---- section root -----------------------------------------------------
    // 详细设置按配置域组织：每组只放可改的设置控件，状态/健康/统计等只读内容
    // 一律不在这里出现（首屏「统计」页已提供等价能力）。不再有 Tab 导航与跨面板
    // 草稿守卫——每组卡片各自维护草稿与保存流程，切换开合不丢改动。

    // ---- CF-3: conversation cost pill ---------------------------------------
    // Contribution into the three conversation slots. The service never enters
    // module inject: it is soft-probed per inject() call like other settings
    // components. t comes from the slot's locale seat (NS dictionaries below).
    function CostPill({ t, form, smartProvider, costService: propCostService, probeCostService, compact, active = true }) {
      const costService = smartProvider ?? propCostService
      // 迟到的 @Remote namespace：inject() 可能早于异步 $mount 求值，此时
      // costService 为 undefined。重试必须走 probeCostService（ctx.get 软探测），
      // 直读 remote.smartProvider 会撞 inject 门禁抛错，永远不会成功。
      const [lateService, setLateService] = useState(null)
      const service = costService ?? lateService
      const readConfig = useCallback(() => {
        let config = {}
        try { config = obj(obj(form?.getSnapshot?.()).value) } catch { config = {} }
        return {
          enabled: costPillEnabledOf(config),
          position: costPillPositionOf(config[COST_PILL_POSITION_KEY]),
          refreshMs: costPillRefreshMsOf(config[COST_PILL_REFRESH_KEY]),
        }
      }, [form])
      const initial = readConfig()
      const [cfg, setCfg] = useState(initial)
      const [summary, setSummary] = useState(null)
      const [state, setState] = useState('idle') // idle | loading | ok | error
      const [notice, setNotice] = useState(null)
      // Two-step clear confirmation with a 3 s undo window (client.js:989-997).
      const [confirmClear, setConfirmClear] = useState(false)
      const confirmTimer = useRef(null)
      const armClear = useCallback(() => {
        setConfirmClear(true)
        if (confirmTimer.current) clearTimeout(confirmTimer.current)
        confirmTimer.current = setTimeout(() => setConfirmClear(false), 3000)
      }, [])
      useEffect(() => () => { if (confirmTimer.current) clearTimeout(confirmTimer.current) }, [])
      // The Host service is installed by async $mount. Retry a few short
      // probes, then re-render when it appears (client.js:2601-2616 pattern).
      // R1: do not run meaningless mount probes while the layer is collapsed.
      const [mountTick, setMountTick] = useState(0)
      useEffect(() => {
        if (!active || service) return
        let alive = true
        const timers = [50, 250, 800, 2000].map(ms => setTimeout(() => {
          if (!alive) return
          let svc
          try { svc = smartProvider ?? (probeCostService ? probeCostService() : form?.remote?.smartProvider) } catch { svc = undefined }
          if (svc) { setLateService(svc); setMountTick(v => v + 1) }
        }, ms))
        return () => { alive = false; timers.forEach(clearTimeout) }
      }, [active, service, smartProvider, probeCostService, mountTick, form])
      // Config changes (enable / position / interval) land without remount.
      useEffect(() => {
        let alive = true
        const sync = () => { if (alive) setCfg(readConfig()) }
        sync()
        let off
        try { off = form?.subscribe?.(sync) } catch { off = undefined }
        return () => { alive = false; try { off?.() } catch {} }
      }, [form, readConfig])
      const refresh = useCallback(async signal => {
        // Missing statsSince used to return silently: the pill showed a dash and
        // the refresh button did nothing. Surface an explicit state instead.
        if (!service?.statsSince) {
          setSummary(null)
          setState('unavailable')
          return false
        }
        setState('loading')
        try {
          // Host reads the stats-state.json marker when since is absent.
          const res = await service.statsSince({})
          if (signal?.aborted) return false
          if (res && res.ok) { setSummary(obj(res.value)); setState('ok'); return true }
          setSummary(null)
          setState('error')
          return false
        } catch (error) {
          if (!signal?.aborted) { setSummary(null); setState('error') }
          return false
        }
      }, [service])
      const manualRefresh = useCallback(async () => {
        if (state === 'loading') return
        setNotice(null) // never let a stale notice survive into the next refresh
        const ok = await refresh()
        setNotice(ok ? t('costPill.refreshed') : t('costPill.error'))
      }, [refresh, state, t])
      // Single setTimeout recursion + visibilitychange pause + AbortController:
      // stale in-flight responses are ignored; unmount and config changes do a
      // triple cleanup (alive flag, clearTimeout, listener removal).
      const refreshRef = useRef(refresh)
      refreshRef.current = refresh
      useEffect(() => {
        if (!active || !cfg.enabled || !service?.statsSince || cfg.refreshMs <= 0) return
        let alive = true
        let timer = null
        let controller = null
        const schedule = () => {
          if (!alive || (typeof document !== 'undefined' && document.hidden)) return
          timer = setTimeout(async () => {
            timer = null
            if (!alive) return
            controller?.abort()
            controller = new AbortController()
            await refreshRef.current(controller.signal)
            if (alive) schedule()
          }, cfg.refreshMs)
        }
        const onVis = () => {
          if (!alive || typeof document === 'undefined') return
          if (document.hidden) {
            if (timer) { clearTimeout(timer); timer = null }
            if (controller) { controller.abort(); controller = null }
          } else if (!timer) {
            // Tab became visible again: refresh immediately instead of waiting a
            // full interval, then resume the regular cadence. Guard against
            // double timers by only scheduling when no timer is pending and this
            // restore is still the latest visibility-triggered refresh.
            controller?.abort()
            const myController = new AbortController()
            controller = myController
            void (async () => {
              await refreshRef.current(myController.signal)
              if (alive && controller === myController && !timer
                && !(typeof document !== 'undefined' && document.hidden)) schedule()
            })()
          }
        }
        schedule()
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis)
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
          if (controller) controller.abort()
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis)
        }
      }, [active, cfg.enabled, cfg.refreshMs, service])
      useEffect(() => {
        if (!cfg.enabled || !service?.statsSince) return
        let alive = true
        const controller = new AbortController()
        void (async () => {
          await refresh(controller.signal)
          if (!alive) controller.abort()
        })()
        return () => { alive = false; controller.abort() }
      }, [cfg.enabled, service, refresh])
      const doClear = useCallback(async () => {
        setConfirmClear(false)
        if (confirmTimer.current) { clearTimeout(confirmTimer.current); confirmTimer.current = null }
        if (!service?.clearStats) { setNotice(t('costPill.error')); return }
        const controller = new AbortController()
        try {
          const res = await service.clearStats()
          if (controller.signal.aborted) return
          const cleared = res && res.ok === true && obj(res.value).ok === true
          setNotice(cleared ? fmt(t, 'costPill.cleared', { since: str(obj(res.value).since) || '—' }) : t('costPill.error'))
          if (cleared) await refresh(controller.signal)
        } catch {
          if (!controller.signal.aborted) setNotice(t('costPill.error'))
        }
      }, [service, refresh, t])
      // t may be the raw-key fallback when the slot locale seat is absent;
      // fmt() already degrades to the key so no component throws.
      // Real slot id is conversation.input.dock (COST_PILL_SLOTS / schema);
      // the bare legacy 'input.dock' is still accepted for old saved configs.
      const wide = cfg.position === 'conversation.input.dock' || cfg.position === 'input.dock'
      const amount = Number(summary?.estimatedCostUsd)
      const amountText = Number.isFinite(amount) ? amount.toFixed(2) : '—'
      const sinceText = str(summary?.since)
        ? fmt(t, 'costPill.since', { since: str(summary.since) })
        : t('costPill.noSince')
      const noticeTimer = useRef(null)
      useEffect(() => {
        if (!notice) return
        if (noticeTimer.current) clearTimeout(noticeTimer.current)
        // Manual-refresh feedback is transient: clear it after 4s (the
        // unmount cleanup below cancels the timer, so no leak).
        noticeTimer.current = setTimeout(() => setNotice(null), 4000)
        return () => { if (noticeTimer.current) clearTimeout(noticeTimer.current) }
      }, [notice])
      // Slot layout contract: header utilities is flex:none/no-wrap and must
      // receive exactly one tiny control; input.right is likewise a compact
      // toolbar seat. Only input.dock can hold the full label/buttons bar.
      const compactMode = compact === true ||
        cfg.position === 'conversation.session.header.utilities' ||
        cfg.position === 'conversation.input.right'
      const amountLabel = '$' + amountText
      if (compactMode) {
        const detail = [
          sinceText,
          state === 'loading' ? t('costPill.refreshing') : t('costPill.compactHint'),
          state === 'error' ? t('costPill.error') : '',
          state === 'unavailable' ? t('costPill.noChannel') : '',
          notice || '',
        ].filter(Boolean).join(' · ')
        return h('button', {
          type: 'button',
          style: S.costPill.compact,
          title: detail,
          disabled: state === 'loading',
          'data-slot': 'smart-provider.cost-pill',
          onClick: () => { void manualRefresh() },
        }, state === 'loading' ? '…' : amountLabel)
      }
      return h(wide ? S.costPill.dock : S.costPill.bar, { 'data-slot': 'smart-provider.cost-pill' },
        h('span', { style: S.costPill.label }, t('costPill.monitor')),
        h('span', { style: S.costPill.amount, title: sinceText },
          state === 'loading' ? '…' : amountText, ' USD'),
        h('span', { style: S.costPill.muted }, sinceText),
        h('button', {
          type: 'button',
          style: S.costPill.btn(false, false, state === 'loading'),
          disabled: state === 'loading',
          onClick: () => { void manualRefresh() },
        }, state === 'loading' ? t('costPill.refreshing') : t('costPill.refreshNow')),
        h('button', {
          type: 'button', style: S.costPill.btn(confirmClear, true), title: t('costPill.clearNote'),
          onClick: () => { if (confirmClear) void doClear(); else armClear() },
        }, confirmClear ? t('costPill.clearConfirm') : t('costPill.clear')),
        confirmClear ? h('span', { style: S.costPill.err }, t('costPill.clearNote')) : null,
        state === 'error' ? h('span', { style: S.costPill.err }, t('costPill.error')) : null,
        state === 'unavailable' ? h('span', { style: S.costPill.err }, t('costPill.noChannel')) : null,
        notice ? h('span', { style: S.costPill.muted }, notice) : null,
      )
    }

    function SmartSettingsSection({ t, form, remote, llm: injectedLlm, session: injectedSession, probeSession, models: injectedModels, settings: injectedSettings, smartProvider, costService: propCostService, probeCostService, mountDiag, close, uiState, onUIStateChange, onDirtyChange }) {
      const [working, setWorking] = useState(false)
      const [presetNotice, setPresetNotice] = useState(null)
      // Both tabs can be mounted at once, so track them separately and report
      // the OR of their dirty flags.
      const [dirtyTabs, setDirtyTabs] = useState({})
      const markTabDirty = useCallback((name, value) => {
        setDirtyTabs(prev => (prev[name] === value ? prev : { ...prev, [name]: value }))
      }, [])
      const anyDraftDirty = Object.values(dirtyTabs).some(Boolean)
      useEffect(() => { onDirtyChange?.(anyDraftDirty) }, [anyDraftDirty, onDirtyChange])
      // @Remote 成本服务：由 injected() 软探测（ctx.get，非 inject）透传。
      // 绝不把它加进模块 inject —— 那是本模块 $mount 产出的，会死锁。
      // $mount 是异步的：后到的服务必须进入本组件的所有读取点（可用性投影、
      // 探测、明细），而不只是作为 prop 传给两个 Tab。
      const [lateCost, setLateCost] = useState(undefined)
      const costService = smartProvider ?? propCostService ?? lateCost

      // TEMP-DIAG(section-boundary)：确认 settings.section 真挂载过。宿主摘除条目后
      // 不会再有任何报错，只能靠这行判断「模块还活着」还是「已被摘除」。
      useEffect(() => { uiDiag('mounted') }, [])

      // task-110 TDZ 修复：readSnapshot/snap/config/revision/probeEnabled 必须
      // 提前到所有引用点（runProbe、自动探测 effect）之前定义。原来定义在
      // 组件下方导致 `Cannot access 'probeEnabled' before initialization`
      // → slot 崩溃 → 白屏。configForms 快照是同步可读的，提前无副作用。
      // task-65 P1：父组件自己订阅 form —— 只靠 CostPill slot 内部的订阅
      // 更新 pill，父组件不重渲染，勾选后这里的 config/summary/checked
      // 永远是旧快照。force tick 让 readSnapshot() 在每次 mutate 后重新取值。
      const [configTick, bumpConfigTick] = useReducer(n => n + 1, 0)
      useEffect(() => {
        let alive = true
        const sync = () => { if (alive) bumpConfigTick() }
        let off
        try { off = form?.subscribe?.(sync) } catch { off = undefined }
        return () => { alive = false; try { off?.() } catch {} }
      }, [form])
      const readSnapshot = useCallback(() => {
        try {
          const raw = form?.getSnapshot?.()
          return { ...obj(raw), ...(raw && typeof raw === 'object' && typeof raw.status === 'string' ? { status: raw.status } : {}) }
        } catch (err) {
          // R3: a failed config read is a health state, not "no chains / auto".
          return { status: 'failed', writable: false, value: {}, revision: 0, detail: str(err?.message) }
        }
      }, [form])
      // configTick 只是重渲染触发器；读值始终走 form 当前快照（包括 revision）。
      void configTick
      const snap = readSnapshot()
      const config = obj(snap.value)
      // task-65 P2：不要用父渲染时冻结的 revision 做后续 mutate fence ——
      // 连续两笔写入时第一笔已把 form revision 推高，旧 fence 会触发
      // settings-conflict。mutate() 内部现读 revision；这里保留 0 仅供
      // 渲染展示/兼容调用点。
      const revision = Number.isFinite(snap.revision) ? snap.revision : 0
      // R3: rankingDraft 提升到路由页共享层；账号卡负责保存/重置，
      // 高级层负责编辑 RankingForm/RoutingForm。缺省时只表示「未存过 ranking」，
      // Host 仍按 enabled=true 解释，因此绝不合成 enabled:false 的默认块。
      const configuredRanking = obj(config?.ranking)
      const rankingBaseline = stableSig(configuredRanking)
      const [rankingDraft, setRankingDraft] = useState(() => clone(configuredRanking) || {})
      useEffect(() => { setRankingDraft(clone(configuredRanking) || {}) }, [rankingBaseline])
      // 排序/路由组各自可见的保存入口：草稿原来只由账号池组的 save() 落盘，
      // 用户调完权重/策略不展开账号池就关闭设置页会静默丢失。
      const [rankingNotice, setRankingNotice] = useState(null)
      const saveRanking = async () => {
        setWorking(true)
        const r = await mutate([{ op: 'set', path: ['ranking'], value: withOnDefaults(rankingDraft) }], revision)
        setWorking(false)
        const ok = r?.ok === true
        setRankingNotice({ ok, msg: ok ? t('action.saved') : `${t('error.saveFailed')}${r?.detail ? `（${r.detail}）` : ''}` })
      }
      // task-65 边缘：ranking.probeEnabled 是唯一读写路径。遗留顶层
      // probeEnabled（schema 无此键）只在 ranking 未设置该键时兜底，
      // 与 RankingForm 勾选 / 执行路径的 `!== false` 判定保持一致。
      // 具体物化发生在 withOnDefaults（各组保存时写 ranking）与
      // RankingForm 展示兜底（只读顶层，不复制进 ranking）。
      const probeSetting = obj(config?.ranking).probeEnabled !== undefined
        ? obj(config?.ranking).probeEnabled
        : config?.probeEnabled
      const probeEnabled = probeSetting !== false
      // Account declarations for the auto-probe path (same overlay as UI checks).
      const declared = accountDeclaredOf(config)

      // pi-ai 真实资源快照（只读）。configForms 快照只有"本插件自己的配置"，
      // 用户在「模型」页配的 provider/model 在 pi-ai 那边，必须单独读。
      // 官方 models 页 store.ts:233-234 同时读 listProviders() + listConfigurableProviders()
      // 再 join —— 左侧那一排 provider 主要在"目录表"里，只读 listProviders 会漏。
      // 全部返回 {ok, value}；任一路拿不到就降级为空数组，绝不用假数据冒充。
      const [pi, setPi] = useState({ providers: [], models: [], loaded: false })
      // L5b: 首屏可用性投影。主源 = Host live registry 的 availabilityStatus()
      // （L1 projectStatus，含账本+#recordHop 会话双信号，覆盖 workbuddy 这种
      // 不写账本的路由）；降级 = 账本 byModel 单源。两者都来自已 $mount 的
      // costService，$mount 软探测（ctx.get），绝不进 inject（死锁教训）。
      const [availProjection, setAvailProjection] = useState(null)
      // task-107: 探测 verdict（Map "provider/model" -> verdict）。默认自动探测，
      // 只有显式关闭（probeEnabled=false）时才跳过最小探测。
      const [probeVerdicts, setProbeVerdicts] = useState({})
      // task-111: 探测诊断自曝（点击有反馈，失败显示具体原因）。
      const [probeDiag, setProbeDiag] = useState('')
      // 自动探测去重：已触发过的 tuple 不再自动探（Host TTL 缓存兜底不重复花钱）。
      const autoProbedRef = useRef({})
      const llm = injectedLlm ?? remote?.llm
      const session = injectedSession ?? (typeof probeSession === 'function' ? probeSession() : undefined)
      // 0.2.3-alpha.3 起模型目录从 session namespace 迁到 models namespace。
      // 新宿主读 models.catalog()，老宿主回退 session.modelCatalog()。
      const models = injectedModels ?? remote?.models
      const readCatalog = async () => {
        if (typeof models?.catalog === 'function') {
          try {
            const res = await models.catalog()
            // 新接口只有给出有效目录才采信；抛错 / {ok:false} / 无 groups
            // 都回退老宿主 session.modelCatalog()，不让失败结果清空模型列表。
            if (res && res.ok === true && Array.isArray(res.value?.groups)) return res
          } catch { /* new namespace failed -> legacy fallback below */ }
        }
        return session?.modelCatalog?.()
      }

      useEffect(() => {
        let alive = true
        const load = async () => {
          // 双源合并（设计 §3.2 账本 + 会话信号）—— 不能主源非空就 return：
          // task-104 根因就是 availabilityStatus 非空但 confidence 偏低时提前
          // 返回，导致账本 10030 样本判可用的路径永远跑不到，全显示未确认。
          // 合并策略：每个 modelId 取两源样本数的 MAX，任一源有足够真实样本
          // 即视为已复核（诚实：两个都是真实使用证据，不是编造）。
          const merged = {}
          // NF3: Host projection rows carry a strict {free,level,source}|null tag.
          // addSample used to write only {samples,tier}, so every downstream
          // freeTagOf(obj(availProjection)[id]) saw null even when Host had real
          // measured/declared evidence. Keep the tag here; the ledger source has
          // no tag and must never erase a Host one (Host wins, max samples still
          // applies to both evidence sources).
          const addSample = (id, samples, tier, hostRow) => {
            if (!id) return
            const prev = merged[id] ?? { samples: 0 }
            merged[id] = {
              samples: Math.max(Number(prev.samples ?? 0), Number(samples) || 0),
              // task-106: 保留 tier 供"可能免费"判据使用（不参与状态判定）。
              tier: str(tier) || str(prev.tier) || undefined,
              // freeSignal: Host tag first; ledger rows only carry samples.
              freeSignal: freeTagOf(hostRow) ?? freeTagOf(prev),
              // HB2: keep the exact (provider,model) tags. Consumers prefer
              // these over the legacy top-level tag; the ledger source has no
              // map and must never erase the Host one.
              providers: (hostRow && typeof hostRow.providers === 'object'
                && !Array.isArray(hostRow.providers) ? hostRow.providers : null)
                ?? (prev && typeof prev.providers === 'object'
                  && !Array.isArray(prev.providers) ? prev.providers : undefined),
            }
          }
          // 源 1：live registry 投影 {modelId:{health,tier,confidence,freeSignal}}（含会话信号）。
          try {
            const sr = await costService?.availabilityStatus?.()
            if (sr && sr.ok && sr.value) {
              // projectStatus() 已跳过 isVirtual 条目（availability.js §6.2）。
              for (const [id, row] of Object.entries(sr.value)) {
                // confidence>=0.7 = 高/中置信（设计 §7：20+ 样本）。低置信
                // 不冒充已复核，但也不盖掉账本源——合并时取 max。
                const verified = Number(row?.confidence) >= 0.7
                  && str(row?.health) !== 'UNKNOWN'
                  && str(row?.tier) !== 'unknown'
                addSample(id, verified ? AVAIL_HIGH_SAMPLES : 0, row?.tier, row)
              }
            }
          } catch { /* live source unavailable -> ledger still applies */ }
          // 源 2：账本 byModel（freeCalls/paidCalls 是真实成功样本数）。
          try {
            const dr = await costService?.costDetail?.({ offset: 0, limit: 1 })
            if (dr && dr.ok && dr.value) {
              for (const [id, row] of Object.entries(projectFromByModel(dr.value.byModel))) {
                addSample(id, row?.samples)
              }
            }
          } catch { /* ledger unavailable -> live source still applies */ }
          if (alive) setAvailProjection(merged)
        }
        void load()
        return () => { alive = false }
      }, [costService])

      // task-107: 手动/可选触发的最小探测。默认自动探测，
      // 对"弱信号命中但零样本"的少数候选探测（Host 单次上限3）；显式关闭时跳过。
      // 探测失败/unknown 不挡——isPossiblyFree 仍按弱信号收录。
      const runProbe = useCallback(async (candidates, force) => {
        if (!probeEnabled || !Array.isArray(candidates) || candidates.length === 0) {
          setProbeDiag('无可探测候选')
          return
        }
        const list = candidates.slice(0, 3).map(m => ({
          provider: str(m?.group), model: str(m?.id ?? m),
        })).filter(c => c.provider && c.model && c.provider !== 'smart')
        if (list.length === 0) { setProbeDiag('候选无有效 provider/model'); return }
        const callable = typeof costService?.probeModels === 'function'
        setProbeDiag(`调用中… probeModels=${callable} force=${force === true} n=${list.length}`)
        if (!callable) {
          // task-111: 不再静默吞 —— 明确告诉用户服务未挂（通常是 Host 端
          // remote.js 改动后未 reload，$mount 里没有该 descriptor）。
          setProbeDiag('探测服务未挂载：需 reload 插件后重试')
          return
        }
        try {
          const res = await costService.probeModels({ candidates: list, force: force === true })
          const ok = res?.ok === true
          const n = Array.isArray(res?.value?.results) ? res.value.results.length : 0
          setProbeDiag(`结果 ok=${ok} results=${n}${ok ? '' : ` err=${String(res?.error?.code ?? res?.error?.message ?? '?')}`}`)
          if (ok && Array.isArray(res.value.results)) {
            const next = {}
            for (const r of res.value.results) {
              next[`${str(r?.provider)}/${str(r?.model)}`] = str(r?.verdict)
            }
            setProbeVerdicts(prev => ({ ...prev, ...next }))
          }
        } catch (error) {
          setProbeDiag(`调用异常：${String(error?.message ?? error)}`)
        }
      }, [probeEnabled, costService])

      // P2-7: Overview 已不挂载，手动重探此前没有任何入口。详细设置里显式
      // 提供按钮，用与自动探测同一弱判据挑候选，force 刷新 Host 的探测结论。
      const reprobe = () => {
        const possiblyFree = m => {
          const id = str(m?.id ?? m), provider = str(m?.group)
          const tagged = freeTagOf(obj(tupleScope(availProjection, id, provider))[id])
          if (tagged) return tagged.free
          return freeSignal({
            provider, model: id, name: str(m?.name), group: provider,
            probeVerdict: str(obj(probeVerdicts)[`${provider}/${id}`]),
            priceTier: str(obj(availProjection)[id]?.tier),
            priceMultiplier: obj(declared[id]).priceMultiplier,
            costModel: str(obj(declared[id]).costModel),
          }).free
        }
        const candidates = arr(pi?.models)
          .filter(m => !VIRTUAL_PROVIDERS.has(str(m?.group)))
          .filter(possiblyFree)
        void runProbe(candidates, true)
      }

      // 用户拍板：新模型发现时自动探一次（无需点按钮）。只探"零样本 + 未探过
      // + 名字弱信号(含free)"的候选，单次≤3（Host cap），用 ref 去重防重复烧。
      // 探测失败/unknown 不挡——isPossiblyFree 仍按弱信号收录。
      useEffect(() => {
        if (!probeEnabled || !pi?.loaded || !costService) return
        const candidates = []
        for (const m of arr(pi.models)) {
          const id = str(m?.id ?? m), provider = str(m?.group)
          if (!id || !provider || provider === 'smart') continue
          const key = `${provider}/${id}`
          if (autoProbedRef.current[key]) continue
          // 只探零样本的（有样本已由双源判定，不必花钱探）
          if (Number(obj(availProjection)[id]?.samples ?? 0) > 0) continue
          // NF3: same weak-signal contract — name free / multiplier 0 /
          // costModel free / tier free. Unknown verdict never blocks a probe.
          // Host tuple tag first; legacy top-level tag is the fallback.
          const tagged = freeTagOf(obj(tupleScope(availProjection, id, provider))[id])
          // Host 的 none 是付费硬证据，同样一票否决；只有标签缺失才本地弱判。
          const sig = tagged ? tagged : freeSignal({
            provider, model: id, name: str(m?.name), group: provider,
            probeVerdict: str(obj(probeVerdicts)[`${provider}/${id}`]),
            priceTier: str(obj(availProjection)[id]?.tier),
            priceMultiplier: obj(declared[id]).priceMultiplier,
            costModel: str(obj(declared[id]).costModel),
          })
          if (!sig.free) continue
          candidates.push(m)
          if (candidates.length >= 3) break
        }
        if (candidates.length === 0) return
        for (const m of candidates) autoProbedRef.current[`${str(m?.group)}/${str(m?.id ?? m)}`] = true
        void runProbe(candidates)
      }, [probeEnabled, pi, availProjection, costService, runProbe])

      useEffect(() => {
        let alive = true
        const load = async () => {
          const providers = [], models = [], diag = []
          const seen = new Set()
          // 自曝式诊断：把每个源的真实返回结构写进空态文案，真机截图一次定位，
          // 不再靠猜（浏览器 console 不进 DSH 日志，我们无浏览器控制权限）。
          diag.push(`llm=${!!llm} session=${!!session}`)
          // 与官方 models 页一致：两个源都要读，去重后合并。
          const sources = [
            ['listProviders', () => llm?.listProviders?.()],
            ['listConfigurableProviders', () => llm?.listConfigurableProviders?.()],
          ]
          for (const [label, read] of sources) {
            try {
              const res = await read()
              const vtype = Array.isArray(res?.value) ? `array(${res.value.length})` : (res?.value === undefined ? 'undef' : typeof res?.value)
              diag.push(`${label}:ok=${res?.ok === true} v=${vtype}${res?.ok === false ? ` err=${String(res?.error?.code ?? res?.error?.message ?? '?')}` : ''}`)
              if (res && res.ok && Array.isArray(res.value)) {
                for (const p of res.value) {
                  const id = str(p?.id ?? p?.provider)
                  if (id && !seen.has(id)) {
                    seen.add(id)
                    providers.push({ id, name: str(p?.name ?? p?.displayName) || id })
                  }
                }
              }
            } catch (error) {
              diag.push(`${label}:throw=${String(error?.message ?? error)}`)
            }
          }
          // 清掉官方 models 页会排除的虚拟账户路由（不是用户配的 provider）。
          const real = providers.filter(p => p.id !== 'deepseek-account')
          try {
            const cat = await readCatalog()
            const gtype = Array.isArray(cat?.value?.groups) ? `groups(${cat.value.groups.length})` : 'none'
            diag.push(`modelCatalog:ok=${cat?.ok === true} ${gtype}`)
            if (cat && cat.ok && Array.isArray(cat.value?.groups)) {
              for (const g of cat.value.groups) {
                for (const m of arr(g?.models)) {
                  const id = str(m?.id ?? m)
                  if (id) models.push({ id, name: str(m?.name) || id, group: str(g?.id) })
                }
              }
            }
          } catch (error) {
            diag.push(`modelCatalog:throw=${String(error?.message ?? error)}`)
          }
          if (alive) setPi(prev => {
            const detailText = diag.join(' | ')
            // 事件重读后内容未变就不换引用 —— 避免无谓重渲染/闪烁。
            const same = prev?.loaded && prev.providers.length === real.length
              && prev.models.length === models.length
              && real.every((p, i) => p.id === prev.providers[i]?.id)
              && models.every((m, i) => m.id === prev.models[i]?.id)
            return same ? prev : { providers: real, models, loaded: true, detail: detailText }
          })
        }
        void load()
        // 实时性（task-103）：用户在设置-模型页新增/删除 provider/model 时，
        // Host 发 llm/adapters-updated / llm/models-updated（asar 实测两者在
        // API_REMOTE_FORWARDED_EVENTS 里，client 可 $on 订阅）。收到即重读三源，
        // 首屏读数/已识别列表、pi 驱动的下拉、免费模型列表全部自动更新。
        // 不新增 namespace、不进 inject（死锁红线），零轮询。
        const offs = []
        try {
          if (typeof remote?.$on === 'function') {
            offs.push(remote.$on('llm/adapters-updated', () => { void load() }))
            offs.push(remote.$on('llm/models-updated', () => { void load() }))
          }
        } catch { /* 订阅不可达 -> 退化为加载时一次读取，不崩 */ }
        return () => {
          alive = false
          for (const off of offs) { try { off?.() } catch {} }
        }
      }, [llm, session, remote])

      // $mount is async; the @Remote namespace may not exist on first render.
      // Re-read ctx.remote.smartProvider on a short delay and on pi settle to
      // trigger a re-render once the mount has installed it. Never fabricate.
      // $mount 是异步的：成本服务可能在首次渲染后才挂上。ChainsTab/AccountsTab
      // 仍需要它读模型定位与健康，所以保留短次数的挂载重试，无 Tab 可见性门槛。
      const [costReady, setCostReady] = useState(!!costService)
      useEffect(() => {
        if (costReady) return
        let alive = true
        // 直读 remote.smartProvider 会撞 Cordis inject 守卫并抛错（可选链挡不住
        // 属性 getter）；崩一次 settings.section 即被 abdicate → 设置页空白。
        // 项目内既定做法是 try/catch 软探测（同 CostPill:3542 / inject():6628）。
        const check = () => {
          let svc = smartProvider
          if (!svc) { try { svc = probeCostService ? probeCostService() : remote?.smartProvider } catch { svc = undefined } }
          if (svc && alive) { setLateCost(svc); setCostReady(true); return true }
          return false
        }
        if (check()) return () => { alive = false }
        // 同 SimpleSmartPage：固定 2s 窗口在真机上赶不上 mount 完成，改为无限退避。
        let timer = null
        const schedule = ms => { timer = setTimeout(() => { if (!alive) return; if (!check()) schedule(Math.min(ms * 2, 5000)) }, ms) }
        schedule(500)
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [costReady, smartProvider, probeCostService])
      let activeCostService = costService
      if (!activeCostService && costReady) {
        activeCostService = smartProvider
        if (!activeCostService) { try { activeCostService = probeCostService ? probeCostService() : remote?.smartProvider } catch { activeCostService = undefined } }
      }

      // No command channel. Data classes:
      //  1. static metadata  -> STATIC_* constants embedded above
      //  2. config values     -> form.getSnapshot() below
      //  3. user's real models -> pi-ai via remote.llm/session (read-only)
      // Never query runtime "on/off"; the UI states only provable facts.
      const settings = injectedSettings ?? remote?.settings
      // 返回 {ok, detail}：detail 把真机失败原因带进 UI，让用户截图一次就能
      // 定位（浏览器 console 不进 DSH 日志，我们手里没有浏览器控制权限）。
      // task-65 P2：调用方传入的 revision 是父渲染时冻结的旧值。每次 mutate
      // 调用前现读 form.getSnapshot().revision 作为 fence，避免连续两笔
      // 写入时第二笔撞 settings-conflict。仍保留 0 → undefined 的内部补偿
      // 语义（Host form.mutate 无 revision 时自动读当前快照）。
      const mutateNow = useCallback(async (ops, expectedRevision) => {
        const current = (() => { try { return obj(form?.getSnapshot?.()) } catch { return {} } })()
        const fstat = `${current.status ?? '?'}/w=${current.writable}`
        const fresh = Number.isFinite(current.revision) ? current.revision : expectedRevision
        try {
          if (typeof form?.mutate === 'function') {
            const fence = Number.isFinite(fresh) && fresh > 0 ? fresh : undefined
            const landed = await form.mutate(ops, fence)
            if (landed === true) return { ok: true }
            if (landed && typeof landed === 'object' && landed.ok === true) return { ok: true }
            return { ok: false, detail: `form=${String(landed)} fence=${fence} state=${fstat}` }
          }
        } catch (error) {
          return { ok: false, detail: `throw=${String(error?.message ?? error)} state=${fstat}` }
        }
        // 兜底：form 没有 mutate 时走显式注入的 remote.settings。
        try {
          const res = await settings?.mutate?.(ENTRY, ops, Number.isFinite(fresh) && fresh > 0 ? fresh : undefined)
          if (res && res.ok) return { ok: true }
          const e = res?.error
          return { ok: false, detail: `settings=${String(e?.code ?? 'no-code')}:${String(e?.message ?? 'no-msg')} st=${fstat}` }
        } catch (error) {
          return { ok: false, detail: `settings-throw=${String(error?.message ?? error)} st=${fstat}` }
        }
      }, [form, settings])
      // One write at a time: two cards saving concurrently both read the same
      // revision before either lands, so the second is rejected as a conflict
      // and its error notice overwrites the first card's success.
      const mutateQueue = useRef(Promise.resolve())
      const mutate = useCallback((ops, expectedRevision) => {
        const run = () => mutateNow(ops, expectedRevision)
        const next = mutateQueue.current.then(run, run)
        mutateQueue.current = next.then(() => {}, () => {})
        return next
      }, [mutateNow])

      // One-click preset: writes strategy + its weights and turns ranking on.
      // A beginner clicks "省钱的"/"更快的" and it just works — no numbers.
      const applyPreset = useCallback(async id => {
        const preset = STATIC_STRATEGIES.find(s => str(s?.id) === id)
        if (!preset) return
        const written = presetWrite(obj(config?.ranking), id)
        // 一键预设要把两层都打开：第一层档位读的是 ranking.routing.strategy
        // （lib/routing.js resolveRoutingPolicy），只写 ranking.strategy 等于
        // "点了一键预设但档位没变"。其余字段由 presetWrite 原样保留。
        const next = { ...written, enabled: true, routing: { ...written.routing, enabled: true } }
        setWorking(true); setPresetNotice(null)
        const r = await mutate([{ op: 'set', path: ['ranking'], value: next }], revision)
        setWorking(false)
        const ok = r?.ok === true
        setPresetNotice({ ok, msg: ok ? fmt(t, 'preset.applied', { name: t(preset.labelKey) }) : `${t('error.saveFailed')}${r?.detail ? '（' + r.detail + '）' : ''}` })
      }, [config, revision, mutate, t])

      // 五个配置组的开合状态：默认全收起，点开才挂载/激活组内控件。
      const [rankingOpen, setRankingOpen] = useState(false)
      const [routingOpen, setRoutingOpen] = useState(false)
      const [chainsOpen, setChainsOpen] = useState(false)
      const [accountsOpen, setAccountsOpen] = useState(false)
      const [advancedOpen, setAdvancedOpen] = useState(false)
      const onLayerToggle = setter => e => setter(e.currentTarget.open === true)

      // 遗留顶层 probeEnabled 只在 ranking 未设置该键时作展示兜底，
      // 保存仍由 withOnDefaults 统一物化，绝不复制进 ranking。
      const rankingFormCfg = rankingDraft.probeEnabled === undefined && config?.probeEnabled !== undefined ? { ...rankingDraft, probeEnabled: config.probeEnabled } : rankingDraft
      const presetButtons = () => h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
        h('button', { type: 'button', style: S.primary, disabled: working, onClick: () => applyPreset('balanced') }, t('preset.balanced')),
        h('button', { type: 'button', style: S.btn, disabled: working, onClick: () => applyPreset('cost-first') }, t('preset.cost')),
        h('button', { type: 'button', style: S.btn, disabled: working, onClick: () => applyPreset('speed-first') }, t('preset.speed')),
        h('button', { type: 'button', style: S.btn, disabled: working, onClick: () => applyPreset('legacy') }, t('preset.legacy')),
      )
      const group = (id, titleKey, open, setOpen, ...body) => h('details', {
        style: S.layer, open, onToggle: onLayerToggle(setOpen),
        'data-detail-group': id,
      },
        h('summary', { style: S.layerSummary },
          h('span', { style: S.layerChevron, 'data-layer-chevron': 'true', 'aria-hidden': true }, '▸'),
          h('span', { style: { flex: 1, minWidth: 0 } }, t(titleKey)),
        ),
        h('div', { style: S.layerBody }, body),
      )

      return h('div', { className: 'dsh-smart-wrap', style: S.wrap },
        h('style', { 'data-dsh-smart-ui': 'true' }, `
          .dsh-smart-wrap button { transition: background-color .15s ease, border-color .15s ease, box-shadow .15s ease; }
          .dsh-smart-wrap button:where(:not(:disabled)):hover { border-color: var(--dsw-alias-border-selected); }
          .dsh-smart-wrap button:where(:not(:disabled)):active { box-shadow: inset 0 1px 2px var(--dsw-alias-bg-mask-2); }
          .dsh-smart-wrap button:focus-visible,
          .dsh-smart-wrap input:focus-visible,
          .dsh-smart-wrap select:focus-visible,
          .dsh-smart-wrap summary:focus-visible { outline: 2px solid var(--dsw-alias-border-selected); outline-offset: 2px; }
          .dsh-smart-wrap summary:hover { color: var(--dsw-alias-label-primary); }
          .dsh-smart-wrap details[data-advanced="true"] > summary,
          .dsh-smart-wrap details > summary { list-style: none; }
          .dsh-smart-wrap details > summary::-webkit-details-marker { display: none; }
          .dsh-smart-wrap details[open] > summary [data-layer-chevron] { transform: rotate(90deg); }
        `),
        presetNotice ? h('div', { style: presetNotice.ok ? S.ok : S.err }, presetNotice.msg) : null,
        rankingNotice ? h('div', { style: rankingNotice.ok ? S.ok : S.err }, rankingNotice.msg) : null,

        // TEMP-DIAG(section-boundary)：整块内容由自带边界包住，某一组崩了也不会
        // 越出条目边界让宿主一次性摘除整个 settings.section。
        h(SectionBoundary, { where: 'detail' },
          h('div', { style: S.layerStack },
            // 1) 排序策略：四个预设 + 排序权重/探测开关。
            group('ranking', 'detail.group.ranking', rankingOpen, setRankingOpen,
              presetButtons(),
              h(RankingForm, { t, cfg: rankingFormCfg, onChange: setRankingDraft }),
              h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 8 } },
                h('button', { type: 'button', style: S.primary, disabled: working, 'data-action': 'save-ranking', onClick: () => { void saveRanking() } }, t('action.save'))),
            ),
            // 2) 两层路由：位置标签纠正说明（只读说明内联为帮助文字）+ 路由表单。
            group('routing', 'detail.group.routing', routingOpen, setRoutingOpen,
              h('div', { style: { ...S.muted, lineHeight: '18px' } }, t('routing.positionHelp')),
              h('div', { style: { ...S.muted, lineHeight: '18px' } }, t('routing.positionExplain')),
              h('div', { style: { marginTop: 6 } },
                h('div', { style: { fontWeight: 500, marginBottom: 4 } }, t('routing.rulesTitle')),
                ...taskRuleLines(t).map((line, i) => h('div', { key: i, style: { ...S.muted, padding: '2px 0' } }, line)),
              ),
              h(RoutingForm, {
                t,
                cfg: obj(rankingDraft?.routing),
                onChange: v => setRankingDraft(d => ({ ...d, routing: v })),
              }),
              h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', marginTop: 8 } },
                h('button', { type: 'button', style: S.btn, 'data-action': 'reprobe', disabled: working || !probeEnabled, onClick: reprobe }, t('pi.probeBtn')),
                h('button', { type: 'button', style: S.primary, disabled: working, 'data-action': 'save-ranking', onClick: () => { void saveRanking() } }, t('action.save'))),
              probeDiag ? h('div', { style: { ...S.muted, fontSize: 11, marginTop: 4 } }, probeDiag) : null,
            ),
            // 3) 链路：自动发现 / 自定义链路编辑器。
            group('chains', 'detail.group.chains', chainsOpen, setChainsOpen,
              h(ChainsTab, { t, revision, mutate, config, costService: activeCostService, onDirtyChange: v => markTabDirty('chains', v) }),
            ),
            // 4) 账号池：账号增删与每账号的上报声明。
            group('accounts', 'detail.group.accounts', accountsOpen, setAccountsOpen,
              h(AccountsTab, { t, config, revision, mutate, working, pi, costService: activeCostService, rankingDraft, setRankingDraft, availProjection, probeVerdicts, onDirtyChange: v => markTabDirty('accounts', v) }),
            ),
            // 5) 高级参数：超时/兜底/账本/统计开关。
            h('details', { style: S.layer, open: advancedOpen, onToggle: onLayerToggle(setAdvancedOpen), 'data-detail-group': 'advanced', 'data-advanced': 'true' },
              h('summary', { style: S.layerSummary },
                h('span', { style: S.layerChevron, 'data-layer-chevron': 'true', 'aria-hidden': true }, '▸'),
                h('span', { style: { flex: 1, minWidth: 0 } }, t('detail.group.advanced')),
              ),
              h('div', { style: S.layerBody },
                h(AdvancedSettingsCard, { t, config, revision, mutate }),
                h(CostPillRefreshField, { t, config, revision, mutate }),
              ),
            ),
          ),
        ),
      )
    }

    // ---- default view -----------------------------------------------------
    // Apple's *design philosophy*, not its visual skin: sensible defaults, a
    // handful of real decisions, everything else built in, changes take effect
    // immediately. Visually this stays a plain DSH tool panel — same tokens and
    // control language as the rest of the settings, no oversized headlines, no
    // blue text links, no imitation of a particular vendor's look.
    // Mirrors lib/ranking.js DEFAULT_RANKING_CONFIG.strategy: the UI must show
    // the same default the Host actually applies, never a UI-only preference.
    const DEFAULT_RANKING_STRATEGY = 'cost-first'
    const P = {
      page: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 720, width: '100%', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: '20px' },
      head: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
      title: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      state: { display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dsw-alias-label-secondary)', fontSize: 12 },
      dot: { width: 6, height: 6, borderRadius: '50%', background: 'var(--dsw-alias-state-success-primary)', flex: 'none' },
      group: { border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-md)', padding: '4px 14px', background: 'var(--dsw-alias-bg-layer-1)', display: 'flex', flexDirection: 'column', minWidth: 0 },
      groupTitle: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', padding: '10px 0 4px' },
      line: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 42, borderTop: '1px solid var(--dsw-alias-border-l1)' },
      lineLabel: { color: 'var(--dsw-alias-label-primary)', fontSize: 13 },
      sel: { fontFamily: 'inherit', fontSize: 13, color: 'var(--dsw-alias-label-primary)', background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)', padding: '4px 8px', outlineColor: 'var(--dsw-alias-border-selected)' },
      check: { width: 16, height: 16, accentColor: 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)' },
      figure: { display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '6px 0 12px' },
      big: { fontSize: 24, fontWeight: 600, fontVariantNumeric: 'tabular-nums', color: 'var(--dsw-alias-label-primary)' },
      bar: { display: 'flex', height: 4, borderRadius: 2, overflow: 'hidden', background: 'var(--dsw-alias-bg-layer-2)', gap: 1, flex: '1 1 120px', minWidth: 80 },
      seg: pct => ({ width: pct + '%', background: 'var(--dsw-alias-state-success-primary)' }),
      segPaid: pct => ({ width: pct + '%', background: 'var(--dsw-alias-label-tertiary)' }),
      segFail: pct => ({ width: pct + '%', background: 'var(--dsw-alias-state-error-primary)' }),
      sub: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)', flex: '1 1 100%' },
      detail: { alignSelf: 'flex-start', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-2)', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 'var(--dsw-radius-sm)', padding: '5px 10px' },
      back: { alignSelf: 'flex-start', cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', background: 'none', border: 'none', padding: '0 0 4px' },
      groupHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 0 4px' },
      hint: { fontSize: 12, color: 'var(--dsw-alias-label-tertiary)' },
      link: { cursor: 'pointer', fontFamily: 'inherit', fontSize: 12, color: 'var(--dsw-alias-label-secondary)', background: 'none', border: 'none', padding: 0 },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: 12 },
      th: { textAlign: 'left', padding: '6px 8px', color: 'var(--dsw-alias-label-secondary)', fontWeight: 500, borderBottom: '1px solid var(--dsw-alias-border-l2)', whiteSpace: 'nowrap' },
      td: { padding: '6px 8px', borderBottom: '1px solid var(--dsw-alias-border-l1)', verticalAlign: 'top' },
      num: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
      scroll: { maxHeight: 280, overflow: 'auto' },
      empty: { padding: '10px 0', color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 },
      track: { flex: 1, height: 6, borderRadius: 3, background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden', minWidth: 60 },
      fill: pct => ({ width: pct + '%', height: '100%', background: 'var(--dsw-alias-state-success-primary)' }),
      timelineRow: { display: 'flex', alignItems: 'center', gap: 10, padding: '3px 0', fontSize: 12 },
      day: { width: 84, color: 'var(--dsw-alias-label-secondary)', flex: 'none' },
    }

    function SimpleSmartPage(props) {
      const { t, form, smartProvider, costService: propCostService, probeCostService, probeMountDiag } = props
      // A failed Remote call used to leave `stats`/`health` at null forever, which
      // renders as an endless "getting to know your models" with no explanation.
      // Keep the actual failure so the page can say *why* no data is available.
      const errorTextOf = error => {
        if (error === null || error === undefined) return ''
        const code = str(error?.code ?? error?.error?.code)
        const message = str(error?.message ?? error?.error?.message)
        return code && message ? `${code}: ${message}` : (code || message || str(error))
      }
      // One view state, no nested drawers: home -> stats | settings, each with
      // a single way back. Anything deeper is a detail page, never a tab stack.
      const [view, setView] = useState('home')
      // Drafts inside the settings page must not vanish on "返回".
      const [draftDirty, setDraftDirty] = useState(false)
      const [pendingLeave, setPendingLeave] = useState(false)
      const costService = smartProvider ?? propCostService
      // The @Remote namespace is installed by an async $mount, so the first
      // render often has no cost service yet. Mirror the full view's short
      // retry; otherwise the first screen stays on its loading state forever.
      const [liveCost, setLiveCost] = useState(costService)
      useEffect(() => {
        if (costService && costService !== liveCost) setLiveCost(costService)
      }, [costService, liveCost])
      // Force a render when the module-level mount diagnostic changes: it is
      // not React state, so without this the page kept saying "connecting"
      // forever after a rejected $mount.
      const [, setMountTick] = useState(0)
      useEffect(() => {
        if (liveCost) return
        let alive = true
        const probe = () => {
          let svc
          try { svc = probeCostService ? probeCostService() : props.remote?.smartProvider } catch { svc = undefined }
          if (svc && alive) { setLiveCost(svc); return true }
          return false
        }
        const mountState = () => (typeof probeMountDiag === 'function' ? str(probeMountDiag()) : '')
        if (probe()) return
        // $mount 在真机上可能晚于任何固定窗口完成（日志实测数分钟）。
        // 改为无限退避重试：500ms 起、封顶 5s，服务就绪即停；卸载时清理。
        // A rejected mount is terminal for this session: stop retrying and
        // show its reason instead of spinning.
        let timer = null
        const schedule = ms => {
          timer = setTimeout(() => {
            if (!alive) return
            const state = mountState()
            if (state.startsWith('mount-fail') || state === 'no-$mount') { setMountTick(n => n + 1); return }
            if (!probe()) { setMountTick(n => n + 1); schedule(Math.min(ms * 2, 5000)) }
          }, ms)
        }
        schedule(500)
        return () => { alive = false; if (timer) clearTimeout(timer) }
      }, [liveCost, props.remote, probeCostService])

      const [, bump] = useReducer(n => n + 1, 0)
      useEffect(() => {
        let alive = true
        let off
        try { off = form?.subscribe?.(() => { if (alive) bump() }) } catch { off = undefined }
        return () => { alive = false; try { off?.() } catch {} }
      }, [form])
      const snap = (() => { try { return obj(form?.getSnapshot?.()) } catch { return {} } })()
      const config = obj(snap.value)
      const [notice, setNotice] = useState(null)
      const save = useCallback(async (path, value) => {
        setNotice(null)
        // No explicit fence: ConfigFormController.mutate picks expectedRevision
        // ?? pendingRevision ?? snapshot.revision, so two quick edits never
        // reuse a stale render revision and hit settings-conflict.
        try {
          const r = await form?.mutate?.([{ op: 'set', path, value }])
          if (!(r === true || r?.ok === true)) setNotice(t('error.saveFailed'))
        } catch { setNotice(t('error.saveFailed')) }
      }, [form, t])

      const [stats, setStats] = useState(null)
      const [statsError, setStatsError] = useState(null)
      // Bumped after a reclaim so the summary and the detail page re-read the
      // ledger instead of showing pre-reset numbers under a "done" line.
      const [statsReload, setStatsReload] = useState(0)
      useEffect(() => {
        let alive = true
        const load = async () => {
          if (!liveCost) return
          try {
            const r = await liveCost?.statsSince?.({})
            if (!alive) return
            if (r?.ok === true) { setStats(obj(r.value)); setStatsError(null) }
            else {
              const reason = errorTextOf(r?.error) || 'no-channel'
              setStatsError(reason)
              uiDiag(`statsSince failed: ${reason}`)
            }
          } catch (error) {
            if (!alive) return
            const reason = String(error?.message ?? error)
            setStatsError(reason)
            uiDiag(`statsSince threw: ${reason}`)
          }
        }
        void load()
        return () => { alive = false }
      }, [liveCost, statsReload])

      const [health, setHealth] = useState(null)
      const [healthError, setHealthError] = useState(null)
      useEffect(() => {
        let alive = true
        const load = async () => {
          if (!liveCost) return
          try {
            const r = await liveCost?.accountHealth?.()
            if (!alive) return
            if (r?.ok === true) { setHealth(obj(r.value)); setHealthError(null) }
            else {
              const reason = errorTextOf(r?.error) || 'no-channel'
              setHealthError(reason)
              uiDiag(`accountHealth failed: ${reason}`)
            }
          } catch (error) {
            if (!alive) return
            const reason = String(error?.message ?? error)
            setHealthError(reason)
            uiDiag(`accountHealth threw: ${reason}`)
          }
        }
        void load()
        return () => { alive = false }
      }, [liveCost])

      // Detail-only sources load when the second page opens, never on the
      // first screen: costDetail carries byModel + timeline, availabilityStatus
      // carries each model's measured health.
      const [detail, setDetail] = useState(null)
      const [detailError, setDetailError] = useState(null)
      const [avail, setAvail] = useState(null)
      // Paginated per-call ledger: the summary above uses limit:1 for byModel
      // and timeline, so the actual rows and the savings ledger need their own
      // fetch. Kept in the stats page so the first screen stays unchanged.
      const [detailRows, setDetailRows] = useState({ status: 'loading' })
      const [detailPage, setDetailPage] = useState(0)
      const [detailReload, setDetailReload] = useState(0)
      // Statistics reclaim: a PREVIEW first, then an explicit confirm. The
      // preview is the only place a user can see what would be archived, so the
      // action never runs straight from a click.
      const [resetState, setResetState] = useState(null)
      const [resetBusy, setResetBusy] = useState(false)
      // The Host's failure shapes differ (plain `error` string, `{errorCode,
      // message}` for an L3 refusal), so read all of them before the generic.
      const resetErrorText = r => String(r?.message ?? r?.errorCode
        ?? (typeof r?.error === 'string' ? r.error : r?.error?.message ?? r?.error?.code)
        ?? 'reset failed')
      const runResetPreview = useCallback(async level => {
        setResetBusy(true)
        try {
          const r = await liveCost?.resetPreview?.({ level })
          if (r?.ok === true) {
            const plan = obj(r.value)
            // The preview is the archive (L2) plan whatever button asked for it:
            // bind the confirm to what was actually shown, never to the click.
            setResetState({ phase: 'preview', level: str(plan?.level) || level, plan })
          } else setResetState({ phase: 'error', level, error: resetErrorText(r) })
        } catch (error) { setResetState({ phase: 'error', level, error: String(error?.message ?? error) }) } finally { setResetBusy(false) }
      }, [liveCost])
      const runReset = useCallback(async level => {
        setResetBusy(true)
        try {
          const r = await liveCost?.resetStats?.({ mode: 'reclaim', level })
          if (r?.ok === true) {
            setResetState({ phase: 'done', level, result: obj(r.value) })
            // The ledger changed under us: re-read summary and detail instead
            // of showing the pre-reset numbers below a "done" line.
            setDetailPage(0)
            setDetailReload(k => k + 1)
            setStatsReload(k => k + 1)
          } else setResetState({ phase: 'error', level, error: resetErrorText(r) })
        } catch (error) { setResetState({ phase: 'error', level, error: String(error?.message ?? error) }) } finally { setResetBusy(false) }
      }, [liveCost])
      useEffect(() => {
        if (view !== 'stats') return
        let alive = true
        const load = async () => {
          try {
            // Same canonical since as the top summary: after clearStats the
            // table must not keep showing the whole historical ledger.
            const r = await liveCost?.costDetail?.({ offset: 0, limit: 1, since: stats?.since })
            if (!alive) return
            if (r?.ok === true) {
              setDetail(obj(r.value))
              setDetailError(null)
            } else {
              // Without this the table stayed on "loading…" forever.
              setDetailError(String(r?.error?.code ?? r?.error?.message ?? 'no-channel'))
            }
          } catch (error) {
            if (alive) setDetailError(String(error?.message ?? error))
          }
          try {
            const r = await liveCost?.availabilityStatus?.()
            if (alive && r?.ok === true) setAvail(obj(r.value))
          } catch { /* status column shows a dash */ }
        }
        void load()
        return () => { alive = false }
      }, [view, liveCost, stats?.since, detailReload, statsReload])
      useEffect(() => {
        if (view !== 'stats') return
        let alive = true
        const load = async () => {
          setDetailRows({ status: 'loading' })
          try {
            const res = await liveCost?.costDetail?.({ offset: detailPage * 50, limit: 50, since: stats?.since })
            if (!alive) return
            if (res?.ok === true && res.value) setDetailRows({ status: 'ok', detail: obj(res.value) })
            else setDetailRows({ status: 'error', reason: String(res?.error?.code ?? res?.error?.message ?? 'no-channel') })
          } catch (error) {
            if (alive) setDetailRows({ status: 'error', reason: String(error?.message ?? error) })
          }
        }
        void load()
        return () => { alive = false }
      }, [view, liveCost, detailPage, detailReload, stats?.since])

      const usd = v => '$' + (Number(v) || 0).toFixed(2)
      const usd4 = v => '$' + (Number(v) || 0).toFixed(4)
      const bytesText = value => {
        let n = Number(value)
        if (!Number.isFinite(n) || n < 0) return '—'
        const units = ['B', 'KB', 'MB', 'GB', 'TB']
        let i = 0
        while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1 }
        return (i === 0 ? Math.round(n) : n.toFixed(n >= 10 ? 0 : 1)) + ' ' + units[i]
      }
      const accounts = health && health !== false ? arr(health.accounts) : []
      const cooling = accounts.filter(a => ['COOLING', 'HALF_OPEN'].includes(str(a?.state).toUpperCase())).length
      // Read the mount status at render time: the value injected on first paint is
      // a stale snapshot of an async $mount that may finish (or fail) much later.
      const mountState = typeof probeMountDiag === 'function' ? str(probeMountDiag()) : str(props.mountDiag)
      const stateLine = healthError
        ? `${t('pure.dataError')}: ${healthError}`
        : !liveCost && (mountState === 'mounting' || mountState === 'unmounted')
          ? t('pure.mountWait')
          : !liveCost && mountState
            ? `${t('pure.mountFail')}: ${mountState}`
            : health === null || health === false
              ? t('pure.starting')
              : health?.enabled === false
                ? t('overview.healthDisabled')
                : cooling > 0
                  ? fmt(t, 'pure.stateCooling', { accounts: accounts.length, cooling })
                  : fmt(t, 'pure.stateReady', { accounts: accounts.length })
      // The dot used to be success-green in every state, including "disabled"
      // and "still mounting". Same precedence as stateLine.
      const dotColor = healthError || health === false
        ? 'var(--dsw-alias-state-error-primary)'
        : cooling > 0
          ? 'var(--dsw-alias-state-warn-primary)'
          : health === null || health?.enabled === false || (!liveCost && mountState)
            ? 'var(--dsw-alias-label-tertiary)'
            : 'var(--dsw-alias-state-success-primary)'
      const freeCount = Number(stats?.freeCount ?? 0)
      const paidCount = Number(stats?.paidCount ?? 0)
      const failedCount = Number(stats?.failedCount ?? 0)
      // `records` counts every ledger row, failed and unknown-price ones too;
      // using free+paid alone makes the failure share exceed 100%.
      const recorded = Number(stats?.records)
      const calls = Number.isFinite(recorded) ? recorded : freeCount + paidCount + failedCount
      const costUsd = Number(stats?.estimatedCostUsd ?? 0)
      const pctOf = n => calls > 0 ? Math.min(100, Math.round(n * 100 / calls)) : 0
      const freePct = pctOf(freeCount)

      const costFigure = () => h('div', { style: P.figure },
        h('div', { style: P.big }, stats === null ? '—' : usd(costUsd)),
        (() => {
          if (stats === null || calls === 0) return null
          const failPct = Math.min(100 - freePct, pctOf(failedCount))
          // Remainder covers paid plus unknown-price rows; the existing gray
          // segment renders them neutrally and the three widths sum to 100%.
          const paidPct = 100 - freePct - failPct
          return h('div', { style: P.bar, 'aria-hidden': true },
            freePct > 0 ? h('span', { style: P.seg(freePct) }) : null,
            paidPct > 0 ? h('span', { style: P.segPaid(paidPct) }) : null,
            failPct > 0 ? h('span', { style: P.segFail(failPct) }) : null,
          )
        })(),
        h('div', { style: P.sub }, statsError
          ? `${t('pure.dataError')}: ${statsError}`
          : stats === null
            ? t('pure.loading')
            : fmt(t, 'pure.callsLine', { calls, free: freePct })
              + (stats?.since ? ' · ' + fmt(t, 'pure.since', { day: str(stats.since).slice(0, 10) }) : '')),
      )

      const stateLabel = k => {
        const key = str(k).toUpperCase()
        if (key === 'ACTIVE') return t('health.stateActive')
        if (key === 'COOLING') return t('health.stateCooling')
        if (key === 'HALF_OPEN') return t('health.stateHalfOpen')
        return t('health.stateUnknown')
      }
      const modelHealth = model => {
        const k = str(obj(avail)[str(model)]?.health).toUpperCase()
        if (k === 'HEALTHY') return t('health.healthHealthy')
        if (k === 'DEGRADED') return t('health.healthDegraded')
        if (k === 'DEPRECATED') return t('health.healthDeprecated')
        return k ? t('health.healthUnknown') : '—'
      }
      const duration = ms => {
        const n = Number(ms)
        if (!Number.isFinite(n) || n <= 0) return '—'
        const sec = Math.round(n / 1000)
        if (sec < 60) return sec + 's'
        const min = Math.floor(sec / 60)
        if (min < 60) return min + 'm'
        return Math.floor(min / 60) + 'h ' + (min % 60) + 'm'
      }
      const clock = ts => Number.isFinite(Number(ts)) && Number(ts) > 0
        ? new Date(Number(ts)).toLocaleString()
        : '—'

      if (view === 'settings') {
        return h('div', { 'data-view': 'full' },
          h('button', {
            type: 'button', style: P.back,
            onClick: () => { if (draftDirty) setPendingLeave(true); else setView('home') },
          }, t('pure.back')),
          pendingLeave
            ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 } },
              h('span', null, t('tab.unsavedGuard')),
              h('button', {
                type: 'button', style: P.back,
                onClick: () => { setPendingLeave(false); setDraftDirty(false); setView('home') },
              }, t('tab.switchAnyway')),
              h('button', { type: 'button', style: P.back, onClick: () => setPendingLeave(false) }, t('tab.stayHere')),
            )
            : null,
          h(SmartSettingsSection, { ...props, onDirtyChange: setDraftDirty }),
        )
      }

      if (view === 'stats') {
        const modelRows = arr(detail?.byModel)
        const providerMap = new Map()
        for (const r of modelRows) {
          const id = str(r?.provider) || '?'
          const cur = providerMap.get(id) ?? { id, calls: 0, cost: 0, free: 0, paid: 0, failed: 0, models: new Set() }
          cur.calls += Number(r?.calls) || 0
          cur.cost += Number(r?.costUsd) || 0
          cur.free += Number(r?.freeCalls) || 0
          cur.paid += Number(r?.paidCalls) || 0
          cur.failed += Number(r?.failedCalls) || 0
          cur.models.add(str(r?.model))
          providerMap.set(id, cur)
        }
        const providerRows = [...providerMap.values()].sort((a, b) => b.cost - a.cost)
        if (providerRows.length === 0) {
          for (const [id, cost] of Object.entries(obj(stats?.byProvider))) {
            providerRows.push({ id, calls: null, cost: Number(cost) || 0, free: null, paid: null, failed: null, models: null })
          }
        }
        const sortedModels = [...modelRows].sort((a, b) => (Number(b.costUsd) || 0) - (Number(a.costUsd) || 0)
          || (Number(b.calls) || 0) - (Number(a.calls) || 0))
        const timeline = arr(detail?.timeline).slice(-14)
        const maxCalls = Math.max(1, ...timeline.map(x => Number(x.calls) || 0))
        const table = (headers, rows) => h('div', { style: P.scroll },
          h('table', { style: P.table },
            h('thead', null, h('tr', null, headers.map((x, i) => h('th', {
              key: i, scope: 'col', style: { ...P.th, ...(x.num ? P.num : {}) },
            }, x.label)))),
            h('tbody', null, rows.map((cells, ri) => h('tr', { key: ri },
              cells.map((cell, ci) => h('td', { key: ci, style: { ...P.td, ...(headers[ci]?.num ? P.num : {}) } }, cell))))),
          ),
        )
        // One honest empty state for both aggregate tables: a failed read must
        // say so, never keep claiming it is still loading.
        const detailEmptyText = () => detailError
          ? `${t('pure.dataError')}: ${detailError}`
          : detail === null ? t('pure.detailLoading') : t('pure.noRows')
        return h('div', { style: P.page, 'data-view': 'stats' },
          h('button', { type: 'button', style: P.back, onClick: () => setView('home') }, t('pure.back')),
          h('div', { style: P.head }, h('div', { style: P.title }, t('pure.statsDetail'))),
          h('div', { style: P.group },
            h('div', { style: P.groupTitle }, t('pure.stats')),
            costFigure(),
          ),
          h('div', { style: P.group },
            h('div', { style: P.groupHead },
              h('div', { style: P.groupTitle }, t('pure.providerBreakdown')),
              h('span', { style: P.hint }, fmt(t, 'pure.callsLine', { calls, free: freePct })),
            ),
            providerRows.length
              ? table([
                { label: t('health.provider') }, { label: t('pi.models'), num: true },
                { label: t('pure.calls'), num: true }, { label: t('cost.col.cost'), num: true },
                { label: t('pure.free'), num: true }, { label: t('pure.paid'), num: true },
                { label: t('pure.failed'), num: true },
              ], providerRows.map(r => [
                r.id, r.models == null ? '—' : r.models.size, r.calls ?? '—', usd(r.cost), r.free ?? '—', r.paid ?? '—', r.failed ?? '—',
              ]))
              : h('div', { style: P.empty }, detailEmptyText()),
          ),
          h('div', { style: P.group },
            h('div', { style: P.groupHead }, h('div', { style: P.groupTitle }, t('cost.byModelTitle'))),
            sortedModels.length
              ? table([
                { label: t('pure.model') }, { label: t('pure.calls'), num: true },
                { label: t('cost.col.cost'), num: true }, { label: t('pure.avgPrice'), num: true },
                { label: t('pure.status') },
              ], sortedModels.map(r => {
                const n = Number(r?.calls) || 0
                // Only priced calls belong in the denominator: failures and
                // unknown-price rows would dilute the average.
                const priced = (Number(r?.freeCalls) || 0) + (Number(r?.paidCalls) || 0)
                const price = priced > 0 ? (Number(r?.costUsd) || 0) / priced : null
                return [
                  h('div', null,
                    h('div', null, str(r?.model) || '?'),
                    h('div', { style: P.hint }, str(r?.provider) || '?')),
                  n, usd4(r?.costUsd), price === null ? '—' : usd4(price), modelHealth(r?.model),
                ]
              }))
              : h('div', { style: P.empty }, detailEmptyText()),
          ),
          timeline.length
            ? h('div', { style: P.group },
              h('div', { style: P.groupHead }, h('div', { style: P.groupTitle }, t('cost.timelineTitle'))),
              timeline.map(b => {
                const n = Number(b?.calls) || 0
                return h('div', { key: str(b?.day), style: P.timelineRow },
                  h('span', { style: P.day }, str(b?.day).slice(5)),
                  h('div', { style: P.track }, h('div', { style: P.fill(Math.round(n * 100 / maxCalls)) })),
                  h('span', { style: { ...P.num, minWidth: 90 } }, `${n} · ${usd(b?.costUsd)}`),
                )
              }),
            )
            : null,
          h('details', { style: P.group, 'data-stats-detail': 'true' },
            h('summary', { style: { ...P.groupHead, cursor: 'pointer' } },
              h('div', { style: P.groupTitle }, fmt(t, 'cost.detailBlock', { n: calls })),
            ),
            h('div', { style: { paddingBottom: 10 } },
              h(CostDetailBlocks, {
                t, state: detailRows, page: detailPage, setPage: setDetailPage,
                onRetry: () => setDetailReload(k => k + 1),
              }),
            ),
          ),
          h('div', { style: P.group, 'data-stats-reset': 'true' },
            h('div', { style: P.groupHead },
              h('div', { style: P.groupTitle }, t('statsReset.title')),
              h('span', { style: P.hint }, t('statsReset.help')),
            ),
            h('div', { style: P.line },
              h('button', { type: 'button', style: P.detail, disabled: resetBusy, onClick: () => runResetPreview('L2') }, t('statsReset.preview')),
              h('button', { type: 'button', style: P.detail, disabled: resetBusy, onClick: () => setResetState({ phase: 'confirm', level: 'L1' }) }, t('statsReset.cacheOnly')),
            ),
            resetState && resetState.phase !== 'confirm'
              ? h('div', { style: P.hint },
                resetState.phase === 'preview'
                  ? fmt(t, 'statsReset.previewLine', {
                    files: Number(resetState.plan?.eligibleFiles ?? 0),
                    bytes: bytesText(resetState.plan?.bytes),
                    floor: Number(resetState.plan?.floorDays ?? resetState.plan?.retentionFloorDays ?? 0),
                  })
                  : resetState.phase === 'done'
                    ? fmt(t, 'statsReset.doneLine', { files: Number(resetState.result?.filesAffected ?? 0), bytes: bytesText(resetState.result?.bytesReclaimed) })
                    : fmt(t, 'statsReset.failedLine', { error: String(resetState.error ?? '') }),
              )
              : null,
            resetState?.phase === 'preview' || resetState?.phase === 'confirm'
              ? h('div', { style: P.line },
                h('button', { type: 'button', style: P.detail, disabled: resetBusy, onClick: () => runReset(resetState.level) }, t('statsReset.confirm')),
                h('span', { style: P.hint }, resetState.phase === 'preview' ? t('statsReset.impact') : t('statsReset.help')),
              )
              : null,
          ),
          h('div', { style: P.group },
            h('div', { style: P.groupHead }, h('div', { style: P.groupTitle }, t('health.title'))),
            accounts.length
              ? table([
                { label: t('health.id') }, { label: t('health.provider') }, { label: t('health.state') },
                { label: t('pure.cooldown') }, { label: t('pure.lastOk') },
              ], accounts.map(a => [
                str(a?.id) || '?', str(a?.provider) || '?', stateLabel(a?.state),
                duration(a?.remainingMs), clock(a?.lastSuccessAt),
              ]))
              : h('div', { style: P.empty }, health === null ? t('pure.detailLoading') : t('pure.noRows')),
          ),
        )
      }

      const ranking = obj(config.ranking)
      // Cost-saving is the default posture: an unset strategy resolves to the
      // same default the Host uses (DEFAULT_RANKING_CONFIG), never a UI-only lie.
      const strategy = str(ranking.strategy) || DEFAULT_RANKING_STRATEGY
      const effort = effortOf(config)
      const onlySmart = hideOtherProvidersOf(config)
      // Cost-pill: same config the conversation slots read. Surfaced on the
      // first screen because "where to show the running total" is a real
      // user decision, not an internal knob — the rest of its tuning
      // (refresh interval) stays in the full view.
      const pillOn = costPillEnabledOf(config)
      const pillPos = costPillPositionOf(config[COST_PILL_POSITION_KEY])

      // Reuse the canonical strategy labels: 'preset.'+v would render raw keys
      // for cost-first / speed-first (only preset.cost / preset.speed exist).
      // Every saved strategy must be representable here: a select whose value
      // is missing from its options renders blank and the next touch silently
      // overwrites the saved tier-first/custom weights with another preset.
      const modeOpts = STATIC_STRATEGIES.map(item => ({ v: item.id, l: t(item.labelKey) }))
      const effortOpts = VIRTUAL_EFFORT_IDS.map(v => ({ v, l: v === 'auto' ? (t('defaultEffort.autoOption') || t('virtualEffort.auto')) : t('virtualEffort.' + v) }))

      return h('div', { style: P.page, 'data-view': 'pure' },
        h('div', { style: P.head },
          h('div', { style: P.title }, t('nav')),
          h('div', { style: P.state }, h('span', { style: { ...P.dot, background: dotColor } }), stateLine),
        ),
        h('div', { style: P.group },
          h('div', { style: P.groupTitle }, t('pure.choices')),
          h('div', { style: P.line },
            h('span', { style: P.lineLabel }, t('preset.pick')),
            // Write the preset's weights with its strategy: strategy alone
            // would leave the previous weights in place and make the label
            // disagree with the score actually used.
            select(modeOpts, strategy, v => {
              const written = presetWrite(ranking, v)
              save(['ranking'], { ...written, enabled: true, routing: { ...written.routing, enabled: true } })
            }, t('preset.pick')),
          ),
          h('div', { style: P.line },
            h('span', { style: P.lineLabel }, t('defaultEffort.label')),
            select(effortOpts, effort, v => save([DEFAULT_EFFORT_KEY], v), t('defaultEffort.label')),
          ),
          h('div', { style: P.line },
            h('span', { style: P.lineLabel }, t('modelPicker.hideOthers')),
            h('input', { type: 'checkbox', style: P.check, checked: onlySmart, 'aria-label': t('modelPicker.hideOthers'), onChange: e => save([HIDE_OTHER_PROVIDERS_KEY], e.target.checked) }),
          ),
          notice ? h('div', { style: { ...P.hint, color: 'var(--dsw-alias-state-error-primary)' } }, notice) : null,
        ),
        h('div', { style: P.group },
          h('div', { style: P.groupTitle }, t('costPill.cardTitle')),
          h('div', { style: P.line },
            h('span', { style: P.lineLabel }, t('costPill.enabled')),
            h('input', {
              type: 'checkbox', style: P.check, checked: pillOn, 'aria-label': t('costPill.enabled'),
              onChange: e => save([COST_PILL_ENABLED_KEY], e.target.checked),
            }),
          ),
          pillOn
            ? h('div', { style: P.line },
              h('span', { style: P.lineLabel }, t('costPill.position')),
              select(
                COST_PILL_SLOTS.map(v => ({ v, l: t('costPill.pos.' + v) })),
                pillPos, v => save([COST_PILL_POSITION_KEY], v), t('costPill.position'),
              ),
            )
            : null,
        ),
        h('div', { style: P.group },
          h('div', { style: P.groupHead },
            h('div', { style: P.groupTitle }, t('pure.stats')),
            h('button', { type: 'button', style: P.link, onClick: () => setView('stats') }, t('pure.statsDetail')),
          ),
          costFigure(),
        ),
        h('button', { type: 'button', style: P.detail, onClick: () => setView('settings') }, t('pure.detail')),
      )
    }

    function SmartSectionIcon({ size, active }) {
      const s = Number.isFinite(size) ? size : 16
      return h('svg', {
        viewBox: '0 0 16 16', width: s, height: s, 'aria-hidden': true,
        style: { display: 'block', color: active ? 'var(--dsw-alias-brand-primary-new-colorprimary-new-color)' : 'var(--dsw-alias-label-secondary)' },
      },
        h('path', {
          d: 'M2 5h9M2 5l2.2-2M2 5l2.2 2M14 11H5M14 11l-2.2-2M14 11l-2.2 2',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      )
    }

    const zh = {
      nav: 'Smart 智能路由',
      'pure.back': '返回概览', 'pure.choices': '智能', 'pure.stats': '花费',
      'pure.detail': '详细设置', 'pure.starting': '正在了解你的模型…',
      'pure.mountWait': '正在连接数据服务…', 'pure.mountFail': '数据服务未就绪', 'pure.dataError': '数据读取失败',
      'pure.stateReady': '{accounts} 个账号就绪', 'pure.stateCooling': '{accounts} 个账号 · {cooling} 个冷却中',
      'pure.loading': '正在读取账本…', 'pure.callsLine': '{calls} 次调用 · 免费 {free}%', 'pure.since': '自 {day}', 'pure.statsDetail': '统计详情', 'pure.providerBreakdown': '按提供商', 'pure.calls': '次数', 'pure.avgPrice': '均价', 'pure.free': '免费', 'pure.paid': '付费', 'pure.failed': '失败', 'pure.status': '状态', 'pure.noRows': '暂无数据', 'pure.cooldown': '冷却剩余', 'pure.lastOk': '最近成功', 'pure.detailLoading': '正在读取明细…', 'pure.model': '模型',
      'action.save': '保存', 'action.saved': '已保存，立即生效（无需重启）',
      'action.refresh': '刷新', 'action.retry': '重试', 'action.confirmDelete': '确认删除？',
      'card.unsaved': '● 未保存',
      'diag.title': '诊断信息（默认折叠，出错时才展开）',
      'tab.unsavedGuard': '有未保存的修改，仍要切换？',
      'tab.switchAnyway': '切换（丢弃修改）', 'tab.stayHere': '留在此页',
      'tab.stayHere': '留在本页', 'status.yes': '是', 'status.no': '否',
      'advanced.title': '⚙ 详细设置（想调得更细再点开，都是下拉和按钮，不用写代码）',
      'action.delete': '删除', 'action.addHop': '＋ 添加备用项', 'action.addChain': '＋ 添加一组模型', 'action.addAccount': '＋ 添加一个账号',
      'chains.modelLabel': '这个模型：',
      'field.accountName': '名字：', 'field.accountNamePh': '给它起个名字，如 主账号',
      'field.provider': '服务商：', 'field.credential': '使用哪个 Key：',
      'field.credentialPh': '留空 = 用 DSH 已登录的账号；也可以填一个新的引用名',
      'field.models': '可用模型：', 'field.tier': '重要程度：',
      'field.model': '模型：',
      'cost.estimated': '预估成本', 'cost.records': '记录数', 'cost.savings': '节省',
      'tier.premium': '主要（优先用）', 'tier.standard': '普通', 'tier.backup': '备用（最后用）',
      'account.detailsTitle': '计费与等级细节（不填也能用）',
      'account.speedTier': '响应速度', 'account.speedTierHelp': '快 = 同样条件下优先挑它；只影响排序，不影响可用性。',
      'account.speedFast': '快', 'account.speedNormal': '普通', 'account.speedSlow': '慢',
      'account.priceTier': '价格档（兜底）', 'account.priceTierHelp': '只有定价表里查不到这个渠道、也没填单价时才用它估算。',
      'account.priceFree': '免费', 'account.priceLow': '便宜', 'account.priceMid': '中等', 'account.priceHigh': '贵',
      'account.costModel': '怎么计费', 'account.costModelHelp': '按量 = 按 token 计费；订阅 = 用额度折算；免费 = 成本按 0 算。',
      'account.costMetered': '按量付费', 'account.costSubscription': '订阅制（额度）', 'account.costFree': '免费',
      'account.quotaCost': '额度消耗代价', 'account.quotaCostHelp': '0~1：一次订阅额度消耗相当于多少份按量成本，越小越优先。',
      'account.priceMultiplier': '价格倍率（0 = 免费）',
      'account.enabled': '账号启用', 'account.enabledHelp': '关闭后不参与路由，但仍保留在账号池中。',
      'account.priceMultiplierHelp': '留空 = 默认 1；0 表示这个账号免费；0.8 表示八折。只接受 ≥0 的数字，填错会自动按 1 并提示。',
      'account.priceMultiplierPh': '默认 1',
      'account.priceMultiplierInvalid': '价格倍率「{value}」无效，已按 1 保存（只接受 ≥0 的数字）。',
      'account.priority': '优先级', 'account.priorityHelp': '数字越小越优先（0 最高）；hard 模式下它是压在含等级的智能总分之上的硬层（同层内再按池策略排序），不只是同等级内部。',
      'account.poolStrategy': '池策略（同提供商多账号）',
      'account.poolStrategyHelp': '只在同一提供商有多个账号时生效：跟随全局=沿用上面的择优；轮换分流=按使用次数轮流；主备=按本账号优先级严格先后；性价比=按成本优先评分，订阅账号用额度消耗代价（quotaCost）折算。',
      'account.poolFollowGlobal': '跟随全局（默认）', 'account.poolAuto': 'AUTO（全局最佳）',
      'account.poolRotate': '轮换分流', 'account.poolFailover': '主备', 'account.poolCostPerf': '性价比',
      'account.modelSearch': '搜索模型…', 'account.freeOnly': '只看免费',
      'account.selectedCount': '已选 {n} 个', 'account.selectAll': '全选', 'account.clear': '清空',
      'account.moreModels': '还有 {n} 个没显示，用上面的搜索找',
      'ranking.tierHigh': '优先用高级账号', 'ranking.tierLow': '先消耗备用账号',
      'ranking.priorityHard': '严格按顺序（先高级别）', 'ranking.prioritySoft': '只作为同分时参考',
      'hero.configured': '智能路由正在按你的设置选模型',
      'hero.configuredExplain': '已按「{strategy}」方式择优，不行就自动换下一个。',
      'hero.defaultTitle': '智能路由正在使用内置均衡策略',
      'hero.defaultExplain': '你还没选过策略，当前按内置的均衡方式运行：按任务挑候选模型、再在候选里均衡选择。想更省钱或更快，点下面的按钮切换即可。',
      'pi.available': '你在 DSH 里已经配好的模型',
      'pi.availableN': '已识别的模型（{models} 个模型 / {providers} 个提供商）',
      'pi.diagnostics': '诊断信息（自检与探测反馈）',
      'overview.healthLoading': '正在读取账号健康…',
      'overview.healthNoChannel': '读不到账号健康（没有数据通道）—— 点这里去「花费与健康」看诊断',
      'overview.healthDisabled': '健康层未启用——账号健康数据不参与路由；可在「花费与健康」里开启。',
      'overview.healthLine': '账号 {accounts} 个 · 冷却中 {cooling} 个 —— 点这里查看账号健康',
      'overview.healthRetry': '重试', 'overview.errorLastOk': '上次成功：{time}', 'overview.defaultEffortLine': '默认强度：{name}', 'overview.change': '更改',
      'overview.factLine': '链路 {chains} · 账号 {accounts} · {strategy}',
      'status.builtinDefault': '内置均衡默认', 'status.autoDiscovery': '自动发现',
      'star.link': 'Star on GitHub',
      'pi.loading': '正在读取你已配置的模型…',
      'pi.empty': '暂时没读到已配置的模型，可在「设置 → 模型」页添加。',
      'pi.providers': '提供商数', 'pi.models': '可用模型数',
      'pi.providerNames': '已识别：{names}',
      'pi.smartTag': 'Smart Gateway（智能路由，非独立模型提供商）',
      'pi.maybeFree': '可能免费的模型（宽松收录，宁可多列不漏）：',
      'pi.freeCount': '可能免费 {n} 个',
      'pi.probeBtn': '手动重探这些模型（已自动探过一次，强制刷新结果）',
      'pi.noMaybeFree': '当前未发现可能免费的模型',
      'pi.otherModels': '其他已登记模型 {n} 个（点开查看）',
      'pi.availableTag': '可用（已复核）', 'pi.unknownTag': '资费未确认',
      'pi.freeConfirmedTag': '已确认免费', 'pi.freePossibleTag': '可能免费（未实测）',
      'pi.freeModelsHint': '状态来自真实使用记录：有足够成功样本才显示"可用"，其余显示"资费未确认"（不是"不可用"）。无论状态如何都保留在列表里。',
      'pi.otherProvidersHint': 'Trae / Qoder / WorkBuddy 等插件的免费模型与可用性由各自插件管理，这里不标注。',
      'preset.pick': '你想让它怎么选？点一下就好（随时可改）',
      'preset.balanced': '⚖ 均衡', 'preset.balancedSub': '省心又省钱，大多数人选这个',
      'preset.cost': '💰 更省钱', 'preset.costSub': '尽量用便宜的模型',
      'preset.speed': '⚡ 更快', 'preset.speedSub': '优先用响应快的模型',
      'preset.legacy': '🧩 兼容', 'preset.legacySub': '保持旧行为，完全按原逻辑选路',
      'preset.applying': '正在保存你的选择…',
      'preset.applied': '已切换为「{name}」，立即生效',
      'virtualModel.balanced': '均衡', 'virtualModel.cost': '省钱',
      'virtualModel.speed': '效率', 'virtualModel.smart': '智能',
      'strategy.legacy.label': '兼容模式', 'strategy.legacy.desc': '完全保持旧行为：route 优先 + 最少使用',
      'strategy.balanced.label': '均衡', 'strategy.balanced.desc': '各项均衡，不偏向省钱或速度',
      'strategy.costFirst.label': '成本优先', 'strategy.costFirst.desc': '长任务、批量、后台跑',
      'strategy.speedFirst.label': '速度优先', 'strategy.speedFirst.desc': '交互、低延迟需求',
      'strategy.tierFirst.label': '等级优先', 'strategy.tierFirst.desc': '先用高等级；配 low 方向先耗备份',
      'strategy.custom.label': '自定义', 'strategy.custom.desc': '自定义权重',
      'routingPreset.balanced.label': '均衡', 'routingPreset.balanced.desc': '按任务自动挑合适的模型档位',
      'routingPreset.costFirst.label': '更省钱', 'routingPreset.costFirst.desc': '优先便宜模型，适合长任务/批量',
      'routingPreset.speedFirst.label': '更快', 'routingPreset.speedFirst.desc': '优先响应快的模型，适合日常对话',
      'routingPreset.reasoningFirst.label': '深度思考优先', 'routingPreset.reasoningFirst.desc': '推理类任务优先用擅长思考的模型',
      'routingPreset.longctxFirst.label': '长文本优先', 'routingPreset.longctxFirst.desc': '超长内容优先用大窗口模型',
      'routingPreset.visionFirst.label': '看图优先', 'routingPreset.visionFirst.desc': '带图片的任务优先用多模态模型',
      'routingPreset.legacy.label': '兼容旧行为', 'routingPreset.legacy.desc': '完全按旧方式：route 优先 + 最少使用',
      'routingPreset.custom.label': '自定义', 'routingPreset.custom.desc': '自己设定档位规则（高级）',
      'costPill.noChannel': '统计通道不可用（statsSince 未挂载），插件可能未完全加载。',
      'costPill.refreshed': '已刷新', 'costPill.refreshing': '刷新中…',
      'advancedParams.title': '高级参数',
      'advancedParams.help': '改完立即生效，无需重启；留空表示使用默认值。',
      'advancedParams.timeoutLabel': '单次请求超时（毫秒）',
      'advancedParams.timeoutHelp': '一次尝试最多等多久；超时按上游抖动处理并继续下一个模型。',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': '兜底最多尝试几个路由',
      'advancedParams.attemptsHelp': '配置链用尽后最多再试多少个已发现路由；1~500，超出按边界处理。',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': '兜底总预算（毫秒）',
      'advancedParams.budgetHelp': '第一轮兜底开始后的总时限；至少 1000 毫秒。',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': '账本目录',
      'advancedParams.costDirHelp': '成本账本 cost.jsonl 的位置；留空使用默认目录。',
      'advancedParams.costDirPh': '默认 ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': '启用成本统计',
      'advancedParams.costEnabledHelp': '关闭后不再写入成本账本；默认开启。',
      'advancedParams.saved': '已保存，立即生效',
      'advancedParams.saveFailed': '保存失败，请重试',
      'virtualEffort.auto': '自动', 'virtualEffort.off': '关闭', 'virtualEffort.low': '低',
      'virtualEffort.medium': '中', 'virtualEffort.high': '高', 'virtualEffort.max': '极高',
      'defaultEffort.title': '虚拟模型思考强度', 'defaultEffort.label': '默认强度',
      'defaultEffort.autoOption': '自动（推荐）', 'defaultEffort.help': '推荐保持自动，由系统按所选虚拟模型与任务内容动态决定；手动档（关闭/低/中/高/极高）仍可选，但会覆盖自动判断。',
      'chains.cardTitle': '链路（模型的备用顺序）',
      'chains.discoveryTitle': '自动发现模型', 'chains.discoveryExplain': '系统默认发现并自动排序；取消勾选表示排除这个模型。', 'chains.discoveryLoading': '正在读取模型目录…', 'chains.discoveryUnavailable': '模型目录暂时不可用，未写入任何猜测结果。', 'chains.discoveryEmpty': '暂时没有发现可用模型。', 'chains.discoveryCount': '已发现 {n} 个模型', 'chains.modelToggle': '启用模型 {model}', 'chains.resetAll': '重置为全部启用', 'chains.resetDone': '已重置：恢复全部自动发现模型', 'chains.legacyNotice': '检测到旧的手工链路；保存或重置后将切换为自动发现。',
            'chains.biasHint': '省钱/速度等偏置由上方「账号池 + 择优」里的排名策略控制，这里只排备用顺序。',
      'chains.plainTitle': '模型的备用顺序',
      'chains.plainExplain': '智能路由会按下面的顺序尝试：从上到下，不行就自动换下一个。这些都是你已经在 DSH 里配置好的模型，不用另外设置。',
      'accounts.cardTitle': '账号池 + 择优',
      'accounts.countError': '读取账号数失败：{reason}',
      'accounts.addGuide': '点下面的「＋ 添加一个账号」手动加一个。',
      'accounts.plainTitle': '账号（一般不用管）',
      'accounts.plainExplain': '会自动使用你已经在 DSH 里配置好的 API Key（比如 OpenCode Go、小米等），你不用在这里填任何密钥。',
      'accounts.plainCount': '当前有 {n} 个账号（DSH 已配置的路由 + 路由链自动派生）。',
      'accounts.countLoading': '正在读取账号池…',
      'accounts.countEmpty': '尚未在 DSH 中配置任何 API Key，请先在 DSH 设置里添加。',
      'accounts.healthDisabled': '健康层未启用——这里不显示账号健康，也不影响已配置的账号。',
      'chains.errNoModel': '第 {n} 组还没选模型，保存已取消。',
      'chains.errEmptyHop': '第 {n} 组第 {step} 步还没选全服务商 / 模型，保存已取消。',
      'chains.errBlocked': '有 {n} 组链路没填完整（见下方红字），这次没有保存；补齐后再点保存。',
      'chains.clearCustom': '清空自定义（恢复自动发现）',
      'chains.clearConfirm': '确认清空？',
      'chains.clearHint': '清空后由系统自动发现可用模型，不再使用你手写的顺序。',
      'chains.hintShort': '未配置链路时使用内置默认顺序；清空后恢复自动发现。',
      'chains.otherGroups': '其他链路（{n}）',
      'chains.cleared': '已清空自定义链路，改回自动发现（无需重启）',
      'chains.generateAll': '按全部模型生成顺序',
      'chains.generateConfirm': '确认覆盖当前顺序？',
      'chains.generateHint': '一键按「模型定位」里全部模型（{n} 个）重排：先按服务商、再按模型名排序，重复的只保留一次。生成后仍是草稿，点「保存」才生效。',
      'chains.generateCount': '会用模型定位里的 {n} 个模型覆盖本组顺序',
      'chains.generateDisabled': '「模型定位」数据不可用（后台未就绪或版本不支持），不能一键生成；请手动添加步骤。',
      'chains.generateLoading': '正在读取「模型定位」数据…',
      'chains.searchPlaceholder': '搜索模型',
      'chains.dragHint': '拖动可调整先后顺序',
      'chains.moveUp': '上移一位',
      'chains.moveDown': '下移一位',
      'chains.selectHop': '选中第 {n} 步',
      'chains.selectClear': '取消选择',
      'chains.deleteSelected': '删除所选（{n}）',
      'chains.confirmDeleteSelected': '确认删除所选 {n} 步？',
      'chains.batchAdd': '批量添加（{n}）',
      'chains.batchSelectAll': '全选',
      'chains.batchClear': '清空',
      'chains.batchAddConfirm': '加入 {n} 步',
      'chains.batchEmpty': '没有匹配的模型，换个搜索词试试。',
      'accounts.errNoProvider': '账号「{name}」还没选服务商，保存已取消。',
      'accounts.errNoName': '第 {n} 个账号还没填名字，保存已取消（不想加就点删除）。', 'accounts.errNoModels': '至少选择一个模型，保存已取消（不想加就点删除）。',
      'accounts.errBlocked': '有 {n} 个账号没填完整（见下方红字），这次没有保存；补齐后再点保存。',
      'ranking.title': '分级择优（详细）', 'ranking.enabled': '启用智能选择',
      'ranking.enabledHelp': '不勾选 = 关闭；从未设置时默认开启（勾选态即 Host 的默认值）。关闭后完全保持旧行为：route 优先 + 最少使用。',
      'ranking.strategy': '策略预设',
      'ranking.tierDirection': '等级方向', 'ranking.tierDirectionHelp': 'high=高等级先用；low=先消耗备份额度。',
      'ranking.respectHopRoute': '优先走链上路由', 'ranking.priorityMode': '硬优先级模式',
      'ranking.priorityHelp': '注意：priority 数字越小越优先，与等级（tier 越高越优先）方向相反。',
      'ranking.probeEnabled': '新模型自动探测（默认开启）', 'ranking.probeEnabledHelp': '默认开启：新模型自动发一次极小请求判断是否免费（免费0成本，付费≤1 token，结果缓存7天不重复花钱）。不需要可关掉。',
      'routing.title': '智能路由（两层）', 'routing.intro': '这里保存你对智能路由的设置。保存后立即生效，无需重启。',
      'routing.enabled': '启用两层智能路由', 'routing.enabledHelp': '不勾选 = 关闭；从未设置时默认开启（勾选态即 Host 的默认值）。各策略中立等权、不偏向省钱或速度。',
      'routing.strategy': '选哪种路由风格',
      'routing.position': '模型定位', 'routing.positionHelp': '这是只读说明，不是可编辑的表格。',
      'routing.positionExplain': '每台模型的定位由自身能力自动推导（是否支持推理、图片、长上下文），供两层路由择优使用；无需手工填写。',
      'routing.rulesTitle': '任务怎么识别（只读）',
      'routing.rule.image': '带图片', 'routing.rule.multimodal': '多模态档',
      'routing.rule.tool': '要用工具', 'routing.rule.toolKind': '工具型档',
      'routing.rule.reason': '要推理', 'routing.rule.reasoning': '深度思考档',
      'routing.rule.long': '内容超长', 'routing.rule.longctx': '长文本档',
      'routing.posTitle': '逐台模型定位（后台真实读取）',
      'routing.posCol.model': '模型', 'routing.posCol.group': '路由组',
      'routing.posCol.tags': '定位标签', 'routing.posCol.source': '来源',
      'routing.posLoading': '正在读取逐台定位…',
      'routing.posUnavailable': '逐台定位未确认：当前读不到后台定位数据（可能版本不支持或读取失败），不展示猜测结果。',
      'routing.posUnconfirmed': '未确认',
      'routing.source.auto': '自动推导', 'routing.source.user': '用户手填', 'routing.source.mixed': '混合',
      'routing.tag.reasoning': '深度思考', 'routing.tag.multimodal': '多模态',
      'routing.tag.tool': '工具型', 'routing.tag.longctx': '长文本', 'routing.tag.general': '通用',
      'cost.title': '花费与健康',
      'cost.plainExplain': '花费来自后台真实记账，这里只显示真实数字。',
      'cost.detailLoading': '正在读取明细…',
      'cost.detailTitle': '逐笔明细（共 {n} 条记录，最近的在前）',
      'cost.expandAll': '展开全部 {n} 笔',
      'cost.overviewTitle': '概览',
      'cost.overviewLine': '{total} · {n} 笔 · 节省 {savings}',
      'cost.statTotal': '总花费',
      'cost.statFreeRatio': '免费占比',
       'cost.statHealthAccounts': '可用账号数',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': '上次成功：{time}',
      'cost.statReadFailed': '读取失败：{reason}',
      'cost.refreshing': '刷新中…',
      'cost.statHealthDisabled': '健康层已关闭',
      'cost.statHealthNoChannel': '未拿到健康通道',
      'cost.statHealthEmpty': '暂无账号数据',
      'cost.loading': '正在读取花费…', 'cost.loadFailed': '读取花费失败：{reason}',
      'cost.detailBlock': '详细数据（共 {n} 条记录）',
      'cost.detailNone': '还没有调用记录',
      'cost.detailFailed': '读取明细失败：{reason}',
      'cost.ok': '成功', 'cost.failed': '失败',
      'cost.prevPage': '上一页', 'cost.nextPage': '下一页',
      'cost.timelineTitle': '时间趋势（按天，柱高=调用次数）',
      'cost.byModelTitle': '按模型分组（调用次数 + 累计成本）',
      'cost.byModelValue': '{calls} 次 · ${cost}',
      'cost.savingsTitle': '节省账本（估算）',
      'cost.savingsNotice': '估算 · 基于同类模型公开价或账单单价推算，非账单；无可比价时如实显示"无可比价"，绝不填 0。',
      'cost.savingsModel': '{model} 免费调用若按付费价',
      'cost.savingsValue': '约 {usd}（估算）',
      'cost.noComparable': '无可比价',
      'health.title': '账号健康 / 冷却', 'health.id': '账号', 'health.provider': '路由',
      'health.accountSummary': '账号池 {n} · 冷却 {k}', 'health.routeSummary': '路由 {m} · 降级 {j}',
      'health.accountModels': '模型：{models}', 'health.accountRemain': '剩余冷却 {remain}',
      'health.health': '健康', 'health.coolReason': '冷却原因', 'health.usage': '尝试次数', 'health.empty': '暂无数据。',
      'health.plainExplain': '数据来自后台实时注册表；无样本显示「暂无数据」，不假装健康。',
      'health.loading': '正在读取账号健康…',
      'health.noChannel': '当前设置页还没拿到账号健康数据通道，暂时无法显示真实状态（后台可能已有记录）。下面的诊断信息可帮助定位。',
      'health.disabledExplain': '健康层当前是关闭的：配置里 health:false、health.enabled:false 或 ranking.health.enabled:false 任意一处关掉都会停用。关闭期间不做健康判断，这里如实说明，不会假装一切正常。',
      'health.state': '状态', 'health.stateUnknown': '暂无数据', 'health.stateActive': '健康',
      'health.stateCooling': '冷却中', 'health.stateHalfOpen': '半开待验证', 'health.streak': '连续失败', 'health.samples': '成功 / 失败',
      'health.implicit': '（自动派生）', 'health.model': '模型', 'health.tier': '计费档',
      'health.billing': '资费', 'health.billingHint': '免费标签分实测 / 声明 / 未实测；零样本显示「暂无数据」，不会把弱信号说成已确认。',
      'health.freeDeclared': '声明免费（倍率 0）',
      'health.freeWeak': '可能免费（未实测）', 'health.freeNone': '暂无数据',
      'health.confidence': '可信度',
      'health.snapshotAt': '快照时间 {time}', 'health.refresh': '重新读取',
      'health.refreshing': '读取中…', 'health.noSamples': '暂无样本',
      'health.confHigh': '高', 'health.confMedium': '中', 'health.confLow': '低', 'health.confUnknown': '未知',
      'health.lastSeen': '最近成功 {ok} · 最近失败 {fail}', 'health.never': '无',
      'health.soon': '即将到期',
      'health.durationHour': '{h} 小时 {m} 分', 'health.durationMinute': '{m} 分 {s} 秒',
      'health.durationSecond': '{s} 秒',
      'health.tierFree': '免费', 'health.tierMetered': '计费', 'health.tierUnknown': '未知',
      'health.healthHealthy': '健康', 'health.healthDegraded': '降级',
      'health.healthDeprecated': '已弃用', 'health.healthUnknown': '暂无数据',
      'error.saveFailed': '保存失败，请重试。',
      // CF-2/BX2: conversation cost-pill config labels + first-screen settings card.
      'costPill.cardTitle': '对话页消耗显示', 'costPill.cardHelp': '开启后回对话页看输入框旁的预估金额；清理统计只重置起点，历史账本保留。无需重启。',
      'modelPicker.title': '对话模型下拉框', 'modelPicker.hideOthers': '只显示 Smart 提供商', 'modelPicker.hideOthersHelp': '开启后，对话输入框与 /model 弹窗的模型列表只列出 Smart；其它提供商仍照常配置、参与路由与统计。默认关闭。',
      'costPill.enabled': '显示预估总额', 'costPill.enabledHelp': '默认关闭；勾选后回对话页看输入框旁的累计估算成本（位置见下方）。',
      'costPill.position': '显示位置', 'costPill.positionHelp': '选择对话页挂载点；默认输入框右侧紧凑位。',
      'costPill.pos.conversation.input.right': '输入框右侧（紧凑）', 'costPill.pos.conversation.session.header.utilities': '会话标题栏工具区', 'costPill.pos.conversation.input.dock': '输入框上方条目',
      'costPill.refreshMs': '自动刷新间隔（毫秒）', 'costPill.refreshMsHelp': '默认 60000 毫秒；填 0 表示不自动刷新，手动刷新按钮常驻。有效最小 1000 毫秒。', 'costPill.refreshInvalid': '请填 0 或不小于 1000 的毫秒数。',
      'costPill.monitor': '监控', 'costPill.autoRefresh': '定时刷新', 'costPill.refreshNow': '立即刷新', 'costPill.compactHint': '点击查看统计与刷新',
      'costPill.since': '统计起点：{since}', 'costPill.noSince': '统计起点：全部历史',
      'statsReset.title': '统计数据回收', 'statsReset.help': '只回收统计数据占用，不影响路由、能力与健康判断。', 'statsReset.preview': '预览可归档分片', 'statsReset.cacheOnly': '仅清理缓存', 'statsReset.previewLine': '可归档 {files} 个分片 · 约 {bytes} 字节 · 保留期 {floor} 天', 'statsReset.doneLine': '已处理 {files} 个文件 · 释放 {bytes} 字节', 'statsReset.failedLine': '回收未完成：{error}', 'statsReset.confirm': '确认回收', 'statsReset.impact': '归档前会校验，失败不影响正在进行的请求。',
      'costPill.clear': '从现在重新统计', 'costPill.clearConfirm': '只设置新统计起点，不删除成本账本。确定继续？',
      'costPill.cleared': '新的统计起点：{since}',
      'costPill.clearNote': '只重置显示起点，历史账本保留，健康证据不受影响。',
      'costPill.error': '暂无法读取或更新统计数据，请稍后重试。',
      'tab.overview': '概览',
      'tab.routing': '路由',
      'tab.cost': '花费',
      'detail.group.ranking': '排序策略',
      'detail.group.routing': '两层路由',
      'detail.group.chains': '链路',
      'detail.group.accounts': '账号池',
      'detail.group.advanced': '高级参数',
      'overview.layerModels': '已识别模型与探测',
      'overview.layerPill': '对话页消耗显示',
      'routing.layerChains': '回退链路编辑',
      'routing.layerAccounts': '账号与计费细节',
      'routing.layerAdvanced': '高级参数与模型定位',
      'routing.summaryAuto': '自动推荐 · 当前使用系统默认回退链路',
      'routing.summaryCustom': '自定义回退链路 · 已按你的配置生效',
      'routing.editChains': '编辑回退链路',
      'routing.summaryReadFailed': '读取失败 · 当前状态无法确认',
      'routing.summaryDiscovering': '自动发现中 · 正在确认回退链路',
      'cost.layerDetail': '详细数据',
      'cost.layerHealth': '账号健康与计费',
      'ranking.w.cost': '成本',
      'ranking.w.speed': '速度',
      'ranking.w.tier': '等级',
      'ranking.w.load': '负载',
      'hopDim.latency': '首字延迟', 'hopDim.output': '输出速度', 'hopDim.reliability': '可靠性', 'hopDim.cost': '成本',
      'hopDim.cacheHit': '缓存命中', 'hopDim.capability': '能力匹配', 'hopDim.recovery': '额度恢复', 'hopDim.quotaPace': '额度节奏',
      'hopDim.stability': '稳定性', 'hopDim.errorMix': '错误构成', 'hopDim.freshness': '新鲜度', 'hopDim.trend': '近期趋势',
      'ranking.hopWeights': 'hop 打分权重（12 维）',
      'ranking.hopWeightsHelp': '这一组是 hop 打分层的权重；上面 4 个是账号排序层，两套互不影响。未设置时跟随策略预设，拖动任一滑杆即写入自定义权重（Host 会归一化）。',
      'ranking.hopWeightsReset': '恢复策略预设',
      'cost.col.time': '时间',
      'cost.col.model': '模型',
      'cost.col.tokens': '令牌',
      'cost.col.ttft': '首令牌延迟',
      'cost.col.tps': '每秒令牌',
      'cost.col.cost': '成本',
      'cost.col.status': '状态',
      'health.freeMeasured': '实测免费', 'health.paidMeasured': '实测计费（按量）',
      'health.freeMeasuredPrice': '实测免费（价格表）',
      'health.freeMeasuredProbe': '实测免费（探测）',
      'health.freeMeasuredBilling': '实测免费（账单）',
      'health.freeMeasuredLedger': '实测免费（账本）',
      'action.reset': '重置', 'account.generateAll': '生成全部',
    }
const en = {
      nav: 'Smart provider',
      'pure.back': 'Back to overview', 'pure.choices': 'Intelligence', 'pure.stats': 'Spending',
      'pure.detail': 'Full settings', 'pure.starting': 'Getting to know your models…',
      'pure.mountWait': 'Connecting to the data service…', 'pure.mountFail': 'Data service unavailable', 'pure.dataError': 'Data load failed',
      'pure.stateReady': '{accounts} accounts ready', 'pure.stateCooling': '{accounts} accounts · {cooling} cooling',
      'pure.loading': 'Reading your ledger…', 'pure.callsLine': '{calls} calls · {free}% free', 'pure.since': 'since {day}', 'pure.statsDetail': 'Stats detail', 'pure.providerBreakdown': 'By provider', 'pure.calls': 'Calls', 'pure.avgPrice': 'Avg price', 'pure.free': 'Free', 'pure.paid': 'Paid', 'pure.failed': 'Failed', 'pure.status': 'Status', 'pure.noRows': 'No data yet', 'pure.cooldown': 'Cooldown', 'pure.lastOk': 'Last success', 'pure.detailLoading': 'Reading details…', 'pure.model': 'Model',
      'action.save': 'Save', 'action.saved': 'Saved — live without restart',
      'action.refresh': 'Refresh', 'action.retry': 'Retry', 'action.confirmDelete': 'Confirm delete?',
      'card.unsaved': '● Unsaved',
      'diag.title': 'Diagnostics (collapsed unless something failed)',
      'tab.unsavedGuard': 'You have unsaved changes — switch anyway?',
      'tab.switchAnyway': 'Switch (discard changes)', 'tab.stayHere': 'Stay here',
      'tab.stayHere': 'Stay on this page', 'status.yes': 'Yes', 'status.no': 'No',
      'advanced.title': '⚙ Details (fine-tune here — all dropdowns and buttons, no code)',
      'action.delete': 'Remove', 'action.addHop': '+ Add fallback', 'action.addChain': '+ Add a model group', 'action.addAccount': '+ Add an account',
      'chains.modelLabel': 'This model:',
      'field.accountName': 'Name:', 'field.accountNamePh': 'Give it a name, e.g. Main',
      'field.provider': 'Provider:', 'field.credential': 'Which key to use:',
      'field.credentialPh': 'Empty = use your signed-in DSH account; or type a new reference name',
      'field.models': 'Available models:', 'field.tier': 'Importance:',
      'field.model': 'Model:',
      'cost.estimated': 'Estimated cost', 'cost.records': 'Records', 'cost.savings': 'Savings',
      'tier.premium': 'Primary (use first)', 'tier.standard': 'Standard', 'tier.backup': 'Backup (use last)',
      'account.detailsTitle': 'Billing and tier details (optional)',
      'account.speedTier': 'Response speed', 'account.speedTierHelp': 'Fast = preferred when scores tie. Ranking only — never a capability claim.',
      'account.speedFast': 'Fast', 'account.speedNormal': 'Normal', 'account.speedSlow': 'Slow',
      'account.priceTier': 'Price tier (fallback)', 'account.priceTierHelp': 'Used only when the price table has no entry for this route and no unit price is set.',
      'account.priceFree': 'Free', 'account.priceLow': 'Cheap', 'account.priceMid': 'Medium', 'account.priceHigh': 'Expensive',
      'account.costModel': 'How it bills', 'account.costModelHelp': 'Metered = per token; Subscription = quota-based cost; Free = cost counted as 0.',
      'account.costMetered': 'Metered', 'account.costSubscription': 'Subscription (quota)', 'account.costFree': 'Free',
      'account.quotaCost': 'Quota cost', 'account.quotaCostHelp': '0–1: how much one quota unit costs relative to metered pricing. Lower ranks first.',
      'account.priceMultiplier': 'Price multiplier (0 = free)',
      'account.enabled': 'Account enabled', 'account.enabledHelp': 'Disabled accounts stay visible but are excluded from routing.',
      'account.priceMultiplierHelp': 'Blank = default 1; 0 = free account; 0.8 = 20% off. Only numbers ≥0 are accepted; invalid values fall back to 1.',
      'account.priceMultiplierPh': 'default 1',
      'account.priceMultiplierInvalid': 'Price multiplier "{value}" is invalid — saved as 1 (numbers ≥0 only).',
      'account.priority': 'Priority', 'account.priorityHelp': 'Lower number wins (0 highest); in hard mode it is a hard layer above the smart total score (including tier), not just ordering inside one tier.',
      'account.poolStrategy': 'Pool strategy (same provider, many accounts)',
      'account.poolStrategyHelp': 'Only affects pools with several accounts of one provider: Follow global = keep the ranking above; Rotate = cycle by usage; Failover = strict primary/backup by this account priority; Cost-perf = cost-first score (subscription accounts use quotaCost).',
      'account.poolFollowGlobal': 'Follow global (default)', 'account.poolAuto': 'AUTO (global best)',
      'account.poolRotate': 'Rotate', 'account.poolFailover': 'Primary/backup', 'account.poolCostPerf': 'Cost-performance',
      'account.modelSearch': 'Search models…', 'account.freeOnly': 'Free only',
      'account.selectedCount': '{n} selected', 'account.selectAll': 'Select all', 'account.clear': 'Clear',
      'account.moreModels': '{n} more hidden — use the search above',
      'ranking.tierHigh': 'Prefer higher-tier accounts', 'ranking.tierLow': 'Burn backups first',
      'ranking.priorityHard': 'Strict order (higher tier first)', 'ranking.prioritySoft': 'Only as a tie-breaker',
      'hero.configured': 'Smart routing is using your saved setting',
      'hero.configuredExplain': 'Picking with the "{strategy}" style — switching automatically if a model fails.',
      'hero.defaultTitle': 'Smart routing uses the built-in balanced default',
      'hero.defaultExplain': 'You have not chosen a strategy yet, so the built-in balanced default applies: pick candidate models by task, then balance within them. Tap a button to switch.',
      'pi.available': 'Models you already configured in DSH',
      'pi.availableN': 'Models recognised ({models} models / {providers} providers)',
      'pi.diagnostics': 'Diagnostics (self-check and probe feedback)',
      'overview.healthLoading': 'Reading account health…',
      'overview.healthNoChannel': 'Account health unavailable (no data channel) — open Cost & health for diagnostics',
      'overview.healthDisabled': 'Health layer is off — account health is not used for routing; enable it in Cost & health.',
      'overview.healthLine': '{accounts} accounts · {cooling} cooling down — open account health',
      'overview.healthRetry': 'Retry', 'overview.errorLastOk': 'Last success: {time}', 'overview.defaultEffortLine': 'Default strength: {name}', 'overview.change': 'Change',
      'overview.factLine': '{chains} chains · {accounts} accounts · {strategy}',
      'status.builtinDefault': 'built-in balanced default', 'status.autoDiscovery': 'auto-discovery',
      'star.link': 'Star on GitHub',
      'pi.loading': 'Reading your configured models…',
      'pi.empty': 'No configured models found yet — add one on Settings → Models.',
      'pi.providers': 'Providers', 'pi.models': 'Available models',
      'pi.providerNames': 'Found: {names}',
      'pi.smartTag': 'Smart Gateway (smart routing, not a standalone model provider)',
      'pi.maybeFree': 'Possibly free models (broad match — better to over-list than miss):',
      'pi.freeCount': '{n} possibly free',
      'pi.probeBtn': 'Re-probe these models (auto-checked once; force refresh)',
      'pi.noMaybeFree': 'No possibly-free models found',
      'pi.otherModels': 'Other registered models ({n}) — expand to view',
      'pi.availableTag': 'available (verified)', 'pi.unknownTag': 'billing unconfirmed',
      'pi.freeConfirmedTag': 'confirmed free', 'pi.freePossibleTag': 'possibly free (unverified)',
      'pi.freeModelsHint': 'Status comes from real usage: "available" only with enough success samples; otherwise "billing unconfirmed" (not "unavailable"). All entries stay listed regardless.',
      'pi.otherProvidersHint': 'Free models and availability from Trae / Qoder / WorkBuddy and other plugins are managed by those plugins, not marked here.',
      'preset.pick': 'How should it choose? Tap one (change anytime)',
      'preset.balanced': '⚖ Balanced', 'preset.balancedSub': 'Reliable and thrifty — good for most people',
      'preset.cost': '💰 Save money', 'preset.costSub': 'Prefer the cheapest models',
      'preset.speed': '⚡ Be fast', 'preset.speedSub': 'Prefer the quickest models',
      'preset.legacy': '🧩 Legacy', 'preset.legacySub': 'Keep the old behavior and original routing logic',
      'preset.applying': 'Saving your choice…',
      'preset.applied': 'Switched to "{name}" — live now',
      'virtualModel.balanced': 'Balanced', 'virtualModel.cost': 'Economy',
      'virtualModel.speed': 'Efficient', 'virtualModel.smart': 'Smart',
      'strategy.legacy.label': 'Compat mode', 'strategy.legacy.desc': 'Keeps the old behaviour verbatim: route first + least used.',
      'strategy.balanced.label': 'Balanced', 'strategy.balanced.desc': 'Even on every factor, no bias toward cheap or fast.',
      'strategy.costFirst.label': 'Cost first', 'strategy.costFirst.desc': 'Long jobs, batches, background runs.',
      'strategy.speedFirst.label': 'Speed first', 'strategy.speedFirst.desc': 'Interactive, low-latency requests.',
      'strategy.tierFirst.label': 'Tier first', 'strategy.tierFirst.desc': 'Try the high tier first; with direction low, burn backups first.',
      'strategy.custom.label': 'Custom', 'strategy.custom.desc': 'Custom weights.',
      'routingPreset.balanced.label': 'Balanced', 'routingPreset.balanced.desc': 'Pick a suitable model tier per task automatically.',
      'routingPreset.costFirst.label': 'Cheaper', 'routingPreset.costFirst.desc': 'Prefer cheap models for long or batch work.',
      'routingPreset.speedFirst.label': 'Faster', 'routingPreset.speedFirst.desc': 'Prefer fast models for everyday chat.',
      'routingPreset.reasoningFirst.label': 'Reasoning first', 'routingPreset.reasoningFirst.desc': 'Prefer models that reason well for reasoning tasks.',
      'routingPreset.longctxFirst.label': 'Long context first', 'routingPreset.longctxFirst.desc': 'Prefer large-window models for very long inputs.',
      'routingPreset.visionFirst.label': 'Vision first', 'routingPreset.visionFirst.desc': 'Prefer multimodal models when images are attached.',
      'routingPreset.legacy.label': 'Legacy behaviour', 'routingPreset.legacy.desc': 'Old order: route first + least used.',
      'routingPreset.custom.label': 'Custom', 'routingPreset.custom.desc': 'Define tier rules yourself (advanced).',
      'costPill.noChannel': 'Stats channel unavailable (statsSince is not mounted) — the plugin may not be fully loaded.',
      'costPill.refreshed': 'Refreshed', 'costPill.refreshing': 'Refreshing…',
      'advancedParams.title': 'Advanced parameters',
      'advancedParams.help': 'Applies immediately, no restart; leave blank to use the default.',
      'advancedParams.timeoutLabel': 'Per-attempt timeout (ms)',
      'advancedParams.timeoutHelp': 'How long one attempt may wait; a timeout counts as upstream jitter and falls through to the next model.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Fallback attempt cap',
      'advancedParams.attemptsHelp': 'How many discovered routes may be tried after the configured chain; 1–500, clamped to the bounds.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Fallback wall-clock budget (ms)',
      'advancedParams.budgetHelp': 'Total time allowed once the fallback round starts; at least 1000 ms.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Ledger directory',
      'advancedParams.costDirHelp': 'Where cost.jsonl lives; leave blank for the default directory.',
      'advancedParams.costDirPh': 'Default ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Enable cost tracking',
      'advancedParams.costEnabledHelp': 'When off, no cost ledger rows are written; on by default.',
      'advancedParams.saved': 'Saved — applied immediately',
      'advancedParams.saveFailed': 'Save failed, please retry',
      'virtualEffort.auto': 'Auto', 'virtualEffort.off': 'Off', 'virtualEffort.low': 'Low',
      'virtualEffort.medium': 'Medium', 'virtualEffort.high': 'High', 'virtualEffort.max': 'Max',
      'defaultEffort.title': 'Virtual model reasoning effort', 'defaultEffort.label': 'Default effort',
      'defaultEffort.autoOption': 'Auto (Recommended)', 'defaultEffort.help': 'Recommended: keep Auto so the system decides dynamically from the selected virtual model and task content. Manual levels (Off/Low/Medium/High/Max) remain selectable but override automatic judgment.',
      'chains.cardTitle': 'Chains (model fallback order)',
      'chains.discoveryTitle': 'Discovered models', 'chains.discoveryExplain': 'Models are discovered and ordered automatically. Uncheck a model to exclude it.', 'chains.discoveryLoading': 'Reading the model catalog…', 'chains.discoveryUnavailable': 'The model catalog is unavailable right now; nothing was guessed.', 'chains.discoveryEmpty': 'No usable model discovered yet.', 'chains.discoveryCount': '{n} model(s) discovered', 'chains.modelToggle': 'Enable model {model}', 'chains.resetAll': 'Reset to all enabled', 'chains.resetDone': 'Reset: every discovered model is enabled again', 'chains.legacyNotice': 'A legacy manual chain is configured; saving or resetting switches to automatic discovery.',
            'chains.biasHint': 'Cost/speed bias is controlled by the ranking strategy in “Account pool + selection” above; this list is only the fallback order.',
      'chains.plainTitle': 'Model fallback order',
      'chains.plainExplain': 'Smart routing tries these in order: top to bottom, switching automatically if one fails. These are models you already configured in DSH — nothing extra to set.',
      'accounts.cardTitle': 'Accounts + ranking',
      'accounts.countError': 'Could not read the account count: {reason}',
      'accounts.addGuide': 'Use “+ Add an account” below to add one manually.',
      'accounts.plainTitle': 'Accounts (usually nothing to do)',
      'accounts.plainExplain': 'It automatically uses the API keys you already configured in DSH (e.g. OpenCode Go, Xiaomi). You don\'t need to enter any key here.',
      'accounts.plainCount': '{n} account(s) in the live pool (DSH-configured routes + chain-derived accounts).',
      'accounts.countLoading': 'Reading the account pool…',
      'accounts.countEmpty': 'No API keys configured in DSH yet — add one in DSH settings first.',
      'accounts.healthDisabled': 'Health layer is off — no account health is shown here; configured accounts are unaffected.',
      'chains.errNoModel': 'Model #{n} has no model selected — save cancelled.',
      'chains.errEmptyHop': 'Model #{n} step {step} is missing a provider or model — save cancelled.',
      'chains.errBlocked': '{n} chain(s) are incomplete (see the red notes) — nothing was saved. Fix them and save again.',
      'chains.clearCustom': 'Clear custom chains (back to auto-discovery)',
      'chains.clearConfirm': 'Clear for sure?',
      'chains.clearHint': 'Clearing hands routing back to automatic discovery of your configured models.',
      'chains.hintShort': 'No chains configured — built-in default order is used; clearing restores auto-discovery.',
      'chains.otherGroups': 'Other chains ({n})',
      'chains.cleared': 'Custom chains cleared — automatic discovery is active again (no restart)',
      'chains.generateAll': 'Generate order from all models',
      'chains.generateConfirm': 'Replace the current order?',
      'chains.generateHint': 'Rebuilds this chain from every model in “Model positions” ({n}): sorted by provider, then by model id, duplicates dropped. It stays a draft — press Save to persist.',
      'chains.generateCount': 'Will replace this chain with {n} models from Model positions',
      'chains.generateDisabled': 'Model positions are unavailable (Host not ready or unsupported version), so one-click generation is disabled. Add steps manually.',
      'chains.generateLoading': 'Reading model positions…',
      'chains.searchPlaceholder': 'Search models',
      'chains.dragHint': 'Drag to reorder',
      'chains.moveUp': 'Move up',
      'chains.moveDown': 'Move down',
      'chains.selectHop': 'Select step {n}',
      'chains.selectClear': 'Clear selection',
      'chains.deleteSelected': 'Delete selected ({n})',
      'chains.confirmDeleteSelected': 'Delete these {n} step(s)?',
      'chains.batchAdd': 'Bulk add ({n})',
      'chains.batchSelectAll': 'Select all',
      'chains.batchClear': 'Clear',
      'chains.batchAddConfirm': 'Add {n} step(s)',
      'chains.batchEmpty': 'No matching model — try another search term.',
      'accounts.errNoProvider': 'Account "{name}" has no provider selected — save cancelled.',
      'accounts.errNoName': 'Account #{n} has no name — save cancelled (delete the row if you do not want it).', 'accounts.errNoModels': 'Select at least one model — save cancelled (delete the row if you do not want it).',
      'accounts.errBlocked': '{n} account(s) are incomplete (see the red notes) — nothing was saved. Fix them and save again.',
      'ranking.title': 'Ranking', 'ranking.enabled': 'Enable ranking',
      'ranking.enabledHelp': 'Unchecked = off; when never set it is ON by default (the checked state mirrors the Host default). Off keeps legacy behavior: route-first then least-used.',
      'ranking.strategy': 'Strategy',
      'ranking.tierDirection': 'Tier direction', 'ranking.tierDirectionHelp': 'high = premium first; low = burn backups first.',
      'ranking.respectHopRoute': 'Prefer hop route', 'ranking.priorityMode': 'Priority mode',
      'ranking.priorityHelp': 'Note: lower priority number wins — opposite to tier (higher wins).',
      'ranking.probeEnabled': 'Auto-probe new models (on by default)', 'ranking.probeEnabledHelp': 'On by default: new models get one tiny request to detect if free (free=0 cost, paid ≤1 token, cached 7 days). Turn off to opt out.',
      'routing.title': 'Two-layer smart routing', 'routing.intro': 'These are your saved routing settings. Saving applies them live — no restart.',
      'routing.enabled': 'Enable two-layer routing', 'routing.enabledHelp': 'Unchecked = off; when never set it is ON by default (the checked state mirrors the Host default). Strategies are neutral and equal-weight — no bias toward cost or speed.',
      'routing.strategy': 'Routing style',
      'routing.position': 'Model position', 'routing.positionHelp': 'Read-only explanation, not an editable table.',
      'routing.positionExplain': 'Each model position is derived automatically from its own capabilities (reasoning, vision, long context) and used by two-layer routing; no manual entry is needed.',
      'routing.rulesTitle': 'How tasks are recognized (read-only)',
      'routing.rule.image': 'Has images', 'routing.rule.multimodal': 'Multimodal tier',
      'routing.rule.tool': 'Needs tools', 'routing.rule.toolKind': 'Tool tier',
      'routing.rule.reason': 'Needs reasoning', 'routing.rule.reasoning': 'Deep-thinking tier',
      'routing.rule.long': 'Very long content', 'routing.rule.longctx': 'Long-context tier',
      'routing.posTitle': 'Per-model positions (read live from Host)',
      'routing.posCol.model': 'Model', 'routing.posCol.group': 'Route group',
      'routing.posCol.tags': 'Position tags', 'routing.posCol.source': 'Source',
      'routing.posLoading': 'Reading per-model positions…',
      'routing.posUnavailable': 'Per-model positions unconfirmed: Host data is unavailable (unsupported version or read failure). No guessed data is shown.',
      'routing.posUnconfirmed': 'Unconfirmed',
      'routing.source.auto': 'Auto-derived', 'routing.source.user': 'Manual', 'routing.source.mixed': 'Mixed',
      'routing.tag.reasoning': 'Reasoning', 'routing.tag.multimodal': 'Multimodal',
      'routing.tag.tool': 'Tool', 'routing.tag.longctx': 'Long context', 'routing.tag.general': 'General',
      'cost.title': 'Cost & health',
      'cost.plainExplain': 'Spend comes from the real Host ledger — no invented numbers.',
      'cost.detailLoading': 'Loading detail…',
      'cost.detailTitle': 'Per-call detail ({n} records, newest first)',
      'cost.expandAll': 'Show all {n} calls',
      'cost.overviewTitle': 'Overview',
      'cost.overviewLine': '{total} · {n} calls · saved {savings}',
      'cost.statTotal': 'Total spend',
      'cost.statFreeRatio': 'Free ratio',
       'cost.statHealthAccounts': 'Available accounts',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Last success: {time}',
      'cost.statReadFailed': 'Read failed: {reason}',
      'cost.refreshing': 'Refreshing…',
      'cost.statHealthDisabled': 'Health layer is off',
      'cost.statHealthNoChannel': 'Health channel unavailable',
      'cost.statHealthEmpty': 'No account data',
      'cost.loading': 'Reading spend…', 'cost.loadFailed': 'Could not read spend: {reason}',
      'cost.detailBlock': 'Detailed data ({n} records)',
      'cost.detailNone': 'No calls recorded yet',
      'cost.detailFailed': 'Could not read detail rows: {reason}',
      'cost.ok': 'OK', 'cost.failed': 'Failed',
      'cost.prevPage': 'Prev', 'cost.nextPage': 'Next',
      'cost.timelineTitle': 'Timeline (per day, bar height = calls)',
      'cost.byModelTitle': 'By model (calls + cumulative cost)',
      'cost.byModelValue': '{calls} calls · ${cost}',
      'cost.savingsTitle': 'Savings ledger (estimate)',
      'cost.savingsNotice': 'Estimate only — derived from comparable public prices or paid rows, not a bill. When no comparable price exists it says "no comparable price" instead of inventing 0.',
      'cost.savingsModel': '{model} free calls at paid price',
      'cost.savingsValue': '~{usd} (estimated)',
      'cost.noComparable': 'No comparable price',
      'health.title': 'Account health / cooldown', 'health.id': 'Account', 'health.provider': 'Route',
      'health.accountSummary': 'Accounts {n} · cooling {k}', 'health.routeSummary': 'Routes {m} · degraded {j}',
      'health.accountModels': 'Models: {models}', 'health.accountRemain': 'Cooldown left {remain}',
      'health.health': 'Health', 'health.coolReason': 'Cool reason', 'health.usage': 'Attempts', 'health.empty': 'No data yet.',
      'health.plainExplain': 'From the live registry; zero samples read "No data yet" — never a fake green.',
      'health.loading': 'Reading account health…',
      'health.noChannel': 'The settings page has no account-health channel yet, so real state cannot be shown (the Host may already have records). Diagnostics below help locate it.',
      'health.disabledExplain': 'The health layer is switched off: any one of health:false, health.enabled:false or ranking.health.enabled:false disables it. While off, no health judgement is made — stated plainly here instead of pretending everything is fine.',
      'health.state': 'State', 'health.stateUnknown': 'No data yet', 'health.stateActive': 'Healthy',
      'health.stateCooling': 'Cooling down', 'health.stateHalfOpen': 'Half-open, awaiting check', 'health.streak': 'Fail streak', 'health.samples': 'Success / failure',
      'health.implicit': '(auto-derived)', 'health.model': 'Model', 'health.tier': 'Billing tier',
      'health.billing': 'Pricing', 'health.billingHint': 'Free labels are measured / declared / untested; zero samples read \"No data yet\" and weak signals are never called confirmed.',
      'health.freeDeclared': 'Declared free (multiplier 0)',
      'health.freeWeak': 'Possibly free (untested)', 'health.freeNone': 'No data yet',
      'health.confidence': 'Confidence',
      'health.snapshotAt': 'Snapshot {time}', 'health.refresh': 'Read again',
      'health.refreshing': 'Reading…', 'health.noSamples': 'No samples yet',
      'health.confHigh': 'High', 'health.confMedium': 'Medium', 'health.confLow': 'Low', 'health.confUnknown': 'Unknown',
      'health.lastSeen': 'Last success {ok} · last failure {fail}', 'health.never': 'none',
      'health.soon': 'expiring soon',
      'health.durationHour': '{h} h {m} min', 'health.durationMinute': '{m} min {s} s',
      'health.durationSecond': '{s} s',
      'health.tierFree': 'Free', 'health.tierMetered': 'Metered', 'health.tierUnknown': 'Unknown',
      'health.healthHealthy': 'Healthy', 'health.healthDegraded': 'Degraded',
      'health.healthDeprecated': 'Deprecated', 'health.healthUnknown': 'No data yet',
      'error.saveFailed': 'Save failed, please retry.',
      // CF-2/BX2: conversation cost-pill config labels + first-screen settings card.
      'costPill.cardTitle': 'Conversation cost display', 'costPill.cardHelp': 'Turn it on, then look beside the input box in the conversation for the estimate. Clearing statistics only resets the start marker; the full ledger is kept. No restart needed.',
      'modelPicker.title': 'Conversation model picker', 'modelPicker.hideOthers': 'Show only the Smart provider', 'modelPicker.hideOthersHelp': 'When on, the composer and /model popup list only Smart models. Other providers stay configured and keep routing and cost accounting. Off by default.',
      'costPill.enabled': 'Show estimated total', 'costPill.enabledHelp': 'Off by default; once checked, look beside the conversation input for the accumulated estimate (position below).',
      'costPill.position': 'Display position', 'costPill.positionHelp': 'Conversation slot for the pill; compact input-right by default.',
      'costPill.pos.conversation.input.right': 'Input right (compact)', 'costPill.pos.conversation.session.header.utilities': 'Session header utilities', 'costPill.pos.conversation.input.dock': 'Input dock',
      'costPill.refreshMs': 'Auto-refresh interval (ms)', 'costPill.refreshMsHelp': 'Default 60000 ms; enter 0 to disable auto-refresh. Manual refresh stays available. Valid minimum 1000 ms.', 'costPill.refreshInvalid': 'Enter 0 or at least 1000 ms.',
      'costPill.monitor': 'Monitor', 'costPill.autoRefresh': 'Auto-refresh', 'costPill.refreshNow': 'Refresh now', 'costPill.compactHint': 'Click for details and refresh',
      'costPill.since': 'Statistics start: {since}', 'costPill.noSince': 'Statistics start: all history',
      'statsReset.title': 'Reclaim statistics data', 'statsReset.help': 'Reclaims statistics storage only; routing, capabilities and health are untouched.', 'statsReset.preview': 'Preview archivable shards', 'statsReset.cacheOnly': 'Clear caches only', 'statsReset.previewLine': '{files} shard(s), about {bytes} bytes, retention floor {floor} day(s)', 'statsReset.doneLine': 'Processed {files} file(s), reclaimed {bytes} bytes', 'statsReset.failedLine': 'Reclaim incomplete: {error}', 'statsReset.confirm': 'Confirm reclaim', 'statsReset.impact': 'Each archive is verified first; failures never affect in-flight requests.',
      'costPill.clear': 'Restart statistics from now', 'costPill.clearConfirm': 'This only sets a new start marker; the cost ledger is never deleted. Continue?',
      'costPill.cleared': 'New statistics start: {since}',
      'costPill.clearNote': 'This only resets the display start marker. The full ledger is kept and health evidence is unaffected.',
      'costPill.error': 'Statistics could not be read or updated. Please retry shortly.',
      'tab.overview': 'Overview',
      'tab.routing': 'Routing',
      'tab.cost': 'Cost',
      'detail.group.ranking': 'Ranking strategy',
      'detail.group.routing': 'Two-layer routing',
      'detail.group.chains': 'Fallback chains',
      'detail.group.accounts': 'Accounts + ranking',
      'detail.group.advanced': 'Advanced parameters',
      'overview.layerModels': 'Detected models & probing',
      'overview.layerPill': 'Chat cost display',
      'routing.layerChains': 'Fallback chain editor',
      'routing.layerAccounts': 'Accounts & billing details',
      'routing.layerAdvanced': 'Advanced params & model positioning',
      'routing.summaryAuto': 'Auto recommended · using the built-in fallback chain',
      'routing.summaryCustom': 'Custom fallback chain · your configuration is active',
      'routing.editChains': 'Edit fallback chain',
      'routing.summaryReadFailed': 'Read failed · current routing cannot be confirmed',
      'routing.summaryDiscovering': 'Discovering · confirming fallback chain',
      'cost.layerDetail': 'Detailed data',
      'cost.layerHealth': 'Account health & billing',
      'ranking.w.cost': 'Cost',
      'ranking.w.speed': 'Speed',
      'ranking.w.tier': 'Tier',
      'ranking.w.load': 'Load',
      'hopDim.latency': 'Latency', 'hopDim.output': 'Output speed', 'hopDim.reliability': 'Reliability', 'hopDim.cost': 'Cost',
      'hopDim.cacheHit': 'Cache hit', 'hopDim.capability': 'Capability', 'hopDim.recovery': 'Quota recovery', 'hopDim.quotaPace': 'Quota pace',
      'hopDim.stability': 'Stability', 'hopDim.errorMix': 'Error mix', 'hopDim.freshness': 'Freshness', 'hopDim.trend': 'Recent trend',
      'ranking.hopWeights': 'Hop scoring weights (12 dimensions)',
      'ranking.hopWeightsHelp': 'These tune hop scoring; the four above tune account ordering. They are independent. Unset follows the strategy preset; moving any slider writes a custom vector (the Host normalizes it).',
      'ranking.hopWeightsReset': 'Reset to strategy preset',
      'cost.col.time': 'Time',
      'cost.col.model': 'Model',
      'cost.col.tokens': 'Tokens',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Cost',
      'cost.col.status': 'Status',
      'health.freeMeasured': 'Measured free', 'health.paidMeasured': 'Measured metered',
      'health.freeMeasuredPrice': 'Measured free (price list)',
      'health.freeMeasuredProbe': 'Measured free (probe)',
      'health.freeMeasuredBilling': 'Measured free (billing)',
      'health.freeMeasuredLedger': 'Measured free (ledger)',
      'action.reset': 'Reset', 'account.generateAll': 'Generate all',
    }
const de = {
      nav: 'Smart-Provider',
      'pure.back': 'Zurück zur Übersicht', 'pure.choices': 'Intelligenz', 'pure.stats': 'Ausgaben',
      'pure.detail': 'Alle Einstellungen', 'pure.starting': 'Modelle werden erkannt…',
      'pure.mountWait': 'Verbindung zum Datendienst…', 'pure.mountFail': 'Datendienst nicht bereit', 'pure.dataError': 'Daten konnten nicht geladen werden',
      'pure.stateReady': '{accounts} Konten bereit', 'pure.stateCooling': '{accounts} Konten · {cooling} in Abkühlung',
      'pure.loading': 'Konto wird gelesen…', 'pure.callsLine': '{calls} Aufrufe · {free} % kostenlos', 'pure.since': 'seit {day}', 'pure.statsDetail': 'Statistikdetails', 'pure.providerBreakdown': 'Nach Anbieter', 'pure.calls': 'Aufrufe', 'pure.avgPrice': 'Ø-Preis', 'pure.free': 'Kostenlos', 'pure.paid': 'Bezahlt', 'pure.failed': 'Fehlgeschlagen', 'pure.status': 'Status', 'pure.noRows': 'Noch keine Daten', 'pure.cooldown': 'Abklingzeit', 'pure.lastOk': 'Letzter Erfolg', 'pure.detailLoading': 'Details werden geladen…', 'pure.model': 'Modell',
      'action.save': 'Speichern',
      'action.saved': 'Gespeichert – sofort aktiv, kein Neustart nötig',
      'action.refresh': 'Aktualisieren',
      'action.retry': 'Erneut versuchen',
      'action.confirmDelete': 'Wirklich löschen?',
      'card.unsaved': '● Ungespeichert',
      'diag.title': 'Diagnoseinformationen (standardmäßig eingeklappt, nur bei Fehlern aufgeklappt)',
      'tab.unsavedGuard': 'Sie haben ungespeicherte Änderungen – trotzdem wechseln?',
      'tab.switchAnyway': 'Wechseln (Änderungen verwerfen)', 'tab.stayHere': 'Hier bleiben',
      'tab.stayHere': 'Auf dieser Seite bleiben',
      'status.yes': 'Ja',
      'status.no': 'Nein',
      'advanced.title': '⚙ Detaileinstellungen (hier feinjustieren – alles Dropdowns und Schaltflächen, kein Code)',
      'action.addChain': '+ Modellgruppe hinzufügen',
'action.delete': 'Entfernen',
      'action.addHop': '+ Fallback hinzufügen',
      'action.addAccount': '+ Konto hinzufügen',
      'chains.modelLabel': 'Dieses Modell:',
      'field.accountName': 'Name:',
      'field.accountNamePh': 'Geben Sie einen Namen ein, z. B. Hauptkonto',
      'field.provider': 'Anbieter:',
      'field.credential': 'Welchen Key verwenden:',
      'field.credentialPh': 'Leer = angemeldetes DSH-Konto verwenden; oder einen neuen Referenznamen eingeben',
      'field.models': 'Verfügbare Modelle:',
      'field.tier': 'Wichtigkeit:',
      'field.model': 'Modell:',
      'cost.estimated': 'Geschätzte Kosten',
      'cost.records': 'Einträge',
      'cost.savings': 'Einsparungen',
      'tier.premium': 'Primär (zuerst verwenden)',
      'tier.standard': 'Standard',
      'tier.backup': 'Backup (zuletzt verwenden)',
      'account.detailsTitle': 'Abrechnungs- und Stufendetails (optional)',
      'account.speedTier': 'Antwortgeschwindigkeit',
      'account.speedTierHelp': 'Schnell = bei gleicher Bewertung bevorzugt. Beeinflusst nur die Rangfolge, keine Verfügbarkeitsaussage.',
      'account.speedFast': 'Schnell',
      'account.speedNormal': 'Normal',
      'account.speedSlow': 'Langsam',
      'account.priceTier': 'Preisstufe (Ersatz)',
      'account.priceTierHelp': 'Wird nur verwendet, wenn die Preistabelle keinen Eintrag für diese Route enthält und kein Einzelpreis gesetzt ist.',
      'account.priceFree': 'Kostenlos',
      'account.priceLow': 'Günstig',
      'account.priceMid': 'Mittel',
      'account.priceHigh': 'Teuer',
      'account.costModel': 'Abrechnungsart',
      'account.costModelHelp': 'Verbrauchsabhängig = pro Token; Abonnement = kontingentbasiert; Kostenlos = Kosten werden als 0 gewertet.',
      'account.costMetered': 'Verbrauchsabhängig',
      'account.costSubscription': 'Abonnement (Kontingent)',
      'account.costFree': 'Kostenlos',
      'account.quotaCost': 'Kontingentkosten',
      'account.quotaCostHelp': '0–1: Kosten einer Kontingenteinheit im Vergleich zum Verbrauchspreis. Niedrigere Werte werden zuerst gewählt.',
      'account.priceMultiplier': 'Preisfaktor (0 = kostenlos)',
      'account.enabled': 'Konto aktiviert', 'account.enabledHelp': 'Deaktivierte Konten bleiben sichtbar, werden aber nicht geroutet.',
      'account.priceMultiplierHelp': 'Leer = Standard 1; 0 = kostenloses Konto; 0,8 = 20 % Rabatt. Nur Zahlen ≥ 0 sind zulässig; ungültige Werte fallen auf 1 zurück.',
      'account.priceMultiplierPh': 'Standard 1',
      'account.priceMultiplierInvalid': 'Preisfaktor „{value}“ ist ungültig – als 1 gespeichert (nur Zahlen ≥ 0).',
      'account.priority': 'Priorität',
      'account.priorityHelp': 'Niedrigere Zahl gewinnt (0 am höchsten); im hard-Modus eine harte Ebene über der intelligenten Gesamtpunktzahl (inkl. Stufe), nicht nur innerhalb einer Stufe.',
      'account.poolStrategy': 'Pool-Strategie (gleicher Anbieter, mehrere Konten)',
      'account.poolStrategyHelp': 'Wirkt nur bei mehreren Konten eines Anbieters: Global folgen = obige Rangfolge; Rotation = nach Nutzung; Primär/Backup = strikt nach Priorität dieses Kontos; Kosten-Performance = Kosten-zuerst-Wertung (Abo-Konten über quotaCost).',
      'account.poolFollowGlobal': 'Global folgen (Standard)', 'account.poolAuto': 'AUTO (global bestes)',
      'account.poolRotate': 'Rotation', 'account.poolFailover': 'Primär/Backup', 'account.poolCostPerf': 'Kosten-Performance',
      'account.modelSearch': 'Modelle suchen…',
      'account.freeOnly': 'Nur kostenlose',
      'account.selectedCount': '{n} ausgewählt',
      'account.selectAll': 'Alle auswählen',
      'account.clear': 'Leeren',
      'account.moreModels': '{n} weitere ausgeblendet – nutzen Sie die Suche oben',
      'ranking.tierHigh': 'Höherwertige Konten bevorzugen',
      'ranking.tierLow': 'Backups zuerst verbrauchen',
      'ranking.priorityHard': 'Strenge Reihenfolge (höhere Stufe zuerst)',
      'ranking.prioritySoft': 'Nur als Entscheidungshilfe bei Gleichstand',
      'hero.configured': 'Smart-Routing verwendet Ihre gespeicherte Einstellung',
      'hero.configuredExplain': 'Auswahl nach dem Stil „{strategy}“ – bei Ausfall eines Modells wird automatisch gewechselt.',
      'hero.defaultTitle': 'Smart-Routing verwendet den integrierten Standard (ausgewogen)',
      'hero.defaultExplain': 'Sie haben noch keine Strategie gewählt, daher gilt der integrierte Ausgleichsstandard: Kandidatenmodelle werden nach Aufgabe gewählt und dann untereinander ausgeglichen. Mit einem Button wechseln Sie die Strategie.',
      'pi.available': 'Modelle, die Sie bereits in DSH konfiguriert haben',
      'pi.availableN': 'Erkannte Modelle ({models} Modelle / {providers} Anbieter)',
      'pi.diagnostics': 'Diagnose (Selbstprüfung und Proben-Feedback)',
      'overview.healthLoading': 'Kontozustand wird gelesen…',
      'overview.healthNoChannel': 'Kontozustand nicht verfügbar (kein Datenkanal) – öffnen Sie „Kosten & Zustand“ für Diagnose',
      'overview.healthDisabled': 'Gesundheitsebene ist aus – Kontozustand wird nicht fürs Routing genutzt; in „Kosten & Zustand“ aktivierbar.',
      'overview.healthLine': '{accounts} Konten · {cooling} in Abkühlung – Kontozustand öffnen',
      'overview.healthRetry': 'Erneut versuchen', 'overview.errorLastOk': 'Letzter Erfolg: {time}', 'overview.defaultEffortLine': 'Standardstärke: {name}', 'overview.change': 'Ändern',
      'overview.factLine': '{chains} Ketten · {accounts} Konten · {strategy}',
      'status.builtinDefault': 'integrierter Ausgleichsstandard', 'status.autoDiscovery': 'automatische Erkennung',
      'star.link': 'GitHub-Stern vergeben',
      'pi.loading': 'Ihre konfigurierten Modelle werden gelesen…',
      'pi.empty': 'Noch keine konfigurierten Modelle gefunden – fügen Sie eines unter Einstellungen → Modelle hinzu.',
      'pi.providers': 'Anbieter',
      'pi.models': 'Verfügbare Modelle',
      'pi.providerNames': 'Gefunden: {names}',
      'pi.smartTag': 'Smart Gateway (Smart-Routing, kein eigenständiger Modell-Anbieter)',
      'pi.maybeFree': 'Möglicherweise kostenlose Modelle (breite Suche – lieber zu viele als zu wenige):',
      'pi.freeCount': '{n} möglicherweise kostenlos',
      'pi.probeBtn': 'Diese Modelle erneut prüfen (einmal automatisch geprüft; aktualisieren)',
      'pi.noMaybeFree': 'Keine möglicherweise kostenlosen Modelle gefunden',
      'pi.otherModels': 'Weitere registrierte Modelle ({n}) – aufklappen zum Ansehen',
      'pi.availableTag': 'verfügbar (geprüft)',
      'pi.unknownTag': 'Abrechnung unbestätigt',
      'pi.freeConfirmedTag': 'nachweislich kostenlos',
      'pi.freePossibleTag': 'möglicherweise kostenlos (ungeprüft)',
      'pi.freeModelsHint': 'Der Status stammt aus echten Nutzungsdaten: „verfügbar“ nur bei ausreichend erfolgreichen Versuchen, sonst „Abrechnung unbestätigt“ (nicht „nicht verfügbar“). Alle Einträge bleiben unabhängig vom Status gelistet.',
      'pi.otherProvidersHint': 'Kostenlose Modelle und Verfügbarkeit von Trae / Qoder / WorkBuddy und anderen Plugins werden von diesen Plugins verwaltet und hier nicht markiert.',
      'preset.pick': 'Wie soll ausgewählt werden? Einfach antippen (jederzeit änderbar)',
      'preset.balanced': '⚖ Ausgewogen',
      'preset.balancedSub': 'Zuverlässig und sparsam – für die meisten geeignet',
      'preset.cost': '💰 Geld sparen',
      'preset.costSub': 'Günstigste Modelle bevorzugen',
      'preset.speed': '⚡ Schnell sein',
      'preset.speedSub': 'Schnellste Modelle bevorzugen',
      'preset.legacy': '🧩 Kompatibel', 'preset.legacySub': 'Altes Verhalten und ursprüngliche Routing-Logik beibehalten',
      'preset.applying': 'Ihre Auswahl wird gespeichert…',
      'preset.applied': 'Auf „{name}“ umgestellt – sofort aktiv',
      'virtualModel.balanced': 'Ausgewogen', 'virtualModel.cost': 'Sparsam',
      'virtualModel.speed': 'Effizient', 'virtualModel.smart': 'Intelligent',
      'strategy.legacy.label': 'Kompatibilitätsmodus', 'strategy.legacy.desc': 'Exakt altes Verhalten: Route zuerst + am seltensten genutzt.',
      'strategy.balanced.label': 'Ausgewogen', 'strategy.balanced.desc': 'Alle Faktoren gleich, weder günstig noch schnell bevorzugt.',
      'strategy.costFirst.label': 'Kosten zuerst', 'strategy.costFirst.desc': 'Lange Jobs, Stapel, Hintergrundläufe.',
      'strategy.speedFirst.label': 'Tempo zuerst', 'strategy.speedFirst.desc': 'Interaktive Anfragen mit niedriger Latenz.',
      'strategy.tierFirst.label': 'Stufe zuerst', 'strategy.tierFirst.desc': 'Zuerst die hohe Stufe; bei Richtung low zuerst Backups verbrauchen.',
      'strategy.custom.label': 'Benutzerdefiniert', 'strategy.custom.desc': 'Eigene Gewichte.',
      'routingPreset.balanced.label': 'Ausgewogen', 'routingPreset.balanced.desc': 'Wählt pro Aufgabe automatisch eine passende Modellstufe.',
      'routingPreset.costFirst.label': 'Günstiger', 'routingPreset.costFirst.desc': 'Bevorzugt günstige Modelle für lange oder Stapel-Aufgaben.',
      'routingPreset.speedFirst.label': 'Schneller', 'routingPreset.speedFirst.desc': 'Bevorzugt schnelle Modelle für den Alltagschat.',
      'routingPreset.reasoningFirst.label': 'Denken zuerst', 'routingPreset.reasoningFirst.desc': 'Bevorzugt Modelle mit gutem Schlussfolgern.',
      'routingPreset.longctxFirst.label': 'Langkontext zuerst', 'routingPreset.longctxFirst.desc': 'Bevorzugt große Kontextfenster für sehr lange Eingaben.',
      'routingPreset.visionFirst.label': 'Bild zuerst', 'routingPreset.visionFirst.desc': 'Bevorzugt multimodale Modelle bei Bildern.',
      'routingPreset.legacy.label': 'Altes Verhalten', 'routingPreset.legacy.desc': 'Alte Reihenfolge: Route zuerst + am seltensten genutzt.',
      'routingPreset.custom.label': 'Benutzerdefiniert', 'routingPreset.custom.desc': 'Stufenregeln selbst festlegen (fortgeschritten).',
      'costPill.noChannel': 'Statistik-Kanal nicht verfügbar (statsSince nicht eingebunden) – das Plugin ist evtl. nicht vollständig geladen.',
      'costPill.refreshed': 'Aktualisiert', 'costPill.refreshing': 'Aktualisiere…',
      'advancedParams.title': 'Erweiterte Parameter',
      'advancedParams.help': 'Wirkt sofort, kein Neustart nötig; leer lassen für den Standard.',
      'advancedParams.timeoutLabel': 'Timeout pro Versuch (ms)',
      'advancedParams.timeoutHelp': 'Wie lange ein Versuch warten darf; ein Timeout gilt als Upstream-Jitter und geht zum nächsten Modell.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Obergrenze für Fallback-Versuche',
      'advancedParams.attemptsHelp': 'Wie viele gefundene Routen nach der Konfigurationskette versucht werden dürfen; 1–500, auf die Grenzen begrenzt.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Zeitbudget für Fallback (ms)',
      'advancedParams.budgetHelp': 'Gesamtzeit ab Beginn der Fallback-Runde; mindestens 1000 ms.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Ledger-Verzeichnis',
      'advancedParams.costDirHelp': 'Ablage von cost.jsonl; leer lassen für das Standardverzeichnis.',
      'advancedParams.costDirPh': 'Standard ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Kostenstatistik aktivieren',
      'advancedParams.costEnabledHelp': 'Wenn aus, werden keine Kostensätze geschrieben; standardmäßig an.',
      'advancedParams.saved': 'Gespeichert – sofort wirksam',
      'advancedParams.saveFailed': 'Speichern fehlgeschlagen, bitte erneut versuchen',
      'virtualEffort.auto': 'Automatisch', 'virtualEffort.off': 'Aus', 'virtualEffort.low': 'Niedrig',
      'virtualEffort.medium': 'Mittel', 'virtualEffort.high': 'Hoch', 'virtualEffort.max': 'Maximal',
      'defaultEffort.title': 'Denkaufwand des virtuellen Modells', 'defaultEffort.label': 'Standardaufwand',
      'defaultEffort.autoOption': 'Automatisch (Empfohlen)', 'defaultEffort.help': 'Empfohlen: Automatisch belassen, damit das System dynamisch anhand des gewaehlten virtuellen Modells und des Aufgabeninhalts entscheidet. Manuelle Stufen (Aus/Niedrig/Mittel/Hoch/Maximal) bleiben waehlbar, ueberschreiben aber die automatische Entscheidung.',
      'chains.cardTitle': 'Ketten (Reihenfolge der Modell-Fallbacks)',
      'chains.discoveryTitle': 'Erkannte Modelle', 'chains.discoveryExplain': 'Modelle werden automatisch erkannt und sortiert. Häkchen entfernen, um ein Modell auszuschließen.', 'chains.discoveryLoading': 'Modellkatalog wird gelesen…', 'chains.discoveryUnavailable': 'Der Modellkatalog ist derzeit nicht verfügbar; es wurde nichts erfunden.', 'chains.discoveryEmpty': 'Noch kein nutzbares Modell erkannt.', 'chains.discoveryCount': '{n} Modell(e) erkannt', 'chains.modelToggle': 'Modell {model} aktivieren', 'chains.resetAll': 'Alle wieder aktivieren', 'chains.resetDone': 'Zurückgesetzt: alle erkannten Modelle sind wieder aktiv', 'chains.legacyNotice': 'Eine alte manuelle Kette ist konfiguriert; Speichern oder Zurücksetzen schaltet auf automatische Erkennung um.',
            'chains.biasHint': 'Kosten-/Geschwindigkeits-Präferenz wird über die Ranking-Strategie in „Kontopool + Auswahl“ oben gesteuert; hier wird nur die Fallback-Reihenfolge festgelegt.',
      'chains.plainTitle': 'Reihenfolge der Modell-Fallbacks',
      'chains.plainExplain': 'Smart-Routing probt diese Modelle in der Reihenfolge von oben nach unten und wechselt bei Ausfall automatisch. Es handelt sich um Modelle, die Sie bereits in DSH konfiguriert haben – nichts weiter einzustellen.',
      'accounts.cardTitle': 'Kontopool + Rangfolge',
      'accounts.countError': 'Anzahl der Konten konnte nicht gelesen werden: {reason}',
      'accounts.addGuide': 'Nutzen Sie unten „+ Konto hinzufügen“, um eines manuell anzulegen.',
      'accounts.plainTitle': 'Konten (meist nichts zu tun)',
      'accounts.plainExplain': 'Es werden automatisch die API-Keys verwendet, die Sie bereits in DSH konfiguriert haben (z. B. OpenCode Go, Xiaomi). Sie müssen hier keinen Key eingeben.',
      'accounts.plainCount': '{n} Konto(s) im aktiven Pool (in DSH konfigurierte Routen + aus Ketten abgeleitete Konten).',
      'accounts.countLoading': 'Kontopool wird gelesen…',
      'accounts.countEmpty': 'Noch keine API-Keys in DSH konfiguriert – fügen Sie zuerst einen in den DSH-Einstellungen hinzu.',
      'accounts.healthDisabled': 'Gesundheitsebene ist aus – hier wird kein Kontozustand angezeigt; konfigurierte Konten sind nicht betroffen.',
      'chains.errNoModel': 'Modell #{n} hat kein Modell ausgewählt – Speichern abgebrochen.',
      'chains.errEmptyHop': 'Schritt {step} von Modell #{n} fehlen Anbieter oder Modell – Speichern abgebrochen.',
      'chains.errBlocked': '{n} Kette(n) sind unvollständig (siehe rote Hinweise) – nichts wurde gespeichert. Beheben Sie das und speichern Sie erneut.',
      'chains.clearCustom': 'Eigene Ketten löschen (zurück zur automatischen Erkennung)',
      'chains.clearConfirm': 'Wirklich löschen?',
      'chains.clearHint': 'Nach dem Löschen erkennt das Routing Ihre konfigurierten Modelle wieder automatisch.',
      'chains.hintShort': 'Keine Ketten konfiguriert – integrierte Standardreihenfolge wird verwendet; Löschen stellt die automatische Erkennung wieder her.',
      'chains.otherGroups': 'Weitere Ketten ({n})',
      'chains.cleared': 'Eigene Ketten gelöscht – automatische Erkennung ist wieder aktiv (kein Neustart)',
      'chains.generateAll': 'Reihenfolge aus allen Modellen erzeugen',
      'chains.generateConfirm': 'Aktuelle Reihenfolge ersetzen?',
      'chains.generateHint': 'Baut diese Kette aus allen Modellen der „Modellpositionen“ neu auf ({n}): sortiert nach Anbieter, dann nach Modell-ID, Duplikate entfernt. Es bleibt ein Entwurf – erst „Speichern“ schreibt ihn.',
      'chains.generateCount': 'Ersetzt diese Kette durch {n} Modelle aus den Modellpositionen',
      'chains.generateDisabled': 'Modellpositionen nicht verfügbar (Host nicht bereit oder nicht unterstützte Version) – Erzeugen ist deaktiviert. Schritte bitte manuell hinzufügen.',
      'chains.generateLoading': 'Modellpositionen werden gelesen…',
      'chains.searchPlaceholder': 'Modelle suchen',
      'chains.dragHint': 'Zum Umsortieren ziehen',
      'chains.moveUp': 'Nach oben',
      'chains.moveDown': 'Nach unten',
      'chains.selectHop': 'Schritt {n} auswählen',
      'chains.selectClear': 'Auswahl aufheben',
      'chains.deleteSelected': 'Auswahl löschen ({n})',
      'chains.confirmDeleteSelected': 'Diese {n} Schritte löschen?',
      'chains.batchAdd': 'Sammelhinzufügen ({n})',
      'chains.batchSelectAll': 'Alle auswählen',
      'chains.batchClear': 'Leeren',
      'chains.batchAddConfirm': '{n} Schritt(e) hinzufügen',
      'chains.batchEmpty': 'Kein passendes Modell – anderer Suchbegriff hilft.',
      'accounts.errNoProvider': 'Konto „{name}“ hat keinen Anbieter ausgewählt – Speichern abgebrochen.',
      'accounts.errNoName': 'Konto #{n} hat keinen Namen – Speichern abgebrochen (löschen Sie die Zeile, wenn Sie es nicht möchten).', 'accounts.errNoModels': 'Wählen Sie mindestens ein Modell – Speichern abgebrochen.',
      'accounts.errBlocked': '{n} Konto/Konten sind unvollständig (siehe rote Hinweise) – nichts wurde gespeichert. Beheben Sie das und speichern Sie erneut.',
      'ranking.title': 'Rangfolge',
      'ranking.enabled': 'Rangfolge aktivieren',
      'ranking.enabledHelp': 'Nicht angehakt = aus; wenn nie gesetzt, standardmäßig AN (der Haken spiegelt den Host-Standard). Aus behält das alte Verhalten: Route zuerst, dann am wenigsten genutzt.',
      'ranking.strategy': 'Strategie',
      'ranking.tierDirection': 'Stufenrichtung',
      'ranking.tierDirectionHelp': 'high = höherwertige zuerst; low = Backups zuerst verbrauchen.',
      'ranking.respectHopRoute': 'Hop-Route bevorzugen',
      'ranking.priorityMode': 'Prioritätsmodus',
      'ranking.priorityHelp': 'Hinweis: niedrigere Prioritätszahl gewinnt – umgekehrt zur Stufe (dort gewinnt die höhere).',
      'ranking.probeEnabled': 'Neue Modelle automatisch prüfen (standardmäßig an)',
      'ranking.probeEnabledHelp': 'Standardmäßig an: neue Modelle erhalten eine kleine Anfrage, um Kostenlosigkeit zu prüfen (kostenlos = 0 Kosten, kostenpflichtig ≤ 1 Token, 7 Tage zwischengespeichert). Zum Abmelden ausschalten.',
      'routing.title': 'Zweischichtige Smart-Route',
      'routing.intro': 'Dies sind Ihre gespeicherten Routing-Einstellungen. Speichern übernimmt sie sofort – kein Neustart.',
      'routing.enabled': 'Zweischichtige Route aktivieren',
      'routing.enabledHelp': 'Nicht angehakt = aus; wenn nie gesetzt, standardmäßig AN (der Haken spiegelt den Host-Standard). Strategien sind neutral und gleich gewichtet – keine Bevorzugung von Kosten oder Geschwindigkeit.',
      'routing.strategy': 'Routing-Stil',
      'routing.position': 'Modellposition',
      'routing.positionHelp': 'Nur Lesetext, keine bearbeitbare Tabelle.',
      'routing.positionExplain': 'Die Position jedes Modells wird automatisch aus seinen Fähigkeiten abgeleitet (Denken, Bildverarbeitung, langer Kontext) und vom Zwei-Ebenen-Routing genutzt; manuelles Eintragen ist nicht nötig.',
      'routing.rulesTitle': 'Wie Aufgaben erkannt werden (nur lesen)',
      'routing.rule.image': 'Mit Bildern', 'routing.rule.multimodal': 'Multimodal-Stufe',
      'routing.rule.tool': 'Werkzeuge nötig', 'routing.rule.toolKind': 'Werkzeug-Stufe',
      'routing.rule.reason': 'Denken nötig', 'routing.rule.reasoning': 'Stufe für tiefes Denken',
      'routing.rule.long': 'Sehr langer Inhalt', 'routing.rule.longctx': 'Stufe für langen Kontext',
      'routing.posTitle': 'Position pro Modell (live vom Host gelesen)',
      'routing.posCol.model': 'Modell', 'routing.posCol.group': 'Routengruppe',
      'routing.posCol.tags': 'Positions-Tags', 'routing.posCol.source': 'Quelle',
      'routing.posLoading': 'Positionen pro Modell werden gelesen…',
      'routing.posUnavailable': 'Positionen pro Modell unbestätigt: Host-Daten nicht verfügbar (nicht unterstützte Version oder Lesefehler). Es werden keine geschätzten Daten angezeigt.',
      'routing.posUnconfirmed': 'Unbestätigt',
      'routing.source.auto': 'Automatisch abgeleitet', 'routing.source.user': 'Manuell', 'routing.source.mixed': 'Gemischt',
      'routing.tag.reasoning': 'Denken', 'routing.tag.multimodal': 'Multimodal',
      'routing.tag.tool': 'Werkzeug', 'routing.tag.longctx': 'Langer Kontext', 'routing.tag.general': 'Allgemein',
      'cost.title': 'Kosten & Zustand',
      'cost.plainExplain': 'Die Ausgaben stammen aus dem echten Host-Ledger – keine erfundenen Zahlen.',
      'cost.detailLoading': 'Details werden geladen…',
      'cost.detailTitle': 'Details pro Aufruf ({n} Einträge, neueste zuerst)',
      'cost.expandAll': 'Alle {n} Aufrufe anzeigen',
      'cost.overviewTitle': 'Übersicht',
      'cost.overviewLine': '{total} · {n} Aufrufe · gespart {savings}',
      'cost.statTotal': 'Gesamtausgaben',
      'cost.statFreeRatio': 'Kostenlos-Anteil',
       'cost.statHealthAccounts': 'Verfügbare Konten',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Letzter Erfolg: {time}',
      'cost.statReadFailed': 'Lesen fehlgeschlagen: {reason}',
      'cost.refreshing': 'Aktualisiere…',
      'cost.statHealthDisabled': 'Gesundheitsschicht deaktiviert',
      'cost.statHealthNoChannel': 'Gesundheitskanal nicht verfügbar',
      'cost.statHealthEmpty': 'Keine Kontodaten',
      'cost.loading': 'Ausgaben werden gelesen…',
      'cost.loadFailed': 'Ausgaben konnten nicht gelesen werden: {reason}',
      'cost.detailBlock': 'Detaillierte Daten ({n} Einträge)',
      'cost.detailNone': 'Noch keine Aufrufe aufgezeichnet',
      'cost.detailFailed': 'Detailzeilen konnten nicht gelesen werden: {reason}',
      'cost.ok': 'OK',
      'cost.failed': 'Fehlgeschlagen',
      'cost.prevPage': 'Zurück',
      'cost.nextPage': 'Weiter',
      'cost.timelineTitle': 'Zeitverlauf (pro Tag, Balkenhöhe = Aufrufe)',
      'cost.byModelTitle': 'Nach Modell (Aufrufe + kumulierte Kosten)',
      'cost.byModelValue': '{calls} Aufrufe · ${cost}',
      'cost.savingsTitle': 'Einsparungen (Schätzung)',
      'cost.savingsNotice': 'Nur eine Schätzung – abgeleitet aus vergleichbaren öffentlichen Preisen oder kostenpflichtigen Zeilen, keine Rechnung. Wenn kein vergleichbarer Preis vorliegt, steht dort „kein vergleichbarer Preis“ statt einer erfundenen 0.',
      'cost.savingsModel': '{model} – kostenlose Aufrufe zum regulären Preis',
      'cost.savingsValue': '~{usd} (geschätzt)',
      'cost.noComparable': 'Kein vergleichbarer Preis',
      'health.title': 'Kontozustand / Abkühlung',
      'health.id': 'Konto',
      'health.provider': 'Route',
      'health.accountSummary': 'Konten {n} · in Abkühlung {k}',
      'health.routeSummary': 'Routen {m} · herabgestuft {j}',
      'health.accountModels': 'Modelle: {models}',
      'health.accountRemain': 'Abkühlung noch {remain}',
      'health.health': 'Zustand',
      'health.coolReason': 'Grund der Abkühlung',
      'health.usage': 'Versuche',
      'health.empty': 'Noch keine Daten.',
      'health.plainExplain': 'Aus der aktuellen Registry; keine Stichproben bedeuten „Noch keine Daten“ – niemals ein falsches Grün.',
      'health.loading': 'Kontozustand wird gelesen…',
      'health.noChannel': 'Der Einstellungsseite fehlt noch der Datenkanal für den Kontozustand, daher kann der echte Zustand nicht angezeigt werden (der Host hat möglicherweise bereits Einträge). Die Diagnose unten hilft bei der Fehlersuche.',
      'health.disabledExplain': 'Die Zustandsebene ist ausgeschaltet: health:false, health.enabled:false oder ranking.health.enabled:false genügt jeweils. Währenddessen wird keine Zustandsbewertung vorgenommen – das wird hier ausdrücklich gesagt, statt so zu tun, als sei alles in Ordnung.',
      'health.state': 'Zustand',
      'health.stateUnknown': 'Noch keine Daten',
      'health.stateActive': 'Gesund',
      'health.stateCooling': 'In Abkühlung',
      'health.stateHalfOpen': 'Halboffen, Prüfung ausstehend',
      'health.streak': 'Fehlerserie',
      'health.samples': 'Erfolg / Fehler',
      'health.implicit': '(automatisch abgeleitet)',
      'health.model': 'Modell',
      'health.tier': 'Abrechnungsstufe',
      'health.billing': 'Preisgestaltung',
      'health.billingHint': 'Kostenlos-Kennzeichnungen sind gemessen / deklariert / ungeprüft; keine Stichproben bedeuten „Noch keine Daten“, und schwache Hinweise werden nie als bestätigt ausgegeben.',
      'health.freeDeclared': 'Deklariert kostenlos (Faktor 0)',
      'health.freeWeak': 'Möglicherweise kostenlos (ungeprüft)',
      'health.freeNone': 'Noch keine Daten',
      'health.confidence': 'Konfidenz',
      'health.snapshotAt': 'Momentaufnahme {time}',
      'health.refresh': 'Erneut lesen',
      'health.refreshing': 'Wird gelesen…',
      'health.noSamples': 'Noch keine Stichproben',
      'health.confHigh': 'Hoch',
      'health.confMedium': 'Mittel',
      'health.confLow': 'Niedrig',
      'health.confUnknown': 'Unbekannt',
      'health.lastSeen': 'Letzter Erfolg {ok} · letzter Fehler {fail}',
      'health.never': 'keine',
      'health.soon': 'läuft bald ab',
      'health.durationHour': '{h} Std. {m} Min.',
      'health.durationMinute': '{m} Min. {s} Sek.',
      'health.durationSecond': '{s} Sek.',
      'health.tierFree': 'Kostenlos',
      'health.tierMetered': 'Verbrauchsabhängig',
      'health.tierUnknown': 'Unbekannt',
      'health.healthHealthy': 'Gesund',
      'health.healthDegraded': 'Herabgestuft',
      'health.healthDeprecated': 'Veraltet',
      'health.healthUnknown': 'Noch keine Daten',
      'error.saveFailed': 'Speichern fehlgeschlagen, bitte erneut versuchen.',
      'costPill.cardTitle': 'Kostenanzeige im Gespräch',
      'modelPicker.title': 'Modellauswahl im Gespräch', 'modelPicker.hideOthers': 'Nur den Smart-Anbieter anzeigen', 'modelPicker.hideOthersHelp': 'Wenn aktiv, listen Eingabefeld und /model-Popup nur Smart-Modelle. Andere Anbieter bleiben konfiguriert und nehmen weiter an Routing und Kostenabrechnung teil. Standardmäßig aus.',
      'costPill.cardHelp': 'Aktivieren Sie die Anzeige und sehen Sie die Schätzung neben dem Eingabefeld im Gespräch. Das Zurücksetzen der Statistik setzt nur den Startmarkierer zurück; das vollständige Ledger bleibt erhalten. Kein Neustart nötig.',
      'costPill.enabled': 'Geschätzte Gesamtsumme anzeigen',
      'costPill.enabledHelp': 'Standardmäßig aus; nach dem Aktivieren sehen Sie die aufgelaufene Schätzung neben der Eingabe (Position unten wählbar).',
      'costPill.position': 'Anzeigeposition',
      'costPill.positionHelp': 'Gesprächs-Slot für die Anzeige; standardmäßig kompakt rechts neben der Eingabe.',
      'costPill.pos.conversation.input.right': 'Rechts der Eingabe (kompakt)',
      'costPill.pos.conversation.session.header.utilities': 'Symbole in der Sitzungskopfzeile',
      'costPill.pos.conversation.input.dock': 'Eingabe-Dock (vollbreit)',
      'costPill.refreshMs': 'Intervall der automatischen Aktualisierung (ms)',
      'costPill.refreshMsHelp': 'Standard 60000 ms; 0 eingeben, um die automatische Aktualisierung zu deaktivieren. Manuelles Aktualisieren bleibt möglich. Mindestens 1000 ms gültig.',
      'costPill.refreshInvalid': '0 oder mindestens 1000 ms eingeben.',
      'costPill.monitor': 'Überwachung',
      'costPill.autoRefresh': 'Automatisch aktualisieren',
      'costPill.refreshNow': 'Jetzt aktualisieren', 'costPill.compactHint': 'Klicken für Details und Aktualisierung',
      'costPill.since': 'Statistikbeginn: {since}',
      'costPill.noSince': 'Statistikbeginn: gesamter Verlauf',
      'statsReset.title': 'Statistikdaten freigeben', 'statsReset.help': 'Gibt nur Statistikspeicher frei; Routing, Fähigkeiten und Health bleiben unberührt.', 'statsReset.preview': 'Archivierbare Shards ansehen', 'statsReset.cacheOnly': 'Nur Caches leeren', 'statsReset.previewLine': '{files} Shard(s), ca. {bytes} Bytes, Aufbewahrung {floor} Tag(e)', 'statsReset.doneLine': '{files} Datei(en) verarbeitet, {bytes} Bytes freigegeben', 'statsReset.failedLine': 'Freigabe unvollständig: {error}', 'statsReset.confirm': 'Freigabe bestätigen', 'statsReset.impact': 'Jedes Archiv wird zuerst geprüft; Fehler betreffen laufende Anfragen nie.',
      'costPill.clear': 'Statistik ab jetzt neu starten',
      'costPill.clearConfirm': 'Damit wird nur ein neuer Startmarkierer gesetzt; das Kosten-Ledger wird nie gelöscht. Fortfahren?',
      'costPill.cleared': 'Neuer Statistikbeginn: {since}',
      'costPill.clearNote': 'Damit wird nur der Anzeige-Startmarkierer zurückgesetzt. Das vollständige Ledger bleibt erhalten und die Zustandsbeweise sind nicht betroffen.',
      'costPill.error': 'Statistik konnte nicht gelesen oder aktualisiert werden. Bitte in Kürze erneut versuchen.',
      'tab.overview': 'Übersicht',
      'tab.routing': 'Routing',
      'tab.cost': 'Kosten',
      'detail.group.ranking': 'Sortierstrategie',
      'detail.group.routing': 'Zwei-Ebenen-Routing',
      'detail.group.chains': 'Fallback-Ketten',
      'detail.group.accounts': 'Kontopool + Rangfolge',
      'detail.group.advanced': 'Erweiterte Parameter',
      'overview.layerModels': 'Erkannte Modelle & Prüfung',
      'overview.layerPill': 'Kostenanzeige im Chat',
      'routing.layerChains': 'Fallback-Ketten bearbeiten',
      'routing.layerAccounts': 'Konten & Abrechnungsdetails',
      'routing.layerAdvanced': 'Erweiterte Parameter & Modellpositionierung',
      'routing.summaryAuto': 'Automatisch empfohlen · eingebaute Fallback-Kette aktiv',
      'routing.summaryCustom': 'Benutzerdefinierte Fallback-Kette · deine Konfiguration ist aktiv',
      'routing.editChains': 'Fallback-Kette bearbeiten',
      'routing.summaryReadFailed': 'Lesefehler · aktueller Routing-Status nicht bestätigt',
      'routing.summaryDiscovering': 'Automatische Erkennung · Fallback-Kette wird geprüft',
      'cost.layerDetail': 'Detaildaten',
      'cost.layerHealth': 'Kontostatus & Abrechnung',
      'ranking.w.cost': 'Kosten',
      'ranking.w.speed': 'Geschwindigkeit',
      'ranking.w.tier': 'Stufe',
      'ranking.w.load': 'Last',
      'hopDim.latency': 'Latenz', 'hopDim.output': 'Ausgabegeschwindigkeit', 'hopDim.reliability': 'Zuverlässigkeit', 'hopDim.cost': 'Kosten',
      'hopDim.cacheHit': 'Cache-Treffer', 'hopDim.capability': 'Fähigkeit', 'hopDim.recovery': 'Kontingent-Erholung', 'hopDim.quotaPace': 'Kontingent-Tempo',
      'hopDim.stability': 'Stabilität', 'hopDim.errorMix': 'Fehlerbild', 'hopDim.freshness': 'Aktualität', 'hopDim.trend': 'Trend',
      'ranking.hopWeights': 'Hop-Gewichtung (12 Dimensionen)',
      'ranking.hopWeightsHelp': 'Diese Werte steuern das Hop-Scoring; die vier oben die Konten-Reihenfolge. Sie sind unabhängig. Ohne Wert gilt die Strategie-Vorgabe; ein Regler schreibt einen eigenen Vektor (der Host normalisiert ihn).',
      'ranking.hopWeightsReset': 'Auf Strategie-Vorgabe zurücksetzen',
      'cost.col.time': 'Zeit',
      'cost.col.model': 'Modell',
      'cost.col.tokens': 'Tokens',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Kosten',
      'cost.col.status': 'Status',
      'health.freeMeasured': 'Gemessen kostenlos', 'health.paidMeasured': 'Gemessen: abgerechnet',
      'health.freeMeasuredPrice': 'Gemessen kostenlos (Preisliste)',
      'health.freeMeasuredProbe': 'Gemessen kostenlos (Sonde)',
      'health.freeMeasuredBilling': 'Gemessen kostenlos (Abrechnung)',
      'health.freeMeasuredLedger': 'Gemessen kostenlos (Ledger)',
      'action.reset': 'Zurücksetzen', 'account.generateAll': 'Alle generieren',
    }
const es = {
      nav: 'Proveedor inteligente',
      'pure.back': 'Volver al resumen', 'pure.choices': 'Inteligencia', 'pure.stats': 'Gasto',
      'pure.detail': 'Ajustes completos', 'pure.starting': 'Conociendo tus modelos…',
      'pure.mountWait': 'Conectando con el servicio de datos…', 'pure.mountFail': 'Servicio de datos no disponible', 'pure.dataError': 'Error al leer los datos',
      'pure.stateReady': '{accounts} cuentas listas', 'pure.stateCooling': '{accounts} cuentas · {cooling} en espera',
      'pure.loading': 'Leyendo el registro…', 'pure.callsLine': '{calls} llamadas · {free}% gratis', 'pure.since': 'desde {day}', 'pure.statsDetail': 'Detalle de estadísticas', 'pure.providerBreakdown': 'Por proveedor', 'pure.calls': 'Llamadas', 'pure.avgPrice': 'Precio medio', 'pure.free': 'Gratis', 'pure.paid': 'De pago', 'pure.failed': 'Fallidas', 'pure.status': 'Estado', 'pure.noRows': 'Aún no hay datos', 'pure.cooldown': 'Enfriamiento', 'pure.lastOk': 'Último éxito', 'pure.detailLoading': 'Cargando detalles…', 'pure.model': 'Modelo',
      'action.save': 'Guardar',
      'action.saved': 'Guardado: activo al instante, sin reiniciar',
      'action.refresh': 'Actualizar',
      'action.retry': 'Reintentar',
      'action.confirmDelete': '¿Eliminar de verdad?',
      'card.unsaved': '● Sin guardar',
      'diag.title': 'Diagnóstico (plegado por defecto; se abre solo si hay errores)',
      'tab.unsavedGuard': 'Tienes cambios sin guardar. ¿Cambiar de página de todos modos?',
      'tab.switchAnyway': 'Cambiar (descartar cambios)', 'tab.stayHere': 'Quedarme aquí',
      'tab.stayHere': 'Quedarse aquí',
      'status.yes': 'Sí',
      'status.no': 'No',
      'advanced.title': '⚙ Ajustes detallados (ajusta aquí: todo son menús y botones, sin código)',
'action.delete': 'Eliminar',
      'action.addChain': '+ Añadir grupo de modelos',
      'action.addHop': '+ Añadir alternativa',
      'action.addAccount': '+ Añadir cuenta',
'chains.modelLabel': 'Este modelo:',
      'field.accountName': 'Nombre:',
      'field.accountNamePh': 'Ponle un nombre, p. ej. Principal',
      'field.provider': 'Proveedor:',
      'field.credential': 'Qué clave usar:',
      'field.credentialPh': 'Vacío = usar tu cuenta iniciada en DSH; o escribe un nuevo nombre de referencia',
      'field.models': 'Modelos disponibles:',
      'field.tier': 'Importancia:',
      'field.model': 'Modelo:',
      'cost.estimated': 'Coste estimado',
      'cost.records': 'Registros',
      'cost.savings': 'Ahorro',
      'tier.premium': 'Principal (usar primero)',
      'tier.standard': 'Estándar',
      'tier.backup': 'Respaldo (usar al final)',
      'account.detailsTitle': 'Detalles de facturación y nivel (opcional)',
      'account.speedTier': 'Velocidad de respuesta',
      'account.speedTierHelp': 'Rápida = preferida si hay empate. Solo afecta al orden; no implica disponibilidad.',
      'account.speedFast': 'Rápida',
      'account.speedNormal': 'Normal',
      'account.speedSlow': 'Lenta',
      'account.priceTier': 'Nivel de precio (alternativa)',
      'account.priceTierHelp': 'Se usa solo cuando la tabla de precios no tiene entrada para esta ruta y no hay precio unitario definido.',
      'account.priceFree': 'Gratis',
      'account.priceLow': 'Barato',
      'account.priceMid': 'Medio',
      'account.priceHigh': 'Caro',
      'account.costModel': 'Cómo factura',
      'account.costModelHelp': 'Por consumo = por token; Suscripción = coste por cuota; Gratis = coste contado como 0.',
      'account.costMetered': 'Por consumo',
      'account.costSubscription': 'Suscripción (cuota)',
      'account.costFree': 'Gratis',
      'account.quotaCost': 'Coste de cuota',
      'account.quotaCostHelp': '0–1: cuánto cuesta una unidad de cuota frente al precio por consumo. Los más bajos van primero.',
      'account.priceMultiplier': 'Multiplicador de precio (0 = gratis)',
      'account.enabled': 'Cuenta habilitada', 'account.enabledHelp': 'Las cuentas deshabilitadas siguen visibles, pero no participan en el enrutamiento.',
      'account.priceMultiplierHelp': 'Vacío = 1 por defecto; 0 = cuenta gratuita; 0,8 = 20 % de descuento. Solo se aceptan números ≥ 0; los valores no válidos vuelven a 1.',
      'account.priceMultiplierPh': '1 por defecto',
      'account.priceMultiplierInvalid': 'El multiplicador «{value}» no es válido: se guardó como 1 (solo números ≥ 0).',
      'account.priority': 'Prioridad',
      'account.priorityHelp': 'Gana el número más bajo (0 es el más alto); en modo hard es una capa dura sobre la puntuación total (incluido el nivel), no solo dentro de un nivel.',
      'account.poolStrategy': 'Estrategia de grupo (mismo proveedor, varias cuentas)',
      'account.poolStrategyHelp': 'Solo afecta a grupos con varias cuentas del mismo proveedor: Seguir global = mantiene el orden de arriba; Rotación = por uso; Principal/respaldo = por la prioridad de esta cuenta; Coste-rendimiento = puntuación coste primero (cuentas de suscripción usan quotaCost).',
      'account.poolFollowGlobal': 'Seguir global (predeterminado)', 'account.poolAuto': 'AUTO (mejor global)',
      'account.poolRotate': 'Rotación', 'account.poolFailover': 'Principal/respaldo', 'account.poolCostPerf': 'Coste-rendimiento',
      'account.modelSearch': 'Buscar modelos…',
      'account.freeOnly': 'Solo gratis',
      'account.selectedCount': '{n} seleccionados',
      'account.selectAll': 'Seleccionar todo',
      'account.clear': 'Vaciar',
      'account.moreModels': '{n} más ocultos: usa la búsqueda de arriba',
      'ranking.tierHigh': 'Preferir cuentas de nivel superior',
      'ranking.tierLow': 'Consumir primero los respaldos',
      'ranking.priorityHard': 'Orden estricto (primero el nivel superior)',
      'ranking.prioritySoft': 'Solo como desempate',
      'hero.configured': 'El enrutamiento inteligente usa tu ajuste guardado',
      'hero.configuredExplain': 'Elige con el estilo «{strategy}»: si un modelo falla, cambia automáticamente.',
      'hero.defaultTitle': 'El enrutamiento inteligente usa el equilibrado integrado',
      'hero.defaultExplain': 'Aún no has elegido una estrategia, así que se aplica el equilibrado integrado: selecciona candidatos según la tarea y equilíbralos. Pulsa un botón para cambiar.',
      'pi.available': 'Modelos que ya configuraste en DSH',
      'pi.availableN': 'Modelos reconocidos ({models} modelos / {providers} proveedores)',
      'pi.diagnostics': 'Diagnóstico (autocomprobación y resultados de sondeo)',
      'overview.healthLoading': 'Leyendo el estado de las cuentas…',
      'overview.healthNoChannel': 'Estado de cuentas no disponible (sin canal de datos): abre «Coste y estado» para diagnosticar',
      'overview.healthDisabled': 'La capa de salud está desactivada: no se usa para el enrutado; actívala en «Coste y estado».',
      'overview.healthLine': '{accounts} cuentas · {cooling} en enfriamiento: abrir estado de cuentas',
      'overview.healthRetry': 'Reintentar', 'overview.errorLastOk': 'Último éxito: {time}', 'overview.defaultEffortLine': 'Fuerza predeterminada: {name}', 'overview.change': 'Cambiar',
      'overview.factLine': '{chains} cadenas · {accounts} cuentas · {strategy}',
      'status.builtinDefault': 'equilibrado integrado', 'status.autoDiscovery': 'detección automática',
      'star.link': 'Dar una estrella en GitHub',
      'pi.loading': 'Leyendo tus modelos configurados…',
      'pi.empty': 'Aún no hay modelos configurados: añade uno en Ajustes → Modelos.',
      'pi.providers': 'Proveedores',
      'pi.models': 'Modelos disponibles',
      'pi.providerNames': 'Encontrados: {names}',
      'pi.smartTag': 'Smart Gateway (enrutamiento inteligente, no un proveedor de modelos independiente)',
      'pi.maybeFree': 'Modelos posiblemente gratuitos (búsqueda amplia: mejor incluir de más que olvidar):',
      'pi.freeCount': '{n} posiblemente gratis',
      'pi.probeBtn': 'Volver a sondear estos modelos (ya se comprobaron una vez; forzar actualización)',
      'pi.noMaybeFree': 'No se encontraron modelos posiblemente gratuitos',
      'pi.otherModels': 'Otros modelos registrados ({n}): despliega para verlos',
      'pi.availableTag': 'disponible (verificado)',
      'pi.unknownTag': 'facturación sin confirmar',
      'pi.freeConfirmedTag': 'gratis confirmado',
      'pi.freePossibleTag': 'posiblemente gratis (sin verificar)',
      'pi.freeModelsHint': 'El estado procede del uso real: «disponible» solo con suficientes muestras correctas; si no, «facturación sin confirmar» (no «no disponible»). Todas las entradas se mantienen en la lista.',
      'pi.otherProvidersHint': 'Los modelos gratuitos y su disponibilidad de Trae / Qoder / WorkBuddy y otros plugins los gestionan esos plugins; no se marcan aquí.',
      'preset.pick': '¿Cómo quieres que elija? Pulsa uno (puedes cambiarlo cuando quieras)',
      'preset.balanced': '⚖ Equilibrado',
      'preset.balancedSub': 'Fiable y económico: va bien para la mayoría',
      'preset.cost': '💰 Ahorrar',
      'preset.costSub': 'Preferir los modelos más baratos',
      'preset.speed': '⚡ Ir rápido',
      'preset.speedSub': 'Preferir los modelos más rápidos',
      'preset.legacy': '🧩 Compatible', 'preset.legacySub': 'Mantener el comportamiento anterior y la lógica original',
      'preset.applying': 'Guardando tu elección…',
      'preset.applied': 'Cambiado a «{name}»: activo ahora',
      'virtualModel.balanced': 'Equilibrado', 'virtualModel.cost': 'Económico',
      'virtualModel.speed': 'Eficiente', 'virtualModel.smart': 'Inteligente',
      'strategy.legacy.label': 'Modo compatible', 'strategy.legacy.desc': 'Mantiene el comportamiento anterior: ruta primero + menos usado.',
      'strategy.balanced.label': 'Equilibrado', 'strategy.balanced.desc': 'Equilibrio en todos los factores, sin sesgo a barato o rápido.',
      'strategy.costFirst.label': 'Coste primero', 'strategy.costFirst.desc': 'Tareas largas, lotes, segundo plano.',
      'strategy.speedFirst.label': 'Velocidad primero', 'strategy.speedFirst.desc': 'Peticiones interactivas de baja latencia.',
      'strategy.tierFirst.label': 'Nivel primero', 'strategy.tierFirst.desc': 'Primero el nivel alto; con dirección low, gastar respaldos antes.',
      'strategy.custom.label': 'Personalizado', 'strategy.custom.desc': 'Pesos propios.',
      'routingPreset.balanced.label': 'Equilibrado', 'routingPreset.balanced.desc': 'Elige el nivel de modelo adecuado por tarea.',
      'routingPreset.costFirst.label': 'Más económico', 'routingPreset.costFirst.desc': 'Prefiere modelos baratos para tareas largas o por lotes.',
      'routingPreset.speedFirst.label': 'Más rápido', 'routingPreset.speedFirst.desc': 'Prefiere modelos rápidos para el chat diario.',
      'routingPreset.reasoningFirst.label': 'Razonamiento primero', 'routingPreset.reasoningFirst.desc': 'Prefiere modelos que razonan bien.',
      'routingPreset.longctxFirst.label': 'Contexto largo primero', 'routingPreset.longctxFirst.desc': 'Prefiere ventanas grandes para entradas muy largas.',
      'routingPreset.visionFirst.label': 'Visión primero', 'routingPreset.visionFirst.desc': 'Prefiere modelos multimodales cuando hay imágenes.',
      'routingPreset.legacy.label': 'Comportamiento anterior', 'routingPreset.legacy.desc': 'Orden antiguo: ruta primero + menos usado.',
      'routingPreset.custom.label': 'Personalizado', 'routingPreset.custom.desc': 'Define tú las reglas de nivel (avanzado).',
      'costPill.noChannel': 'Canal de estadísticas no disponible (statsSince no montado): el plugin puede no estar cargado del todo.',
      'costPill.refreshed': 'Actualizado', 'costPill.refreshing': 'Actualizando…',
      'advancedParams.title': 'Parámetros avanzados',
      'advancedParams.help': 'Se aplica al instante, sin reiniciar; deja vacío para usar el valor predeterminado.',
      'advancedParams.timeoutLabel': 'Tiempo de espera por intento (ms)',
      'advancedParams.timeoutHelp': 'Cuánto puede esperar un intento; un tiempo agotado cuenta como jitter y pasa al siguiente modelo.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Límite de intentos de respaldo',
      'advancedParams.attemptsHelp': 'Cuántas rutas descubiertas se pueden probar tras la cadena configurada; 1–500, ajustado a los límites.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Presupuesto de tiempo de respaldo (ms)',
      'advancedParams.budgetHelp': 'Tiempo total permitido desde que empieza la ronda de respaldo; al menos 1000 ms.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Directorio del registro',
      'advancedParams.costDirHelp': 'Dónde está cost.jsonl; deja vacío para el directorio predeterminado.',
      'advancedParams.costDirPh': 'Predeterminado ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Activar el registro de costes',
      'advancedParams.costEnabledHelp': 'Si se desactiva, no se escriben filas de coste; activado por defecto.',
      'advancedParams.saved': 'Guardado: se aplica al instante',
      'advancedParams.saveFailed': 'No se pudo guardar; vuelve a intentarlo',
      'virtualEffort.auto': 'Automático', 'virtualEffort.off': 'Desactivado', 'virtualEffort.low': 'Bajo',
      'virtualEffort.medium': 'Medio', 'virtualEffort.high': 'Alto', 'virtualEffort.max': 'Máximo',
      'defaultEffort.title': 'Nivel de razonamiento del modelo virtual', 'defaultEffort.label': 'Nivel predeterminado',
      'defaultEffort.autoOption': 'Automático (Recomendado)', 'defaultEffort.help': 'Recomendado: mantener Automático para que el sistema decida dinámicamente según el modelo virtual elegido y el contenido de la tarea. Los niveles manuales (Desactivado/Bajo/Medio/Alto/Máximo) siguen disponibles, pero sustituyen la decisión automática.',
      'chains.cardTitle': 'Cadenas (orden de respaldo de modelos)',
      'chains.discoveryTitle': 'Modelos detectados', 'chains.discoveryExplain': 'Los modelos se detectan y ordenan automáticamente. Desmarca un modelo para excluirlo.', 'chains.discoveryLoading': 'Leyendo el catálogo de modelos…', 'chains.discoveryUnavailable': 'El catálogo de modelos no está disponible ahora; no se inventó nada.', 'chains.discoveryEmpty': 'Aún no se ha detectado ningún modelo utilizable.', 'chains.discoveryCount': '{n} modelo(s) detectado(s)', 'chains.modelToggle': 'Activar el modelo {model}', 'chains.resetAll': 'Restablecer todo activado', 'chains.resetDone': 'Restablecido: todos los modelos detectados vuelven a estar activos', 'chains.legacyNotice': 'Hay una cadena manual antigua configurada; guardar o restablecer cambia a la detección automática.',
            'chains.biasHint': 'El sesgo de coste/velocidad se controla con la estrategia de clasificación en «Grupo de cuentas + selección» más arriba; aquí solo se define el orden de respaldo.',
      'chains.plainTitle': 'Orden de respaldo de modelos',
      'chains.plainExplain': 'El enrutamiento inteligente prueba estos modelos de arriba abajo y cambia automáticamente si uno falla. Son modelos que ya configuraste en DSH: no hay nada más que ajustar.',
      'accounts.cardTitle': 'Grupo de cuentas + orden',
      'accounts.countError': 'No se pudo leer el número de cuentas: {reason}',
      'accounts.addGuide': 'Usa «+ Añadir cuenta» abajo para crear una manualmente.',
      'accounts.plainTitle': 'Cuentas (normalmente no hay que hacer nada)',
      'accounts.plainExplain': 'Usa automáticamente las claves API que ya configuraste en DSH (p. ej. OpenCode Go, Xiaomi). No tienes que introducir ninguna clave aquí.',
      'accounts.plainCount': '{n} cuenta(s) en el grupo activo (rutas configuradas en DSH + cuentas derivadas de cadenas).',
      'accounts.countLoading': 'Leyendo el grupo de cuentas…',
      'accounts.countEmpty': 'Aún no hay claves API en DSH: añade una primero en los ajustes de DSH.',
      'accounts.healthDisabled': 'La capa de salud está desactivada: aquí no se muestra el estado; las cuentas configuradas no se ven afectadas.',
      'chains.errNoModel': 'El modelo n.º {n} no tiene modelo seleccionado: no se guardó.',
      'chains.errEmptyHop': 'Al modelo n.º {n} le falta proveedor o modelo en el paso {step}: no se guardó.',
      'chains.errBlocked': '{n} cadena(s) están incompletas (ver las notas rojas): no se guardó nada. Corrígelas y guarda de nuevo.',
      'chains.clearCustom': 'Borrar cadenas personalizadas (volver al descubrimiento automático)',
      'chains.clearConfirm': '¿Borrar de verdad?',
      'chains.clearHint': 'Al borrar, el enrutamiento vuelve a descubrir automáticamente tus modelos configurados.',
      'chains.hintShort': 'Sin cadenas configuradas: se usa el orden integrado; borrar restaura el descubrimiento automático.',
      'chains.otherGroups': 'Otras cadenas ({n})',
      'chains.cleared': 'Cadenas personalizadas borradas: el descubrimiento automático está activo de nuevo (sin reinicio)',
      'chains.generateAll': 'Generar orden con todos los modelos',
      'chains.generateConfirm': '¿Reemplazar el orden actual?',
      'chains.generateHint': 'Reconstruye esta cadena con todos los modelos de «Posiciones de modelo» ({n}): ordenados por proveedor y luego por id, sin duplicados. Sigue siendo un borrador: pulsa Guardar para aplicarlo.',
      'chains.generateCount': 'Reemplazará esta cadena por {n} modelos de Posiciones de modelo',
      'chains.generateDisabled': 'Las posiciones de modelo no están disponibles (Host no listo o versión no compatible), así que la generación está desactivada. Añade los pasos a mano.',
      'chains.generateLoading': 'Leyendo posiciones de modelo…',
      'chains.searchPlaceholder': 'Buscar modelos',
      'chains.dragHint': 'Arrastra para reordenar',
      'chains.moveUp': 'Subir',
      'chains.moveDown': 'Bajar',
      'chains.selectHop': 'Seleccionar paso {n}',
      'chains.selectClear': 'Quitar selección',
      'chains.deleteSelected': 'Eliminar seleccionados ({n})',
      'chains.confirmDeleteSelected': '¿Eliminar estos {n} pasos?',
      'chains.batchAdd': 'Añadir en lote ({n})',
      'chains.batchSelectAll': 'Seleccionar todo',
      'chains.batchClear': 'Vaciar',
      'chains.batchAddConfirm': 'Añadir {n} paso(s)',
      'chains.batchEmpty': 'Ningún modelo coincide: prueba otra búsqueda.',
      'accounts.errNoProvider': 'La cuenta «{name}» no tiene proveedor seleccionado: no se guardó.',
      'accounts.errNoName': 'La cuenta n.º {n} no tiene nombre: no se guardó (borra la fila si no la quieres).', 'accounts.errNoModels': 'Selecciona al menos un modelo: no se guardó.',
      'accounts.errBlocked': '{n} cuenta(s) están incompletas (ver las notas rojas): no se guardó nada. Corrígelas y guarda de nuevo.',
      'ranking.title': 'Orden de preferencia',
      'ranking.enabled': 'Activar el orden',
      'ranking.enabledHelp': 'Sin marcar = desactivado; si nunca se configuró, está ACTIVADO por defecto (la casilla refleja el valor del Host). Desactivado mantiene el comportamiento anterior: primero la ruta, luego el menos usado.',
      'ranking.strategy': 'Estrategia',
      'ranking.tierDirection': 'Dirección del nivel',
      'ranking.tierDirectionHelp': 'high = primero los superiores; low = consumir primero los respaldos.',
      'ranking.respectHopRoute': 'Preferir la ruta del paso',
      'ranking.priorityMode': 'Modo de prioridad',
      'ranking.priorityHelp': 'Nota: gana el número de prioridad más bajo, al contrario que el nivel (donde gana el más alto).',
      'ranking.probeEnabled': 'Sondear modelos nuevos automáticamente (activado por defecto)',
      'ranking.probeEnabledHelp': 'Activado por defecto: los modelos nuevos reciben una petición mínima para detectar si son gratis (gratis = coste 0, de pago ≤ 1 token, en caché 7 días). Desactívalo para no participar.',
      'routing.title': 'Enrutamiento inteligente de dos capas',
      'routing.intro': 'Estos son tus ajustes de enrutamiento guardados. Al guardar se aplican al instante: sin reinicio.',
      'routing.enabled': 'Activar enrutamiento de dos capas',
      'routing.enabledHelp': 'Sin marcar = desactivado; si nunca se configuró, está ACTIVADO por defecto (la casilla refleja el valor del Host). Las estrategias son neutras y de peso igual: no favorecen el coste ni la velocidad.',
      'routing.strategy': 'Estilo de enrutamiento',
      'routing.position': 'Posición del modelo',
      'routing.positionHelp': 'Texto informativo, no una tabla editable.',
      'routing.positionExplain': 'La posición de cada modelo se deriva automáticamente de sus capacidades (razonamiento, visión, contexto largo) y la usa el enrutamiento de dos capas; no hace falta declararla manualmente.',
      'routing.rulesTitle': 'Cómo se reconocen las tareas (solo lectura)',
      'routing.rule.image': 'Con imágenes', 'routing.rule.multimodal': 'Nivel multimodal',
      'routing.rule.tool': 'Necesita herramientas', 'routing.rule.toolKind': 'Nivel de herramientas',
      'routing.rule.reason': 'Necesita razonamiento', 'routing.rule.reasoning': 'Nivel de razonamiento profundo',
      'routing.rule.long': 'Contenido muy largo', 'routing.rule.longctx': 'Nivel de contexto largo',
      'routing.posTitle': 'Posiciones por modelo (lectura real del Host)',
      'routing.posCol.model': 'Modelo', 'routing.posCol.group': 'Grupo de ruta',
      'routing.posCol.tags': 'Etiquetas de posición', 'routing.posCol.source': 'Origen',
      'routing.posLoading': 'Leyendo posiciones por modelo…',
      'routing.posUnavailable': 'Posiciones por modelo sin confirmar: no se pueden leer los datos del Host (versión no compatible o error de lectura). No se muestran datos inventados.',
      'routing.posUnconfirmed': 'Sin confirmar',
      'routing.source.auto': 'Derivado automáticamente', 'routing.source.user': 'Manual', 'routing.source.mixed': 'Mixto',
      'routing.tag.reasoning': 'Razonamiento', 'routing.tag.multimodal': 'Multimodal',
      'routing.tag.tool': 'Herramienta', 'routing.tag.longctx': 'Contexto largo', 'routing.tag.general': 'General',
      'cost.title': 'Coste y estado',
      'cost.plainExplain': 'El gasto viene del registro real del Host: no hay cifras inventadas.',
      'cost.detailLoading': 'Cargando detalles…',
      'cost.detailTitle': 'Detalle por llamada ({n} registros, más recientes primero)',
      'cost.expandAll': 'Mostrar las {n} llamadas',
      'cost.overviewTitle': 'Resumen',
      'cost.overviewLine': '{total} · {n} llamadas · ahorrado {savings}',
      'cost.statTotal': 'Gasto total',
      'cost.statFreeRatio': 'Proporción gratuita',
       'cost.statHealthAccounts': 'Cuentas disponibles',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Último éxito: {time}',
      'cost.statReadFailed': 'Lectura fallida: {reason}',
      'cost.refreshing': 'Actualizando…',
      'cost.statHealthDisabled': 'Capa de salud desactivada',
      'cost.statHealthNoChannel': 'Canal de salud no disponible',
      'cost.statHealthEmpty': 'Sin datos de cuentas',
      'cost.loading': 'Leyendo el gasto…',
      'cost.loadFailed': 'No se pudo leer el gasto: {reason}',
      'cost.detailBlock': 'Datos detallados ({n} registros)',
      'cost.detailNone': 'Aún no hay llamadas registradas',
      'cost.detailFailed': 'No se pudieron leer las filas de detalle: {reason}',
      'cost.ok': 'Correcto',
      'cost.failed': 'Fallido',
      'cost.prevPage': 'Anterior',
      'cost.nextPage': 'Siguiente',
      'cost.timelineTitle': 'Línea temporal (por día; altura de barra = llamadas)',
      'cost.byModelTitle': 'Por modelo (llamadas + coste acumulado)',
      'cost.byModelValue': '{calls} llamadas · ${cost}',
      'cost.savingsTitle': 'Registro de ahorro (estimado)',
      'cost.savingsNotice': 'Solo una estimación: se calcula a partir de precios públicos comparables o filas de pago, no es una factura. Si no hay precio comparable, dice «sin precio comparable» en lugar de inventar un 0.',
      'cost.savingsModel': '{model}: llamadas gratis a precio de pago',
      'cost.savingsValue': '~{usd} (estimado)',
      'cost.noComparable': 'Sin precio comparable',
      'health.title': 'Estado de cuentas / enfriamiento',
      'health.id': 'Cuenta',
      'health.provider': 'Ruta',
      'health.accountSummary': 'Cuentas {n} · en enfriamiento {k}',
      'health.routeSummary': 'Rutas {m} · degradadas {j}',
      'health.accountModels': 'Modelos: {models}',
      'health.accountRemain': 'Enfriamiento restante {remain}',
      'health.health': 'Estado',
      'health.coolReason': 'Motivo de enfriamiento',
      'health.usage': 'Intentos',
      'health.empty': 'Aún no hay datos.',
      'health.plainExplain': 'Del registro activo: sin muestras significa «Aún no hay datos», nunca un verde falso.',
      'health.loading': 'Leyendo el estado de las cuentas…',
      'health.noChannel': 'La página de ajustes aún no tiene canal de estado de cuentas, así que no se puede mostrar el estado real (el Host puede tener registros). El diagnóstico de abajo ayuda a localizarlo.',
      'health.disabledExplain': 'La capa de estado está desactivada: basta health:false, health.enabled:false o ranking.health.enabled:false. Mientras esté off no se emite ningún juicio de estado; se dice claramente aquí en lugar de fingir que todo va bien.',
      'health.state': 'Estado',
      'health.stateUnknown': 'Aún no hay datos',
      'health.stateActive': 'Saludable',
      'health.stateCooling': 'En enfriamiento',
      'health.stateHalfOpen': 'Semicerrado, a la espera de comprobación',
      'health.streak': 'Racha de fallos',
      'health.samples': 'Aciertos / fallos',
      'health.implicit': '(derivado automáticamente)',
      'health.model': 'Modelo',
      'health.tier': 'Nivel de facturación',
      'health.billing': 'Precios',
      'health.billingHint': 'Las etiquetas de gratuidad son medidas / declaradas / sin probar; sin muestras se lee «Aún no hay datos» y nunca se llama confirmado a una señal débil.',
      'health.freeDeclared': 'Declarado gratis (multiplicador 0)',
      'health.freeWeak': 'Posiblemente gratis (sin probar)',
      'health.freeNone': 'Aún no hay datos',
      'health.confidence': 'Confianza',
      'health.snapshotAt': 'Instantánea {time}',
      'health.refresh': 'Leer de nuevo',
      'health.refreshing': 'Leyendo…',
      'health.noSamples': 'Aún no hay muestras',
      'health.confHigh': 'Alta',
      'health.confMedium': 'Media',
      'health.confLow': 'Baja',
      'health.confUnknown': 'Desconocida',
      'health.lastSeen': 'Último acierto {ok} · último fallo {fail}',
      'health.never': 'ninguno',
      'health.soon': 'caduca pronto',
      'health.durationHour': '{h} h {m} min',
      'health.durationMinute': '{m} min {s} s',
      'health.durationSecond': '{s} s',
      'health.tierFree': 'Gratis',
      'health.tierMetered': 'Por consumo',
      'health.tierUnknown': 'Desconocido',
      'health.healthHealthy': 'Saludable',
      'health.healthDegraded': 'Degradado',
      'health.healthDeprecated': 'Obsoleto',
      'health.healthUnknown': 'Aún no hay datos',
      'error.saveFailed': 'No se pudo guardar; inténtalo de nuevo.',
      'costPill.cardTitle': 'Visualización de coste en la conversación',
      'modelPicker.title': 'Selector de modelo de la conversación', 'modelPicker.hideOthers': 'Mostrar solo el proveedor Smart', 'modelPicker.hideOthersHelp': 'Si se activa, el cuadro de entrada y la ventana /model solo listan modelos Smart. Los demás proveedores siguen configurados y participando en el enrutado y el coste. Desactivado por defecto.',
      'costPill.cardHelp': 'Actívala y mira junto al cuadro de entrada de la conversación para ver la estimación. Reiniciar las estadísticas solo restablece el marcador de inicio; el registro completo se conserva. Sin reinicio.',
      'costPill.enabled': 'Mostrar total estimado',
      'costPill.enabledHelp': 'Desactivado por defecto; al activarlo verás el total acumulado junto a la entrada (posición más abajo).',
      'costPill.position': 'Posición de visualización',
      'costPill.positionHelp': 'Espacio de la conversación donde se muestra; por defecto compacto a la derecha de la entrada.',
      'costPill.pos.conversation.input.right': 'Derecha de la entrada (compacto)',
      'costPill.pos.conversation.session.header.utilities': 'Utilidades de la cabecera de sesión',
      'costPill.pos.conversation.input.dock': 'Dock de entrada (ancho completo)',
      'costPill.refreshMs': 'Intervalo de actualización automática (ms)',
      'costPill.refreshMsHelp': 'Por defecto 60000 ms; introduce 0 para desactivar la actualización automática. La actualización manual sigue disponible. Mínimo válido: 1000 ms.',
      'costPill.refreshInvalid': 'Introduce 0 o al menos 1000 ms.',
      'costPill.monitor': 'Supervisión',
      'costPill.autoRefresh': 'Actualización automática',
      'costPill.refreshNow': 'Actualizar ahora', 'costPill.compactHint': 'Haz clic para ver detalles y actualizar',
      'costPill.since': 'Inicio de estadísticas: {since}',
      'costPill.noSince': 'Inicio de estadísticas: todo el historial',
      'statsReset.title': 'Recuperar datos de estadísticas', 'statsReset.help': 'Solo recupera espacio de estadísticas; el enrutamiento, las capacidades y la salud no se tocan.', 'statsReset.preview': 'Ver fragmentos archivables', 'statsReset.cacheOnly': 'Solo limpiar cachés', 'statsReset.previewLine': '{files} fragmento(s), unos {bytes} bytes, retención {floor} día(s)', 'statsReset.doneLine': '{files} archivo(s) procesados, {bytes} bytes liberados', 'statsReset.failedLine': 'Recuperación incompleta: {error}', 'statsReset.confirm': 'Confirmar recuperación', 'statsReset.impact': 'Cada archivo se verifica antes; un fallo nunca afecta a solicitudes en curso.',
      'costPill.clear': 'Reiniciar estadísticas desde ahora',
      'costPill.clearConfirm': 'Esto solo establece un nuevo marcador de inicio; el registro de costes nunca se borra. ¿Continuar?',
      'costPill.cleared': 'Nuevo inicio de estadísticas: {since}',
      'costPill.clearNote': 'Esto solo restablece el marcador de inicio de la visualización. El registro completo se conserva y las pruebas de estado no se ven afectadas.',
      'costPill.error': 'No se pudieron leer o actualizar las estadísticas. Inténtalo de nuevo en breve.',
      'tab.overview': 'Resumen',
      'tab.routing': 'Enrutamiento',
      'tab.cost': 'Costo',
      'detail.group.ranking': 'Estrategia de clasificación',
      'detail.group.routing': 'Enrutamiento de dos capas',
      'detail.group.chains': 'Cadenas de respaldo',
      'detail.group.accounts': 'Grupo de cuentas + orden',
      'detail.group.advanced': 'Parámetros avanzados',
      'overview.layerModels': 'Modelos detectados y sondeo',
      'overview.layerPill': 'Mostrar coste en el chat',
      'routing.layerChains': 'Editor de cadena de respaldo',
      'routing.layerAccounts': 'Cuentas y detalles de facturación',
      'routing.layerAdvanced': 'Parámetros avanzados y posición de modelos',
      'routing.summaryAuto': 'Recomendado automáticamente · usando la cadena de respaldo integrada',
      'routing.summaryCustom': 'Cadena de respaldo personalizada · tu configuración está activa',
      'routing.editChains': 'Editar cadena de respaldo',
      'routing.summaryReadFailed': 'Error de lectura · no se puede confirmar el enrutamiento actual',
      'routing.summaryDiscovering': 'Descubriendo automáticamente · confirmando la cadena de respaldo',
      'cost.layerDetail': 'Datos detallados',
      'cost.layerHealth': 'Salud de cuentas y facturación',
      'ranking.w.cost': 'Costo',
      'ranking.w.speed': 'Velocidad',
      'ranking.w.tier': 'Nivel',
      'ranking.w.load': 'Carga',
      'hopDim.latency': 'Latencia', 'hopDim.output': 'Velocidad de salida', 'hopDim.reliability': 'Fiabilidad', 'hopDim.cost': 'Coste',
      'hopDim.cacheHit': 'Aciertos de caché', 'hopDim.capability': 'Capacidad', 'hopDim.recovery': 'Recuperación de cuota', 'hopDim.quotaPace': 'Ritmo de cuota',
      'hopDim.stability': 'Estabilidad', 'hopDim.errorMix': 'Mezcla de errores', 'hopDim.freshness': 'Frescura', 'hopDim.trend': 'Tendencia reciente',
      'ranking.hopWeights': 'Pesos de puntuación de hop (12 dimensiones)',
      'ranking.hopWeightsHelp': 'Estos pesos ajustan la puntuación de hop; los cuatro de arriba ordenan las cuentas. Son independientes. Sin configurar se sigue el preset de estrategia; al mover un control se escribe un vector propio (el Host lo normaliza).',
      'ranking.hopWeightsReset': 'Restablecer al preset de estrategia',
      'cost.col.time': 'Hora',
      'cost.col.model': 'Modelo',
      'cost.col.tokens': 'Tokens',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Costo',
      'cost.col.status': 'Estado',
      'health.freeMeasured': 'Gratis medido', 'health.paidMeasured': 'Medido: por uso',
      'health.freeMeasuredPrice': 'Gratis medido (lista de precios)',
      'health.freeMeasuredProbe': 'Gratis medido (sonda)',
      'health.freeMeasuredBilling': 'Gratis medido (facturación)',
      'health.freeMeasuredLedger': 'Gratis medido (libro de registro)',
      'action.reset': 'Restablecer', 'account.generateAll': 'Generar todo',
    }
    const fr = {
      nav: 'Fournisseur intelligent',
      'pure.back': 'Retour à l’aperçu', 'pure.choices': 'Intelligence', 'pure.stats': 'Dépenses',
      'pure.detail': 'Tous les réglages', 'pure.starting': 'Découverte de vos modèles…',
      'pure.mountWait': 'Connexion au service de données…', 'pure.mountFail': 'Service de données indisponible', 'pure.dataError': 'Échec de lecture des données',
      'pure.stateReady': '{accounts} comptes prêts', 'pure.stateCooling': '{accounts} comptes · {cooling} en refroidissement',
      'pure.loading': 'Lecture du journal…', 'pure.callsLine': '{calls} appels · {free} % gratuits', 'pure.since': 'depuis {day}', 'pure.statsDetail': 'Détail des statistiques', 'pure.providerBreakdown': 'Par fournisseur', 'pure.calls': 'Appels', 'pure.avgPrice': 'Prix moyen', 'pure.free': 'Gratuit', 'pure.paid': 'Payant', 'pure.failed': 'Échecs', 'pure.status': 'Statut', 'pure.noRows': 'Aucune donnée', 'pure.cooldown': 'Refroidissement', 'pure.lastOk': 'Dernier succès', 'pure.detailLoading': 'Chargement des détails…', 'pure.model': 'Modèle',
      'action.save': 'Enregistrer', 'action.saved': 'Enregistré — actif immédiatement, sans redémarrage',
      'action.refresh': 'Actualiser', 'action.retry': 'Réessayer', 'action.confirmDelete': 'Confirmer la suppression ?',
      'card.unsaved': '● Non enregistré',
      'diag.title': 'Diagnostics (repliés par défaut, dépliés uniquement en cas d’erreur)',
      'tab.unsavedGuard': 'Vous avez des modifications non enregistrées — changer quand même ?',
      'tab.switchAnyway': 'Changer (abandonner les modifications)', 'tab.stayHere': 'Rester ici',
      'tab.stayHere': 'Rester sur cette page', 'status.yes': 'Oui', 'status.no': 'Non',
      'advanced.title': '⚙ Paramètres détaillés (affinez ici — uniquement des listes déroulantes et des boutons, aucun code)',
      'action.delete': 'Supprimer', 'action.addHop': '+ Ajouter un repli', 'action.addChain': '+ Ajouter un groupe de modèles', 'action.addAccount': '+ Ajouter un compte',
      'chains.modelLabel': 'Ce modèle :',
      'field.accountName': 'Nom :', 'field.accountNamePh': 'Donnez-lui un nom, p. ex. Compte principal',
      'field.provider': 'Fournisseur :', 'field.credential': 'Quelle clé utiliser :',
      'field.credentialPh': 'Vide = utiliser votre compte DSH connecté ; ou saisir un nouveau nom de référence',
      'field.models': 'Modèles disponibles :', 'field.tier': 'Importance :',
      'field.model': 'Modèle :',
      'cost.estimated': 'Coût estimé', 'cost.records': 'Enregistrements', 'cost.savings': 'Économies',
      'tier.premium': 'Principal (à utiliser en premier)', 'tier.standard': 'Standard', 'tier.backup': 'Secours (à utiliser en dernier)',
      'account.detailsTitle': 'Détails de facturation et de niveau (facultatif)',
      'account.speedTier': 'Vitesse de réponse', 'account.speedTierHelp': 'Rapide = privilégié à score égal. Influence uniquement le classement, jamais une garantie de disponibilité.',
      'account.speedFast': 'Rapide', 'account.speedNormal': 'Normal', 'account.speedSlow': 'Lent',
      'account.priceTier': 'Palette de prix (solution de repli)', 'account.priceTierHelp': 'Utilisée uniquement lorsque le tableau de prix ne contient pas cette route et qu’aucun prix unitaire n’est renseigné.',
      'account.priceFree': 'Gratuit', 'account.priceLow': 'Bon marché', 'account.priceMid': 'Moyen', 'account.priceHigh': 'Cher',
      'account.costModel': 'Mode de facturation', 'account.costModelHelp': 'À l’usage = au token ; Abonnement = coût basé sur le quota ; Gratuit = coût compté comme 0.',
      'account.costMetered': 'À l’usage', 'account.costSubscription': 'Abonnement (quota)', 'account.costFree': 'Gratuit',
      'account.quotaCost': 'Coût du quota', 'account.quotaCostHelp': '0–1 : coût d’une unité de quota par rapport à la facturation à l’usage. Les valeurs les plus basses sont privilégiées.',
      'account.priceMultiplier': 'Multiplicateur de prix (0 = gratuit)',
      'account.enabled': 'Compte activé', 'account.enabledHelp': 'Les comptes désactivés restent visibles mais sont exclus du routage.',
      'account.priceMultiplierHelp': 'Vide = 1 par défaut ; 0 = compte gratuit ; 0,8 = 20 % de réduction. Seuls les nombres ≥ 0 sont acceptés ; une valeur invalide est remplacée par 1.',
      'account.priceMultiplierPh': '1 par défaut',
      'account.priceMultiplierInvalid': 'Le multiplicateur de prix « {value} » est invalide — enregistré comme 1 (nombres ≥ 0 uniquement).',
      'account.priority': 'Priorité', 'account.priorityHelp': 'Le nombre le plus bas l’emporte (0 = plus haute priorité) ; en mode hard, c’est une couche dure au-dessus du score global (niveau compris), pas seulement dans un niveau.',
      'account.poolStrategy': 'Stratégie de pool (même fournisseur, plusieurs comptes)',
      'account.poolStrategyHelp': 'Ne s’applique qu’aux pools de plusieurs comptes d’un fournisseur : Suivre le global = garder l’ordre ci-dessus ; Rotation = selon l’usage ; Principal/secours = selon la priorité de ce compte ; Coût-performance = score coût d’abord (comptes abonnés via quotaCost).',
      'account.poolFollowGlobal': 'Suivre le global (défaut)', 'account.poolAuto': 'AUTO (meilleur global)',
      'account.poolRotate': 'Rotation', 'account.poolFailover': 'Principal/secours', 'account.poolCostPerf': 'Coût-performance',
      'account.modelSearch': 'Rechercher des modèles…', 'account.freeOnly': 'Gratuits uniquement',
      'account.selectedCount': '{n} sélectionné(s)', 'account.selectAll': 'Tout sélectionner', 'account.clear': 'Effacer',
      'account.moreModels': '{n} autres masqués — utilisez la recherche ci-dessus',
      'ranking.tierHigh': 'Privilégier les comptes de niveau supérieur', 'ranking.tierLow': 'Consommer d’abord les comptes de secours',
      'ranking.priorityHard': 'Ordre strict (niveau supérieur d’abord)', 'ranking.prioritySoft': 'Uniquement comme critère de départage',
      'hero.configured': 'Le routage intelligent utilise votre enregistrement',
      'hero.configuredExplain': 'Sélection selon le style « {strategy} » — bascule automatiquement si un modèle échoue.',
      'hero.defaultTitle': 'Le routage intelligent utilise l’option équilibrée intégrée',
      'hero.defaultExplain': 'Vous n’avez pas encore choisi de stratégie : l’option équilibrée intégrée s’applique — les modèles candidats sont choisis selon la tâche, puis équilibrés entre eux. Cliquez sur un bouton pour changer.',
      'pi.available': 'Modèles déjà configurés dans DSH',
      'pi.availableN': 'Modèles reconnus ({models} modèles / {providers} fournisseurs)',
      'pi.diagnostics': 'Diagnostics (auto-vérification et retours des sondes)',
      'overview.healthLoading': 'Lecture de l’état des comptes…',
      'overview.healthNoChannel': 'État des comptes indisponible (aucun canal de données) — ouvrez « Coûts et santé » pour le diagnostic',
      'overview.healthDisabled': 'La couche santé est désactivée — elle n’est pas utilisée pour le routage ; activez-la dans « Coûts et santé ».',
      'overview.healthLine': '{accounts} comptes · {cooling} en refroidissement — ouvrir l’état des comptes',
      'overview.healthRetry': 'Réessayer', 'overview.errorLastOk': 'Dernier succès : {time}', 'overview.defaultEffortLine': 'Intensité par défaut : {name}', 'overview.change': 'Modifier',
      'overview.factLine': '{chains} chaînes · {accounts} comptes · {strategy}',
      'status.builtinDefault': 'option équilibrée intégrée', 'status.autoDiscovery': 'détection automatique',
      'star.link': 'Star sur GitHub',
      'pi.loading': 'Lecture de vos modèles configurés…',
      'pi.empty': 'Aucun modèle configuré pour le moment — ajoutez-en un dans Paramètres → Modèles.',
      'pi.providers': 'Fournisseurs', 'pi.models': 'Modèles disponibles',
      'pi.providerNames': 'Trouvés : {names}',
      'pi.smartTag': 'Smart Gateway (routage intelligent, pas un fournisseur de modèles indépendant)',
      'pi.maybeFree': 'Modèles potentiellement gratuits (critères larges — mieux vaut trop en lister que d’en manquer) :',
      'pi.freeCount': '{n} potentiellement gratuits',
      'pi.probeBtn': 'Relancer la détection de ces modèles (déjà sondés une fois ; forcer l’actualisation)',
      'pi.noMaybeFree': 'Aucun modèle potentiellement gratuit trouvé',
      'pi.otherModels': 'Autres modèles enregistrés ({n}) — déplier pour consulter',
      'pi.availableTag': 'disponible (vérifié)', 'pi.unknownTag': 'facturation non confirmée',
      'pi.freeConfirmedTag': 'gratuit confirmé', 'pi.freePossibleTag': 'potentiellement gratuit (non vérifié)',
      'pi.freeModelsHint': 'Le statut provient d’utilisations réelles : « disponible » uniquement avec suffisamment de réussites, sinon « facturation non confirmée » (et non « indisponible »). Toutes les entrées restent listées quel que soit le statut.',
      'pi.otherProvidersHint': 'Les modèles gratuits et la disponibilité de Trae / Qoder / WorkBuddy et autres plugins sont gérés par ces plugins et ne sont pas indiqués ici.',
      'preset.pick': 'Comment doit-il choisir ? Cliquez sur une option (modifiable à tout moment)',
      'preset.balanced': '⚖ Équilibré', 'preset.balancedSub': 'Fiable et économique — convient à la plupart des utilisateurs',
      'preset.cost': '💰 Économiser', 'preset.costSub': 'Privilégier les modèles les moins chers',
      'preset.speed': '⚡ Aller vite', 'preset.speedSub': 'Privilégier les modèles les plus rapides',
      'preset.legacy': '🧩 Compatible', 'preset.legacySub': "Conserver l'ancien comportement et la logique d'origine",
      'preset.applying': 'Enregistrement de votre choix…',
      'preset.applied': 'Passé à « {name} » — actif immédiatement',
      'virtualModel.balanced': 'Équilibré', 'virtualModel.cost': 'Économique',
      'virtualModel.speed': 'Efficace', 'virtualModel.smart': 'Intelligent',
      'strategy.legacy.label': 'Mode compatible', 'strategy.legacy.desc': "Conserve l'ancien comportement : route d'abord + le moins utilisé.",
      'strategy.balanced.label': 'Équilibré', 'strategy.balanced.desc': 'Équilibre tous les facteurs, sans biais coût ou rapidité.',
      'strategy.costFirst.label': "Coût d'abord", 'strategy.costFirst.desc': 'Tâches longues, lots, arrière-plan.',
      'strategy.speedFirst.label': "Vitesse d'abord", 'strategy.speedFirst.desc': 'Requêtes interactives à faible latence.',
      'strategy.tierFirst.label': "Niveau d'abord", 'strategy.tierFirst.desc': 'Niveau haut d’abord ; avec la direction low, épuiser les secours.',
      'strategy.custom.label': 'Personnalisé', 'strategy.custom.desc': 'Poids personnalisés.',
      'routingPreset.balanced.label': 'Équilibré', 'routingPreset.balanced.desc': 'Choisit automatiquement un niveau de modèle adapté.',
      'routingPreset.costFirst.label': 'Plus économique', 'routingPreset.costFirst.desc': 'Privilégie les modèles bon marché pour les tâches longues.',
      'routingPreset.speedFirst.label': 'Plus rapide', 'routingPreset.speedFirst.desc': 'Privilégie les modèles rapides pour le chat quotidien.',
      'routingPreset.reasoningFirst.label': "Raisonnement d'abord", 'routingPreset.reasoningFirst.desc': 'Privilégie les modèles qui raisonnent bien.',
      'routingPreset.longctxFirst.label': "Contexte long d'abord", 'routingPreset.longctxFirst.desc': 'Privilégie les grandes fenêtres de contexte.',
      'routingPreset.visionFirst.label': "Vision d'abord", 'routingPreset.visionFirst.desc': 'Privilégie les modèles multimodaux avec des images.',
      'routingPreset.legacy.label': 'Ancien comportement', 'routingPreset.legacy.desc': "Ancien ordre : route d'abord + le moins utilisé.",
      'routingPreset.custom.label': 'Personnalisé', 'routingPreset.custom.desc': 'Définissez vos règles de niveau (avancé).',
      'costPill.noChannel': 'Canal de statistiques indisponible (statsSince non monté) — le plugin n’est peut-être pas entièrement chargé.',
      'costPill.refreshed': 'Actualisé', 'costPill.refreshing': 'Actualisation…',
      'advancedParams.title': 'Paramètres avancés',
      'advancedParams.help': 'Prise en compte immédiate, sans redémarrage ; laissez vide pour la valeur par défaut.',
      'advancedParams.timeoutLabel': 'Délai par tentative (ms)',
      'advancedParams.timeoutHelp': 'Combien de temps une tentative peut attendre ; un délai dépassé compte comme jitter et passe au modèle suivant.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Plafond des tentatives de secours',
      'advancedParams.attemptsHelp': 'Combien de routes découvertes peuvent être essayées après la chaîne configurée ; 1–500, borné.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Budget temps de secours (ms)',
      'advancedParams.budgetHelp': 'Temps total accordé dès le début de la ronde de secours ; au moins 1000 ms.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Répertoire du registre',
      'advancedParams.costDirHelp': 'Emplacement de cost.jsonl ; laissez vide pour le répertoire par défaut.',
      'advancedParams.costDirPh': 'Par défaut ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Activer le suivi des coûts',
      'advancedParams.costEnabledHelp': 'Désactivé, aucune ligne de coût n’est écrite ; activé par défaut.',
      'advancedParams.saved': 'Enregistré — appliqué immédiatement',
      'advancedParams.saveFailed': 'Échec de l’enregistrement, réessayez',
      'virtualEffort.auto': 'Automatique', 'virtualEffort.off': 'Désactivé', 'virtualEffort.low': 'Faible',
      'virtualEffort.medium': 'Moyen', 'virtualEffort.high': 'Élevé', 'virtualEffort.max': 'Maximal',
      'defaultEffort.title': 'Niveau de raisonnement du modèle virtuel', 'defaultEffort.label': 'Niveau par défaut',
      'defaultEffort.autoOption': 'Automatique (Recommandé)', 'defaultEffort.help': 'Recommandé : garder Automatique pour que le système décide dynamiquement selon le modèle virtuel choisi et le contenu de la tâche. Les niveaux manuels (Désactivé/Faible/Moyen/Élevé/Maximal) restent disponibles, mais remplacent la décision automatique.',
      'chains.cardTitle': 'Chaînes (ordre de repli des modèles)',
      'chains.discoveryTitle': 'Modèles détectés', 'chains.discoveryExplain': 'Les modèles sont détectés et triés automatiquement. Décochez un modèle pour l’exclure.', 'chains.discoveryLoading': 'Lecture du catalogue de modèles…', 'chains.discoveryUnavailable': 'Le catalogue de modèles est indisponible pour le moment ; rien n’a été inventé.', 'chains.discoveryEmpty': 'Aucun modèle utilisable détecté pour l’instant.', 'chains.discoveryCount': '{n} modèle(s) détecté(s)', 'chains.modelToggle': 'Activer le modèle {model}', 'chains.resetAll': 'Tout réactiver', 'chains.resetDone': 'Réinitialisé : tous les modèles détectés sont de nouveau actifs', 'chains.legacyNotice': 'Une ancienne chaîne manuelle est configurée ; enregistrer ou réinitialiser bascule sur la détection automatique.',
            'chains.biasHint': 'Les préférences coût/vitesse sont contrôlées par la stratégie de classement dans « Pool de comptes + sélection » ci-dessus ; cette liste définit uniquement l’ordre de repli.',
      'chains.plainTitle': 'Ordre de repli des modèles',
      'chains.plainExplain': 'Le routage intelligent essaie ces modèles de haut en bas et bascule automatiquement en cas d’échec. Ce sont des modèles déjà configurés dans DSH — rien de plus à régler.',
      'accounts.cardTitle': 'Comptes et classement',
      'accounts.countError': 'Impossible de lire le nombre de comptes : {reason}',
      'accounts.addGuide': 'Utilisez « + Ajouter un compte » ci-dessous pour en créer un manuellement.',
      'accounts.plainTitle': 'Comptes (généralement rien à faire)',
      'accounts.plainExplain': 'Les clés API déjà configurées dans DSH sont utilisées automatiquement (p. ex. OpenCode Go, Xiaomi). Vous n’avez aucune clé à saisir ici.',
      'accounts.plainCount': '{n} compte(s) dans le pool actif (routes configurées dans DSH + comptes dérivés des chaînes).',
      'accounts.countLoading': 'Lecture du pool de comptes…',
      'accounts.countEmpty': 'Aucune clé API configurée dans DSH — ajoutez-en d’abord une dans les paramètres DSH.',
      'accounts.healthDisabled': 'La couche santé est désactivée — aucun état de compte affiché ici ; les comptes configurés ne sont pas affectés.',
      'chains.errNoModel': 'Le modèle n°{n} n’a pas de modèle sélectionné — enregistrement annulé.',
      'chains.errEmptyHop': 'L’étape {step} du modèle n°{n} est incomplète (fournisseur ou modèle manquant) — enregistrement annulé.',
      'chains.errBlocked': '{n} chaîne(s) sont incomplètes (voir les notes rouges) — rien n’a été enregistré. Corrigez-les puis enregistrez à nouveau.',
      'chains.clearCustom': 'Effacer les chaînes personnalisées (retour à la détection automatique)',
      'chains.clearConfirm': 'Effacer vraiment ?',
      'chains.clearHint': 'L’effacement redonne au routage la détection automatique de vos modèles configurés.',
      'chains.hintShort': 'Aucune chaîne configurée — l’ordre par défaut intégré est utilisé ; l’effacement rétablit la détection automatique.',
      'chains.otherGroups': 'Autres chaînes ({n})',
      'chains.cleared': 'Chaînes personnalisées effacées — la détection automatique est de nouveau active (sans redémarrage)',
      'chains.generateAll': 'Générer l’ordre avec tous les modèles',
      'chains.generateConfirm': 'Remplacer l’ordre actuel ?',
      'chains.generateHint': 'Reconstruit cette chaîne avec tous les modèles de « Positions des modèles » ({n}) : triés par fournisseur puis par id, doublons supprimés. Cela reste un brouillon — cliquez sur Enregistrer pour l’appliquer.',
      'chains.generateCount': 'Remplacera cette chaîne par {n} modèles des positions',
      'chains.generateDisabled': 'Les positions des modèles sont indisponibles (Host non prêt ou version non prise en charge) : la génération est désactivée. Ajoutez les étapes à la main.',
      'chains.generateLoading': 'Lecture des positions des modèles…',
      'chains.searchPlaceholder': 'Rechercher un modèle',
      'chains.dragHint': 'Glissez pour réordonner',
      'chains.moveUp': 'Monter',
      'chains.moveDown': 'Descendre',
      'chains.selectHop': 'Sélectionner l’étape {n}',
      'chains.selectClear': 'Vider la sélection',
      'chains.deleteSelected': 'Supprimer la sélection ({n})',
      'chains.confirmDeleteSelected': 'Supprimer ces {n} étapes ?',
      'chains.batchAdd': 'Ajout en lot ({n})',
      'chains.batchSelectAll': 'Tout sélectionner',
      'chains.batchClear': 'Vider',
      'chains.batchAddConfirm': 'Ajouter {n} étape(s)',
      'chains.batchEmpty': 'Aucun modèle correspondant — essayez un autre terme.',
      'accounts.errNoProvider': 'Le compte « {name} » n’a pas de fournisseur sélectionné — enregistrement annulé.',
      'accounts.errNoName': 'Le compte n°{n} n’a pas de nom — enregistrement annulé (supprimez la ligne si vous ne la souhaitez pas).', 'accounts.errNoModels': 'Sélectionnez au moins un modèle — enregistrement annulé.',
      'accounts.errBlocked': '{n} compte(s) sont incomplets (voir les notes rouges) — rien n’a été enregistré. Corrigez-les puis enregistrez à nouveau.',
      'ranking.title': 'Classement', 'ranking.enabled': 'Activer le classement',
      'ranking.enabledHelp': 'Non coché = désactivé ; jamais défini = activé par défaut (la case reflète la valeur par défaut de l’hôte). Désactivé conserve l’ancien comportement : route d’abord, puis modèle le moins utilisé.',
      'ranking.strategy': 'Stratégie',
      'ranking.tierDirection': 'Sens des niveaux', 'ranking.tierDirectionHelp': 'high = niveaux supérieurs d’abord ; low = consommer d’abord les comptes de secours.',
      'ranking.respectHopRoute': 'Privilégier la route par étape', 'ranking.priorityMode': 'Mode de priorité',
      'ranking.priorityHelp': 'Remarque : un numéro de priorité plus bas l’emporte — contrairement au niveau (où le plus haut l’emporte).',
      'ranking.probeEnabled': 'Sonder automatiquement les nouveaux modèles (activé par défaut)', 'ranking.probeEnabledHelp': 'Activé par défaut : chaque nouveau modèle reçoit une toute petite requête pour détecter s’il est gratuit (gratuit = coût 0, payant ≤ 1 token, résultat mis en cache 7 jours). Désactivez pour refuser.',
      'routing.title': 'Routage intelligent à deux niveaux', 'routing.intro': 'Voici vos paramètres de routage enregistrés. L’enregistrement les applique immédiatement — sans redémarrage.',
      'routing.enabled': 'Activer le routage à deux niveaux', 'routing.enabledHelp': 'Non coché = désactivé ; jamais défini = activé par défaut (la case reflète la valeur par défaut de l’hôte). Les stratégies sont neutres et de poids égal — aucune préférence pour le coût ou la vitesse.',
      'routing.strategy': 'Style de routage',
      'routing.position': 'Position du modèle', 'routing.positionHelp': 'Explication en lecture seule, tableau non modifiable.',
      'routing.positionExplain': 'La position de chaque modèle est déduite automatiquement de ses capacités (raisonnement, vision, contexte long) et utilisée par le routage à deux niveaux ; aucune saisie manuelle n’est nécessaire.',
      'routing.rulesTitle': 'Comment les tâches sont reconnues (lecture seule)',
      'routing.rule.image': 'Avec des images', 'routing.rule.multimodal': 'Niveau multimodal',
      'routing.rule.tool': 'Nécessite des outils', 'routing.rule.toolKind': 'Niveau outil',
      'routing.rule.reason': 'Nécessite du raisonnement', 'routing.rule.reasoning': 'Niveau raisonnement profond',
      'routing.rule.long': 'Contenu très long', 'routing.rule.longctx': 'Niveau contexte long',
      'routing.posTitle': 'Positions par modèle (lecture réelle depuis l’hôte)',
      'routing.posCol.model': 'Modèle', 'routing.posCol.group': 'Groupe de route',
      'routing.posCol.tags': 'Étiquettes de position', 'routing.posCol.source': 'Source',
      'routing.posLoading': 'Lecture des positions par modèle…',
      'routing.posUnavailable': 'Positions par modèle non confirmées : données de l’hôte indisponibles (version non prise en charge ou échec de lecture). Aucune donnée inventée.',
      'routing.posUnconfirmed': 'Non confirmé',
      'routing.source.auto': 'Dérivé automatiquement', 'routing.source.user': 'Manuel', 'routing.source.mixed': 'Mixte',
      'routing.tag.reasoning': 'Raisonnement', 'routing.tag.multimodal': 'Multimodal',
      'routing.tag.tool': 'Outil', 'routing.tag.longctx': 'Contexte long', 'routing.tag.general': 'Général',
      'cost.title': 'Coûts et santé',
      'cost.plainExplain': 'Les dépenses proviennent du registre réel de l’hôte — aucun chiffre inventé.',
      'cost.detailLoading': 'Chargement du détail…',
      'cost.detailTitle': 'Détail par appel ({n} enregistrements, du plus récent au plus ancien)',
      'cost.expandAll': 'Afficher les {n} appels',
      'cost.overviewTitle': 'Aperçu',
      'cost.overviewLine': '{total} · {n} appels · {savings} économisés',
      'cost.statTotal': 'Dépense totale',
      'cost.statFreeRatio': 'Part gratuite',
       'cost.statHealthAccounts': 'Comptes disponibles',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Dernier succès : {time}',
      'cost.statReadFailed': 'Échec de lecture : {reason}',
      'cost.refreshing': 'Actualisation…',
      'cost.statHealthDisabled': 'Couche santé désactivée',
      'cost.statHealthNoChannel': 'Canal santé indisponible',
      'cost.statHealthEmpty': 'Aucune donnée de compte',
      'cost.loading': 'Lecture des dépenses…', 'cost.loadFailed': 'Impossible de lire les dépenses : {reason}',
      'cost.detailBlock': 'Données détaillées ({n} enregistrements)',
      'cost.detailNone': 'Aucun appel enregistré pour le moment',
      'cost.detailFailed': 'Impossible de lire les lignes de détail : {reason}',
      'cost.ok': 'OK', 'cost.failed': 'Échec',
      'cost.prevPage': 'Précédent', 'cost.nextPage': 'Suivant',
      'cost.timelineTitle': 'Chronologie (par jour, hauteur des barres = appels)',
      'cost.byModelTitle': 'Par modèle (appels + coût cumulé)',
      'cost.byModelValue': '{calls} appels · ${cost}',
      'cost.savingsTitle': 'Registre des économies (estimation)',
      'cost.savingsNotice': 'Estimation uniquement — calculée à partir de prix publics comparables ou de lignes payantes, ce n’est pas une facture. Lorsqu’aucun prix comparable n’existe, l’indication est « aucun prix comparable » plutôt qu’un 0 inventé.',
      'cost.savingsModel': '{model} — appels gratuits au prix payant',
      'cost.savingsValue': '~{usd} (estimé)',
      'cost.noComparable': 'Aucun prix comparable',
      'health.title': 'État des comptes / refroidissement', 'health.id': 'Compte', 'health.provider': 'Route',
      'health.accountSummary': 'Comptes {n} · en refroidissement {k}', 'health.routeSummary': 'Routes {m} · dégradées {j}',
      'health.accountModels': 'Modèles : {models}', 'health.accountRemain': 'Refroidissement restant {remain}',
      'health.health': 'État', 'health.coolReason': 'Motif de refroidissement', 'health.usage': 'Tentatives', 'health.empty': 'Aucune donnée pour le moment.',
      'health.plainExplain': 'Données du registre en direct ; zéro échantillon affiche « Aucune donnée pour le moment » — jamais un faux vert.',
      'health.loading': 'Lecture de l’état des comptes…',
      'health.noChannel': 'La page de paramètres ne dispose pas encore d’un canal pour l’état des comptes ; l’état réel ne peut donc pas être affiché (l’hôte peut déjà avoir des données). Le diagnostic ci-dessous aide à le localiser.',
      'health.disabledExplain': 'La couche d’état est désactivée : health:false, health.enabled:false ou ranking.health.enabled:false suffit. Tant qu’elle est inactive, aucune évaluation n’est faite — c’est indiqué ici clairement plutôt que de prétendre que tout va bien.',
      'health.state': 'État', 'health.stateUnknown': 'Aucune donnée pour le moment', 'health.stateActive': 'Sain',
      'health.stateCooling': 'En refroidissement', 'health.stateHalfOpen': 'À moitié ouvert, vérification en attente', 'health.streak': 'Série d’échecs', 'health.samples': 'Réussites / échecs',
      'health.implicit': '(dérivé automatiquement)', 'health.model': 'Modèle', 'health.tier': 'Niveau de facturation',
      'health.billing': 'Tarification', 'health.billingHint': 'Les mentions gratuites sont mesurées / déclarées / non testées ; zéro échantillon affiche « Aucune donnée pour le moment » et les signaux faibles ne sont jamais présentés comme confirmés.',
      'health.freeDeclared': 'Déclaré gratuit (multiplicateur 0)',
      'health.freeWeak': 'Potentiellement gratuit (non testé)', 'health.freeNone': 'Aucune donnée pour le moment',
      'health.confidence': 'Confiance',
      'health.snapshotAt': 'Instantané {time}', 'health.refresh': 'Relire',
      'health.refreshing': 'Lecture…', 'health.noSamples': 'Aucun échantillon pour le moment',
      'health.confHigh': 'Élevée', 'health.confMedium': 'Moyenne', 'health.confLow': 'Faible', 'health.confUnknown': 'Inconnue',
      'health.lastSeen': 'Dernière réussite {ok} · dernier échec {fail}', 'health.never': 'aucune',
      'health.soon': 'expire bientôt',
      'health.durationHour': '{h} h {m} min', 'health.durationMinute': '{m} min {s} s',
      'health.durationSecond': '{s} s',
      'health.tierFree': 'Gratuit', 'health.tierMetered': 'À l’usage', 'health.tierUnknown': 'Inconnu',
      'health.healthHealthy': 'Sain', 'health.healthDegraded': 'Dégradé',
      'health.healthDeprecated': 'Obsolète', 'health.healthUnknown': 'Aucune donnée pour le moment',
      'error.saveFailed': 'Échec de l’enregistrement, veuillez réessayer.',
      // CF-2/BX2: conversation cost-pill config labels + first-screen settings card.
      'costPill.cardTitle': 'Affichage des coûts dans la conversation', 'costPill.cardHelp': 'Activez l’affichage, puis consultez l’estimation à côté du champ de saisie dans la conversation. Réinitialiser les statistiques ne fait que replacer le repère de début ; le registre complet est conservé. Aucun redémarrage nécessaire.',
      'modelPicker.title': 'Sélecteur de modèle de la conversation', 'modelPicker.hideOthers': 'Afficher uniquement le fournisseur Smart', 'modelPicker.hideOthersHelp': 'Activé, le champ de saisie et la fenêtre /model ne listent que les modèles Smart. Les autres fournisseurs restent configurés et continuent de participer au routage et à la facturation. Désactivé par défaut.',
      'costPill.enabled': 'Afficher le total estimé', 'costPill.enabledHelp': 'Désactivé par défaut ; une fois activé, l’estimation cumulée apparaît à côté du champ de saisie (position configurable ci-dessous).',
      'costPill.position': 'Position d’affichage', 'costPill.positionHelp': 'Emplacement dans la conversation ; compact à droite de la saisie par défaut.',
      'costPill.pos.conversation.input.right': 'À droite de la saisie (compact)', 'costPill.pos.conversation.session.header.utilities': 'Outils de l’en-tête de session', 'costPill.pos.conversation.input.dock': 'Zone de saisie (pleine largeur)',
      'costPill.refreshMs': 'Intervalle d’actualisation automatique (ms)', 'costPill.refreshMsHelp': '60000 ms par défaut ; saisissez 0 pour désactiver l’actualisation automatique. L’actualisation manuelle reste disponible. Minimum valide : 1000 ms.', 'costPill.refreshInvalid': 'Saisissez 0 ou au moins 1000 ms.',
      'costPill.monitor': 'Surveillance', 'costPill.autoRefresh': 'Actualisation automatique', 'costPill.refreshNow': 'Actualiser maintenant', 'costPill.compactHint': 'Cliquez pour les détails et actualiser',
      'costPill.since': 'Début des statistiques : {since}', 'costPill.noSince': 'Début des statistiques : historique complet',
      'statsReset.title': 'Récupérer les données de statistiques', 'statsReset.help': 'Récupère uniquement l’espace des statistiques ; routage, capacités et santé intacts.', 'statsReset.preview': 'Voir les segments archivable', 'statsReset.cacheOnly': 'Vider seulement les caches', 'statsReset.previewLine': '{files} segment(s), environ {bytes} octets, rétention {floor} jour(s)', 'statsReset.doneLine': '{files} fichier(s) traités, {bytes} octets libérés', 'statsReset.failedLine': 'Récupération incomplète : {error}', 'statsReset.confirm': 'Confirmer la récupération', 'statsReset.impact': 'Chaque archive est vérifiée d’abord ; un échec n’affecte jamais les requêtes en cours.',
      'costPill.clear': 'Redémarrer les statistiques maintenant', 'costPill.clearConfirm': 'Cela ne définit qu’un nouveau repère de début ; le registre des coûts n’est jamais supprimé. Continuer ?',
      'costPill.cleared': 'Nouveau début des statistiques : {since}',
      'costPill.clearNote': 'Cela ne réinitialise que le repère de début de l’affichage. Le registre complet est conservé et les preuves de santé ne sont pas affectées.',
      'costPill.error': 'Les statistiques n’ont pas pu être lues ou mises à jour. Veuillez réessayer dans un instant.',
      'tab.overview': 'Aperçu',
      'tab.routing': 'Routage',
      'tab.cost': 'Coût',
      'detail.group.ranking': 'Stratégie de classement',
      'detail.group.routing': 'Routage à deux niveaux',
      'detail.group.chains': 'Chaînes de repli',
      'detail.group.accounts': 'Comptes et classement',
      'detail.group.advanced': 'Paramètres avancés',
      'overview.layerModels': 'Modèles détectés et sondage',
      'overview.layerPill': 'Affichage du coût dans le chat',
      'routing.layerChains': 'Éditeur de chaîne de repli',
      'routing.layerAccounts': 'Comptes et détails de facturation',
      'routing.layerAdvanced': 'Paramètres avancés et positionnement des modèles',
      'routing.summaryAuto': 'Recommandé automatiquement · chaîne de repli intégrée active',
      'routing.summaryCustom': 'Chaîne de repli personnalisée · votre configuration est active',
      'routing.editChains': 'Modifier la chaîne de repli',
      'routing.summaryReadFailed': 'Échec de lecture · routage actuel non confirmé',
      'routing.summaryDiscovering': 'Découverte automatique · confirmation de la chaîne de repli',
      'cost.layerDetail': 'Données détaillées',
      'cost.layerHealth': 'Santé des comptes et facturation',
      'ranking.w.cost': 'Coût',
      'ranking.w.speed': 'Rapidité',
      'ranking.w.tier': 'Niveau',
      'ranking.w.load': 'Charge',
      'hopDim.latency': 'Latence', 'hopDim.output': 'Vitesse de sortie', 'hopDim.reliability': 'Fiabilité', 'hopDim.cost': 'Coût',
      'hopDim.cacheHit': 'Cache', 'hopDim.capability': 'Capacité', 'hopDim.recovery': 'Récupération de quota', 'hopDim.quotaPace': 'Rythme du quota',
      'hopDim.stability': 'Stabilité', 'hopDim.errorMix': 'Profil d’erreurs', 'hopDim.freshness': 'Fraîcheur', 'hopDim.trend': 'Tendance récente',
      'ranking.hopWeights': 'Poids de score hop (12 dimensions)',
      'ranking.hopWeightsHelp': 'Ces poids règlent le score des hops ; les quatre ci-dessus ordonnent les comptes. Ils sont indépendants. Non défini = preset de stratégie ; bouger un curseur écrit un vecteur personnalisé (l’hôte le normalise).',
      'ranking.hopWeightsReset': 'Revenir au preset de stratégie',
      'cost.col.time': 'Heure',
      'cost.col.model': 'Modèle',
      'cost.col.tokens': 'Jetons',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Coût',
      'cost.col.status': 'Statut',
      'health.freeMeasured': 'Gratuit mesuré', 'health.paidMeasured': 'Mesuré : facturé',
      'health.freeMeasuredPrice': 'Gratuit mesuré (tarif)',
      'health.freeMeasuredProbe': 'Gratuit mesuré (sonde)',
      'health.freeMeasuredBilling': 'Gratuit mesuré (facturation)',
      'health.freeMeasuredLedger': 'Gratuit mesuré (registre)',
      'action.reset': 'Réinitialiser', 'account.generateAll': 'Tout générer',
    }
    const pt = {
      nav: 'Provedor inteligente',
      'pure.back': 'Voltar ao resumo', 'pure.choices': 'Inteligência', 'pure.stats': 'Gasto',
      'pure.detail': 'Configurações completas', 'pure.starting': 'Conhecendo seus modelos…',
      'pure.mountWait': 'Conectando ao serviço de dados…', 'pure.mountFail': 'Serviço de dados indisponível', 'pure.dataError': 'Falha ao ler os dados',
      'pure.stateReady': '{accounts} contas prontas', 'pure.stateCooling': '{accounts} contas · {cooling} em resfriamento',
      'pure.loading': 'Lendo o registro…', 'pure.callsLine': '{calls} chamadas · {free}% grátis', 'pure.since': 'desde {day}', 'pure.statsDetail': 'Detalhes das estatísticas', 'pure.providerBreakdown': 'Por provedor', 'pure.calls': 'Chamadas', 'pure.avgPrice': 'Preço médio', 'pure.free': 'Grátis', 'pure.paid': 'Pago', 'pure.failed': 'Falhas', 'pure.status': 'Status', 'pure.noRows': 'Ainda sem dados', 'pure.cooldown': 'Resfriamento', 'pure.lastOk': 'Último sucesso', 'pure.detailLoading': 'Lendo detalhes…', 'pure.model': 'Modelo',
      'action.save': 'Salvar', 'action.saved': 'Salvo — ativo imediatamente, sem reinício',
      'action.refresh': 'Atualizar', 'action.retry': 'Tentar novamente', 'action.confirmDelete': 'Confirmar exclusão?',
      'card.unsaved': '● Não salvo',
      'diag.title': 'Diagnóstico (recolhido por padrão, expandido apenas em caso de erro)',
      'tab.unsavedGuard': 'Você tem alterações não salvas — trocar mesmo assim?',
      'tab.switchAnyway': 'Trocar (descartar alterações)', 'tab.stayHere': 'Ficar aqui',
      'tab.stayHere': 'Permanecer nesta página', 'status.yes': 'Sim', 'status.no': 'Não',
      'advanced.title': '⚙ Configurações avançadas (ajuste aqui — apenas listas suspensas e botões, sem código)',
      'action.delete': 'Remover', 'action.addHop': '+ Adicionar alternativa', 'action.addAccount': '+ Adicionar conta',
      'action.addChain': '+ Adicionar grupo de modelos',
      'chains.modelLabel': 'Este modelo:',
      'field.accountName': 'Nome:', 'field.accountNamePh': 'Dê um nome, p. ex. Conta principal',
      'field.provider': 'Provedor:', 'field.credential': 'Qual chave usar:',
      'field.credentialPh': 'Vazio = usar sua conta DSH conectada; ou informe um novo nome de referência',
      'field.models': 'Modelos disponíveis:', 'field.tier': 'Importância:',
      'field.model': 'Modelo:',
      'cost.estimated': 'Custo estimado', 'cost.records': 'Registros', 'cost.savings': 'Economias',
      'tier.premium': 'Principal (usar primeiro)', 'tier.standard': 'Padrão', 'tier.backup': 'Reserva (usar por último)',
      'account.detailsTitle': 'Detalhes de cobrança e nível (opcional)',
      'account.speedTier': 'Velocidade de resposta', 'account.speedTierHelp': 'Rápido = preferido em caso de empate. Afeta apenas a classificação, nunca uma garantia de disponibilidade.',
      'account.speedFast': 'Rápido', 'account.speedNormal': 'Normal', 'account.speedSlow': 'Lento',
      'account.priceTier': 'Faixa de preço (alternativa)', 'account.priceTierHelp': 'Usada apenas quando a tabela de preços não contém esta rota e nenhum preço unitário foi informado.',
      'account.priceFree': 'Gratuito', 'account.priceLow': 'Barato', 'account.priceMid': 'Médio', 'account.priceHigh': 'Caro',
      'account.costModel': 'Como é cobrado', 'account.costModelHelp': 'Por uso = por token; Assinatura = custo baseado em cota; Gratuito = custo contado como 0.',
      'account.costMetered': 'Por uso', 'account.costSubscription': 'Assinatura (cota)', 'account.costFree': 'Gratuito',
      'account.quotaCost': 'Custo da cota', 'account.quotaCostHelp': '0–1: quanto uma unidade de cota custa em relação à cobrança por uso. Valores menores são preferidos.',
      'account.priceMultiplier': 'Multiplicador de preço (0 = gratuito)',
      'account.enabled': 'Conta ativada', 'account.enabledHelp': 'Contas desativadas continuam visíveis, mas ficam fora do roteamento.',
      'account.priceMultiplierHelp': 'Em branco = 1 por padrão; 0 = conta gratuita; 0,8 = 20% de desconto. Somente números ≥ 0 são aceitos; valores inválidos voltam a 1.',
      'account.priceMultiplierPh': 'padrão 1',
      'account.priceMultiplierInvalid': 'Multiplicador de preço "{value}" é inválido — salvo como 1 (apenas números ≥ 0).',
      'account.priority': 'Prioridade', 'account.priorityHelp': 'Menor número vence (0 = mais alto); no modo hard é uma camada dura sobre a pontuação total (incluindo nível), não apenas dentro de um nível.',
      'account.poolStrategy': 'Estratégia de pool (mesmo provedor, várias contas)',
      'account.poolStrategyHelp': 'Só afeta pools com várias contas do mesmo provedor: Seguir global = mantém a ordem acima; Rotação = pelo uso; Principal/backup = pela prioridade desta conta; Custo-desempenho = pontuação custo primeiro (contas de subscrição usam quotaCost).',
      'account.poolFollowGlobal': 'Seguir global (padrão)', 'account.poolAuto': 'AUTO (melhor global)',
      'account.poolRotate': 'Rotação', 'account.poolFailover': 'Principal/backup', 'account.poolCostPerf': 'Custo-desempenho',
      'account.modelSearch': 'Pesquisar modelos…', 'account.freeOnly': 'Apenas gratuitos',
      'account.selectedCount': '{n} selecionado(s)', 'account.selectAll': 'Selecionar todos', 'account.clear': 'Limpar',
      'account.moreModels': '{n} ocultos — use a busca acima',
      'ranking.tierHigh': 'Preferir contas de nível superior', 'ranking.tierLow': 'Consumir reservas primeiro',
      'ranking.priorityHard': 'Ordem rigorosa (nível superior primeiro)', 'ranking.prioritySoft': 'Apenas como critério de desempate',
      'hero.configured': 'O roteamento inteligente está usando sua configuração salva',
      'hero.configuredExplain': 'Seleção segundo o estilo "{strategy}" — troca automaticamente se um modelo falhar.',
      'hero.defaultTitle': 'O roteamento inteligente usa o padrão equilibrado integrado',
      'hero.defaultExplain': 'Você ainda não escolheu uma estratégia: o padrão equilibrado integrado é aplicado — modelos candidatos são escolhidos pela tarefa e então equilibrados entre si. Clique em um botão para trocar.',
      'pi.available': 'Modelos que você já configurou no DSH',
      'pi.availableN': 'Modelos reconhecidos ({models} modelos / {providers} provedores)',
      'pi.diagnostics': 'Diagnóstico (autoverificação e retornos das sondas)',
      'overview.healthLoading': 'Lendo o estado das contas…',
      'overview.healthNoChannel': 'Estado das contas indisponível (sem canal de dados) — abra Custos e saúde para diagnosticar',
      'overview.healthDisabled': 'A camada de saúde está desativada — não é usada no encaminhamento; ative-a em Custos e saúde.',
      'overview.healthLine': '{accounts} contas · {cooling} em resfriamento — abrir estado das contas',
      'overview.healthRetry': 'Tentar novamente', 'overview.errorLastOk': 'Último sucesso: {time}', 'overview.defaultEffortLine': 'Intensidade padrão: {name}', 'overview.change': 'Alterar',
      'overview.factLine': '{chains} cadeias · {accounts} contas · {strategy}',
      'status.builtinDefault': 'padrão equilibrado integrado', 'status.autoDiscovery': 'detecção automática',
      'star.link': 'Star no GitHub',
      'pi.loading': 'Lendo seus modelos configurados…',
      'pi.empty': 'Nenhum modelo configurado encontrado — adicione um em Configurações → Modelos.',
      'pi.providers': 'Provedores', 'pi.models': 'Modelos disponíveis',
      'pi.providerNames': 'Encontrados: {names}',
      'pi.smartTag': 'Smart Gateway (roteamento inteligente, não é um provedor de modelos independente)',
      'pi.maybeFree': 'Modelos possivelmente gratuitos (critérios amplos — antes listar demais do que deixar passar):',
      'pi.freeCount': '{n} possivelmente gratuitos',
      'pi.probeBtn': 'Sondar novamente estes modelos (já sondados uma vez; forçar atualização)',
      'pi.noMaybeFree': 'Nenhum modelo possivelmente gratuito encontrado',
      'pi.otherModels': 'Outros modelos registrados ({n}) — expandir para ver',
      'pi.availableTag': 'disponível (verificado)', 'pi.unknownTag': 'cobrança não confirmada',
      'pi.freeConfirmedTag': 'gratuito confirmado', 'pi.freePossibleTag': 'possivelmente gratuito (não verificado)',
      'pi.freeModelsHint': 'O status vem de uso real: "disponível" apenas com sucessos suficientes; caso contrário, "cobrança não confirmada" (não "indisponível"). Todas as entradas permanecem listadas, independentemente do status.',
      'pi.otherProvidersHint': 'Modelos gratuitos e disponibilidade de Trae / Qoder / WorkBuddy e outros plugins são gerenciados por esses plugins e não são marcados aqui.',
      'preset.pick': 'Como ele deve escolher? Clique em uma opção (alterável a qualquer momento)',
      'preset.balanced': '⚖ Equilibrado', 'preset.balancedSub': 'Confiável e econômico — adequado para a maioria',
      'preset.cost': '💰 Economizar', 'preset.costSub': 'Preferir os modelos mais baratos',
      'preset.speed': '⚡ Ser rápido', 'preset.speedSub': 'Preferir os modelos mais rápidos',
      'preset.legacy': '🧩 Compatível', 'preset.legacySub': 'Manter o comportamento antigo e a lógica original',
      'preset.applying': 'Salvando sua escolha…',
      'preset.applied': 'Alterado para "{name}" — ativo imediatamente',
      'virtualModel.balanced': 'Equilibrado', 'virtualModel.cost': 'Econômico',
      'virtualModel.speed': 'Eficiente', 'virtualModel.smart': 'Inteligente',
      'strategy.legacy.label': 'Modo compatível', 'strategy.legacy.desc': 'Mantém o comportamento antigo: rota primeiro + menos usado.',
      'strategy.balanced.label': 'Equilibrado', 'strategy.balanced.desc': 'Equilíbrio em todos os fatores, sem viés para barato ou rápido.',
      'strategy.costFirst.label': 'Custo primeiro', 'strategy.costFirst.desc': 'Tarefas longas, lotes, segundo plano.',
      'strategy.speedFirst.label': 'Velocidade primeiro', 'strategy.speedFirst.desc': 'Pedidos interativos de baixa latência.',
      'strategy.tierFirst.label': 'Nível primeiro', 'strategy.tierFirst.desc': 'Nível alto primeiro; com direção low, gastar backups antes.',
      'strategy.custom.label': 'Personalizado', 'strategy.custom.desc': 'Pesos próprios.',
      'routingPreset.balanced.label': 'Equilibrado', 'routingPreset.balanced.desc': 'Escolhe o nível de modelo adequado por tarefa.',
      'routingPreset.costFirst.label': 'Mais barato', 'routingPreset.costFirst.desc': 'Prefere modelos baratos para tarefas longas ou em lote.',
      'routingPreset.speedFirst.label': 'Mais rápido', 'routingPreset.speedFirst.desc': 'Prefere modelos rápidos para o dia a dia.',
      'routingPreset.reasoningFirst.label': 'Raciocínio primeiro', 'routingPreset.reasoningFirst.desc': 'Prefere modelos que raciocinam bem.',
      'routingPreset.longctxFirst.label': 'Contexto longo primeiro', 'routingPreset.longctxFirst.desc': 'Prefere janelas grandes para entradas muito longas.',
      'routingPreset.visionFirst.label': 'Visão primeiro', 'routingPreset.visionFirst.desc': 'Prefere modelos multimodais quando há imagens.',
      'routingPreset.legacy.label': 'Comportamento antigo', 'routingPreset.legacy.desc': 'Ordem antiga: rota primeiro + menos usado.',
      'routingPreset.custom.label': 'Personalizado', 'routingPreset.custom.desc': 'Defina as regras de nível você mesmo (avançado).',
      'costPill.noChannel': 'Canal de estatísticas indisponível (statsSince não montado) — o plugin pode não estar totalmente carregado.',
      'costPill.refreshed': 'Atualizado', 'costPill.refreshing': 'A atualizar…',
      'advancedParams.title': 'Parâmetros avançados',
      'advancedParams.help': 'Aplica-se imediatamente, sem reiniciar; deixe vazio para usar o padrão.',
      'advancedParams.timeoutLabel': 'Tempo limite por tentativa (ms)',
      'advancedParams.timeoutHelp': 'Quanto uma tentativa pode esperar; um tempo esgotado conta como jitter e passa ao próximo modelo.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Limite de tentativas de recurso',
      'advancedParams.attemptsHelp': 'Quantas rotas descobertas podem ser tentadas após a cadeia configurada; 1–500, limitado aos extremos.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Orçamento de tempo de recurso (ms)',
      'advancedParams.budgetHelp': 'Tempo total permitido desde o início da ronda de recurso; pelo menos 1000 ms.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Diretório do registo',
      'advancedParams.costDirHelp': 'Onde fica cost.jsonl; deixe vazio para o diretório padrão.',
      'advancedParams.costDirPh': 'Padrão ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Ativar registo de custos',
      'advancedParams.costEnabledHelp': 'Quando desligado, não são escritas linhas de custo; ligado por padrão.',
      'advancedParams.saved': 'Guardado — aplicado imediatamente',
      'advancedParams.saveFailed': 'Falha ao guardar, tente novamente',
      'virtualEffort.auto': 'Automático', 'virtualEffort.off': 'Desativado', 'virtualEffort.low': 'Baixo',
      'virtualEffort.medium': 'Médio', 'virtualEffort.high': 'Alto', 'virtualEffort.max': 'Máximo',
      'defaultEffort.title': 'Nível de raciocínio do modelo virtual', 'defaultEffort.label': 'Nível padrão',
      'defaultEffort.autoOption': 'Automático (Recomendado)', 'defaultEffort.help': 'Recomendado: manter Automático para que o sistema decida dinamicamente pelo modelo virtual escolhido e pelo conteúdo da tarefa. Os níveis manuais (Desativado/Baixo/Médio/Alto/Máximo) continuam disponíveis, mas substituem a decisão automática.',
      'chains.cardTitle': 'Cadeias (ordem de alternância dos modelos)',
      'chains.discoveryTitle': 'Modelos descobertos', 'chains.discoveryExplain': 'Os modelos são descobertos e ordenados automaticamente. Desmarque um modelo para excluí-lo.', 'chains.discoveryLoading': 'Lendo o catálogo de modelos…', 'chains.discoveryUnavailable': 'O catálogo de modelos está indisponível agora; nada foi inventado.', 'chains.discoveryEmpty': 'Nenhum modelo utilizável descoberto ainda.', 'chains.discoveryCount': '{n} modelo(s) descoberto(s)', 'chains.modelToggle': 'Ativar o modelo {model}', 'chains.resetAll': 'Restaurar tudo ativado', 'chains.resetDone': 'Restaurado: todos os modelos descobertos voltaram a estar ativos', 'chains.legacyNotice': 'Há uma cadeia manual antiga configurada; salvar ou restaurar muda para a descoberta automática.',
            'chains.biasHint': 'A preferência de custo/velocidade é controlada pela estratégia de classificação em “Pool de contas + seleção” acima; aqui apenas se define a ordem de alternância.',
      'chains.plainTitle': 'Ordem de alternância dos modelos',
      'chains.plainExplain': 'O roteamento inteligente tenta estes modelos de cima para baixo e troca automaticamente se um falhar. São modelos que você já configurou no DSH — nada mais a ajustar.',
      'accounts.cardTitle': 'Contas e classificação',
      'accounts.countError': 'Não foi possível ler o número de contas: {reason}',
      'accounts.addGuide': 'Use "+ Adicionar conta" abaixo para criar uma manualmente.',
      'accounts.plainTitle': 'Contas (geralmente nada a fazer)',
      'accounts.plainExplain': 'As chaves de API já configuradas no DSH são usadas automaticamente (p. ex. OpenCode Go, Xiaomi). Você não precisa informar nenhuma chave aqui.',
      'accounts.plainCount': '{n} conta(s) no pool ativo (rotas configuradas no DSH + contas derivadas das cadeias).',
      'accounts.countLoading': 'Lendo o pool de contas…',
      'accounts.countEmpty': 'Nenhuma chave de API configurada no DSH — adicione uma primeiro nas configurações do DSH.',
      'accounts.healthDisabled': 'A camada de saúde está desativada — nenhum estado de conta é exibido aqui; as contas configuradas não são afetadas.',
      'chains.errNoModel': 'Modelo #{n} não tem modelo selecionado — salvamento cancelado.',
      'chains.errEmptyHop': 'Etapa {step} do modelo #{n} está incompleta (falta provedor ou modelo) — salvamento cancelado.',
      'chains.errBlocked': '{n} cadeia(s) estão incompletas (veja os avisos vermelhos) — nada foi salvo. Corrija e salve novamente.',
      'chains.clearCustom': 'Limpar cadeias personalizadas (voltar à descoberta automática)',
      'chains.clearConfirm': 'Tem certeza?',
      'chains.clearHint': 'Limpar devolve ao roteamento a descoberta automática dos seus modelos configurados.',
      'chains.hintShort': 'Nenhuma cadeia configurada — a ordem padrão integrada é usada; limpar restaura a descoberta automática.',
      'chains.otherGroups': 'Outras cadeias ({n})',
      'chains.cleared': 'Cadeias personalizadas limpas — a descoberta automática está ativa novamente (sem reinício)',
      'chains.generateAll': 'Gerar ordem com todos os modelos',
      'chains.generateConfirm': 'Substituir a ordem atual?',
      'chains.generateHint': 'Reconstrói esta cadeia com todos os modelos de “Posições de modelo” ({n}): ordenados por provedor e depois por id, sem duplicatas. Continua um rascunho — clique em Salvar para aplicar.',
      'chains.generateCount': 'Substituirá esta cadeia por {n} modelos das posições',
      'chains.generateDisabled': 'As posições de modelo não estão disponíveis (Host não pronto ou versão não suportada), então a geração está desativada. Adicione etapas manualmente.',
      'chains.generateLoading': 'Lendo posições de modelo…',
      'chains.searchPlaceholder': 'Pesquisar modelos',
      'chains.dragHint': 'Arraste para reordenar',
      'chains.moveUp': 'Mover para cima',
      'chains.moveDown': 'Mover para baixo',
      'chains.selectHop': 'Selecionar etapa {n}',
      'chains.selectClear': 'Limpar seleção',
      'chains.deleteSelected': 'Excluir selecionados ({n})',
      'chains.confirmDeleteSelected': 'Excluir estas {n} etapas?',
      'chains.batchAdd': 'Adicionar em lote ({n})',
      'chains.batchSelectAll': 'Selecionar tudo',
      'chains.batchClear': 'Limpar',
      'chains.batchAddConfirm': 'Adicionar {n} etapa(s)',
      'chains.batchEmpty': 'Nenhum modelo corresponde — tente outro termo.',
      'accounts.errNoProvider': 'Conta "{name}" não tem provedor selecionado — salvamento cancelado.',
      'accounts.errNoName': 'Conta #{n} não tem nome — salvamento cancelado (exclua a linha se não a desejar).', 'accounts.errNoModels': 'Selecione pelo menos um modelo — salvamento cancelado.',
      'accounts.errBlocked': '{n} conta(s) estão incompletas (veja os avisos vermelhos) — nada foi salvo. Corrija e salve novamente.',
      'ranking.title': 'Classificação', 'ranking.enabled': 'Ativar classificação',
      'ranking.enabledHelp': 'Desmarcado = desativado; nunca definido = ativado por padrão (a marcação reflete o padrão do Host). Desativado mantém o comportamento antigo: rota primeiro, depois menos usado.',
      'ranking.strategy': 'Estratégia',
      'ranking.tierDirection': 'Direção dos níveis', 'ranking.tierDirectionHelp': 'high = níveis superiores primeiro; low = consumir reservas primeiro.',
      'ranking.respectHopRoute': 'Preferir rota por etapa', 'ranking.priorityMode': 'Modo de prioridade',
      'ranking.priorityHelp': 'Atenção: menor número de prioridade vence — ao contrário do nível (em que o maior vence).',
      'ranking.probeEnabled': 'Sondar novos modelos automaticamente (ativado por padrão)', 'ranking.probeEnabledHelp': 'Ativado por padrão: novos modelos recebem uma requisição mínima para detectar se são gratuitos (gratuito = custo 0, pago ≤ 1 token, cache de 7 dias). Desative para não participar.',
      'routing.title': 'Roteamento inteligente em duas camadas', 'routing.intro': 'Estas são suas configurações de roteamento salvas. Salvar aplica imediatamente — sem reinício.',
      'routing.enabled': 'Ativar roteamento em duas camadas', 'routing.enabledHelp': 'Desmarcado = desativado; nunca definido = ativado por padrão (a marcação reflete o padrão do Host). As estratégias são neutras e de peso igual — sem viés para custo ou velocidade.',
      'routing.strategy': 'Estilo de roteamento',
      'routing.position': 'Posição do modelo', 'routing.positionHelp': 'Explicação somente leitura, não é uma tabela editável.',
      'routing.positionExplain': 'A posição de cada modelo é derivada automaticamente de suas capacidades (raciocínio, visão, contexto longo) e usada pelo roteamento em duas camadas; não é preciso preenchê-la manualmente.',
      'routing.rulesTitle': 'Como as tarefas são reconhecidas (somente leitura)',
      'routing.rule.image': 'Com imagens', 'routing.rule.multimodal': 'Nível multimodal',
      'routing.rule.tool': 'Precisa de ferramentas', 'routing.rule.toolKind': 'Nível de ferramentas',
      'routing.rule.reason': 'Precisa de raciocínio', 'routing.rule.reasoning': 'Nível de raciocínio profundo',
      'routing.rule.long': 'Conteúdo muito longo', 'routing.rule.longctx': 'Nível de contexto longo',
      'routing.posTitle': 'Posições por modelo (leitura real do Host)',
      'routing.posCol.model': 'Modelo', 'routing.posCol.group': 'Grupo de rota',
      'routing.posCol.tags': 'Etiquetas de posição', 'routing.posCol.source': 'Origem',
      'routing.posLoading': 'Lendo posições por modelo…',
      'routing.posUnavailable': 'Posições por modelo não confirmadas: dados do Host indisponíveis (versão não suportada ou falha de leitura). Nenhum dado inventado é exibido.',
      'routing.posUnconfirmed': 'Não confirmado',
      'routing.source.auto': 'Derivado automaticamente', 'routing.source.user': 'Manual', 'routing.source.mixed': 'Misto',
      'routing.tag.reasoning': 'Raciocínio', 'routing.tag.multimodal': 'Multimodal',
      'routing.tag.tool': 'Ferramenta', 'routing.tag.longctx': 'Contexto longo', 'routing.tag.general': 'Geral',
      'cost.title': 'Custos e saúde',
      'cost.plainExplain': 'Os gastos vêm do registro real do Host — nenhum número inventado.',
      'cost.detailLoading': 'Carregando detalhes…',
      'cost.detailTitle': 'Detalhe por chamada ({n} registros, mais recentes primeiro)',
      'cost.expandAll': 'Mostrar todas as {n} chamadas',
      'cost.overviewTitle': 'Visão geral',
      'cost.overviewLine': '{total} · {n} chamadas · economizados {savings}',
      'cost.statTotal': 'Gasto total',
      'cost.statFreeRatio': 'Proporção gratuita',
       'cost.statHealthAccounts': 'Contas disponíveis',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Último sucesso: {time}',
      'cost.statReadFailed': 'Falha na leitura: {reason}',
      'cost.refreshing': 'Atualizando…',
      'cost.statHealthDisabled': 'Camada de saúde desativada',
      'cost.statHealthNoChannel': 'Canal de saúde indisponível',
      'cost.statHealthEmpty': 'Sem dados de conta',
      'cost.loading': 'Lendo gastos…', 'cost.loadFailed': 'Não foi possível ler os gastos: {reason}',
      'cost.detailBlock': 'Dados detalhados ({n} registros)',
      'cost.detailNone': 'Nenhuma chamada registrada ainda',
      'cost.detailFailed': 'Não foi possível ler as linhas de detalhe: {reason}',
      'cost.ok': 'OK', 'cost.failed': 'Falhou',
      'cost.prevPage': 'Anterior', 'cost.nextPage': 'Próxima',
      'cost.timelineTitle': 'Linha do tempo (por dia, altura da barra = chamadas)',
      'cost.byModelTitle': 'Por modelo (chamadas + custo acumulado)',
      'cost.byModelValue': '{calls} chamadas · ' + String.fromCharCode(36) + '{cost}',
      'cost.savingsTitle': 'Registro de economias (estimativa)',
      'cost.savingsNotice': 'Apenas uma estimativa — derivada de preços públicos comparáveis ou de linhas pagas, não é uma fatura. Quando não há preço comparável, a indicação é "sem preço comparável", em vez de inventar 0.',
      'cost.savingsModel': '{model} — chamadas gratuitas ao preço pago',
      'cost.savingsValue': '~{usd} (estimado)',
      'cost.noComparable': 'Sem preço comparável',
      'health.title': 'Saúde das contas / resfriamento', 'health.id': 'Conta', 'health.provider': 'Rota',
      'health.accountSummary': 'Contas {n} · em resfriamento {k}', 'health.routeSummary': 'Rotas {m} · degradadas {j}',
      'health.accountModels': 'Modelos: {models}', 'health.accountRemain': 'Resfriamento restante {remain}',
      'health.health': 'Saúde', 'health.coolReason': 'Motivo do resfriamento', 'health.usage': 'Tentativas', 'health.empty': 'Ainda sem dados.',
      'health.plainExplain': 'Dados do registro em tempo real; zero amostras exibem "Ainda sem dados" — nunca um falso verde.',
      'health.loading': 'Lendo o estado das contas…',
      'health.noChannel': 'A página de configurações ainda não tem um canal para o estado das contas; por isso o estado real não pode ser exibido (o Host pode já ter registros). O diagnóstico abaixo ajuda a localizá-lo.',
      'health.disabledExplain': 'A camada de saúde está desativada: health:false, health.enabled:false ou ranking.health.enabled:false é suficiente. Enquanto desativada, nenhuma avaliação é feita — isso é dito explicitamente aqui, em vez de fingir que tudo está bem.',
      'health.state': 'Estado', 'health.stateUnknown': 'Ainda sem dados', 'health.stateActive': 'Saudável',
      'health.stateCooling': 'Em resfriamento', 'health.stateHalfOpen': 'Meio aberto, aguardando verificação', 'health.streak': 'Sequência de falhas', 'health.samples': 'Sucessos / falhas',
      'health.implicit': '(derivado automaticamente)', 'health.model': 'Modelo', 'health.tier': 'Nível de cobrança',
      'health.billing': 'Preços', 'health.billingHint': 'Os rótulos de gratuito são medidos / declarados / não testados; zero amostras exibem "Ainda sem dados" e sinais fracos nunca são apresentados como confirmados.',
      'health.freeDeclared': 'Declarado gratuito (multiplicador 0)',
      'health.freeWeak': 'Possivelmente gratuito (não testado)', 'health.freeNone': 'Ainda sem dados',
      'health.confidence': 'Confiança',
      'health.snapshotAt': 'Instantâneo {time}', 'health.refresh': 'Ler novamente',
      'health.refreshing': 'Lendo…', 'health.noSamples': 'Ainda sem amostras',
      'health.confHigh': 'Alta', 'health.confMedium': 'Média', 'health.confLow': 'Baixa', 'health.confUnknown': 'Desconhecida',
      'health.lastSeen': 'Último sucesso {ok} · última falha {fail}', 'health.never': 'nenhuma',
      'health.soon': 'expirando em breve',
      'health.durationHour': '{h} h {m} min', 'health.durationMinute': '{m} min {s} s',
      'health.durationSecond': '{s} s',
      'health.tierFree': 'Gratuito', 'health.tierMetered': 'Por uso', 'health.tierUnknown': 'Desconhecido',
      'health.healthHealthy': 'Saudável', 'health.healthDegraded': 'Degradado',
      'health.healthDeprecated': 'Obsoleto', 'health.healthUnknown': 'Ainda sem dados',
      'error.saveFailed': 'Falha ao salvar, tente novamente.',
      // CF-2/BX2: conversation cost-pill config labels + first-screen settings card.
      'costPill.cardTitle': 'Exibição de custos na conversa', 'costPill.cardHelp': 'Ative a exibição e veja a estimativa ao lado do campo de entrada na conversa. Limpar as estatísticas apenas redefine o marcador de início; o registro completo é mantido. Sem reinício.',
      'modelPicker.title': 'Seletor de modelo da conversa', 'modelPicker.hideOthers': 'Mostrar apenas o provedor Smart', 'modelPicker.hideOthersHelp': 'Ativado, o campo de entrada e a janela /model listam apenas modelos Smart. Os demais provedores continuam configurados e participando do roteamento e do custo. Desativado por padrão.',
      'costPill.enabled': 'Mostrar total estimado', 'costPill.enabledHelp': 'Desativado por padrão; após ativar, veja o total acumulado ao lado da entrada (posição configurável abaixo).',
      'costPill.position': 'Posição de exibição', 'costPill.positionHelp': 'Slot da conversa para o indicador; compacto à direita da entrada por padrão.',
      'costPill.pos.conversation.input.right': 'À direita da entrada (compacto)', 'costPill.pos.conversation.session.header.utilities': 'Utilitários do cabeçalho da sessão', 'costPill.pos.conversation.input.dock': 'Área de entrada (largura total)',
      'costPill.refreshMs': 'Intervalo de atualização automática (ms)', 'costPill.refreshMsHelp': 'Padrão 60000 ms; informe 0 para desativar a atualização automática. A atualização manual continua disponível. Mínimo válido: 1000 ms.', 'costPill.refreshInvalid': 'Informe 0 ou pelo menos 1000 ms.',
      'costPill.monitor': 'Monitoramento', 'costPill.autoRefresh': 'Atualização automática', 'costPill.refreshNow': 'Atualizar agora', 'costPill.compactHint': 'Clique para ver detalhes e atualizar',
      'costPill.since': 'Início das estatísticas: {since}', 'costPill.noSince': 'Início das estatísticas: histórico completo',
      'statsReset.title': 'Recuperar dados de estatísticas', 'statsReset.help': 'Recupera apenas o espaço das estatísticas; roteamento, capacidades e saúde intactos.', 'statsReset.preview': 'Ver fragmentos arquiváveis', 'statsReset.cacheOnly': 'Apenas limpar caches', 'statsReset.previewLine': '{files} fragmento(s), cerca de {bytes} bytes, retenção {floor} dia(s)', 'statsReset.doneLine': '{files} arquivo(s) processados, {bytes} bytes liberados', 'statsReset.failedLine': 'Recuperação incompleta: {error}', 'statsReset.confirm': 'Confirmar recuperação', 'statsReset.impact': 'Cada arquivo é verificado primeiro; falhas nunca afetam requisições em andamento.',
      'costPill.clear': 'Reiniciar estatísticas agora', 'costPill.clearConfirm': 'Isso apenas define um novo marcador de início; o registro de custos nunca é apagado. Continuar?',
      'costPill.cleared': 'Novo início das estatísticas: {since}',
      'costPill.clearNote': 'Isso apenas redefine o marcador de início da exibição. O registro completo é mantido e as evidências de saúde não são afetadas.',
      'costPill.error': 'Não foi possível ler ou atualizar as estatísticas. Tente novamente em instantes.',
      'tab.overview': 'Visão geral',
      'tab.routing': 'Roteamento',
      'tab.cost': 'Custo',
      'detail.group.ranking': 'Estratégia de classificação',
      'detail.group.routing': 'Roteamento em duas camadas',
      'detail.group.chains': 'Cadeias de fallback',
      'detail.group.accounts': 'Contas e classificação',
      'detail.group.advanced': 'Parâmetros avançados',
      'overview.layerModels': 'Modelos detectados e sondagem',
      'overview.layerPill': 'Exibição de custo no chat',
      'routing.layerChains': 'Editor da cadeia de fallback',
      'routing.layerAccounts': 'Contas e detalhes de faturamento',
      'routing.layerAdvanced': 'Parâmetros avançados e posicionamento de modelos',
      'routing.summaryAuto': 'Recomendado automaticamente · usando a cadeia de fallback integrada',
      'routing.summaryCustom': 'Cadeia de fallback personalizada · sua configuração está ativa',
      'routing.editChains': 'Editar cadeia de fallback',
      'routing.summaryReadFailed': 'Falha de leitura · roteamento atual não confirmado',
      'routing.summaryDiscovering': 'Descoberta automática · confirmando a cadeia de fallback',
      'cost.layerDetail': 'Dados detalhados',
      'cost.layerHealth': 'Saúde das contas e faturamento',
      'ranking.w.cost': 'Custo',
      'ranking.w.speed': 'Velocidade',
      'ranking.w.tier': 'Nível',
      'ranking.w.load': 'Carga',
      'hopDim.latency': 'Latência', 'hopDim.output': 'Velocidade de saída', 'hopDim.reliability': 'Confiabilidade', 'hopDim.cost': 'Custo',
      'hopDim.cacheHit': 'Acertos de cache', 'hopDim.capability': 'Capacidade', 'hopDim.recovery': 'Recuperação de cota', 'hopDim.quotaPace': 'Ritmo da cota',
      'hopDim.stability': 'Estabilidade', 'hopDim.errorMix': 'Mistura de erros', 'hopDim.freshness': 'Frescor', 'hopDim.trend': 'Tendência recente',
      'ranking.hopWeights': 'Pesos de pontuação de hop (12 dimensões)',
      'ranking.hopWeightsHelp': 'Estes pesos ajustam a pontuação de hop; os quatro acima ordenam as contas. São independentes. Sem definição segue o preset de estratégia; ao mover um controle grava-se um vetor próprio (o Host normaliza).',
      'ranking.hopWeightsReset': 'Restaurar preset de estratégia',
      'cost.col.time': 'Horário',
      'cost.col.model': 'Modelo',
      'cost.col.tokens': 'Tokens',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Custo',
      'cost.col.status': 'Status',
      'health.freeMeasured': 'Gratuito medido', 'health.paidMeasured': 'Medido: cobrado',
      'health.freeMeasuredPrice': 'Gratuito medido (tabela de preços)',
      'health.freeMeasuredProbe': 'Gratuito medido (sonda)',
      'health.freeMeasuredBilling': 'Gratuito medido (faturamento)',
      'health.freeMeasuredLedger': 'Gratuito medido (razão)',
      'action.reset': 'Redefinir', 'account.generateAll': 'Gerar tudo',
    }
const ru = {
      nav: 'Умный провайдер',
      'pure.back': 'Назад к обзору', 'pure.choices': 'Интеллект', 'pure.stats': 'Расходы',
      'pure.detail': 'Все настройки', 'pure.starting': 'Изучаем ваши модели…',
      'pure.mountWait': 'Подключение к сервису данных…', 'pure.mountFail': 'Сервис данных недоступен', 'pure.dataError': 'Не удалось прочитать данные',
      'pure.stateReady': '{accounts} аккаунтов готовы', 'pure.stateCooling': '{accounts} аккаунтов · {cooling} на восстановлении',
      'pure.loading': 'Читаем журнал…', 'pure.callsLine': '{calls} вызовов · {free}% бесплатно', 'pure.since': 'с {day}', 'pure.statsDetail': 'Детали статистики', 'pure.providerBreakdown': 'По провайдерам', 'pure.calls': 'Вызовы', 'pure.avgPrice': 'Средняя цена', 'pure.free': 'Бесплатно', 'pure.paid': 'Платно', 'pure.failed': 'Ошибки', 'pure.status': 'Статус', 'pure.noRows': 'Данных пока нет', 'pure.cooldown': 'Восстановление', 'pure.lastOk': 'Последний успех', 'pure.detailLoading': 'Загружаем детали…', 'pure.model': 'Модель',
      'action.save': 'Сохранить',
      'action.saved': 'Сохранено — применяется сразу, без перезапуска',
      'action.refresh': 'Обновить',
      'action.retry': 'Повторить',
      'action.confirmDelete': 'Подтвердить удаление?',
      'card.unsaved': '● Не сохранено',
      'diag.title': 'Диагностика (свёрнута по умолчанию, раскрывается только при ошибках)',
      'tab.unsavedGuard': 'У вас есть несохранённые изменения — всё равно переключить?',
      'tab.switchAnyway': 'Переключить (отменить изменения)', 'tab.stayHere': 'Остаться здесь',
      'tab.stayHere': 'Остаться на этой странице',
      'status.yes': 'Да',
      'status.no': 'Нет',
      'advanced.title': '⚙ Подробные настройки (настраивайте здесь — только списки и кнопки, без кода)',
      'action.addChain': '+ Добавить группу моделей',
'action.delete': 'Удалить',
      'action.addHop': '+ Добавить резерв',
      'action.addAccount': '+ Добавить аккаунт',
      'chains.modelLabel': 'Эта модель:',
      'field.accountName': 'Название:',
      'field.accountNamePh': 'Дайте название, например Основной',
      'field.provider': 'Провайдер:',
      'field.credential': 'Какой ключ использовать:',
      'field.credentialPh': 'Пусто = использовать ваш вошедший аккаунт DSH; или введите новое имя ссылки',
      'field.models': 'Доступные модели:',
      'field.tier': 'Важность:',
      'field.model': 'Модель:',
      'cost.estimated': 'Оценочная стоимость',
      'cost.records': 'Записи',
      'cost.savings': 'Экономия',
      'tier.premium': 'Основной (использовать первым)',
      'tier.standard': 'Стандартный',
      'tier.backup': 'Резервный (использовать последним)',
      'account.detailsTitle': 'Детали тарификации и уровня (необязательно)',
      'account.speedTier': 'Скорость ответа',
      'account.speedTierHelp': 'Быстрый = предпочтительнее при равных оценках. Влияет только на ранжирование — не является утверждением о возможностях.',
      'account.speedFast': 'Быстрый',
      'account.speedNormal': 'Обычный',
      'account.speedSlow': 'Медленный',
      'account.priceTier': 'Ценовой уровень (резервный вариант)',
      'account.priceTierHelp': 'Используется только когда в таблице цен нет записи для этого маршрута и не задана цена за единицу.',
      'account.priceFree': 'Бесплатно',
      'account.priceLow': 'Дешёвый',
      'account.priceMid': 'Средний',
      'account.priceHigh': 'Дорогой',
      'account.costModel': 'Способ тарификации',
      'account.costModelHelp': 'По токенам = плата за токен; Подписка = стоимость по квоте; Бесплатно = стоимость считается равной 0.',
      'account.costMetered': 'По токенам',
      'account.costSubscription': 'Подписка (квота)',
      'account.costFree': 'Бесплатно',
      'account.quotaCost': 'Стоимость квоты',
      'account.quotaCostHelp': '0–1: насколько одна единица квоты дороже цены по токенам. Меньшие значения идут первыми.',
      'account.priceMultiplier': 'Множитель цены (0 = бесплатно)',
      'account.enabled': 'Аккаунт включён', 'account.enabledHelp': 'Отключённые аккаунты остаются видимыми, но исключаются из маршрутизации.',
      'account.priceMultiplierHelp': 'Пусто = 1 по умолчанию; 0 = бесплатный аккаунт; 0,8 = скидка 20 %. Принимаются только числа ≥ 0; некорректные значения заменяются на 1.',
      'account.priceMultiplierPh': 'по умолчанию 1',
      'account.priceMultiplierInvalid': 'Множитель цены «{value}» некорректен — сохранено как 1 (только числа ≥ 0).',
      'account.priority': 'Приоритет',
      'account.priorityHelp': 'Меньшее число важнее (0 — наивысший); в режиме hard это жёсткий слой поверх общего балла (включая уровень), а не только порядок внутри уровня.',
      'account.poolStrategy': 'Стратегия пула (один провайдер, несколько аккаунтов)',
      'account.poolStrategyHelp': 'Действует только при нескольких аккаунтах одного провайдера: Как глобально = порядок выше; Ротация = по использованию; Основной/резерв = по приоритету этого аккаунта; Цена-качество = оценка «сначала цена» (для подписок через quotaCost).',
      'account.poolFollowGlobal': 'Как глобально (по умолчанию)', 'account.poolAuto': 'AUTO (лучший глобально)',
      'account.poolRotate': 'Ротация', 'account.poolFailover': 'Основной/резерв', 'account.poolCostPerf': 'Цена-качество',
      'account.modelSearch': 'Поиск моделей…',
      'account.freeOnly': 'Только бесплатные',
      'account.selectedCount': 'Выбрано: {n}',
      'account.selectAll': 'Выбрать все',
      'account.clear': 'Очистить',
      'account.moreModels': 'Ещё {n} скрыто — используйте поиск выше',
      'ranking.tierHigh': 'Предпочитать аккаунты более высокого уровня',
      'ranking.tierLow': 'Сначала расходовать резервные аккаунты',
      'ranking.priorityHard': 'Строгий порядок (сначала высокий уровень)',
      'ranking.prioritySoft': 'Только как дополнительный критерий',
      'hero.configured': 'Умная маршрутизация использует вашу сохранённую настройку',
      'hero.configuredExplain': 'Выбор в стиле «{strategy}» — автоматическое переключение при отказе модели.',
      'hero.defaultTitle': 'Умная маршрутизация использует встроенный сбалансированный режим по умолчанию',
      'hero.defaultExplain': 'Вы ещё не выбрали стратегию, поэтому действует встроенный сбалансированный режим: кандидаты выбираются по задаче, затем балансируются между собой. Нажмите кнопку, чтобы переключиться.',
      'pi.available': 'Модели, уже настроенные вами в DSH',
      'pi.availableN': 'Распознано моделей ({models} моделей / {providers} провайдеров)',
      'pi.diagnostics': 'Диагностика (самопроверка и результаты зондирования)',
      'overview.healthLoading': 'Чтение состояния аккаунтов…',
      'overview.healthNoChannel': 'Состояние аккаунтов недоступно (нет канала данных) — откройте «Расходы и состояние» для диагностики',
      'overview.healthDisabled': 'Слой здоровья отключён — он не используется при маршрутизации; включите его в «Расходы и состояние».',
      'overview.healthLine': '{accounts} аккаунтов · {cooling} на охлаждении — открыть состояние аккаунтов',
      'overview.healthRetry': 'Повторить', 'overview.errorLastOk': 'Последний успех: {time}', 'overview.defaultEffortLine': 'Сила по умолчанию: {name}', 'overview.change': 'Изменить',
      'overview.factLine': '{chains} цепочек · {accounts} аккаунтов · {strategy}',
      'status.builtinDefault': 'встроенный сбалансированный режим', 'status.autoDiscovery': 'автообнаружение',
      'star.link': 'Поставить звезду на GitHub',
      'pi.loading': 'Чтение ваших настроенных моделей…',
      'pi.empty': 'Настроенные модели пока не найдены — добавьте одну в «Настройки → Модели».',
      'pi.providers': 'Провайдеры',
      'pi.models': 'Доступные модели',
      'pi.providerNames': 'Найдено: {names}',
      'pi.smartTag': 'Smart Gateway (умная маршрутизация, не отдельный провайдер моделей)',
      'pi.maybeFree': 'Возможно бесплатные модели (широкий поиск — лучше включить лишнее, чем упустить):',
      'pi.freeCount': '{n} возможно бесплатных',
      'pi.probeBtn': 'Повторно проверить эти модели (автопроверка уже выполнялась; принудительное обновление)',
      'pi.noMaybeFree': 'Возможно бесплатные модели не найдены',
      'pi.otherModels': 'Другие зарегистрированные модели ({n}) — разверните для просмотра',
      'pi.availableTag': 'доступна (проверено)',
      'pi.unknownTag': 'тарификация не подтверждена',
      'pi.freeConfirmedTag': 'бесплатно подтверждено',
      'pi.freePossibleTag': 'возможно бесплатно (не проверено)',
      'pi.freeModelsHint': 'Статус основан на реальном использовании: «доступна» только при sufficient числе успешных вызовов, иначе «тарификация не подтверждена» (не «недоступна»). Все записи остаются в списке независимо от статуса.',
      'pi.otherProvidersHint': 'Бесплатные модели и доступность от Trae / Qoder / WorkBuddy и других плагинов управляются этими плагинами, здесь они не отмечаются.',
      'preset.pick': 'Как выбирать? Нажмите один вариант (можно изменить в любой момент)',
      'preset.balanced': '⚖ Сбалансированный',
      'preset.balancedSub': 'Надёжно и экономно — подходит большинству пользователей',
      'preset.cost': '💰 Экономить',
      'preset.costSub': 'Предпочитать самые дешёвые модели',
      'preset.speed': '⚡ Быстрее',
      'preset.speedSub': 'Предпочитать самые быстрые модели',
      'preset.legacy': '🧩 Совместимый', 'preset.legacySub': 'Сохранить прежнее поведение и исходную логику',
      'preset.applying': 'Сохранение вашего выбора…',
      'preset.applied': 'Переключено на «{name}» — применяется сразу',
      'virtualModel.balanced': 'Сбалансированный', 'virtualModel.cost': 'Экономичный',
      'virtualModel.speed': 'Эффективный', 'virtualModel.smart': 'Интеллектуальный',
      'strategy.legacy.label': 'Режим совместимости', 'strategy.legacy.desc': 'Сохраняет прежнее поведение: маршрут первым + реже всего.',
      'strategy.balanced.label': 'Сбалансированный', 'strategy.balanced.desc': 'Равновесие всех факторов, без уклона в дешевизну или скорость.',
      'strategy.costFirst.label': 'Сначала стоимость', 'strategy.costFirst.desc': 'Долгие задачи, пакеты, фон.',
      'strategy.speedFirst.label': 'Сначала скорость', 'strategy.speedFirst.desc': 'Интерактивные запросы с низкой задержкой.',
      'strategy.tierFirst.label': 'Сначала уровень', 'strategy.tierFirst.desc': 'Сначала высокий уровень; при направлении low сначала резервы.',
      'strategy.custom.label': 'Свой', 'strategy.custom.desc': 'Свои веса.',
      'routingPreset.balanced.label': 'Сбалансированный', 'routingPreset.balanced.desc': 'Автоматически выбирает подходящий уровень модели.',
      'routingPreset.costFirst.label': 'Экономнее', 'routingPreset.costFirst.desc': 'Предпочитает дешёвые модели для долгих задач.',
      'routingPreset.speedFirst.label': 'Быстрее', 'routingPreset.speedFirst.desc': 'Предпочитает быстрые модели для повседневного чата.',
      'routingPreset.reasoningFirst.label': 'Сначала рассуждение', 'routingPreset.reasoningFirst.desc': 'Предпочитает модели, хорошо рассуждающие.',
      'routingPreset.longctxFirst.label': 'Сначала длинный контекст', 'routingPreset.longctxFirst.desc': 'Предпочитает большие окна для очень длинных входов.',
      'routingPreset.visionFirst.label': 'Сначала изображения', 'routingPreset.visionFirst.desc': 'Предпочитает мультимодальные модели при картинках.',
      'routingPreset.legacy.label': 'Прежнее поведение', 'routingPreset.legacy.desc': 'Старый порядок: маршрут первым + реже всего.',
      'routingPreset.custom.label': 'Свой', 'routingPreset.custom.desc': 'Самостоятельно задать правила уровней (продвинутое).',
      'costPill.noChannel': 'Канал статистики недоступен (statsSince не подключён) — возможно, плагин загружен не полностью.',
      'costPill.refreshed': 'Обновлено', 'costPill.refreshing': 'Обновление…',
      'advancedParams.title': 'Дополнительные параметры',
      'advancedParams.help': 'Применяется сразу, без перезапуска; оставьте пустым для значения по умолчанию.',
      'advancedParams.timeoutLabel': 'Тайм-аут попытки (мс)',
      'advancedParams.timeoutHelp': 'Сколько может ждать одна попытка; тайм-аут считается сбоем провайдера и передаётся следующей модели.',
      'advancedParams.timeoutPh': '30000',
      'advancedParams.attemptsLabel': 'Предел резервных попыток',
      'advancedParams.attemptsHelp': 'Сколько найденных маршрутов можно попробовать после цепочки; 1–500, с ограничением по краям.',
      'advancedParams.attemptsPh': '32',
      'advancedParams.budgetLabel': 'Бюджет времени резерва (мс)',
      'advancedParams.budgetHelp': 'Общее время с начала резервного раунда; не менее 1000 мс.',
      'advancedParams.budgetPh': '60000',
      'advancedParams.costDirLabel': 'Каталог журнала',
      'advancedParams.costDirHelp': 'Где лежит cost.jsonl; оставьте пустым для каталога по умолчанию.',
      'advancedParams.costDirPh': 'По умолчанию ~/.dsh/smart-provider',
      'advancedParams.costEnabledLabel': 'Включить учёт расходов',
      'advancedParams.costEnabledHelp': 'Если выключено, строки расходов не пишутся; по умолчанию включено.',
      'advancedParams.saved': 'Сохранено — действует сразу',
      'advancedParams.saveFailed': 'Не удалось сохранить, повторите',
      'virtualEffort.auto': 'Авто', 'virtualEffort.off': 'Выключено', 'virtualEffort.low': 'Низкий',
      'virtualEffort.medium': 'Средний', 'virtualEffort.high': 'Высокий', 'virtualEffort.max': 'Максимальный',
      'defaultEffort.title': 'Уровень рассуждений виртуальной модели', 'defaultEffort.label': 'Уровень по умолчанию',
      'defaultEffort.autoOption': 'Авто (Рекомендуется)', 'defaultEffort.help': 'Рекомендуется: оставить Авто, чтобы система динамически выбирала уровень по виртуальной модели и содержимому задачи. Ручные уровни (Выключено/Низкий/Средний/Высокий/Максимальный) остаются доступными, но переопределяют автоматический выбор.',
      'chains.cardTitle': 'Цепочки (порядок резервирования моделей)',
      'chains.discoveryTitle': 'Найденные модели', 'chains.discoveryExplain': 'Модели находятся и сортируются автоматически. Снимите флажок, чтобы исключить модель.', 'chains.discoveryLoading': 'Чтение каталога моделей…', 'chains.discoveryUnavailable': 'Каталог моделей сейчас недоступен; ничего не выдумано.', 'chains.discoveryEmpty': 'Пока не найдено ни одной пригодной модели.', 'chains.discoveryCount': 'Найдено моделей: {n}', 'chains.modelToggle': 'Включить модель {model}', 'chains.resetAll': 'Включить всё заново', 'chains.resetDone': 'Сброшено: все найденные модели снова включены', 'chains.legacyNotice': 'Настроена старая ручная цепочка; сохранение или сброс переключит на автообнаружение.',
            'chains.biasHint': 'Смещение по стоимости/скорости задаётся стратегией ранжирования в разделе «Пул аккаунтов + выбор» выше; здесь указывается только порядок резервирования.',
      'chains.plainTitle': 'Порядок резервирования моделей',
      'chains.plainExplain': 'Умная маршрутизация пробует их по порядку: сверху вниз, автоматически переключаясь при отказе. Это модели, уже настроенные вами в DSH — ничего дополнительно настраивать не нужно.',
      'accounts.cardTitle': 'Аккаунты и ранжирование',
      'accounts.countError': 'Не удалось прочитать число аккаунтов: {reason}',
      'accounts.addGuide': 'Используйте «+ Добавить аккаунт» ниже, чтобы добавить аккаунт вручную.',
      'accounts.plainTitle': 'Аккаунты (обычно ничего делать не нужно)',
      'accounts.plainExplain': 'Автоматически используются API-ключи, уже настроенные вами в DSH (например, OpenCode Go, Xiaomi). Здесь не нужно вводить ключи.',
      'accounts.plainCount': '{n} аккаунтов в активном пуле (маршруты из DSH + аккаунты, производные от цепочек).',
      'accounts.countLoading': 'Чтение пула аккаунтов…',
      'accounts.countEmpty': 'В DSH ещё не настроены API-ключи — сначала добавьте один в настройках DSH.',
      'accounts.healthDisabled': 'Слой здоровья отключён — состояние аккаунтов здесь не показывается; настроенные аккаунты не затронуты.',
      'chains.errNoModel': 'У модели №{n} не выбрана модель — сохранение отменено.',
      'chains.errEmptyHop': 'У модели №{n} шаг {step} не имеет провайдера или модели — сохранение отменено.',
      'chains.errBlocked': '{n} цепочек неполные (см. красные примечания) — ничего не сохранено. Исправьте их и сохраните снова.',
      'chains.clearCustom': 'Очистить пользовательские цепочки (вернуться к автообнаружению)',
      'chains.clearConfirm': 'Действительно очистить?',
      'chains.clearHint': 'Очистка возвращает маршрутизацию к автоматическому обнаружению ваших настроенных моделей.',
      'chains.hintShort': 'Цепочки не настроены — используется встроенный порядок по умолчанию; очистка восстанавливает автообнаружение.',
      'chains.otherGroups': 'Другие цепочки ({n})',
      'chains.cleared': 'Пользовательские цепочки очищены — автообнаружение снова активно (без перезапуска)',
      'chains.generateAll': 'Построить порядок по всем моделям',
      'chains.generateConfirm': 'Заменить текущий порядок?',
      'chains.generateHint': 'Пересобирает эту цепочку из всех моделей в «Позициях моделей» ({n}): сортировка по провайдеру, затем по id, дубликаты удаляются. Это по-прежнему черновик — нажмите «Сохранить».',
      'chains.generateCount': 'Заменит цепочку на {n} моделей из позиций',
      'chains.generateDisabled': 'Позиции моделей недоступны (хост не готов или версия не поддерживается), поэтому построение отключено. Добавьте шаги вручную.',
      'chains.generateLoading': 'Чтение позиций моделей…',
      'chains.searchPlaceholder': 'Поиск моделей',
      'chains.dragHint': 'Перетащите, чтобы изменить порядок',
      'chains.moveUp': 'Вверх',
      'chains.moveDown': 'Вниз',
      'chains.selectHop': 'Выбрать шаг {n}',
      'chains.selectClear': 'Снять выделение',
      'chains.deleteSelected': 'Удалить выбранные ({n})',
      'chains.confirmDeleteSelected': 'Удалить эти шаги ({n})?',
      'chains.batchAdd': 'Массовое добавление ({n})',
      'chains.batchSelectAll': 'Выбрать все',
      'chains.batchClear': 'Очистить',
      'chains.batchAddConfirm': 'Добавить шагов: {n}',
      'chains.batchEmpty': 'Нет подходящих моделей — попробуйте другой запрос.',
      'accounts.errNoProvider': 'У аккаунта «{name}» не выбран провайдер — сохранение отменено.',
      'accounts.errNoName': 'У аккаунта №{n} нет названия — сохранение отменено (удалите строку, если она не нужна).', 'accounts.errNoModels': 'Выберите хотя бы одну модель — сохранение отменено.',
      'accounts.errBlocked': '{n} аккаунтов неполные (см. красные примечания) — ничего не сохранено. Исправьте их и сохраните снова.',
      'ranking.title': 'Ранжирование',
      'ranking.enabled': 'Включить ранжирование',
      'ranking.enabledHelp': 'Снято = выключено; если значение никогда не задавалось, включено по умолчанию (состояние флажка отражает значение по умолчанию Host). Выключение сохраняет прежнее поведение: сначала маршрут, затем наименее используемый.',
      'ranking.strategy': 'Стратегия',
      'ranking.tierDirection': 'Направление уровней',
      'ranking.tierDirectionHelp': 'high = сначала привилегированные; low = сначала расходовать резервные аккаунты.',
      'ranking.respectHopRoute': 'Предпочитать маршрут шага',
      'ranking.priorityMode': 'Режим приоритета',
      'ranking.priorityHelp': 'Примечание: меньший номер приоритета важнее — в отличие от уровня (где важнее больший).',
      'ranking.probeEnabled': 'Автопроверка новых моделей (включено по умолчанию)',
      'ranking.probeEnabledHelp': 'Включено по умолчанию: каждая новая модель получает один минимальный запрос для определения бесплатности (бесплатно = стоимость 0, платно ≤ 1 токен, кэш 7 дней). Отключите, чтобы отказаться.',
      'routing.title': 'Двухуровневая умная маршрутизация',
      'routing.intro': 'Это ваши сохранённые настройки маршрутизации. Сохранение применяется сразу — без перезапуска.',
      'routing.enabled': 'Включить двухуровневую маршрутизацию',
      'routing.enabledHelp': 'Снято = выключено; если значение никогда не задавалось, включено по умолчанию (состояние флажка отражает значение по умолчанию Host). Стратегии нейтральны и равнозначны — без смещения в сторону стоимости или скорости.',
      'routing.strategy': 'Стиль маршрутизации',
      'routing.position': 'Позиция модели',
      'routing.positionHelp': 'Описание только для чтения, не редактируемая таблица.',
      'routing.positionExplain': 'Позиция каждой модели определяется автоматически по её возможностям (рассуждение, зрение, длинный контекст) и используется двухуровневой маршрутизацией; ручной ввод не требуется.',
      'routing.rulesTitle': 'Как распознаются задачи (только для чтения)',
      'routing.rule.image': 'С изображениями', 'routing.rule.multimodal': 'Мультимодальный уровень',
      'routing.rule.tool': 'Нужны инструменты', 'routing.rule.toolKind': 'Уровень инструментов',
      'routing.rule.reason': 'Нужно рассуждение', 'routing.rule.reasoning': 'Уровень глубокого рассуждения',
      'routing.rule.long': 'Очень длинный текст', 'routing.rule.longctx': 'Уровень длинного контекста',
      'routing.posTitle': 'Позиции по моделям (реальное чтение от Host)',
      'routing.posCol.model': 'Модель', 'routing.posCol.group': 'Группа маршрута',
      'routing.posCol.tags': 'Метки позиции', 'routing.posCol.source': 'Источник',
      'routing.posLoading': 'Чтение позиций по моделям…',
      'routing.posUnavailable': 'Позиции по моделям не подтверждены: данные Host недоступны (неподдерживаемая версия или ошибка чтения). Выдуманные данные не показываются.',
      'routing.posUnconfirmed': 'Не подтверждено',
      'routing.source.auto': 'Автоматически выведено', 'routing.source.user': 'Вручную', 'routing.source.mixed': 'Смешанный',
      'routing.tag.reasoning': 'Рассуждение', 'routing.tag.multimodal': 'Мультимодальность',
      'routing.tag.tool': 'Инструменты', 'routing.tag.longctx': 'Длинный контекст', 'routing.tag.general': 'Общий',
      'cost.title': 'Расходы и состояние',
      'cost.plainExplain': 'Расходы берутся из реального журнала Host — без выдуманных чисел.',
      'cost.detailLoading': 'Загрузка деталей…',
      'cost.detailTitle': 'Подробности по вызовам ({n} записей, сначала самые новые)',
      'cost.expandAll': 'Показать все вызовы ({n})',
      'cost.overviewTitle': 'Обзор',
      'cost.overviewLine': '{total} · {n} вызовов · экономия {savings}',
      'cost.statTotal': 'Общие расходы',
      'cost.statFreeRatio': 'Доля бесплатных',
       'cost.statHealthAccounts': 'Доступные аккаунты',
      'cost.healthAccountsValue': '{available}/{total}',
      'cost.statLastOk': 'Последний успех: {time}',
      'cost.statReadFailed': 'Ошибка чтения: {reason}',
      'cost.refreshing': 'Обновление…',
      'cost.statHealthDisabled': 'Слой здоровья отключён',
      'cost.statHealthNoChannel': 'Канал здоровья недоступен',
      'cost.statHealthEmpty': 'Нет данных аккаунтов',
      'cost.loading': 'Чтение расходов…',
      'cost.loadFailed': 'Не удалось прочитать расходы: {reason}',
      'cost.detailBlock': 'Подробные данные ({n} записей)',
      'cost.detailNone': 'Вызовы пока не записаны',
      'cost.detailFailed': 'Не удалось прочитать подробные записи: {reason}',
      'cost.ok': 'OK',
      'cost.failed': 'Ошибка',
      'cost.prevPage': 'Назад',
      'cost.nextPage': 'Вперёд',
      'cost.timelineTitle': 'Хронология (по дням, высота столбца = число вызовов)',
      'cost.byModelTitle': 'По моделям (вызовы + накопленная стоимость)',
      'cost.byModelValue': '{calls} вызовов · ${cost}',
      'cost.savingsTitle': 'Журнал экономии (оценка)',
      'cost.savingsNotice': 'Только оценка — на основе сопоставимых публичных цен или платных записей, а не счёт. Если сопоставимой цены нет, указывается «нет сопоставимой цены», а не выдуманный 0.',
      'cost.savingsModel': '{model} бесплатные вызовы по платной цене',
      'cost.savingsValue': '~{usd} (оценка)',
      'cost.noComparable': 'Нет сопоставимой цены',
      'health.title': 'Состояние аккаунтов / охлаждение',
      'health.id': 'Аккаунт',
      'health.provider': 'Маршрут',
      'health.accountSummary': 'Аккаунтов {n} · на охлаждении {k}',
      'health.routeSummary': 'Маршрутов {m} · деградировало {j}',
      'health.accountModels': 'Модели: {models}',
      'health.accountRemain': 'Охлаждение осталось {remain}',
      'health.health': 'Состояние',
      'health.coolReason': 'Причина охлаждения',
      'health.usage': 'Попытки',
      'health.empty': 'Данных пока нет.',
      'health.plainExplain': 'Из активного реестра; ноль образцов читается как «Данных пока нет» — никогда не поддельный зелёный.',
      'health.loading': 'Чтение состояния аккаунтов…',
      'health.noChannel': 'На странице настроек пока нет канала состояния аккаунтов, поэтому реальное состояние не может быть показано (у Host могут быть записи). Диагностика ниже помогает его найти.',
      'health.disabledExplain': 'Слой состояния отключён: достаточно health:false, health.enabled:false или ranking.health.enabled:false. Пока он выключен, оценка состояния не производится — это прямо указано здесь, а не притворяется, что всё хорошо.',
      'health.state': 'Состояние',
      'health.stateUnknown': 'Данных пока нет',
      'health.stateActive': 'В норме',
      'health.stateCooling': 'Охлаждается',
      'health.stateHalfOpen': 'Полуоткрыто, ожидает проверки',
      'health.streak': 'Серия неудач',
      'health.samples': 'Успехи / неудачи',
      'health.implicit': '(определено автоматически)',
      'health.model': 'Модель',
      'health.tier': 'Уровень тарификации',
      'health.billing': 'Ценообразование',
      'health.billingHint': 'Метки «бесплатно» бывают измеренные / заявленные / непроверенные; ноль образцов читается как «Данных пока нет», а слабые сигналы никогда не называются подтверждёнными.',
      'health.freeDeclared': 'Заявлено бесплатным (множитель 0)',
      'health.freeWeak': 'Возможно бесплатно (не проверено)',
      'health.freeNone': 'Данных пока нет',
      'health.confidence': 'Уверенность',
      'health.snapshotAt': 'Снимок {time}',
      'health.refresh': 'Прочитать снова',
      'health.refreshing': 'Чтение…',
      'health.noSamples': 'Образцов пока нет',
      'health.confHigh': 'Высокая',
      'health.confMedium': 'Средняя',
      'health.confLow': 'Низкая',
      'health.confUnknown': 'Неизвестная',
      'health.lastSeen': 'Последний успех {ok} · последняя неудача {fail}',
      'health.never': 'нет',
      'health.soon': 'истекает скоро',
      'health.durationHour': '{h} ч {m} мин',
      'health.durationMinute': '{m} мин {s} с',
      'health.durationSecond': '{s} с',
      'health.tierFree': 'Бесплатно',
      'health.tierMetered': 'По токенам',
      'health.tierUnknown': 'Неизвестно',
      'health.healthHealthy': 'В норме',
      'health.healthDegraded': 'Деградировано',
      'health.healthDeprecated': 'Устарело',
      'health.healthUnknown': 'Данных пока нет',
      'error.saveFailed': 'Не удалось сохранить, попробуйте снова.',
      'costPill.cardTitle': 'Отображение расходов в чате',
      'modelPicker.title': 'Выбор модели в чате', 'modelPicker.hideOthers': 'Показывать только провайдера Smart', 'modelPicker.hideOthersHelp': 'Когда включено, поле ввода и окно /model показывают только модели Smart. Остальные провайдеры остаются настроенными и продолжают участвовать в маршрутизации и учёте расходов. По умолчанию выключено.',
      'costPill.cardHelp': 'Включите его, затем смотрите оценку рядом с полем ввода в чате. Очистка статистики только сбрасывает отметку начала; полный журнал сохраняется. Перезапуск не требуется.',
      'costPill.enabled': 'Показывать оценочную сумму',
      'costPill.enabledHelp': 'По умолчанию выключено; после включения накопленная оценка отображается рядом с полем ввода в чате (положение ниже).',
      'costPill.position': 'Положение отображения',
      'costPill.positionHelp': 'Место в чате для индикатора; по умолчанию компактно справа от поля ввода.',
      'costPill.pos.conversation.input.right': 'Справа от поля ввода (компактно)',
      'costPill.pos.conversation.session.header.utilities': 'Утилиты в заголовке сессии',
      'costPill.pos.conversation.input.dock': 'Область ввода',
      'costPill.refreshMs': 'Интервал автообновления (мс)',
      'costPill.refreshMsHelp': 'По умолчанию 60000 мс; введите 0, чтобы отключить автообновление. Ручное обновление остаётся доступным. Минимальное допустимое значение — 1000 мс.',
      'costPill.refreshInvalid': 'Введите 0 или не менее 1000 мс.',
      'costPill.monitor': 'Мониторинг',
      'costPill.autoRefresh': 'Автообновление',
      'costPill.refreshNow': 'Обновить сейчас', 'costPill.compactHint': 'Нажмите для деталей и обновления',
      'costPill.since': 'Начало статистики: {since}',
      'costPill.noSince': 'Начало статистики: вся история',
      'statsReset.title': 'Освободить данные статистики', 'statsReset.help': 'Освобождает только хранилище статистики; маршрутизация, возможности и здоровье не затрагиваются.', 'statsReset.preview': 'Показать архивируемые фрагменты', 'statsReset.cacheOnly': 'Только очистить кэши', 'statsReset.previewLine': '{files} фрагмент(ов), около {bytes} байт, хранение {floor} дн.', 'statsReset.doneLine': 'Обработано {files} файл(ов), освобождено {bytes} байт', 'statsReset.failedLine': 'Освобождение не завершено: {error}', 'statsReset.confirm': 'Подтвердить освобождение', 'statsReset.impact': 'Каждый архив сначала проверяется; сбой никогда не влияет на текущие запросы.',
      'costPill.clear': 'Начать статистику сейчас',
      'costPill.clearConfirm': 'Это только задаёт новую отметку начала; журнал расходов не удаляется. Продолжить?',
      'costPill.cleared': 'Новое начало статистики: {since}',
      'costPill.clearNote': 'Это только сбрасывает отметку начала отображения. Полный журнал сохраняется, данные о состоянии не затрагиваются.',
      'costPill.error': 'Не удалось прочитать или обновить статистику. Повторите попытку позже.',
      'tab.overview': 'Обзор',
      'tab.routing': 'Маршрутизация',
      'tab.cost': 'Расходы',
      'detail.group.ranking': 'Стратегия сортировки',
      'detail.group.routing': 'Двухуровневая маршрутизация',
      'detail.group.chains': 'Резервные цепочки',
      'detail.group.accounts': 'Аккаунты и ранжирование',
      'detail.group.advanced': 'Дополнительные параметры',
      'overview.layerModels': 'Обнаруженные модели и проверка',
      'overview.layerPill': 'Отображение расходов в чате',
      'routing.layerChains': 'Редактор резервной цепочки',
      'routing.layerAccounts': 'Аккаунты и детали биллинга',
      'routing.layerAdvanced': 'Расширенные параметры и позиционирование моделей',
      'routing.summaryAuto': 'Авто-рекомендация · используется встроенная резервная цепочка',
      'routing.summaryCustom': 'Пользовательская резервная цепочка · ваша конфигурация активна',
      'routing.editChains': 'Изменить резервную цепочку',
      'routing.summaryReadFailed': 'Ошибка чтения · текущая маршрутизация не подтверждена',
      'routing.summaryDiscovering': 'Автообнаружение · проверка резервной цепочки',
      'cost.layerDetail': 'Подробные данные',
      'cost.layerHealth': 'Состояние аккаунтов и биллинг',
      'ranking.w.cost': 'Стоимость',
      'ranking.w.speed': 'Скорость',
      'ranking.w.tier': 'Уровень',
      'ranking.w.load': 'Нагрузка',
      'hopDim.latency': 'Задержка', 'hopDim.output': 'Скорость вывода', 'hopDim.reliability': 'Надёжность', 'hopDim.cost': 'Стоимость',
      'hopDim.cacheHit': 'Попадание в кэш', 'hopDim.capability': 'Совместимость', 'hopDim.recovery': 'Восстановление квоты', 'hopDim.quotaPace': 'Темп квоты',
      'hopDim.stability': 'Стабильность', 'hopDim.errorMix': 'Состав ошибок', 'hopDim.freshness': 'Свежесть', 'hopDim.trend': 'Недавний тренд',
      'ranking.hopWeights': 'Веса оценки hop (12 измерений)',
      'ranking.hopWeightsHelp': 'Эти веса настраивают оценку hop; четыре выше упорядочивают аккаунты. Они независимы. Если не задано, действует пресет стратегии; сдвиг любого ползунка записывает свой вектор (Host нормализует его).',
      'ranking.hopWeightsReset': 'Сбросить к пресету стратегии',
      'cost.col.time': 'Время',
      'cost.col.model': 'Модель',
      'cost.col.tokens': 'Токены',
      'cost.col.ttft': 'TTFT',
      'cost.col.tps': 'TPS',
      'cost.col.cost': 'Стоимость',
      'cost.col.status': 'Статус',
      'health.freeMeasured': 'Бесплатно (проверено)', 'health.paidMeasured': 'Измерено: платно',
      'health.freeMeasuredPrice': 'Бесплатно (по прайс-листу)',
      'health.freeMeasuredProbe': 'Бесплатно (по зонду)',
      'health.freeMeasuredBilling': 'Бесплатно (по счёту)',
      'health.freeMeasuredLedger': 'Бесплатно (по журналу)',
      'action.reset': 'Сбросить', 'account.generateAll': 'Создать все',
    }
    return {
      // 组件级 inject 列出 Host 提供的 remote.<子服务>（llm/session/settings 等）。
      // 关键边界（task-69 死锁教训）：**本模块自己在 apply() 里 $mount() 产出的
      // namespace 绝不能写进 inject**——框架在 apply() 前等 inject 全部就绪，
      // 而该服务只能由被卡住的 apply() 创建 ⇒ 等待死锁 ⇒ 插件 pending、侧栏消失。
      // remote.smartProvider 正是本模块 $mount 产出的，故只能软探测（ctx.get），
      // 不能进 inject。官方 qoder 客户端亦有同样的中文警示。
      // DSH 0.2.3-alpha.3 起模型目录已从 remote.session 迁到 remote.models；
      // remote.session 只作老宿主软回退（下方 ctx.remote?.session），不进 inject
      // 白名单，避免新宿主移除该 namespace 时整个客户端插件 pending。
      inject: ['slots', 'locale', 'configForms', 'remote', 'remote.llm', 'remote.settings'],
      apply(ctx) {
        // TEMP-DIAG(section-boundary)：渲染期诊断的唯一跨进程出口。客户端 ctx.logger
        // 的 warn/error 会被宿主诊断管线以 renderer.client/log 落进 jsonl；万一被
        // inject 门禁拦下就退回 console（不静默吞掉）。
        diagSink = text => {
          const line = `[smart-provider] ${text}`
          try { ctx.logger?.warn?.(line) } catch { try { console.warn(line) } catch { /* 无通道可用 */ } }
        }
        uiDiag('apply')

        ctx.effect(() => ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru }), 'smart-provider: client locale')

        // Mount the typed @Remote contribution so `remote.smartProvider.cost()`
        // becomes callable. Unmount on dispose (cotTranslation pattern).
        // ONE soft lookup shared by inject() and the components' mount retries:
        // ctx.get bypasses the inject guard for a namespace this module mounts itself.
        const softCostService = () => {
          if (mountedCostService) return mountedCostService
          try {
            return ctx.get?.('remote.smartProvider') ?? ctx.get?.('smartProvider') ?? ctx.remote?.smartProvider
          } catch { return undefined }
        }
        // DSH 0.3.0 dropped `remote.session` from this module's inject whitelist;
        // reading it through the guarded ctx.remote proxy throws
        // `cannot get property "remote.session" without inject`, which makes the
        // slot abdicate permanently (settings page and conversation pill vanish).
        // ctx.get is the sanctioned dynamic lookup; keep it soft for old hosts.
        const softSessionService = () => {
          try { return ctx.get?.('remote.session') ?? ctx.remote?.session } catch { return undefined }
        }
        ctx.effect(() => {
          let unmount
          let cancelled = false
          if (typeof ctx.remote?.$mount !== 'function') {
            mountDiag = 'no-$mount'
          } else {
            mountDiag = 'mounting'
            Promise.resolve(ctx.remote.$mount(makeCostContribution())).then(off => {
              if (cancelled) { Promise.resolve(off?.()).catch(() => {}) }
              else { unmount = off; mountDiag = 'mounted'; mountedCostService = softCostService() ?? null }
            }).catch(error => {
              // 把 $mount 的真实 reject 原因带进成本页诊断；不再静默吞掉。
              mountDiag = `mount-fail:${String(error?.message ?? error)}`
            })
          }
          return () => { cancelled = true; Promise.resolve(unmount?.()).catch(() => {}) }
        }, 'smart-provider: remote cost')

        const bound = ctx.locale.bind(NS)
        const t = key => {
          try { return bound(key) } catch { return key }
        }

        const injected = () => {
          let form
          try { form = ctx.configForms.get(ENTRY) } catch { form = undefined }
          // 软探测本模块 $mount 产出的 namespace：绝不能进 inject（死锁），
          // 只在每次 inject() 调用时同步查找已挂载的服务，拿不到就是 undefined。
          // ONE lookup shared by smartProvider/costService: the two call sites used
          // to duplicate the probe with a subtly different fallback chain.
          const smartProvider = softCostService()
          // inject 白名单之外的属性一律只能经 ctx.get 软探测：直接读 ctx.uiState /
          // ctx.onUIStateChange 会被 Cordis 拦截并抛 `cannot get property "…" without inject`，
          // 整段 inject() 崩掉会导致 settings 分片渲染失败（设置页空白）。缺失即 undefined。
          let uiState
          try { uiState = smartProvider?.uiState ?? ctx.get?.('uiState') } catch { uiState = undefined }
          let onUIStateChange
          try { onUIStateChange = smartProvider?.onUIStateChange ?? ctx.get?.('onUIStateChange') } catch { onUIStateChange = undefined }
          // 模型目录 namespace 只在新宿主存在：软探测，不进 inject 白名单，
          // 避免老宿主加载期因缺失服务被拒。
          let models
          try { models = ctx.get?.('remote.models') } catch { models = undefined }
          if (models === undefined) { try { models = ctx.remote?.models } catch { models = undefined } }
          // 显式透传子服务：即便 slot 框架只把 inject() 返回值交给组件，
          // llm/session/models 也一定在手（真机上一版只靠 ctx.remote 传递拿不到）。
          return {
            form,
            remote: ctx.remote,
            llm: ctx.remote?.llm,
            session: softSessionService(),
            probeSession: softSessionService,
            models,
            settings: ctx.remote?.settings,
            smartProvider,
            costService: smartProvider,
            // Lazy probe for components whose props were computed before $mount
            // finished: keeps retrying through ctx.get instead of the guarded
            // remote property, which throws forever and never recovers.
            probeCostService: softCostService,
            mountDiag,
            // mountDiag above is a snapshot taken when inject() ran, which may be
            // before the async $mount settles. Components must read the live
            // value through this accessor instead of showing a permanent loading
            // state with no way to tell whether the mount is still running or failed.
            probeMountDiag: () => mountDiag,
            t,
            uiState,
            onUIStateChange,
          }
        }

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'smart-provider', order: 20,
          label: () => t('nav'), locale: NS, inject: injected,
        }, SimpleSmartPage))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon', id: 'smart-provider', locale: NS,
        }, SmartSectionIcon))

        // CF-3: register the pill into exactly one configured conversation slot.
        // The callback re-runs on slot declaration changes; a form subscription
        // tears down the old registration when enabled/position/monitor changes.
        for (const slotName of COST_PILL_SLOTS) {
          ctx.slots.inject(slotName, () => {
            const form = (() => { try { return ctx.configForms.get(ENTRY) } catch { return undefined } })()
            const readCfg = () => {
              let config = {}
              try { config = obj(obj(form?.getSnapshot?.()).value) } catch { config = {} }
              return {
                enabled: costPillEnabledOf(config),
                position: costPillPositionOf(config[COST_PILL_POSITION_KEY]),
                refreshMs: costPillRefreshMsOf(config[COST_PILL_REFRESH_KEY]),
              }
            }
            let off = undefined // disposer returned by slots.register()
            let previous = readCfg()
            // 首次 apply 必须真的注册一次：previous 初始化为当前配置时，
            // 相等短路会让「配置初始即开启」永不注册。applied 是哨兵。
            let applied = false
            const apply = () => {
              const next = readCfg()
              const wanted = next.enabled ? next.position : null
              const current = previous.enabled ? previous.position : null
              if (applied && wanted === current && next.refreshMs === previous.refreshMs) return
              try { off?.() } catch {}
              off = undefined
              if (wanted === slotName) {
                off = ctx.slots.register({
                  name: slotName, id: 'smart-provider.cost-pill', order: 100, locale: NS, inject: injected,
                }, props => h(CostPill, {
                  ...props,
                  compact: slotName !== 'conversation.input.dock',
                }))
              }
              previous = next
              applied = true
            }
            apply()
            let unsubscribe
            try { unsubscribe = form?.subscribe?.(apply) } catch { unsubscribe = undefined }
            return () => {
              try { unsubscribe?.() } catch {}
              try { off?.() } catch {}
            }
          })
        }

        // Conversation model picker: when enabled, filter the shared catalog to
        // this plugin's provider. ctx.inject is absent in the vm unit stubs, so
        // there fall back to a synchronous soft probe.
        const mountPickerVisibility = scope => {
          let directories
          try { directories = scope.get?.('modelDirectories') } catch { directories = undefined }
          if (!directories) return
          const install = () => installModelPickerVisibility(scope, directories)
          if (typeof scope.effect === 'function') scope.effect(install, 'smart-provider: model picker visibility')
          else install()
        }
        // Cordis only exposes injected services through the ctx proxy; the
        // framework's own inject() method is read defensively so a minimal or
        // older ctx without it degrades to the soft probe instead of throwing.
        let injectMethod
        try { injectMethod = ctx.inject } catch { injectMethod = undefined }
        if (typeof injectMethod === 'function') injectMethod.call(ctx, ['modelDirectories'], mountPickerVisibility)
        else mountPickerVisibility(ctx)
      },
    }
  },
})
