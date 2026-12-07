# dsh-smart-provider（DSH 智能模型路由）

`smart` 是一个 DSH 元提供商：它本身不调用任何大模型 API，而是在你**已配置的供应商路由**之间按序故障转移，并提供离线成本统计。它是**通用智能路由**，不是某一个账号的「省钱脚本」。虚拟目录只暴露一个智能模型 `smart`。

旧别名（`balanced`、`cost`、`speed`）是智能路线下的偏向，不作为独立目录条目。偏向入口是现有 `ranking.strategy`：`cost-first` 用真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余保持中性池顺序。

**文档分工**：这个 README 是**开发者文档**——包结构、设计契约、验证方式、维护须知；面向使用者的能力介绍与配置说明在市场详情页 [`docs/DETAIL.md`](docs/DETAIL.md)（七语版，即插件详情页正文）。设计来龙去脉与调研报告（`docs/*-设计*.md`、`docs/调研报告-*.md`、`docs/根因分析-*.md` 等）随包分发（`files` 含 `docs`），但**只作只读历史记录**，不代表现行口径；现行契约以 `SPEC-2026-11-27-smart-provider.md` §0 与详情页为准。本文件不再重复详情页的功能清单，也不承载「某次实测跑了多少条」这类台账。

简体中文 → [docs/DETAIL.md](docs/DETAIL.md)
English → [docs/DETAIL.en.md](docs/DETAIL.en.md)
Español → [docs/DETAIL.es.md](docs/DETAIL.es.md)
Français → [docs/DETAIL.fr.md](docs/DETAIL.fr.md)
Deutsch → [docs/DETAIL.de.md](docs/DETAIL.de.md)
Русский → [docs/DETAIL.ru.md](docs/DETAIL.ru.md)
Português → [docs/DETAIL.pt.md](docs/DETAIL.pt.md)

<details>
<summary>目录</summary>

- [一、包结构](#一包结构)
- [二、虚拟模型与思考强度契约](#二虚拟模型与思考强度契约)
- [三、三处 P0 修复](#三三处-p0-修复)
- [四、账号池 —— “多账号” 是池化，不是扁平跳链](#四账号池--多账号-是池化不是扁平跳链)
- [五、账号择优 ranking（P1，默认启用 + 中立等权）](#五账号择优-rankingp1默认启用--中立等权)
- [六、三层健康自动管理（L1 / L2 / L2a）](#六三层健康自动管理l1--l2--l2a)
- [七、两层智能路由（P2，默认启用 + 中立等权）](#七两层智能路由p2默认启用--中立等权)
- [八、成本统计设计](#八成本统计设计)
- [九、配置说明（开发者视角）](#九配置说明开发者视角)
- [十、安装与验证门禁](#十安装与验证门禁)
- [十一、尚未验证 / 注意事项](#十一尚未验证--注意事项)
- [English summary (secondary)](#english-summary-secondary)
- [支持本项目](#支持本项目)

</details>

**本地化机制。** 设置页文案随 DSH 当前语言实时切换，不提供语言选择器：zh / en / de / es / fr / pt / ru 七语键集合一致（模型名走 `virtualModel.smart`，六档强度名走 `virtualEffort.auto|off|low|medium|high|max`；历史 `virtualModel.balanced/cost/speed` 键仅作旧配置文案兼容），渲染只经 `t()`，数据区不含 CJK。缺译文或尚未支持的语言（如 ja）自动回退 en，绝不显示裸 key。机制是 `ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`；`locale/*.json` 是随包发布的镜像，与 `client.js` 内联字典保持同一键集。

## 一、包结构

```
dsh-smart-provider/
├── package.json              bundle 清单（main / exports / dsh.bundle.patch / dsh.client）
├── cordis.patch.yml          一条 Host 插件行 —— 刻意不写 smart: provider 块
├── index.js                  插件入口：registerAdapter(['smart'])、@Remote 服务、只读 host 命令、账本接线
├── schema.js                 配置 schema（schemastery；routing / health / fallback* 等字段 volatile）
├── client.js                 设置页（settings.section 三个 Tab）+ 对话页成本 pill，内联七语字典
├── lib/
│   ├── adapter.js            SmartAdapter：双层故障转移、仅在建连前回退、账号冷却、P0-1/2/3、P2 选路接入
│   ├── dsh.js                DSH 包加载器（createRequire 锚定 manifest，读得进 app.asar）
│   ├── chains.js             内置默认链（刻意空）、discoverAutoChain、evidence 派生链、链校验、resolveChain
│   ├── tier-ids.js           虚拟模型 / 六档强度 id、名称键、旧 id 别名、原生 effort 声明
│   ├── account-pool.js       账号模型、模型→账号池、poolStrategyOrder、双层 plan()
│   ├── ranking.js            多因子账号择优（默认启用、中立 .25）+ 账本派生证据 + speedSla
│   ├── routing.js            P2 两层路由四个纯函数：classifyTask / derivePosition / selectTiers / resolveRoutingPolicy
│   ├── availability.js       L1 路由健康注册表：故障分类 P0–P4、状态机、计费置信度
│   ├── account-health.js     L2 账号状态机：冷却 / 退避 / 半开恢复、账本重建
│   ├── provider-topology.js  L2a 拓扑分类：自带池 vs 直连，纯结构化证据（无白名单）
│   ├── health-*.js           taxonomy 失败分类与状态权重权威定义 / setup L7 接线与 opt-out /
│   │                         persistence 冷启动水合 / snapshot 快照纯函数（wire 形状）
│   ├── probe.js              极小真实探测（1 token）+ TTL 缓存，替代按名字猜免费
│   ├── free-policy.js        免费判据 single source（规则版本 free-signal-v2）
│   ├── hop-*.js              hop 证据与评分：evidence 聚合 / dimensions 维度注册表 / scoring 排序 /
│   │                         recovery 统一时间策略 / quota 免费额度配速（不臆造配额上限）
│   ├── affinity.js           会话内亲和（同一会话优先黏住刚用过的 hop）
│   ├── task-weights.js       task_kind 权重收缩（小样本向全局权重收敛）—— 同上，均为纯函数
│   ├── cost-meter.js         非阻塞批量 JSONL 写入 + 有界流式读取 + dispose 同步落盘
│   ├── ledger-{schema,shard,store}.js  账本字段定义 / 分片命名 / 增量窗口与聚合快照
│   ├── cost-stats.js         读取真实账本并聚合（供成本 Tab / @Remote / query-cost）
│   ├── stats-state.js        「从现在重新统计」的起点标记
│   ├── remote.js             @Remote 服务（cost / costDetail / accountHealth / modelPositions …）
│   ├── position-snapshot.js  modelPositions() 只读投影的 wire 形状（纯函数）
│   ├── pricing.js            离线价格查询 + 美元估算（零价默认表 + tier 粗估降级）
│   ├── pricing.json          产品默认价格表：仅零价（免费档）声明，不含真实单价
│   └── pricing.example.json  真实价格导出格式示例（不在默认加载路径）
├── registry/                 custom-routes{,.user}.yaml（自建路由，user 为唯一人工编辑点）、
│                             position-overrides{,.user}.yaml（位置标签手填）、registry-lib.mjs
├── scripts/                  query-cost / gen-custom-routes / validate-custom-routes / run-tests / replay-rank
├── test/                     *.test.mjs 放进来就会被全量门禁执行（无需注册，见 §十）
├── locale/{zh,en,de,es,fr,pt,ru}.json  插件显示元数据镜像
├── docs/DETAIL*.md           插件市场详情页正文（七语）
├── icon.svg                源图标（SVG）
└── assets/icon-180.png     市场条目用位图图标（由 icon.svg 渲染）
```

## 二、虚拟模型与思考强度契约

| 维度 | 现行契约 |
|---|---|
| 虚拟模型 | **1 个**：智能 `smart`（provider `smart`；`lib/tier-ids.js` 的 `DEFAULT_MODEL_TIER='smart'`）。`balanced` / `cost` / `speed` 不是目录条目。 |
| 思考强度 | **6 档**：`auto`（默认）+ 手动 关闭 `off` / 低 `low` / 中 `medium` / 高 `high` / 极高 `max`（`EFFORT_IDS`）。由 `defaultEffort` 选择，**不进模型目录**。 |
| 目录形态 | `listModels()` 只返回 1 个单段模型 `smart`；`<model>/<effort>` 组合 id（如 `smart/auto`）仅作内部解析与历史会话兼容。 |
| `auto` 语义 | 按任务信号与链路真实支持的 effort 集合动态裁决，**不是模型→固定强度的死映射**；手动档完全覆盖 auto。 |
| 旧 id 迁移 | 旧默认模型 `auto` 经 `LEGACY_MODEL_ALIAS` 归一到 `smart`；持久化的 `chains.auto` 迁移为 `chains.smart`。 |

`virtualReasoningDeclaration()` 给 `smart` 补 `reasoning.efforts`，满足宿主 `ModelSelect` 的 `reasoning !== undefined` 条件，对话框原生 Effort 行因此出现（受宿主 `z.string()` 限制：zh 中文，其余语种英文）。

## 三、三处 P0 修复

### P0-1 —— 重试叠加

`providerRetryPolicy()` 返回显式零重试策略 `resolveRetryPolicy({mode:'normal', maxRetries:0, retryableCodes:['SERVER']})`；`retryableCodes` 必须非空（normal 策略 schema 要求 `.min(1)`）。`maxRetries: 0` 下外层无法把整条链重放多次，`ABORTED` 永远不会被转换成可重试的 finish。

### P0-2 —— 虚拟模型的可发现性与元数据

`SmartAdapter` 覆写：

- `listModels()` —— 只声明 1 个单段虚拟模型 `smart`，并带真实 `contextWindow`（取链首跳的缓存值，缺失时用保守下限），否则宿主压缩预检会以「no context capacity」拒绝切模型。
- `imageRequestPricing()` —— 委托给第一跳真实 hop，避免图片请求被字符数启发式错误计价。
- `resolveModel()` → 委托 `runtime.resolveModelInfo()`，**不是** `runtime.resolveModel()`（后者在 `LlmRuntime` 上不存在，第一跳就抛 TypeError）；首跳解析失败时降级为下限窗口，不让整个 catalog group 失败。

### P0-3 —— 真实跳次的可见性

每次跳次尝试前追加一条可忽略插件记录 `plugin:dsh-smart-provider/hop-selected`，载荷 `{event:'smart/hop-selected', hopIndex, provider, model, accountId, failureCode, at}`。用插件记录而不是原始事件，是因为会话持久化层拒绝恢复含未知**不可忽略**事件类型的日志；插件记录可忽略、fork/恢复时保留、可用 `pluginRecordOf()` 读取。

**验证口径**：在解压后的会话日志上 `grep 'hop-selected'`；不存在名为 `smart/hop-selected` 的顶层事件。

## 四、账号池 —— “多账号” 是池化，不是扁平跳链

**模型与账号是两个正交维度。** 切换链决定**试哪个模型**；账号池决定**用哪个凭据/路由**服务该模型。某个账号遇到 402 不再冻结整个模型。

DSH/pi-ai 每条 provider 路由只绑定一个 key（单 `apiKeyEnv`），因此**同一厂商的第二个账号 = 第二条 provider 路由**。池记录 `model -> account[]`，账号形如 `{id, provider(route), credentialRef, models[], health}`。

### 选择逻辑

1. **模型层** —— `resolveChain(outerModel, chains)` 产出有序 `{provider, model}` 跳次；未配置时用 `discoverAutoChain()` 从实时注册表生成中立 `smart` 链。
2. **账号层** —— 每跳展开为该模型所有健康账号：本跳自身路由上的优先，其次最少使用优先；转向下一个模型前会试完该模型的每个健康账号。
3. **冷却是账号级的** —— 键是 `accountId`（不是 `provider/model`），账号 A 的 402 只跳过 A。
4. 一旦有任意内容块发出，响应即提交 —— 仅在建立前回退。

### 池策略（`account.ranking.poolStrategy`）

四档 `auto` / `rotate` / `failover` / `cost-perf`，按账号可配，只对**同提供商**（`provider ===` 当前 hop provider）的账号子序列生效；hop-provider 无标注时行为逐字节不变。分组：hard priority 层先行 → 层内按配置序分连续组 → 组内按各自策略排序（`rotate` 使用量升序；`failover` 本账号 `priority` 升序、忽略全局 strategy；`cost-perf` cost-first 评分含 reliability / speed 证据、订阅账号按 `quotaCost` 折算；`auto` 一期即全局最佳比较器）。策略只重排 `plan()` 的账号尝试顺序；模型 / hop 顺序、冷却与健康门禁、首成功即返回语义不变。

`observedAccountAttempts(rows, { minSamples = 5 })` 按账号聚合账本尝试维度（`attempts` / `failures` / `rate429` / `cooldownUntilMs` / `retryAfterMs` / `attemptsToSuccess` / `firstTrySuccessRate`），只读、不改选择行为，是 `auto` 策略的数据基座。

### 配置（可选）

```json
{
  "chains": { "smart": [{ "provider": "my-route", "model": "my-model" }] },
  "accounts": [
    { "id": "primary", "provider": "my-route",     "credentialRef": "MY_KEY_A", "models": ["my-model"] },
    { "id": "backup",  "provider": "my-route-alt", "credentialRef": "MY_KEY_B", "models": ["my-model"] }
  ]
}
```

`id` 是**冷却键**，也是跳次记录与成本行里的 `accountId`；`provider` 是已存在的 DSH 路由名；`credentialRef` 仅用于文档与脱敏展示（真实 key 始终留在 DSH 凭据中）；`models` 是该账号可服务的模型 id 列表。显式账号会替换同一路由上的隐式跳次账号；`normalizeAccounts()` 丢弃格式错误条目（缺 id/provider/models、id 重复），而不是让请求失败。

### 向后兼容

`accounts` 缺失或为空时 `AccountPool` 处于隐式模式：每个链跳次对应一个账号，id 为 `hop:<provider>/<model>`，尝试顺序即链顺序。**只有配置池路径是新行为；默认路径逐字节不变。**

## 五、账号择优 ranking（P1，默认启用 + 中立等权）

`ranking.js` 提供多因子账号评分（成本 / 速度 / 等级 / 负载）。默认 `enabled:true` + `strategy:'balanced'`（四因子各 0.25）；显式 `enabled:false` 或 `strategy:'legacy'` 时排序回到旧行为（路线优先 + 最少使用）。策略枚举：`legacy` / `balanced` / `cost-first` / `speed-first` / `tier-first` / `custom`，权重可自定义、保存时归一化到和 = 1。字段清单见 `RANKING_CONFIG_SCHEMA` 与 `ACCOUNT_RANKING_FIELDS`（同一份源同时供 Host 与设置页消费）。

**速度因子取值顺序**：① 进程内实测 EWMA > ② 账本派生速度证据（`observedSpeed` 按 `account_id` 聚合 `ttft_ms` / `tokens_per_second` 中位数）> ③ 手填 `speedTier` > ④ 中性 0.5。**分档以 measured ttft 主导**（旧版用 ttft/tps 取 OR，会把「首字慢但吐字快」的样本洗成快档）；只有 tps 的样本保留 tps 分档；无有效测量返回 null。默认阈值 800 / 2500 / 8000ms 与 40 / 12 tps 是**启发式分档，非 A/B 标定**。

**速度 SLA 可配置 + 账本标定**：`ranking.speedSla` 五字段（`fastMs` 800 / `normalMs` 2500 / `extremeMs` 8000 / `fastTps` 40 / `normalTps` 12）。缺省字段合并默认值，出现的字段必须有限正数且合并后满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整个对象无效。优先级：用户显式合法值 > 账本标定 `speedSlaEvidence` > 默认。`observedSpeedSla` 从窗内成功行的 ttft 取 p40 / p75 / p95（nearest-rank、取整、强制严格递增，tps 不标定），样本门槛 200。**标定是负载级相对分位，不是绝对 SLA**（`fast` 恒约 40%），不能外推为全局能力声明，诚实边界见 §十一。

**证据时间窗**：`ranking.evidenceWindowDays`（默认 3 天，clamp 1–365）统一控制 outcome / 速度 SLA / 可靠性 / 速度证据四类账本派生证据，且都取「时间窗内全部行」而非各自的 last-200；`observedTokenMix` 仍用全量聚合配比（口径差异有意为之）。它是**读取期配置**：账本证据在激活时一次性注入，改完需重启。

**证据去噪**：账本 `request_id` 每请求一个（同一请求的多跳尝试共享）；`dropRequestLevelFailures` 按失败签名统计 distinct provider，只剔除「同一签名覆盖 ≥4 个不同 provider」的失败行；`ABORTED` 不计入 reliability / outcome 证据。两者只影响证据层，`cost-stats` / `query-cost` 的失败笔数仍按行统计。

**缓存占比折算**：`observedCacheShare` 按账号聚合成功行的 `Σcache_read / Σ(input + cache_read)`，估算时按该账号真实命中率重分配 prompt 权重。方向**不是普适折扣**：命中率低于全局口径的账号更贵、高于的更便宜。

## 六、三层健康自动管理（L1 / L2 / L2a）

**默认开启**，用户只能显式关闭。它把「模型坏了」「账号坏了」「这一路由自带池、别插手」三种故障分开记账 —— 旧实现只有一个 `isHealthy = !cooldown`，把三者混成一团。

| 层 | 模块 | 负责什么 | 粒度 |
|---|---|---|---|
| L1 路由健康 | `lib/availability.js` | 模型/端点是否可用、计费档 | 精确 `(provider, modelId)` 元组 |
| L2 账号健康 | `lib/account-health.js` | 凭据/额度、冷却与半开恢复 | `accountId` |
| L2a 拓扑 | `lib/provider-topology.js` | 是否自带账号池（是就别再包一层） | `provider`（仅作证据标签） |
| L7 接线 | `lib/health-setup.js` | 默认开启、opt-out、注册表共享 | —— |

三个注册表**共享同一个对象引用**：适配器写入的就是设置页首屏读取的。

### L1 —— 故障分类的关键纠偏

`classifyFailure()` 按 P0→P4 顺序判定，**请求形状问题绝不连累模型健康**：

| 优先级 | 类别 | 影响模型健康 | 例子 |
|---|---|---|---|
| P0 | `SESSION_HEADER` / `PARAM_COMPAT` | 否 | 缺 session 头、`max_completion_tokens` 不支持、上下文溢出、内容过滤、能力不匹配 |
| P1 | `RENAMED` / `OFFLINE` | 是 | 404/410、模型已下线或不在套餐内 |
| P2 | `QUOTA` / `RATE_LIMIT` / `AUTH` | 否 | 402、429、401/403 —— 账号层问题 |
| P3 | `SERVER_JITTER` | 连续 3 次才降级 | 5xx、timeout、stream closed、上游畸形输出 |
| P4 | `UNKNOWN` | 否 | 无特征指纹的裸 400 |

旧实现把所有 4xx 塞进 `SERVER` 粗桶，一个参数不兼容的请求就能把好模型打成不可用。状态机：任意成功 → `HEALTHY`；`OFFLINE` 连续 3 次 → `DEPRECATED`；`SERVER_JITTER` 连续 3 次 → `DEGRADED`。**双源零样本一定是 `UNKNOWN` 且 confidence 0**，绝不判成「不可用」；`DEPRECATED`/`DEGRADED` 不从候选池删除，只排到后面。`updateHealth()` 是纯函数，虚拟路由副本（`smart` 自身）永不写健康。

### L1 —— 免费/付费的证据等级

不靠模型名猜。真免费只认三类证据：① 名称含 `free`（`weak`，未实测）；② 倍率或价格为 0（`declared` / 真实价格表零价行 `measured`）；③ 探测 `probeVerdict==='free'`（`measured`）。弱信号与声明可用于收录/排序并显示「可能免费（未实测）」，**不写 L1 `billingTier=FREE`**，可被真实付费证据推翻。`priceTier=free` 与 `billingSource` 的 billing 推断都不再算免费信号；账本零成本样本只作否决方向，占位零从不作证。**重命名强制清零计费证据**（旧价格不能顺延给新 id）。标签按 `(provider, modelId)` 元组取，同名模型不跨 provider 串标。

### L2 —— 半开恢复，而不是时间到点自动复活

| 状态 | 权重 | 含义 |
|---|---|---|
| `ACTIVE` | 1.0 | 最近一次真实请求成功 |
| `UNKNOWN` | 0.8 | 还没有证据 |
| `HALF_OPEN` | 0.5 | 冷却到期，**允许一次**真实请求证明自己 |
| `COOLING` | 0 | 冷却中，不参与排序 |

冷却到期只变 `HALF_OPEN`，永不直接 `ACTIVE`；没有真实流量就一直停在 `HALF_OPEN`（**没有证据就没有恢复**）。每次真实请求消耗一个半开许可（`halfOpenPermits` 默认 1），成功才回 `ACTIVE` 并清零连击，失败则继续冷却。全程不需要探测请求。

基础冷却与连击退避（`base × backoffFactor^(streak-1)`，`backoffFactor` 默认 2，上限 `maxCooldownMs` 默认 24h）：配额 30min、鉴权 24h、限流 1min、抖动 5s。**第一次失败用基础值**，不是翻倍值。失败分层：`SESSION_HEADER`/`PARAM_COMPAT`（请求构造问题）、`RENAMED`/`OFFLINE`（模型层问题）都**不冷却账号**。

### L2a —— 自带账号池的路由不要重复包一层

| 证据 | 优先级 | 判定 |
|---|---|---|
| `provider.aggregatesAccounts === true/false` | P0 | 直接采信声明 |
| 同一 provider+model 观测到 >1 个不同 `account_id` | P1 | 自带池 |
| 声明里有 `accounts`/`regions` 数组或 `pool` 能力 | P1 | 自带池 |
| 无任何结构化证据 | P2 | `UNKNOWN`（保守按 direct 处理，标记未确认） |

**硬规则：没有 provider 名字白/黑名单**，分类只能来自结构化证据，`provider` 字符串只用于挂证据与告警。判定为自带池时不建账号层，但**不静默丢弃**用户配置的 account —— 产生 `AGGREGATOR_ACCOUNTS_IGNORED` 告警交由首屏展示。`forceAccountLayer: true` 可显式覆盖。

### 探测与冷启动水合

**探测**在 Host 侧：每个 `(provider, model)` 发一次 `max_tokens=1` 请求，读 `usage.cost`/`billingSource` 得出 `free` / `metered` / `unknown`，缓存 7 天，单次调用最多 3 个真实探测；`unknown` **永不阻断**选路（「不能挡」优先于任何猜测）。已知限制见 §十一。

**冷启动水合**（`lib/health-persistence.js`）在激活时**纯读重放**一次账本：L1 逐行走 `updateHealth()`（与实时路径、探测共用同一分类入口），`probe-cache.jsonl` 结论回灌 L1（同键只取最新一条）；L2 交给 `rebuildFromLedger()` 后**合并进适配器持有的那个注册表对象**。上界 `DEFAULT_HYDRATION_BOUNDS`（4 MiB 尾部字节窗 + 5000 行，**常量、不可配**，见 §十一）。只读、缺失/半行/损坏行都不抛错；重放前比对时间戳，**已有的更新实时证据不会被覆盖**。`health=false` 时不水合、连文件都不打开。

### 关闭方式

`health` 与 `ranking.health` 都是 volatile，设置页改完即时生效。任一种写法即关闭，且关闭后代码路径**逐字节回到 legacy**：

```json
{ "health": false }
{ "health": { "enabled": false } }
{ "ranking": { "health": { "enabled": false } } }
```

`health` 里可调 `accountHealth`（`halfOpenPermits` / `backoffFactor` / `maxCooldownMs` / `defaultCooldownMs`）、`topologyOpts`、`virtualProviders`（额外虚拟路由；`smart` 永远在内）、`currentIdList`（判定重命名用）。

## 七、两层智能路由（P2，默认启用 + 中立等权）

`lib/routing.js` 四个纯函数：`classifyTask`（请求分类）、`derivePosition`（位置标签）、`selectTiers`（层一候选层选择）、`resolveRoutingPolicy`（预设解析）。配置嵌在 `ranking.routing` 下（volatile）。没有用户 `ranking` 配置时由 `index.js` 注入 `DEFAULT_RANKING_CONFIG.routing`（`enabled:true` / `balanced`）；只有显式 `ranking.routing.enabled !== true`（含 `null`）才逐字节走 legacy。

| 字段 | 语义 |
|---|---|
| `strategy` | 8 预设之一：`balanced` / `cost-first` / `speed-first` / `reasoning-first` / `longctx-first` / `vision-first` / `legacy` / `custom` |
| `tierPolicy` | 层一强制层（`auto` 不强制；其余按位置强制）。**只改「先试哪层」，不能凭空造出没有路由携带的标签** |
| `weights` | 层二账号评分权重，自定义时归一化；routing 启用时覆盖 ranking 权重 |
| `positionOverrides` | 手填位置标签，键用 `provider/model` 或裸 model；**对象形态 `{tags:[...]}` 与数组形态 `[...]` 都支持**，均与 catalog 自动推导结果**保守合并**（不是替换） |
| `tierLimit` | 最多选几个候选层（默认 2）；`NaN` / `-1` / `0` 回落默认，小数向下取整 |
| `longContextTokens` | 长上下文判定阈值（默认 200000；tokens 用 chars/4 估算，仅用于选路、不用于计费） |
| `dynamicAuto` | 动态 auto 链；只在没有显式配置该 outer model 与 `*` 时生效 |

**位置标签**：`derivePosition()` 从 catalog 自动推导 `reasoning`（`reasoning===true`）、`longctx`（`contextWindow>=200000`）、`vision`（input 含 image）、`tool`（`tool!==false`）与全员 `general`。`thrifty` / `swift` **永远无法自动推导**（catalog 没有这两个字段），只能手填；手填也适合 catalog 元数据缺失或不准确时纠正。设置页只**只读展示**定位结果，不提供手填控件。

**层一无匹配时 relax 不阻断请求**：所有可用路由原样放行。告警首行字面不变（`grep 'relaxing to all available routes'` 继续有效），续行给出缺失标签、每个候选实际携带的标签、无法自动推导的原因、可复制的两种 `positionOverrides` 写法与 `tierPolicy` 边界。

**向后兼容**：P2 全部逻辑前置于 `if (this.routing)`，未启用时四个纯函数一个都不会运行；`resolveChain` 的 `dynamicAuto` 也只在没有显式链时介入。**未配置 routing 时行为逐字节等于 legacy**；配置错误只会 WARN 并回退 legacy。

## 八、成本统计设计

DSH 自身没有货币级计量，因此本包自行计量：

1. **token 来源** —— 适配器在终止 `finish` 块前捕获 `{type:'usage'}`（`inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`）。正常、出错、中止的流都保留 usage。
2. **价格来源是用户数据** —— 随包默认表 `lib/pricing.json` 只含零价免费档声明（`_rows: 2`），不含任何真实单价。真实单价经 `DSH_SMART_PRICING_FILE` 或 `registry/pricing.user.json` 导入（解析顺序：环境变量 → 用户表 → 默认表）。无表可查时返回 tier 粗估（`known:false` / `estimated:true`，金额恒 0），**绝不用任何账号的历史价格冒充单价**。记录的是公开标价/token，**不是账单**。
3. **JSONL 行** —— 写入 `~/.dsh/smart-provider/`（按本地自然日分片 `cost-YYYYMMDD.jsonl`，兼容读旧 `cost.jsonl`）。必填字段见 `lib/ledger-schema.js`：`timestamp`、`outer_model`、`actual_provider`、`actual_model`、`input_tokens`、`output_tokens`、`estimated_cost_usd`、`hop_index`、`failure_code`、`account_id`（未配置池时为 `hop:provider/model`）；另有诊断字段 `cache_read_tokens` / `cache_write_tokens` / `usage_complete` / `price_known` / `request_id` / `seq` / `attempt_index` / `retry_after_ms` / `cooldown_until_ms`。**延迟字段缺数据时整段不写，不留 0 或 null**：`started_at` / `first_token_at` / `finished_at`、`ttft_ms`、`duration_ms`、`tokens_per_second`（用全时长，因为 usage 块没有逐 token 时间线）。`usage_complete=false` 表示没上报 usage 块，不是「零 token」；`failure_code` 非空才算失败。
4. **非阻塞写入** —— 入队只是内存 push；后台 flusher 按批（默认 16 条或 2 秒）`appendFile`，不等待流。磁盘错误转给 `ctx.logger.warn`，绝不传播进 LLM 流。插件 `dispose` 时 `CostMeter.closeSync()` 把队列剩余记录同步落盘；flush 在飞时置 `closePending`，由 flush 的 finally 补写，保证账本行严格按 `seq` 升序、不丢数据。
5. **读取上界** —— `readLedgerRows()` 异步流式逐行解析（小账本走同步快路径），超过 `LEDGER_READ_CAP_BYTES`（256 MiB）只读尾部并 warn。`readCostStats` / `readCostDetail` 带模块级结果缓存（键含 `source|mtimeMs|size` + 查询参数，TTL 默认 30s，最多 8 条），写入自动换键失效。
6. **`@Remote` 真账** —— `lib/cost-stats.js` 聚合真实账本，经 `lib/remote.js` 的 `smartProvider.cost()` / `costDetail()` 给设置页；趋势按**本地自然日**分桶（DST 不错位），老账本不迁移、读时按当前时区重分桶；降级路径返回冻结的 `EMPTY_COST_DETAIL`，与 strict schema 逐字段一致。
7. **查询脚本** ——

```bash
node scripts/query-cost.mjs                      # 按路由汇总（含花费占比列）
node scripts/query-cost.mjs --model <name>       # 单个模型的花费及占比
node scripts/query-cost.mjs --outer smart        # 按外层模型
node scripts/query-cost.mjs --provider <route>   # 按实际 provider
node scripts/query-cost.mjs --account <id>       # 按账号
node scripts/query-cost.mjs --by-account         # 按 account_id 汇总
node scripts/query-cost.mjs --since 2026-11-23   # 时间过滤
node scripts/query-cost.mjs --file <path>        # 指定账本
```

报表前两段（花费汇总 + 分组表）逐字节稳定；其后追加 `failure rate`（只有真写了 `failure_code` 的行算失败）与 `latency`（ttft 均值、nearest-rank `p50`、样本数、tok/s 均值）。**缺延迟键的老行不计入延迟统计**（绝不当 0ms：一个 0 会报出从未观测到的「变快」），`ttft_ms` 真为 0 是合法样本；样本 <3 打 `*`，无样本打 `-`，垃圾值进不了统计。

## 九、配置说明（开发者视角）

默认链在 `lib/chains.js`，内置表刻意为空 `DEFAULT_CHAINS={smart:[]}`。未配置时由 `discoverAutoChain()` 从实时注册表生成中立 `smart` 链；适配器侧 `#effectiveChain()` 在「链为空」或「唯一一跳被账本证明从未成功」时改用 `deriveEvidenceChain()` 的 evidence 排序链，两跳以上的显式链永远原样返回。`chains` 只编辑/保存 1 个外层键 `smart`（旧 4 键仍可读）；`chains` / `accounts` / `ranking` / `ranking.routing` / `health` 都是 volatile，改完即时生效。

| 键 | 默认 | 语义 |
|---|---|---|
| `fallbackMaxAttempts` | `32`（clamp 1–500） | 配置链耗尽后，兜底轮最多尝试多少条已发现路由。非有限值 / 0 / 负数回落默认（**不是关闭兜底**），小数向下取整。只约束兜底轮。 |
| `fallbackBudgetMs` | `60000`（无上限） | 兜底轮墙钟预算，从第一次兜底尝试开始计时。每次兜底尝试超时 = `max(1, min(配置超时, 剩余预算))`，所以最坏等待 ≈ 预算。配置链完全不读预算。预算截断的超时行写 `timeout_truncated:true`，**不写冷却 / 健康 / 排序证据**（截断是「没预算」不是「路由坏」）。 |
| `ranking.speedSla` | 见 §五 | 速度分档阈值；非法对象激活时 warn 一次并回落「标定或默认」。 |
| `ranking.evidenceWindowDays` | `3`（clamp 1–365） | 账本派生证据的统一时间窗；**改完需重启**才生效。 |
| `accounts` | 空（隐式模式） | 账号池，见 §四。 |
| `chains.smart` | 空（自动发现） | 显式链路；留空时由发现/证据链接管。 |
| `timeoutMs` | `30000` | 单次尝试超时；可给 `{default, interactive, background}` 分档。 |
| `costDir` / `costEnabled` | `''`（→ `~/.dsh/smart-provider`）/ `true` | 账本目录与开关；空串解析为 meter 目录（`initialCost.dir ?? meter.dir`）。 |

三个限制（`fallbackMaxAttempts`、`fallbackBudgetMs`、同类失败签名早停）彼此独立、取最先触发者；早停口径与 `dropRequestLevelFailures` 共用 `failureSignature`（≥4 个不同 provider 覆盖同一签名即结束该轮，`ABORTED` 与已发内容后的失败不计入）。兜底轮排序：免费/零价优先 → 账本成功历史 → 发现顺序，再按 provider 层内轮转（同 provider 的最佳路由先于其第 2 条），避免预算被单一 provider 吃满；无证据时比较器与旧版一致。

**自建路由**只在 `registry/custom-routes.user.yaml` 声明（唯一人工编辑点），改完跑 `node scripts/validate-custom-routes.mjs` 与 `node scripts/gen-custom-routes.mjs --write`；`credentialRef` 只放凭据引用名，绝不放明文 key。`lib/pricing.json` 的零价声明由同一生成脚本从本地注册表产出。

**导入真实价格表**：把价格表写成 JSON（格式参照 `lib/pricing.example.json`），设 `DSH_SMART_PRICING_FILE` 指向它，或放到 `registry/pricing.user.json`。

## 十、安装与验证门禁

### 发布与市场收录（开发者须知）

详细步骤见 [`RELEASE.md`](RELEASE.md)，这里只留结论与坑：

- **两套机制不要混**：社区市场 = 向 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 提 PR 改 `data/plugins/pengtang1024__dsh-smart-provider.yml`（草稿在 `marketplace/`）；官方 format-1 索引（Discover 页 / `plugin_market`）无中央条目仓库、工具只读，两者互不生成。
- **安装来源优先级**：npm 包 → GitHub Release 的 `.tgz` → 源码归档。`tarball` 只在附件上传成功后填、必须与版本同号，不写占位 URL；`icon` 填 `assets/icon-180.png` 的 raw 直链（市场只收位图，SVG 不合规）。
- **版本三处必须同号**：`package.json` version / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部标题，由 `test/free-ui-chain.test.mjs` 的门禁守。
- 收录状态（已合并 / 待审）会变化，**以 PR 页面与 npm registry 为准**，文档不预写结论。

### 安装

DSH 的安装单位是「组合包」：profile 的 `dependencies` 里要有这个包，`dsh.profile.bundles` 里要选中它，它的 `cordis.patch.yml` 才会进入 patch 链。官方 `installBundle` 三件事一起做：

- 图形界面：插件 → 添加插件 → 选择本目录；
- `dsh plugin --profile <profile> add link:<本包绝对目录>`；
- 插件管理服务 / `plugin_manager` 工具的 `install_bundle`。

本地目录安装保存为 `link:`，源码改动直接生效、不必重装。装好并激活后 host 日志应出现 `declared smart configurable provider (Smart Gateway)`、`registered smart adapter with N chain keys`、`discovered N neutral auto hop(s) from live registry`。卸载：`dsh plugin --profile <profile> remove dsh-smart-provider`。

### 运行时依赖契约

- **只硬依赖 `llm` 服务**（缺 `registerAdapter` / `stream` 会显式报错）。`sessions` / `commands` / `credentials` / `settings` 一律通过 `ctx.get()` 按需读取，缺失时对应能力降级（无 hop 记录 / 无只读命令 / 凭据名为空），**不会导致插件加载失败**。
- 用到的 DSH 包在 `peerDependencies` 里声明，兼容范围由 `package.json` 的 `engines` 表达；**没有** `dsh.compatibility` / `dsh.category` 之类字段 —— 分类由外部注册表决定。
- 这些包一律通过 `lib/dsh.js` 的 manifest 锚点解析（profile → Electron resources → 各平台安装根），**不依赖「当前 profile 恰好装了它」**，所以 `link:` 进任意 profile（含最小 headless）都能加载。
- **切勿**在 `llm-pi-ai.providers` 里添加 `smart:` 块 —— 该路由由 `registerAdapter` 注册，两边都做会触发 `DUPLICATE_ADAPTER`。

### 验证门禁

`scripts/run-tests.mjs` 是唯一验证入口，**不维护硬编码清单**：全量模式扫 `test/*.test.mjs` 并全部执行 —— 新增测试文件不需要注册。

光有自动发现不够：文件名拼错、扩展名写错、把一个 helper 停在 `test/` 里，都会变成「文件在磁盘上、却永远不执行」的假绿。所以门禁带**发现守卫**：`test/` 下只要有未被执行的 `.mjs` 文件，就非 0 退出并逐个点名；反向也兜住 —— 一个 `*.test.mjs` 都没有时同样非 0 退出。守卫在两种模式下都**先跑**。

`--unit` 是一个**白名单子集**（`UNIT_TESTS` 数组，只收纯逻辑套件；Electron-only 套件也登记在内，纯 Node 下自行 skip）。白名单里写了但文件不存在会打 `[warn]`（否则子集悄悄缩小又是一次假绿）；不在子集内的套件被明确打印成「not in the --unit subset」，不会被静默跳过。

```bash
npm test                 # 语法检查 + 全部自动发现的测试（自动选 Electron Node）
npm run test:unit        # 白名单子集，任何 Node 都行，不需要 DSH runtime

# 不带 npm 的等价写法
node scripts/run-tests.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" node scripts/run-tests.mjs
env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit

# 默认价格表自洽（_rows 与 entries 长度一致）
node -e 'const p=require("./lib/pricing.json"); if(p._rows!==p.entries.length)throw Error("mismatch")'
```

**两套门禁口径**：`--unit` 是纯逻辑子集（任何 Node 可跑，缺 Electron / DSH runtime 的用例自行 skip 并注明原因）；全量必须用 Electron 的 Node（`@deepseek-ai/*` 在 `app.asar` 内部）。当前发现 **52** 个 `test/*.test.mjs`，`--unit` 白名单 **35** 条。**通过数以运行时输出为准，本文档不写死** —— 测试随时增删，写死的数字只会变成下一次的过时描述。基线参考（2026-12-07 实测，仅作数量级锚点，不作长期承诺）：`test:unit` 580 tests / 519 pass / 61 skipped、退出码 0；`npm test` 52 个文件 / 762 tests / 762 pass / 0 skipped、退出码 0。两套门禁建议串行跑，便于读数对账。

DSH 运行时探针统一用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"`。`test/loading.test.mjs` 锁住两个真实缺陷：`inject` 只能有 `llm`（否则最小 profile 会卡在 `waiting for service`），以及 `lib/remote.js` 能在「profile 没有该包」时经锚点回退拿到 Typert 基类。注意 schemastery 的 schema 是可调用的（`Config({})`），不是 zod 风格的 `Config.parse()`；volatile 字段在加载器之外返回的是标记对象，`apply()` 做防御性强制转换。

## 十一、尚未验证 / 注意事项

- **速度标定是负载级相对分位，不等同于绝对 SLA**：`fast` 恒约 40%（p40），大上下文负载下的「fast」只是相对该负载快。当前证据集中度较高，标定结论属于那部分流量所服务负载的观测，**不是全局 provider 能力声明**，也不承诺对选路效果的量化收益。另注意 `observedSpeed` 的 `samples` 计的是该账号所有成功行，会高于真正带 ttft/tps 指标的行数，别把它当速度样本量。观察口径是账本里的 `failure_code` 分布与 `smart-health` 命令输出。
- **水合上界是常量、不可配**：`DEFAULT_HYDRATION_BOUNDS`（4 MiB / 5000 行）没有暴露成配置。设计判断是「最新几千行足够决定所有判决」，但这仍是一条硬编码假设：真需要回放更老证据时改不了。
- **relax 诊断每次都完整打印**：relax 是每次请求都可能走的热路径，同一份诊断会被反复刷进日志；按配置 / 按标签集合的 warn-once 去重尚未实现。
- 成本估算是离线标价，未与 provider 真实账单对账；订阅与折扣未建模。
- 健康层判定逻辑有完整单元回归，但**尚未与真实多账号故障场景对账**：半开恢复、连击退避、拓扑自动升级、P2 八预设的收益都依赖用户自己的资源与流量，文档不承诺收益数字。
- 自动探测在多路由上 verdict 多为 `unknown`：探测经 `runtime.stream` 直连宿主未注册的 provider id 时宿主返回合成 error finish；最多只能得到诚实的 unknown，插件侧不放宽判据。
- **逐台模型定位表的数据通路**：`session.modelCatalog()` 的 strict codec 只投影 `id/name/description/reasoning{efforts}/badge`，不含 `contextWindow` / `input` / `tool`，「前端拿 catalog 字段自算定位」已证伪；逐台表改走 `@Remote modelPositions()` 的 Host 投影，读不到时显示「未确认」空态、不伪造行。
- **对话页 pill 与「从现在重新统计」**：pill 默认不显示（`costPillEnabled:false`，定时监控默认关），显示的是估算累计成本（标价口径、非账单），挂载点依赖宿主对话页插槽，插槽不可用时不要假设一定出现。「重新统计」只写 `stats-state.json` 的起点，账本与健康证据都不动 —— 不是隐私清除，也不是账单删除。
- **热重载与 `link:` 路径**：HMR 监听列表可能为空（日志 `watching []`），此时改动不会自动重载，需触发一次 profile 重组合或重启；`link:` 记录安装时的绝对路径，仓库移动/改名后必须重新 link 并重启 App（HMR 监听的是旧路径，救不了）。
- 最小 profile 里没有 `sessions` 服务，因此没有 `hop-selected` 会话记录；属可选降级（账本 `account_id` 仍然完整）。
- 配置页显示的 provider / model 数量随用户 DSH 实时注册表变化，文档不写死。
- **桌面壳的 locale preference 当前读不到**（宿主限制，待验证）：宿主把该读数恒为 `null`，界面语言因此跟随宿主 locale 链，而不是用户在壳里选的语言；插件不做 hack 去猜测，宿主后续是否提供可读语言设置仍待验证。
- `registry/registry-lib.mjs` 只按 `DSH_HOME` → `HOME` → `os.homedir()` 的顺序在**当前用户**的 profile 里找 `yaml`，没有写死的他人家目录；全部失败时抛错并列出试过的每个锚点。

---

## English summary (secondary)

`smart` is a DSH meta-provider that fails over across already-configured provider routes with an offline cost meter. It is a general intelligent router, not a single account's saving script. The current contract exposes **1 virtual model** (`smart`) and **6 thinking efforts** (`auto` + off/low/medium/high/max, selected by `defaultEffort`, never catalog entries); `balanced` / `cost` / `speed` are `ranking.strategy` biases, and `<model>/<effort>` composite ids survive only for internal parsing and legacy sessions.

Design contracts documented above: zero-retry policy plus the single-entry `listModels()` and the ignorable `plugin:dsh-smart-provider/hop-selected` record (P0-1/2/3); an account pool that is layered on top of the hop chain rather than a flat chain of keys; P1 account ranking with a measured-first speed factor and configurable, ledger-calibrated speed thresholds (relative load percentiles, **not** an absolute SLA); default-on three-layer health management (route / account / topology) with half-open recovery, structural aggregator detection, a 1-token probe and read-only cold-start hydration; default-on neutral two-layer routing whose explicit opt-out returns byte-for-byte to legacy. The built-in default chain is deliberately empty (`DEFAULT_CHAINS={smart: []}`) and is generated from the live registry, so no author-specific route is hard-coded.

Pricing ships only zero-price free-tier declarations; real per-token prices are user data imported via `DSH_SMART_PRICING_FILE` or `registry/pricing.user.json`, with unknown models resolved to a zero-amount tier estimate. Runtime contract: only the `llm` service is required and DSH packages resolve through manifest anchors, so a linked bundle loads in any profile. Verification is a single gate (`npm test`) that auto-discovers every `test/*.test.mjs` with a discovery guard, plus a pure-logic `--unit` subset; pass counts are reported by the runtime, never written into this document.

Usage documentation lives in [`docs/DETAIL.md`](docs/DETAIL.md) (seven languages).

---

## 支持本项目

如果这个插件帮你省了心、省了钱，或者单纯觉得它做得还行，欢迎给仓库点个 star ⭐ —— 你的一个星是对我们最大的鼓励，也让更多人能发现它。感谢！

仓库地址：[https://github.com/pengtang1024/dsh-smart-provider](https://github.com/pengtang1024/dsh-smart-provider)
