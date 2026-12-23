# 成本统计与账号择优（P1）

> 归属：开发者参考文档。DSH 自身没有货币级计量，因此本包自行计量。

## 1. 计量链路

1. **token 来源** —— 适配器在终止 `finish` 块前捕获 `{type:'usage'}`（`inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`）。正常、出错、中止的流都保留 usage。
2. **价格来源是用户数据** —— 随包默认表 `lib/pricing.json` 只含零价免费档声明（`_rows: 2`），不含任何真实单价。真实单价经 `DSH_SMART_PRICING_FILE` 或 `registry/pricing.user.json` 导入（解析顺序：环境变量 → 用户表 → 默认表）。无表可查时返回 tier 粗估（`known:false` / `estimated:true`，金额恒 0），**绝不用任何账号的历史价格冒充单价**。记录的是公开标价/token，**不是账单**。
3. **JSONL 行** —— 写入 `~/.dsh/smart-provider/`，按本地自然日分片 `cost-YYYYMMDD.jsonl`，兼容读旧 `cost.jsonl`。

   必填字段见 `lib/ledger-schema.js`：`timestamp`、`outer_model`、`actual_provider`、`actual_model`、`input_tokens`、`output_tokens`、`estimated_cost_usd`、`hop_index`、`failure_code`、`account_id`（未配置池时为 `hop:provider/model`）。

   诊断字段：`cache_read_tokens` / `cache_write_tokens` / `usage_complete` / `price_known` / `request_id` / `seq` / `attempt_index` / `retry_after_ms` / `cooldown_until_ms`。

   **延迟字段缺数据时整段不写，不留 0 或 null**：`started_at` / `first_token_at` / `finished_at`、`ttft_ms`、`duration_ms`、`tokens_per_second`（用全时长，因为 usage 块没有逐 token 时间线）。

   `usage_complete=false` 表示没上报 usage 块，不是「零 token」；`failure_code` 非空才算失败。
4. **非阻塞写入** —— 入队只是内存 push；后台 flusher 按批（默认 16 条或 2 秒）`appendFile`，不等待流。磁盘错误转给 `ctx.logger.warn`，绝不传播进 LLM 流。插件 `dispose` 时 `CostMeter.closeSync()` 把队列剩余记录同步落盘；flush 在飞时置 `closePending`，由 flush 的 finally 补写，保证账本行严格按 `seq` 升序、不丢数据。
5. **读取上界** —— `readLedgerRows()` 异步流式逐行解析（小账本走同步快路径），超过 `LEDGER_READ_CAP_BYTES`（256 MiB）只读尾部并 warn。`readCostStats` / `readCostDetail` 带模块级结果缓存（键含 `source|mtimeMs|size` + 查询参数，TTL 默认 30s，最多 8 条），写入自动换键失效。
6. **`@Remote` 真账** —— `lib/cost-stats.js` 聚合真实账本，经 `lib/remote.js` 的 `smartProvider.cost()` / `costDetail()` 给设置页；趋势按**本地自然日**分桶（DST 不错位），老账本不迁移、读时按当前时区重分桶；降级路径返回冻结的 `EMPTY_COST_DETAIL`，与 strict schema 逐字段一致。

## 2. 查询脚本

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

报表前两段（花费汇总 + 分组表）逐字节稳定；其后追加：

- **`failure rate`** —— 只有真写了 `failure_code` 的行算失败；
- **`latency`** —— ttft 均值、nearest-rank `p50`、样本数、tok/s 均值。

**缺延迟键的老行不计入延迟统计**（绝不当 0ms：一个 0 会报出从未观测到的「变快」），`ttft_ms` 真为 0 是合法样本；样本 <3 打 `*`，无样本打 `-`，垃圾值进不了统计。

## 3. 账号择优（P1，默认启用 + 默认 `cost-first`）

`ranking.js` 提供多因子账号评分（成本 / 速度 / 等级 / 负载）。

- 默认 `enabled:true` + `strategy:'cost-first'`（权重 cost .7 / speed .05 / tier .1 / load .15）；显式配置仍可覆盖，`balanced` 是用户可选的中性预设（四因子各 0.25）；
- 显式 `enabled:false` 或 `strategy:'legacy'` 时排序回到旧行为（路线优先 + 最少使用）；
- 策略枚举：`legacy` / `balanced` / `cost-first` / `speed-first` / `tier-first` / `custom`，权重可自定义、保存时归一化到和 = 1。

字段清单见 `RANKING_CONFIG_SCHEMA` 与 `ACCOUNT_RANKING_FIELDS`（同一份源同时供 Host 与设置页消费）。

### 两层策略词汇表（strategy ≠ hopStrategy）

账号 4 因子层与 hop 12 维层共用 `ranking.strategy` 入口，但两层认的词汇表不同：

- 账号层走 `resolveWeights(strategy, weights)`：两层路由开启时，适配器传入 `strategy:'custom'` + 解析后的 routing 权重；
- hop 层走 `resolveHopWeights(strategy, hopWeights)`：只认 `balanced / cost-first / speed-first / tier-first` 预设，没有 `custom`。

所以适配器必须把用户原始策略作为 `hopStrategy` 一并传给 hop 层。只传 `custom` 会让 hop 层静默回退 balanced（成本权重 0.46 → 0.18），cost-first 名存实亡。回归测试见 `test/hop-scoring.test.mjs` 的 hopStrategy 用例；现场诊断看 `decisions.jsonl` 里记录的 hop 权重向量。

### 速度因子取值顺序

1. 进程内实测 EWMA；
2. 账本派生速度证据（`observedSpeed` 按 `account_id` 聚合 `ttft_ms` / `tokens_per_second` 中位数）；
3. 手填 `speedTier`；
4. 中性 0.5。

**分档以 measured ttft 主导**（旧版用 ttft/tps 取 OR，会把「首字慢但吐字快」的样本洗成快档）；只有 tps 的样本保留 tps 分档；无有效测量返回 null。默认阈值 800 / 2500 / 8000ms 与 40 / 12 tps 是**启发式分档，非 A/B 标定**。

### 速度 SLA 可配置 + 账本标定

`ranking.speedSla` 五字段：`fastMs` 800 / `normalMs` 2500 / `extremeMs` 8000 / `fastTps` 40 / `normalTps` 12。

- 缺省字段合并默认值；出现的字段必须有限正数，且合并后满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整个对象无效；
- 优先级：用户显式合法值 > 账本标定 `speedSlaEvidence` > 默认；
- `observedSpeedSla` 从窗内成功行的 ttft 取 p40 / p75 / p95（nearest-rank、取整、强制严格递增，tps 不标定），样本门槛 200；
- **标定是负载级相对分位，不是绝对 SLA**（`fast` 恒约 40%），不能外推为全局能力声明，诚实边界见 [`caveats.md`](caveats.md)。

### 证据时间窗

`ranking.evidenceWindowDays`（默认 3 天，clamp 1–365）统一控制 outcome / 速度 SLA / 可靠性 / 速度证据四类账本派生证据，且都取「时间窗内全部行」而非各自的 last-200；`observedTokenMix` 仍用全量聚合配比（口径差异有意为之）。它是**读取期配置**：账本证据在激活时一次性注入，改完需重启。

### 证据去噪

账本 `request_id` 每请求一个（同一请求的多跳尝试共享）；`dropRequestLevelFailures` 按失败签名统计 distinct provider，只剔除「同一签名覆盖 ≥4 个不同 provider」的失败行；`ABORTED` 不计入 reliability / outcome 证据。两者只影响证据层，`cost-stats` / `query-cost` 的失败笔数仍按行统计。

### 缓存占比折算

`observedCacheShare` 按账号聚合成功行的 `Σcache_read / Σ(input + cache_read)`，估算时按该账号真实命中率重分配 prompt 权重。方向**不是普适折扣**：命中率低于全局口径的账号更贵、高于的更便宜。
