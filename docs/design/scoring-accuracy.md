# 打分准确性：前向校验与当前结论

> 归属：开发者参考文档。脚本 `scripts/replay-accuracy.mjs`，数据层 `lib/accuracy-panel.js`，指标 `lib/accuracy-metrics.js`。本轮计划见 `.agents/plans/2026-12-07-scoring-accuracy.md`。

## 1. 为什么需要新口径

`scripts/replay-rank.mjs` 的候选集是「这个请求**实际尝试过**的 distinct hop」（`lib/replay-dataset.mjs::groupRequests`）。真实请求在首个成功 hop 处结束，所以每个请求恰好有一个成功 hop，oracle 就是它，`ttftRegret` 恒为 0 —— `composite` 实际只衡量「有没有选中那个唯一成功 hop」= 失败规避。

因此 2.28.0 报告的 `composite 965ms → 304ms（-68.5%）` 只能读作「失败路由比例 3.2% → 1.0%」。12 个维度里，除失败规避外的 11 个维度的排序准确性，此前没有任何评测覆盖。

## 2. 口径

- **panel**：每小时桶 `t`，evidence 只用 `t` 之前的账本行，label 取 `(t, t+Nh]` 的真实行；两侧都按生产同一套规则过滤（剔除 `timeout_truncated` 与请求级失败，证据窗默认 `evidenceWindowDays=3` 天）。
- **指标**：可靠性 Brier / 校准分桶 / Spearman；延迟 MAE / Spearman；逐维 Spearman；决策 top-1（oracle = 同桶内**所有有真实流量**的 hop 里实际最好者，而非唯一成功者）。
- **配对检验**：变体与默认往往在**同一批桶**上比较，直接比均值会被个别桶拉偏。`pairedQuality` 逐桶配对两者的 regret，统计 wins/losses/ties，并做精确双侧符号检验（`signTestP`）——它回答的是「优势是否稳定」，而不是「均值差多少」。
- **切分**：按时间 70/30，参数只在 train 挑选，eval 只用于报告。
- **诚实边界**：这是**前向预测校验**，不是因果反事实；候选只包含有证据的 hop，「如果选了没流量的 hop 会怎样」无从得知。

## 3. 真实账本基线（2026-12-07，168,080 行 / 329 hop / 316 小时桶）

| 配置 | eval 可靠性 | eval 延迟 | eval 决策（仅已标注） |
|---|---|---|---|
| label=2h, minEvidence=20 | n=112, Brier 0.2011（常数基线 0.1795）, ρ=0.681, 均值 pred 0.520 / real 0.354 | n=43, MAE 1911ms, ρ=0.694 | 14 桶, top1 71.4%, 失败 21.4% |
| label=6h, minEvidence=10 | n=129, Brier 0.1851（常数基线 0.1942）, ρ=0.719, 均值 pred 0.561 / real 0.406 | n=64, MAE 2254ms, ρ=0.421 | 19 桶, top1 63.2%, 失败 26.3% |

校准最明显的一格（eval，label=6h）：预测 0.8–1.0 档 `pred=0.966 / real=0.618`；预测 0.0–0.2 档 `pred=0.049 / real=0.097`。

**标签窗口敏感性（24h）**：n=136，Brier 0.1590（常数基线 0.2032），ρ=0.737，均值 pred 0.578 / real 0.447；高分段 `pred=0.968 / real=0.680`。决策仅已标注 20 桶：top1 70.0%、失败 25.0%、regret 5400ms。窗口变长后标注率从 18.6% 升到 23.1%，但决策可评桶几乎没变（19→20），说明瓶颈是流量集中而不是标签长度。

## 4. 结论

1. **可靠性维度的排序有效，但绝对水平系统性高估**：eval 的 ρ≈0.7，说明「历史更稳的 hop 下一窗也更稳」；但高分段预测 0.97 / 实际 0.62，Brier 只与常数基线持平（0.185 vs 0.194）。24h 半衰期 + 先验 0.9 在状态切换（eval 窗口整体失败率抬升）下跟不上。
2. **延迟/输出速度维度可信**：ρ 0.4–0.7，MAE 1.9–2.3s（相对账本约 4.4s 的 TTFT 中位数）。
3. **三个维度呈反预测**：`stability`（ρ_success −0.35）、`trend`（−0.66，n=22）、`freshness`（≈0）。它们权重只有 0.02–0.06，但 `hardFail` 的 worst-of 项占最终分 60%——**低权重不等于低影响**，一个 2% 权重的维度可以作为最差项决定排序。**但把这三维权重置 0 后，19 个配对桶全部打平**（修复回放的空操作 bug 后实测），说明在这个样本上它们并没有改变任何决策：反预测是维度级现象，不是排序结果的主因。
4. **`latencyRefMs` 维持 1500**：审计建议按账本分位重标定，但把参考调到 2500 / 5000 后 eval 反而更差（regret 6197→6525 / 9134，配对 0 胜 1 / 3 负），方向被证伪。
5. **聚合公式没有可改的证据**：`linear` 与 `hardFail` 0.3–0.6 在 eval 上的差异 ≤5%，且只有 14–19 个可评桶；`halfLife=6h` 在 train 上大幅领先、eval 上显著变差，是过拟合，不能采用。审计建议的「worst 只看权重覆盖前 50% 的维度」在 eval 均值上有改善（6h：regret 6197→5268ms、失败 26.3%→21.1%、top1 63.2%→68.4%；24h：5400→4517ms、25%→20%、70%→75%；train 均不变），但**同桶配对显示这个优势只来自 1 个桶**（6h：1 胜 0 负 18 平；24h：1 胜 0 负 19 平；符号检验 p=1.0，均值差 930/883ms 全部由该桶贡献），连方向性证据都算不上，**不改默认**。
6. **成功率先验的 A/B 没有决策级收益**：把 `priorSuccess` 调到 0.5 / 0.7、`priorWeight` 调到 2 / 8，eval 决策指标（top-1、regret、失败率）与默认完全一致，Brier 只从 0.1851 微变到 0.1792–0.1852；不接受任何先验变更。面板已支持透传这两个参数（`priorSuccess` / `priorWeight`）供以后再测，生产默认不变。
7. **决策级准确性仍未证实**：流量高度集中，每小时有 ≥2 个「下一窗有真实流量」hop 的桶只有 14–19 个（eval 95 桶的 15–20%）。`speed-first` / `tier-first` 的 eval 数字**不可采信**：离线 panel 没有 capability 证据（生产由 `ctx.capability` 注入），`tier-first` 0.42 的 capability 权重落在中性常数上，不是生产行为。

## 5. 本轮改动

- `hardFail` 的 worst-of 只统计 `weight > 0` 的维度（`lib/hop-scoring.js`、`lib/replay-scoring.mjs`），零权重维度不再通过 60% 的 worst 项决定排序；回归测试 2 条。
- 新增 `lib/accuracy-panel.js`、`lib/accuracy-metrics.js`、`scripts/replay-accuracy.mjs` 与 `test/accuracy-panel.test.mjs`（14 条）；已注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单。

## 6. 独立审计的确定性缺陷（代码事实，非回放结论）

以下 5 条来自对打分数学的独立只读审计，均有 `file:line` 证据，且不依赖决策级回放即可成立：

1. **`freshness` 是「零证据维度」却恒有满置信度**（`hop-dimensions.js:159-166`：`confidence()` 恒返回 1）→ 永远进入 worst-of；在 `0.4·linear + 0.6·worst` 下，它 0.02 的名义权重实际边际影响 0.608。账本实测：12 个健康 hop 里它是 9 个的最差项，且与成功率相关仅 0.063。
2. **`worst-of` 让「证据维度越多分越低」**：无证据维度 `confidence=0`，既被排除出 worst 又只贡献中性 0.5；小样本维度被 `1-exp(-n/k)` 拉回 0.5。实测 12 个健康 hop 分数 0.219–0.422，**全部低于零证据 hop 的 0.500**（`hop-scoring.js:87-101`）。
3. **`latencyRefMs=1500` 落在真实 cold TTFT 分布的 p15 附近**（账本 p50≈2458ms），使 latency 维度整片压在 0.1–0.5 并长期占据 worst；同时 `tpsRef=20` 相对真实 p50≈65 又偏松，两个「越快越好」维度符号相反（`hop-dimensions.js:47,62`；生产无覆盖点）。
4. **`successRate` 的乐观先验把「刚失败过」洗成高分**：prior 0.9/权重 4 + `limit×0.35`，实测 0 成功 1 失败 → 0.897，3 次硬失败 → 0.514（仍 >0.5），与 `hopDeadReason` 的 `never-succeeded`（0 成功且 ≥8 失败）口径冲突（`hop-evidence.js:97-99,181-184`）。
5. **`cost` 只在当前候选集内 min-max**：候选集里只有 1 个已知价格时，该 hop 的 cost 被钉成 1、其余中性；同一批 hop 仅因候选集变化，首位可从 `workbuddy` 换成 `xiaomi`（`hop-scoring.js:26-37,157`）。当前账本只有 1 个有价 hop，属潜伏缺陷。

这些缺陷的方向一致：**真正决定排序的是 `worst-of` 项，而它被低权重、低预测力的维度俘获**。修复必须先用前向校验做 A/B，不能直接改默认。

## 7. Shadow 决策日志（决策级证据的来源）

**问题**：账本只记「实际尝试过」的 hop，而请求在首个成功处结束，所以离线回放的候选集永远不是决策时的真实候选集，oracle 退化、可评桶只有 15%。

**做法**（`lib/decision-log.js`）：每次排序决策向 `decisions.jsonl` 追加一行——`t`、策略/任务类型、权重向量（每决策一次）、以及每个候选的 `hopKey` / 最终分 / 是否 gated / 12 维的 value+confidence。只含 provider/model、分数与时间戳，**不含任何 prompt/回复文本或 token**，与账本同敏感级别；同步追加、单行约 1–2 KB、10 MiB 上限并保留一代轮转，写失败只进日志从不影响选路。

**评估**（`scripts/replay-accuracy.mjs` 第 5 节、`buildDecisionPanel`）：对每条决策，用 `(t, t+labelMs]` 内该 hop 的真实账本行打标签，再做
- `decideDecision`：top-1 是否是本决策候选集里实际最好者（成功优先、其次 cold TTFT），与随机基线对比；
- `decisionLogQuality`：top-1 命中率 / 失败率 / 平均 regret；
- `decisionPredictionQuality`：score vs 实际成功率/延迟的 Brier、Spearman 与校准分桶，逐维同口径。

**诚实边界**：未被选中的候选，其标签来自**其它**请求在同一 hop 上的真实表现，不是对这一请求的反事实重跑。因此它衡量「hop 级预测质量」，不是因果 regret。

**当前状态**：日志刚随 3.1.0 落地，尚无累积决策，决策级结论仍为空；下次有流量后在真实账本上重跑即可。

## 8. 未验证与下一步

- **决策级准确性的数据**：shadow 决策日志已实现，但需要真实流量累积后才能评；在积累之前只有 15% 的桶可评。
- **可靠性校准**：先验 / 半衰期 / limit 折扣是否要改，本轮证据不足以改默认（决策样本 <30，Brier 与常数基线差距小）。
- **逐维剪枝**（stability / trend / freshness）需要决策级证据；同时应评估「worst 只取权重前 K 维或软最小」，避免低权重维度经 worst-of 主导排序。
- **绝对分数的其他消费方**：会话亲和用「分数差 ≤0.08」（`lib/affinity.js`）。本轮没有测它的准确性——账本没有会话标签，属于未验证区域。
