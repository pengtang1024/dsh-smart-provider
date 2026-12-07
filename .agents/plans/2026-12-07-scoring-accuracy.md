# 打分系统准确性（2026-12-07）

## 结论先行

2.28.0 引入的 hop 打分有 12 个维度，但它的离线回放 `scripts/replay-rank.mjs` 存在一个结构性退化：

- 候选集来自 `lib/replay-dataset.mjs::groupRequests`，语义是「这个请求**实际尝试过**的 distinct hop」；
- 真实请求在首个成功 hop 处结束，所以一个请求的候选集里**恰好只有一个成功 hop**；
- 于是 `lib/replay-scoring.mjs::requestMetrics` 的 oracle（`min(成功 hop 的 ttft)`）就是那个唯一成功 hop，`ttftRegret` 恒为 0；
- `composite` 退化成「有没有选中唯一成功 hop」的 0/1 惩罚，也就是**只衡量失败规避**。

因此 2.28.0 报告的 `composite 965ms → 304ms（-68.5%）` 只能读作「失败路由比例 3.2% → 1.0%」，**不能**读作「打分更准」。latency / output / cost / cacheHit / capability / recovery / quotaPace / stability / errorMix / freshness / trend 这 11 个维度的排序准确性，至今没有被任何评测验证过。

同时，当前参数除 `hardFail` 的 0.4/0.6 来自回放外，其余全是未标定启发式：`confidenceFromSamples` 的 k=6/8/3、`latencyRefMs=1500`、`tpsRef=20`、`halfLife=24h`、死路由阈值 8 样本 / 10% 成功率、neutral 0.5、cost 只在候选集内做相对归一。

## 本轮对「准确性」的定义

分数应在时刻 `t`、只用 `t` 之前写入的证据，预测同一 hop 在 `(t, t+W]` 的真实表现：

1. **可靠性校准**：预测 `successRate` vs 下一窗实际成功率 —— Brier、AUC、校准分桶；
2. **延迟预测**：预测 cold TTFT 混合分位 vs 下一窗实测 —— MAE、Spearman ρ；
3. **决策（非退化 oracle）**：在「下一窗有真实流量的全部 hop」里，score top-1 是否就是实际表现最好者（成功优先、其次 cold TTFT），并与随机选择、理想 oracle 对比；
4. **维度有效性**：逐维 score 与下一窗实测量的秩相关。没有预测力的维度是噪声，和 min 型聚合叠加时会直接压低准确性。

## 数据可行性（已实测）

账本 `~/.dsh/smart-provider`：168,080 行 / 329 个 hop / 175 个小时桶 / 9,250 个 ≥2 跳请求 / 109,032 条有效 ttft，覆盖 2026-11-23 → 2026-12-07。样本量足够做按时间切分的前向校验。

## 设计

- **hop-hour panel**：对每个小时桶 `t`，evidence 只用 `rows < t`（沿用 `buildHopEvidence` 的同一策略）；label 取 `(t, t+2h]` 的真实行。
- **样本门槛**：evidence 侧样本 ≥ N（默认 20），label 侧至少 1 条真实行；不足的记录为 skipped，不猜。
- **时间切分** 70/30：参数只在 train 上挑选，eval 只用于报告；禁止用 eval 反选。
- **参数网格**（小且可解释，不做大规模搜索）：halfLife {6h, 24h, 72h}、confidence k {3, 6, 12}、`latencyRefMs` 用账本分位 vs 1500、聚合 {linear, 0.4/0.6, 0.3/0.7, 0.5/0.5}、死路由阈值。
- **输出**：当前默认基线 + 各变体的 train/eval 对照；只有 eval 也改善才建议改默认。

## 非目标

- 不引入 judge 模型、关键词/长度/轮次启发式（既有明确否决不变）；
- 不改健康状态机冷却语义、不新增错误码；
- 不在没有 eval 证据时改动生产默认值；
- 不把「下一窗实测」当因果结论：它是前向预测校验，不是反事实因果推断，报告必须写清这一点。

## 验收

- `scripts/replay-accuracy.mjs`：只读账本、可复现（固定切分/seed 输出一致）、报告落 `docs/design/`；
- 单测覆盖 panel 构造、无未来泄漏、指标数学（Brier / Spearman / 校准）；
- 全量门禁绿；CHANGELOG 记录本轮结论与未验证边界。

## 首轮结果（2026-12-07）

### 已落地

- `lib/accuracy-panel.js` + `lib/accuracy-metrics.js` + `scripts/replay-accuracy.mjs` + `test/accuracy-panel.test.mjs`（9 条，已进 `--unit` 白名单）。
- `hardFail` 的 worst-of 只统计 `weight > 0` 的维度（`lib/hop-scoring.js`、`lib/replay-scoring.mjs`），回归测试 2 条。
- `docs/design/scoring-accuracy.md`（口径、基线、审计缺陷、未验证边界），登记进 `docs/design/README.md` 与 `caveats.md`。
- 版本 3.0.1（package/client/CHANGELOG）。

### 真实账本基线（168,080 行 / 329 hop / 316 小时桶）

- 现有回放：eval 失败率 3.5% → 1.4%，但 TTFT regret ≡ 0（每请求恰一个成功 hop），p50 332→338ms、p90 2646→2828ms 反而略升；「-68.5%」只是失败规避。
- 前向校验（label=6h/min10）：可靠性 ρ=0.719 但均值 pred 0.561 / real 0.406，高分段 pred 0.966 / real 0.618，Brier 0.1851 与常数基线 0.1942 基本持平；延迟 MAE 2254ms / ρ=0.421；决策级只有 19/95 桶可评，top1 63.2%。
- 逐维：output/latency/reliability/recovery 正预测；`stability`（−0.35）、`trend`（−0.66）、`freshness`（≈0）反预测或无效。
- `linear` 与 `hardFail` 0.3–0.6 差异 ≤5%，`halfLife=6h` 明显过拟合（train 2456ms → eval 9531ms）。
- A/B：`worst=topHalf`（最差项只看权重覆盖前 50% 的维度）在 eval 上 regret 6197→5268ms、失败 26.3%→21.1%、top1 63.2%→68.4%，train 不变。方向与审计一致，但 19 个桶不足以改默认。
- ⚠️ 更正（2026-12-07 晚）：此前记的「`freshness=0` 单独无效果」**无效**——`defaultWeights(strategy)` 当时丢掉了 override 参数，`freshness=0`、`stability=0`、`trend=0` 全是空操作；同时 `scoredEntries` 没把 `variant.ctx` 传给 scorer，`latencyRef=*` 也全是空操作。两处已修并补测试，数字待重跑。

### 结论

1. 2.28.0 的「更准」没有决策级证据；已验证的是「失败规避」与「维度级预测力」。
2. 默认权重、聚合系数、半衰期一律不动——现有 eval 样本不足以支持任何默认变更。
3. 最该修的是 `worst-of` 被低权重维度俘获（见审计 5 条），但必须先做 A/B。

### 下一轮候选（按证据强度）

1. **worst-of 权重化**：只让权重覆盖累计 50% 的前若干维进入 worst（或 soft-min），对比默认；用前向 panel + 旧回放的失败选择双口径评估。
2. **无证据 hop 的中性 0.5 校准**：改为候选集内有证据分数的中位数/均值（经验贝叶斯），消除「有证据反而输」。
3. **freshness 退出 worst**（或置信度按样本衰减）、**latencyRef 用账本分位标定**、**successRate 先验收紧**。
4. **shadow 决策日志**：每请求记录候选集与打分，解决决策级只有 15% 桶可评的问题。

### 进展（2026-12-07 晚）

- ✅ 候选 4：shadow 决策日志随 3.1.0 落地（`lib/decision-log.js` + 决策级指标 + 回放第 5 节 + 接线测试）；真实目录 `decisions.jsonl` 仍为空，等流量。
- ✅ 候选 3 的 successRate 部分：先验 A/B（priorSuccess 0.5/0.7、priorWeight 2/8）在真实账本上决策指标与默认完全一致，Brier 仅 0.1851→0.1792–0.1852，**不改默认**；面板已支持透传这两个参数。
- ❌ 候选 1：`worst=topHalf` 的均值改善只是**一个桶**（6h 与 24h 都是 1 胜 0 负、其余全平，符号检验 p=1.0）；配对检验（`pairedQuality`）推翻了此前的「方向性改善」判断，不改默认。
- ✅ 候选 3 的其余部分（修复空操作后实测）：`latencyRef` 1500→2500/5000 反而更差（regret 6197→6525/9134，配对 0 胜 1/3 负）；`stability`/`trend`/`freshness` 权重置 0 后 19 个配对桶全平。均不改默认。
- 🐛 回放工具两处空操作已修：`defaultWeights` 丢 override、`scoredEntries` 未传 `variant.ctx`；此前相关「无效果」结论作废并已重跑。
- 未动：候选 2（中性 0.5 校准）需要候选集上下文，改动面较大，等决策级证据。
