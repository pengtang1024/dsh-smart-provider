# dsh-smart-provider 智能能力提升方向规划（2026-11-29）

## 背景与结论先行

规划时版本 v2.12.0 已实现 8 大能力（模型选择、两层路由、账号池、健康状态机、冷却容错、链耗尽兜底、自动发现、成本）。三路只读盘点（能力代码盘点 + 48h 真实运行数据 + 设计文档核验）显示：代码能力面很全，但**「理论能力」与「默认实际生效」之间存在系统性落差**，用户感知到的"智能"目前远小于代码能力。

最该先解决的两件事，也是数据支撑最强的两件事：
1. **失败恢复**：SERVER 502 长尾平均 96.6 秒、无重试、无备用 hop（v2.12.0 兜底刚上线但尚未被真实故障验证）。
2. **分层路由名存实亡**：48h 内 cost / speed / auto 三个虚拟模型 100% 落到同一个真实模型 hy4-flash-free，balanced / smart 零请求。

**当前状态（2026-12-01）**：v2.24.1 已提交（a88545b，本地，未打 tag、未 push），含账号维度聚合；本轮 2.24.2「订阅多开可行性调研」已落地（docs-only）并通过版本 / 文档检查（全量门禁未因 docs 变化重跑，基线 37 files / 565 tests / 565 pass / 0 fail），**2.24.2 已随发布推送**：tag v2.24.2 + GitHub Release（2026-12-01）。

## 现状证据（来自三路盘点）

### 运行数据（近 48h，23,241 行成本账本）
- 失败率 0.099%（23/23,241），其中 SERVER(502) 20 次，平均 96.6s / 中位 99s / 最大 103.2s；20/20 超过 30s、19/20 超过 60s。失败请求 hop_index 全为 0，零重试。
- 成功请求 23,218 条：duration p50 6.4s / p90 15.1s / p99 47.5s；ttft p50 4.4s / p90 8.0s / p99 16.8s；>5s 占 72.4%，>10s 占 21.9%。7 条成功请求 duration>120s、ttft 最高 254s（事实卡死但计为成功）。
- 成本：48h 内零计费；全时段 87 条计费合计 $0.33，全部来自历史 auto→opencode-go/deepseek-v4.1-flash。
- 路由映射：cost 18,457 条 / speed 4,156 条 / auto 648 条，100% → hy4-flash-free；balanced、smart 零请求。启动日志恒为 `registered smart adapter with 1 chain keys`。
- v2.12.0 兜底（18:41 重启）后 11 分钟内 370 条请求零失败、零兜底触发——属"未覆盖"而非"已证伪"。

### 代码盘点：理论 vs 实际的关键落差
| # | 能力 | 落差 | 证据 |
|---|---|---|---|
| ③ | 4 虚拟模型 | 只有智能链时 4 个 tier 全走 chains.smart 同一条中性链，"省钱/效率"名不副实 | chains.js:158 / index.js:408 / chains.js:88 |
| ④ | 两层路由默认开 | 用户配了任何 ranking 键 + positionOverrides 非空时，out.routing 没有 enabled:true → 实际退化 legacy | index.js:284-297 / adapter.js:278 |
| ⑥ | Host 模型定位自动推导 | 实时 layer-1 用原始 route 条目调 derivePosition，没走 projectModelForPosition，reasoning/longctx/vision 标签可能缺 | adapter.js:787 / routing.js:215,245 |
| ② | dynamicAuto 动态链 | chains.js 有三参覆盖分支，但 adapter 5 处调用全不传第三参，死代码 | chains.js:138 / adapter.js:416,438,457,704,809 |
| ⑦ | forceAccountLayer | normalizeAccounts 丢 flag，pool 仍按透明处理，与 adapter 判定可能不一致 | account-pool.js:75,296 |
| ⑨ | 冷却权威 | 默认双权威并存（legacy 固定时长 + L2 streak 退避），需 healthSingleCooldown:true 才单权威 | health-setup.js:129 / adapter.js:1141 |
| ⑪ | v2.12.0 兜底 | CHANGELOG 称"未启用 health 逐字节 legacy"，但兜底不按 health gating，措辞不准 | adapter.js:1111 / CHANGELOG.md:11 |

### 设计文档核验：哪些是真缺口、哪些是文档过期、哪些禁止复活
- **文档过期（已实现）**：auto 强度动态裁决（SPEC §4 的偏向+任务信号已在 tier-ids.js:124-143,239-280 与 adapter.js:698-759 完整落地并有测试）、chains.auto→smart 迁移、自动测速、quotaCost、position 自动推导一期。
- **真缺口**：dynamicAuto 接线、账本 token 配比反哺 estimateTypicalCost（C5）、首启三选一偏好向导、拓扑 P1 观测接线、probe 计费置信度（依赖宿主透传 billing_source）、quotaRemaining 额度硬健康（连占位都没有；设计写明 future）。
- **明确否决、禁止复活**：独立第四 reasoning 档、全局强度开关、请求级强度状态、关键词/长度/轮次启发式、judge 模型、六因素统一线性加权、机器学习/多臂老虎机跨模型全局择优、预装免费链首、thrifty/swift 自动推导、探测分组二期（需用户先拍板判定口径）。

## 推荐提升路径（按优先级；P0/P1/D1/D2 已落地，剩余候选见文末）

### P0-1：失败恢复提速 —— 可配置请求超时 + 快速切备用（对应数据痛点 #1）
✅ 已完成（commit 58f3f89，后续修复 24e190f；已发版 v2.13.0）
- 问题：502 平均 96.6 秒才失败，用户干等一分半；v2.12.0 兜底虽已上线但要等这 96 秒过后才触发。
- 做法：用 DSH `GenerateOptions.signal?: AbortSignal`（dsh-llm/src/types.ts:322-323,594 已确认存在）给每次 attempt 加可配置超时（如默认 30s，分档：交互 15s / 后台 120s）。超时按 SERVER_JITTER 归类，走已有的 cooldown + 兜底路径，不引入新错误码。
- 价值：把 96 秒的失败压到 30 秒，且兜底提前触发——这是"智能保证成功"最关键的一环。
- 边界：不碰 establishment boundary（已 emit 内容后不 abort）；超时值可配置、默认保守。

### P0-2：修好"默认开"谎言 —— ranking 配置合并保住 routing.enabled（对应落差 #4）
✅ 已完成（commit 58f3f89）
- 问题：用户一配 ranking 键，两层路由静默退化 legacy，而 UI 还显示默认开启。
- 做法：修 index.js:284-297 的合并逻辑，让 positionOverrides 等 routing 子字段合并时保留/补回 `enabled:true`（除非用户显式写了 false）。加回归测试：配 ranking.cost-first + positionOverrides 时 routing.enabled 仍为 true、layer-1 实际参与选路。
- 价值：用户已经在设置页选的"智能路由"才真的生效，不只是一个开关。

### P1-1：让"省钱/效率"名副其实 —— 虚拟模型的默认链差异化（对应落差 #3、数据痛点 #2）
✅ 已完成（commit 7482b1c）
- 问题：cost / speed 与 auto 完全塌到同一个模型；0 请求区分度。
- 做法（推荐）：不硬编码任何具体模型；在自动发现链时按**已验证的事实**做三档排序：cost 档优先已知零价/实测免费；speed 档优先实测 ttft 最低；smart 档保持中立。复用已有的 priceFor（免费信号）与 speedEvidence（实测速度），不发明新评分。用户显式配置的链始终优先，不被覆盖。
- 价值：4 个虚拟模型从"同一个按钮的 4 个标签"变成真的有行为差异。
- 边界：遵循落地规格 C4「不预装免费链首」——排序只用本机实测/用户价格数据，不用内置偏好。

### P1-2：账本 token 配比反哺成本估算（C5，对应真缺口）
✅ 已完成（commit 7482b1c）
- 问题：estimateTypicalCost 只读静态 cfg.tokenMix，真实账本的 usage 配比没有进来，省钱判断不准。
- 做法：从 cost.jsonl 的 input/output/cache_read/cache_write 统计 effectiveMix，作为 estimateTypicalCost 的默认输入；用户显式 tokenMix 优先。已是 C5 的设计承诺，账本解析与配置占位都在，只需接线。
- 价值：让"cost-first"真的按本机真实用量算，而不是拍脑袋的静态配比。

### P2（下一批，先看 P0/P1 效果再定）：✅ TTFT SLA 已落地（2.16.0，实现为「可配置 + 账本标定」：`ranking.speedSla` + `observedSpeedSla`）；剩余：拓扑 P1 观测接线（账本 provider/account_id 基数推断 aggregator）、首启三选一向导、probe 计费置信度根因（需确认宿主是否透传 billing_source）、quotaRemaining 占位与手填额度余量。

## 智能决策数据维度扩展（D1–D4）

**进度（2026-11-30）**：D1/D2 已完成——D1（34c6cb3）随 v2.14.0 tag；D2 由 34c6cb3 与 c633ab5 共同完成，其中 c633ab5 属 2.15.0 内容（不在 v2.14.0 tag 里）。D3/D4 仍为候选。

现状：当前选路评分 `scoreAccounts`（lib/ranking.js:392-430）实际只用 cost / speed / tier / load 四个维度。成本账本（lib/cost-meter.js:124-152）记录了 14+ 字段（failure_code / duration_ms / ttft_ms / cache_read_tokens / estimated_cost_usd 等），但真正进决策的极少。其中 speed 是进程内 EWMA（lib/account-pool.js:149），重启即丢，近 7 万行历史延迟从未回放——大量已记账的事实没有变成"智能"。

### D1（P1.5，最高优先）：可靠性维度进选路评分
- 问题：failure_code 目前只喂健康状态机做离散冷却，不进评分。48h 内 20 次 SERVER(502) 全压在 hy4-flash-free 一个模型上，选它时对"这条路由不稳"全然不知。
- 数据证据：账本 failure_code 已有 20 次 502 记录（平均 96.6s），按 provider/model 聚合即可得到近窗口失败率，无需新增采集。
- 做法与边界：从账本 failure_code 按 provider/model 聚合近窗口失败率，作为新 factor 进 scoreAccounts，或作为既有 cost/speed 的惩罚项；不引入新错误码，不改健康状态机的冷却语义；设样本门槛（如 ≥20）避免稀疏样本误判。不做：不改冷却语义、不新增错误码、不因少量样本给路由打"不稳"标签。
- 价值：让"老出 502 的路由"在评分里自然降权，不必等冷却触发才绕开。
- ✅ **已完成（commit 34c6cb3，随 v2.14.0 打 tag）**：账本 `failure_code` 按账号聚合为可靠性证据注入 `ranking.reliabilityEvidence`，样本门槛与「失败行不进速度证据」的红线均已由回归测试锁定。

### D2（P1.5）：时长长尾维度
- 问题：duration_ms 记了没用。7 条"成功"请求 duration>120s、ttft 最高 254s，事实卡死却算成功；速度评分只看 ttft/tps，抓不到这种长尾卡死。
- 数据证据：账本 duration_ms / ttft_ms 已有分布（duration p50 6.4s / p90 15.1s / p99 47.5s），7 条 >120s 的长尾可直接提取。
- 做法与边界：把 duration 的 p90/p99 或超时占比纳入 speed 惩罚（可与 D1 合并为一个 reliability factor）；必须区分"真成功但慢"与"失败"，不要把 502 的耗时当成功样本。不做：不把失败请求耗时混入成功样本、不引入 judge 模型或关键词/长度/轮次启发式来判定质量。
- 价值：长尾卡死路由降权，减少"请求成功但用户等到崩溃"的体感落差。
- ✅ **已完成（34c6cb3 + c633ab5；34c6cb3 随 v2.14.0 tag，c633ab5 属 2.15.0）**：时长长尾进速度惩罚；c633ab5 补齐账本派生速度证据与 ttft 主导分档，慢首字节不再被高 tps 洗成快档。

### D3（P2）：缓存友好度 ✅ 已完成（2.22.0）
- 问题：cache_read_tokens / cache_write_tokens 目前只进 P1-2 的 token 配比（estimateTypicalCost），没有做成"缓存命中率高 = 实际更便宜更快"的选路信号。
- 数据证据：账本已记录这两个字段，可算 cache read 占比；但近 48h 零计费、数据稀疏，需样本门槛才能下结论。
- 做法与边界：从账本算 cache read 占比，折算进 effectiveCost；设样本门槛避免稀疏误判。不做：证据尚弱，不把它做成独立高权重因子，不因单次缓存命中就永久偏向某路由。
- 价值：对重复上下文场景，缓存命中的路由更划算。
- ✅ **已完成（2.22.0，工作区已改，待提交/未推送）**：`observedCacheShare`（minSamples=20）+ `estimateTypicalCost` prompt 权重折算；实测主路由 share=0.960008（115,272 样本）/3 天窗 0.952886（54,721），付费路由 0.790753（87）；DEFAULT mix 合成价格表 2.735294e-6 → 1.645558e-6（-39.84%），观测 mix 下付费路由约 +92.75%（方向性见「本轮（2.22.0）落地」）。

### D4（P2，需单独立项）：效果/质量维度
- 问题：账本完全没有质量信号，评分无法区分"答得好"与"答得差"。
- 数据证据：无现成字段；设计已明确否决 judge 模型与关键词/长度/轮次启发式（见「明确不做」清单），只剩行为信号可用。
- 做法与边界：只能靠行为信号（同一问题立刻重问、换模型、编辑后重发）反推质量，需新增采集管线；本期不做，只登记为未来方向。不做：不引入 judge 模型、不做关键词/长度/轮次启发式、不在本期承诺实现或排期。
- 价值：若将来能做，是"智能"的最终闭环；当前不承诺。

## 本轮（2.15.0）落地：兜底轮次智能化与真实证据

落地内容（工作区已改，2.15.0 待提交/未推送）：
- **账本结果排序 + provider 轮转**：兜底轮先按「免费/零价优先 → 账本成功历史 → 发现顺序」排序，再按 provider 轮转——所有 provider 的最佳路由先于任何 provider 的第 2 条路由，避免 cap=32 只覆盖少数 provider（实测轮转后前 32 跳覆盖 13/14 个 provider；轮转前只覆盖 2/14）。`observedOutcomes` 从 `cost.jsonl` 按账号聚合 `{ok, fail}`，有成功记录优先、从未成功的排后、无历史居中；失败率只作同成功次数内的次级比较（请求级拒绝会把同一失败签名盖在数百条路由上，失败率不能单独定罪）。排序主键仍是 cost-first（免费/零价先于付费），轮转只在其上按 provider 交错；无证据时排序比较器与旧版一致，轮转只在同一 provider 有多条路由时产生交错（每 provider 1 条路由时与旧版等价）。
- **轮次上限**：新增 volatile `fallbackMaxAttempts`（默认 32、上限 500；非有限值 / 0 / 负数回落默认而不是关闭兜底），只约束发现路由兜底轮，配置链语义不变。
- **同类失败签名早停（最终形态）**：兜底轮内同一失败签名出现在 ≥4 个不同 provider 上即结束该轮并保留最后一个失败作为最终错误；签名 = 失败码 + 上游 message（message 截 160 字符，message 为空时等价 code-only）。只看 code 会在 4 个仅共享 `RATE_LIMIT`、message 各不相同的 provider 上误停，因此最终实现按 code+message 判定。配置链不受影响，`ABORTED` 与已发出可见内容后的失败不计入。
- **测试**：`test/fallback-intelligence.test.mjs` 20 条（纯逻辑 2 + adapter 18），已注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单。

本轮真实账本证据（2026-11-30）：
- **两次风暴各 300 跳 / 已发现 305 条**：一次 422 上下文超限的请求级拒绝，让两次请求各让一轮兜底走过 300 条路由（已发现 305 条、5 条被过滤），耗时 58.1s / 58.6s（约 194–195ms/跳）。32 的上限把 300 跳收敛到 32 跳（约 6s）；轮转后第 4 个 provider 出现在第 4 位（签名口径第 6 位），按此估算早停约 6 跳 / ≈1.2s。
- **309 账号仅 5 个成功**：账本里 309 个账号只有 5 个有成功历史，其余只有失败或无记录。这证明排序必须以「有成功」为正信号、而不是按失败率一票否决——「从未成功」多数只是没被真实流量验证过。

复验结论（task-6，2026-11-30）：全量门禁 33 files / tests 467 / pass 467 / fail 0 / skipped 0，退出码 0；`--unit` 19 files / tests 338 / pass 316 / fail 0 / skipped 22，退出码 0；`fallback-intelligence` 20/20（纯 Node 2 pass / 18 skip）、account-pool + fallback 57/57、四个 wiring 套件 18/18、config + loading 10/10，均退出码 0。结论：**GO**。

## 本轮（2.16.0）落地：可配置 + 账本标定的速度 SLA

落地内容（工作区已改，2.16.0 待提交/未推送）：
- **`ranking.speedSla` 可配**：5 字段 `fastMs` / `normalMs` / `extremeMs` / `fastTps` / `normalTps`（默认 800 / 2500 / 8000 / 40 / 12），缺省合并默认值；出现字段必须有限正数且合并后满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整对象无效。`ranking` 是 volatile，改完即时生效；优先级用户显式合法值 > 账本标定 > 默认，`rankAccountsForHop` / `scoreAccounts` / `explainScore` 同一套。
- **`observedSpeedSla` 账本标定**：成功行 ttft 的 p40 / p75 / p95（nearest-rank、取整、强制严格递增；tps 阈值不标定），样本门槛 200，`window=0` 全账本 / `>0` 最后 N 行。**负载级相对分位，不是绝对 SLA**：fast 恒约 40%，大上下文下「fast（ttft 4205ms）」是相对该负载的快。
- **配置错误语义**：`{}` / `null` / 全非法类型 = 未配置（静默，标定照常生效）；有可用字段但非法（如 `{fastMs:3000}` 与默认 `normalMs:2500` 冲突）= 激活时 warn 恰好 1 次并回落「标定或默认」，不吞标定。
- **测试**：`test/speed-sla.test.mjs` 12 条（纯逻辑，已进 `--unit` 白名单）；`test/d1d2-wiring.test.mjs` 5 条（含 1 条 SLA wiring：证据注入、用户优先、非法 warn 恰好 1 次、空对象静默、volatile 编辑保留标定）。

账本回放（task-9，2026-11-30）：全账本 116243 行 / 92056 条有效 ttft → `fastMs 4205 / normalMs 5855 / extremeMs 9848`（fastTps 40 / normalTps 12）；标定后分档 fast 36829 (40.0%) / normal 40864 (44.4%) / slow 14363 (15.6%)，硬编码 800/2500/8000 对照 fast 0 (0.0%) / normal 51083 (55.5%) / slow 40973 (44.5%)；备选口径 `window=50000` → 4195 / 5650 / 8802（分档 39.7% / 42.6% / 17.7%）。真实 24h 样本（32765 条）硬编码下 fast 0 / normal 18392 / slow 14373。

复验结论（task-15，2026-11-30）：全量门禁 34 files / tests 480 / pass 480 / fail 0 / skipped 0，退出码 0；`--unit` 20 files / tests 351 / pass 328 / fail 0 / skipped 23，退出码 0；`speed-sla` 12/12、`d1d2-wiring` 5/5，均退出码 0。结论：**GO**。

## 本轮（2.17.0）落地：兜底墙钟预算

落地内容（工作区已改，2.17.0 待提交/未推送）：
- **`fallbackBudgetMs`（volatile，默认 60000ms）**：兜底轮从第一次兜底尝试起累计计时，达到预算即停止本轮并保留最后一个失败；只约束发现路由兜底轮，配置链不读该预算（配置链语义完全不变）。
- **与 cap / 早停独立**：`fallbackMaxAttempts`（默认 32、上限 500）、同类失败签名早停、墙钟预算三者独立，取最先触发者。
- **不 abort 在途尝试**：到点只跳过下一次 dispatch，最坏等待 = 预算 + 一次进行中尝试（默认 30s 超时下 60s≈2 次挂起尝试），不是硬 60s。
- **非法值回落、无上限**：0 / 负数 / 非法回落默认 60s（不是关闭保护）；无上限——显式极大值等于用户自行关闭保护，属用户选择。
- **测试**：`test/fallback-intelligence.test.mjs` 20→25 条（预算触发、不影响配置链、cap/预算先触发、非法值回落、零可调度账号路径）；`test/config.test.mjs` 7 条（新增 fallbackBudgetMs volatile/60000 默认断言）。

修复动机：attempt 上限不约束实际等待时长——32 次 × 默认 30s 超时最坏约 16 分钟（background 120s 更久），历史账本出现过 300s TIMEOUT 长尾。

复验结论（task-21，2026-11-30）：全量门禁 34 files / tests 486 / pass 486 / fail 0 / skipped 0，退出码 0；`--unit` 20 files / tests 356 / pass 328 / fail 0 / skipped 28，退出码 0；`fallback-intelligence` 25/25（纯 Node 2 pass / 23 skip）、`config` 7/7、`speed-sla` 12/12、`d1d2-wiring` 5/5，均退出码 0。结论：**GO**。

## 本轮（2.18.0）落地：预算截断超时 + 证据 3 天窗口

落地内容（工作区已改，2.18.0 待提交/未推送）：
- **预算截断超时**：每次兜底尝试 timeout = `max(1, min(该次配置超时, 剩余预算))`，最坏等待从 2.17.0 的「预算 + 一次完整超时」收敛到 ≈预算；配置链不受影响（2 跳 ×200ms / 预算 50ms → 200/201ms 都跑满）。仍不 abort 已发出内容的请求；截断超时按 SERVER 归类并写冷却/健康证据，属自伤信号的已知取舍（P2-3）。
- **证据 3 天窗口**：`filterRecentRows` 只给 `observedOutcomes` 与 `observedSpeedSla` 喂最近 3 天行；缺失/非法 timestamp 保留；tokenMix 全量聚合、reliability/speed 全量 + window=200 不变；窗口内有效 ttft <200 回落默认 SLA 并有 info（无账本静默）。
- **测试**：新增 `test/evidence-recency.test.mjs` 6 条（已进 `--unit` 白名单）；`test/fallback-intelligence.test.mjs` 25→27 条（截断末跳 deadline、大预算不截断）。

账本回放（task-24，2026-11-30）：
- 116,243 行中 3 天窗口 55,511 行（47.8%），有效 ttft 54,774。
- SLA：全量 4205/5855/9848 → 近 3 天 4158/5631/8809。
- outcome：成功组 5→4；`opencode-go/deepseek-v4.1-flash` `{ok:87,fail:2}` → `{ok:0,fail:2}`（6 天前成功不再压制近期路由）。
- 预算截断实测：3 路由 ×160ms / 预算 240ms → 兜底末跳 79–81ms（脚本 160ms）、兜底轮 ≈240ms = 预算；配置链 2 跳 ×200ms / 预算 50ms → 两跳各 200/201ms 都跑满、不受影响。

已知轻微（不阻塞发布）：用户闲置 >3 天导致窗口为空时静默回落默认分档（日志只在 `recentRows` 非空时打）；日志里的「200-sample minimum」是 `observedSpeedSla` 默认值的字面镜像。

复验结论（task-28，2026-11-30）：全量门禁 35 files / tests 494 / pass 494 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 21 files / tests 364 / pass 334 / fail 0 / skipped 30，退出码 0；`fallback-intelligence` 27、`evidence-recency` 6、`speed-sla` 12、`d1d2-wiring` 5、`config` 7。结论：**GO**。

## 本轮（2.19.0）落地：截断超时去噪

落地内容（工作区已改，2.19.0 待提交/未推送）：
- **标记**：账本行新增可选 `timeout_truncated: true`（仅预算截断时写，旧行/普通行键不存在）；截断轮最终错误仍 SERVER、保留 lastFailure，文案追加 ` (fallback budget)`（普通 per-attempt 超时无后缀）。
- **证据去噪**：截断失败不再写账号冷却、L1/L2 健康、outcome 证据与 reliability 证据，也不计入同类失败早停签名；`observedOutcomes` / `observedReliability` 跳过标记行（可靠性里不进任何分母）。
- **冷启动回放**：`hydrateHealthEvidence` 入口过滤标记行，日志 `budget-skipped=N`；1 成功 + 5 标记 SERVER → L1 HEALTHY / L2 ACTIVE、fails=0，对照 5 无标记 → DEGRADED / COOLING、fails=5。
- **测试**：`fallback-intelligence` 27→28、`ranking` 41→42、`persistence` 19→20 条。

口径差异（P2-2）：`cost-stats` / `query-cost` 的失败笔数仍包含截断行（成本视角：这次尝试确实没产出），只有健康/排序证据去掉它。

维护提示（P2-1，不阻塞发布）：过滤目前在 `hydrateHealthEvidence` 入口；未来若新增直接调用 `hydrateRouteEvidence` / `hydrateAccountEvidence` 的调用方，必须先自行过滤标记行。

复验结论（task-34，2026-11-30）：全量门禁 35 files / tests 497 / pass 497 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 21 files / tests 367 / pass 336 / fail 0 / skipped 31，退出码 0；`fallback-intelligence` 28、`ranking` 42、`persistence` 20、`health` 66、`health-snapshot` 16、`account-pool` 37、`evidence-recency` 6、`speed-sla` 12、`config` 7。结论：**GO**。

## 本轮（2.20.0）落地：统一证据时间窗

落地内容（工作区已改，2.20.0 待提交/未推送）：
- **`ranking.evidenceWindowDays`**：默认 3 天、clamp [1,365]、非法回落默认；统一 outcome / 速度 SLA / reliability / speed 四类证据的时间窗，且都用窗内全部行（`window:0`）；tokenMix 仍全量聚合。**读取期配置**：激活时一次性注入，改完需重启；`normalizeRankingConfig` 不保留该键，`index.js` 从原始 config 读取；解析只用数字（数字字符串可用，boolean/array 会强转，不建议依赖）。
- **修复 last-200 失效**：旧接线 reliability/speed 用 row-window=200，真实账本最后 200 行被历史风暴占满，主路由仅 16 样本 <20 门槛 → 两个证据回放均 null（0 账号）；改为窗内全部行后恢复。
- **测试**：`ranking` 42→43、`d1d2-wiring` 5→6（1 天 vs 默认 3 天窗、`window:0` 保住被 last-200 丢掉的主路由 20 行）。

真实账本回放（2026-11-30 当前账本）：116,243 行中近 3 天 55,477 行；旧接线 reliability/speed 均 null（0 账号），新接线 reliability 6 账号、speed 1 账号；主路由 `hop:x-opencode-free/hy4-flash-free` samples=54,765、failRate=0.000803、slowRate=0.0368、ttft 中位 4,483ms、tps 中位 48.04；同一时间窗 SLA 4157/5631/8805（全量对照 4205/5855/9848）。

已知轻微（P2-4，不阻塞发布）：3 天窗内仍有 4 个历史风暴残留账号（20 样本、failRate=1）获得可靠性惩罚；因 `reliabilityPenalty` 只在同一 hop/model 的账号域内生效，单账号域不改变排序、无跨路由误判；2.21.0 已通过「每请求 request_id + 请求级失败剔除」处理该类问题（见下）。

复验结论（task-36，2026-11-30）：全量门禁 35 files / tests 499 / pass 499 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 21 files / tests 369 / pass 337 / fail 0 / skipped 32，退出码 0；`ranking` 43、`d1d2-wiring` 6、`fallback-intelligence` 28、`persistence` 20、`evidence-recency` 6、`speed-sla` 12、`config` 7。结论：**GO**。

## 本轮（2.21.0）落地：请求级失败剔除

落地内容（工作区已改，2.21.0 待提交/未推送）：
- **`request_id` 每请求一个**：adapter 在 `stream()` 开始时生成一次，同一请求的配置链与兜底轮所有尝试共享；`CostMeter` 缺省 / 空串仍回退 `randomUUID()`（旧调用 / 旧行行为不变）。
- **`dropRequestLevelFailures(rows,{minProviders:4})`**：按 `request_id` 分组，同一请求内同一失败签名（`failure_code` + 完整脱敏 `failure_message`）覆盖 ≥4 个不同 provider 时剔除该请求的失败行（成功行保留）；与兜底早停同一判定口径；历史行 id 唯一 → no-op；`index.js` 只对 evidenceRows 应用，`tokenMix` 仍全量，日志 `request-level dropped=N`。
- **测试**：`fallback-intelligence` 28→30、`ranking` 43→44。

回放（task-40，2026-11-30）：历史 116,243 行 / 116,243 唯一 `request_id` → 剔除 0；近 3 天 55,477 行 → 剔除 0；合成风暴 5 行 → 保留 1 条成功行、剔除 4；一次请求 3 跳 → 同一 id；两次请求 → 两个 id。

限制（P2-1/P2-2/P2-3，保守方向，不阻塞发布）：
- 一个请求级请求会剔除其全部失败行（含同请求内不同签名，如 QUOTA）；账号级冷却 / 健康仍由 adapter 单独写入，不受影响（2.21.1 已改为按签名精确剔除，见下）。
- 签名用完整脱敏 message：若同类失败在 4 个 provider 上各带 provider 前缀，签名不聚合、不会被剔除（保守；真实风暴主签名覆盖 10 provider 仍成立）。
- `cost-stats` / `query-cost` 的失败笔数仍包含这些行（行照写），与证据层剔除是两套口径。
- `minProviders` 是内部参数、无配置入口，暂不做上下限保护。

复验结论（task-40，2026-11-30）：全量门禁 35 files / tests 502 / pass 502 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 21 files / tests 372 / pass 339 / fail 0 / skipped 33，退出码 0；`fallback-intelligence` 30、`ranking` 44、`account-pool` 37、`query-cost` 11。结论：**GO**。

## 补丁轮（2.21.1）：按签名精确剔除 + 类型拒绝

修复内容（工作区已改，2.21.1 待提交/未推送）：
- **`dropRequestLevelFailures` 按签名精确化**：对同 `request_id` 内每个失败签名分别统计 distinct provider，只剔「该签名 ≥4 provider」的行；同请求其它签名（如单 provider 的 QUOTA）与成功行保留——修复 2.21.0「同请求有任意签名达阈值就剔全部失败行」的过度剔除。
- **`resolveEvidenceWindowDays` 显式拒绝 boolean/array**：`true` / `false` / `[]` / `[7]` → 默认 3；数字与数字字符串行为不变（`"7"`→7、`"3.9"`→3）。

回放（task-44，2026-11-30）：历史 116,243 行剔除 0；近 3 天 55,477 行剔除 0；合成「storm(4 provider)+QUOTA+成功」6 行 → 保留 2 条（QUOTA+成功）、只剔 storm 4 行；端到端 41 行 → evidenceRows 21、dropped=20，QUOTA 证据保留。

复验结论（task-44，2026-11-30）：全量门禁 35 files / tests 502 / pass 502 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致（条数未变）；`--unit` 21 files / tests 372 / pass 339 / fail 0 / skipped 33，退出码 0；`ranking` 44、`fallback-intelligence` 30、`d1d2-wiring` 6。结论：**GO**。

## 本轮（2.22.0）落地：D3 缓存占比折算

落地内容（工作区已改，2.22.0 待提交/未推送）：
- **`observedCacheShare(rows,{minSamples:20})`**：按账号聚合成功行 `share = Σcache_read / Σ(input+cacheRead)`；失败 / 无效 usage / 零 prompt 跳过，样本不足无条目。
- **成本折算**：`estimateTypicalCost` 非显式 tokenMix 时按 share 重分配 prompt 权重再按价格表 blend；显式 tokenMix 不重分配；cacheRead 价格缺省回退 input 时数学 no-op。`tokenMixExplicit` 是内部 provenance（默认/派生 false、显式 true），不进用户配置 / 序列化 / 表单。
- **接线**：`index.js` 用 evidenceRows 注入 `cacheShareEvidence`（volatile 编辑 carry），日志 `cache-share accounts=N`。
- **测试**：`ranking` 44→46、`d1d2-wiring` 6→7。

真实账本与合成回放（task-48，2026-11-30）：主路由 share=0.960008（115,272 样本）/ 3 天窗 0.952886（54,721）；付费路由 `opencode-go/deepseek-v4.1-flash` share=0.790753（87）；合成价格表 `{input:3e-6,cacheRead:3e-7,output:1.5e-5}` + DEFAULT mix：`2.735294e-6` → `1.645558e-6`（-39.84%）。方向说明（非普适折扣）：换账本观测 mix（约 96%）时同一付费路由约 +92.75%、主路由约 -0.2%；命中率低于全局口径更贵、高于更便宜。免费路由价格 0，无成本影响。

复验结论（task-48，2026-11-30）：全量门禁 35 files / tests 505 / pass 505 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 21 files / tests 375 / pass 341 / fail 0 / skipped 34，退出码 0；`ranking` 46、`d1d2-wiring` 7、`fallback-intelligence` 30。结论：**GO**。

## 补丁轮（2.22.1）：账本读取流式化 + 退出同步落盘

落地内容（工作区已改，2.22.1 待提交/未推送）：
- **`readLedgerRows` 异步流式**：`createReadStream` + `readline` 逐行解析；`≤4MB` 同步快路径；256MB 上界（超过只读尾部并 warn，截断丢弃半首行）；`smallSyncBytes` 测试 seam 夹到 4MB。
- **dispose 同步落盘**：`CostMeter.closeSync()` 用 `appendFileSync` 落盘队列剩余（≤16 条 / 2s），清 flush timer，之后 `record` 忽略、重复调用不抛。
- **测试**：新增 `ledger-read` 10 条（全量 36 files / 515）；`d1d2-wiring` 7、`fallback-intelligence` 30。

实测（task-60，2026-11-30）：真实账本 116,243 行 / 70,099,107 bytes / truncated=false；默认异步读事件循环最大间隔 4.4–6.1ms（旧同步 310ms 级）；`smallSyncBytes:1e9` 读 70MB 仍走异步、timer 延迟 0.2ms（修复前 256ms）；证据计数与 2.22.0 完全一致（reliability 6、speed 1、cacheShare 1、outcomes 309、mix.input 7.334404、SLA 4157/5631/8805）。

复验结论（task-60，2026-11-30）：全量门禁 36 files / tests 515 / pass 515 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 22 files / tests 385 / pass 351 / fail 0 / skipped 34，退出码 0；`ledger-read` 10、`d1d2-wiring` 7、`fallback-intelligence` 30。结论：**GO**。

## 补丁轮（2.22.2）：审计 P0/P1 修复

修复内容（工作区已改，2.22.2 待提交/未推送）：
- **P0 默认 costDir 下账本证据从未注入**：`costDir=''` → `dir: undefined` → 证据读取整体跳过；现 `initialCost.dir ?? meter.dir` 解析到 `~/.dsh/smart-provider`，2.15 兜底排序 / 2.16 SLA 标定 / 2.20 时间窗 / 2.21 请求级剔除 / 2.22 缓存占比在生产默认配置上首次真正生效；补临时 HOME 子进程 wiring 用例 + 「有行无证据」info。
- **P1-1 L2 时间戳**：`rebuildFromLedger(...,{fallbackNow:0})`，缺失 / 非法 timestamp 行输给 live 证据（与 L1 一致）。
- **P1-2 outcome 键**：`hop:provider/model`（行含 `actual_provider` + `actual_model`），否则回退 `account_id`，与 adapter `outcomeRank` 一致。
- **P1-3 ABORTED**：`isRouteEvidenceFailure` 排除 ABORTED（reliability 连分母、outcomes 均不计）。
- **测试**：`d1d2-wiring` 8、`ranking` 48、`persistence` 21、`health` 66、`ledger-read` 10、`fallback-intelligence` 30。

真实账本默认路径回放（task-63，2026-11-30）：rows 116,243 / bytes 70,099,107 / truncated=false；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4155/5627/8800；主路由 failRate 0.000807。

已知轻微（P2，不阻塞发布）：6 处既有测试 `apply` 未传 `costDir`，会只读用户真实账本（实测无环境依赖，+0.75s）；后续补空临时 `costDir` 即可 hermetic。

复验结论（task-63，2026-11-30）：全量门禁 36 files / tests 519 / pass 519 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 22 files / tests 389 / pass 354 / fail 0 / skipped 35，退出码 0；`d1d2-wiring` 8、`fallback-intelligence` 30、`ranking` 48、`persistence` 21、`health` 66、`ledger-read` 10。结论：**GO**。

## 补丁轮（2.22.3）：审计 P2 清理（一）

清理内容（工作区已改，2.22.3 待提交/未推送）：
- **`failureSignature` 统一**：早停与 `dropRequestLevelFailures` 共用（脱敏、300 字符 + `…[truncated]`、幂等、code 空 → UNKNOWN）；修复旧 160 字符前缀导致「早停触发但账本剔除 0 行」。
- **分层轮转**：free → outcome → discovery 各自层内 provider 轮转，付费路由不再越过其它 provider 的免费路由。
- **未来时间上界**：`filterRecentRows` 的 `maxFutureMs` 默认 1 小时，未来行丢弃，缺失 / 非法 timestamp 保留。
- **`smart-status` 公开视图**：`publicRankingView` 剔除 `effectiveMix` / `tokenMixExplicit` / `*Evidence`。
- **`tokenCount` 清洗**：NaN / Infinity / 非数字字符串 / 负数 → 0（数字字符串会被强转）。
- **测试**：`fallback-intelligence` 32、`ranking` 52、`d1d2-wiring` 8、`ledger-read` 11、`evidence-recency` 6（全量 36 / 526）。

真实账本回放（task-71，2026-11-30）：rows 116,243 / truncated=false / bytes 70,099,107；recent 55,231、dropped 0；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4154/5626/8797。

复验结论（task-71，2026-11-30）：全量门禁 36 files / tests 526 / pass 526 / fail 0 / skipped 0，退出码 0，独立跑 3 次一致；`--unit` 22 files / tests 396 / pass 359 / fail 0 / skipped 37，退出码 0；`fallback-intelligence` 32、`ranking` 52、`d1d2-wiring` 8、`ledger-read` 11、`evidence-recency` 6。结论：**GO**。

## 补丁轮（2.22.4）：测试 hermetic + 健康命令权威源

落地内容（工作区已改，2.22.4 待提交/未推送）：
- **测试 hermetic**：`p1-wiring` 4 处 + `timeout-wiring` 2 处 `apply` 改传空临时 `costDir`（套件 0.91s → 0.16s）；`pricing` gen fixture 改用临时 `DSH_HOME`（从 `DSH_NODE_EXECUTABLE` / 安装根锚定真实 yaml 包，不依赖 `$HOME`）。
- **健康命令权威源**：`smart-health` / `smart-status` 统一走 `healthReader()`（L2 优先、legacy cooldown 兜底）；`smart-health` 行新增 `state`；`smart-status` 的 `cooldowns` 改为快照 COOLING 行 + `health:{enabled,accounts,cooling}` 摘要；修复 `healthSingleCooldown` 下误报「全健康」。
- **清理**：两处死代码（adapter 无效 `relatedId` 三元、ranking 未用 `values` 聚合）。
- **测试**：`p1-wiring` 10、`timeout-wiring` 2、`pricing` 12；全量 36 / 527。

复验结论（task-73，2026-11-30）：真实 HOME 全量 36 files / 527 tests / 527 pass / 0 fail / 0 skipped 退出码 0（独立跑 2 次一致）；空临时 HOME 同样 527/527/0/0 退出码 0（关键证据）；`--unit` 22 files / 396 tests / 359 pass / 0 fail / 37 skipped 退出码 0；`p1-wiring` 10、`timeout-wiring` 2、`pricing` 12；连续 3 次 wiring 套件稳定。结论：**GO**。

## 补丁轮（2.22.5）：健康层请求级去噪 + pricing 基建

落地内容（工作区已改，2.22.5 待提交/未推送）：
- **实时去噪**：adapter `isRequestLevelFailure`（复用早停签名与阈值 4）在 finish / catch 分支对请求级失败跳过 `#noteAttemptOutcome` / `#setCooldown`，签名照常记录、早停照常触发；前 3 次无法判定仍写（有界）。6 provider 风暴实测 cooldowns / L1 / L2 只含前 3 个。
- **冷启动去噪**：`hydrateHealthEvidence` 在 `timeout_truncated` 过滤后调用 `dropRequestLevelFailures`，日志 `request-level-skipped=N`，与 ranking 证据同函数同阈值。
- **pricing 基建**：`findYamlPackage` 从 `process.execPath` / `DSH_NODE_EXECUTABLE` 推导 app root（asar / unpacked / 已知安装根），删除 passwd 真实 home 依赖；asar 内 yaml 复制到临时 fixture + `createRequire` 校验；不可用时 skip；本机命中 `/opt/DSH NEXT/resources/app.asar/node_modules/yaml`，真实 / 空 HOME skipped=0。
- **测试**：`fallback-intelligence` 33、`persistence` 22、`pricing` 12；全量 36 / 529。

已知轻微（不阻塞发布）：
- 冷启动按请求整体剔除，live 阶段前 3 家写入的有界健康证据重启后不回放（保守方向，符合意图）。
- 无 yaml 的安装上 2 条 gen 用例会 skip；CI 建议显式断言 yaml 可用。

复验结论（task-77，2026-12-01）：真实 HOME 全量 36 files / 529 tests / 529 pass / 0 fail / 0 skipped 退出码 0（独立跑 2 次一致）；空临时 HOME 同样 529/529/0/0 退出码 0（独立跑 3 次一致，关键证据）；`--unit` 22 files / 398 tests / 360 pass / 0 fail / 38 skipped 退出码 0；`fallback-intelligence` 33、`persistence` 22、`pricing` 12。结论：**GO**。

## 补丁轮（2.22.6）：成本统计结果缓存

落地内容（工作区已改，2.22.6 待提交/未推送）：
- **`readCostStats` / `readCostDetail` 结果缓存**：模块级结果缓存（非行缓存）：键 `source|mtimeMs|size` + 查询参数（stats since、detail offset/limit）；每次 `statSync` 取身份；TTL 30s（`opts.ttlMs` 注入）、最多 8 条 LRU、写入 / 创建文件自动失效、缺文件 `missing` 键。
- **`smart-cost`** 改走 `readCostStats(meter.dir)`，输出字段不变；remote / settings 共享缓存。
- **实测**：stats 首次 310.3ms → 命中 0.080ms；detail 首次 379.4ms → 命中 0.091ms；命中返回同一对象；append 后 records 1→2 自动失效。
- **测试**：`query-cost` 11、`cost-stats-cache` 6（新增，全量 37 / 535）。

已知轻微（不阻塞发布）：
- detail 翻页到新 offset 仍会整读一次账本（≤200 行/页、8 条上限），相比改动前「每次都整读」无回归。
- `ttlMs:0` 是「下一毫秒过期」（严格 `>` 判定），仅测试注入用。

复验结论（task-81，2026-12-01）：全量门禁 37 files / 535 tests / 535 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 404 tests / 366 pass / 0 fail / 38 skipped 退出码 0；`query-cost` 11、`cost-stats-cache` 6。结论：**GO**。

## 补丁轮（2.22.7）：客户端契约修复（一）

落地内容（工作区已改，2.22.7 待提交/未推送）：
- **账号 ranking 嵌套**：6 字段（`tier` / `speedTier` / `priceTier` / `costModel` / `quotaCost` / `priority`）改写入 `account.ranking.*`；顶层旧值只读迁移回退，保存时删除 flat 副本；`free-ui-chain` 假绿断言改为真查嵌套 + 宿主 `normalizeAccountRanking` 探针（6 字段 + `priceMultiplier` / `weight` 生效）。
- **链路外层键**：客户端 `CHAIN_KEY_IDS` 与宿主 `CHAIN_MODEL_KEYS` 集合相等（测试锁定）；两处下拉改虚拟档位、新增组默认 `smart`、Overview 未配置显示「自动发现」（7 语言）；删除 3 组真实 model id 默认链。
- **测试**：`free-ui-chain` 12→14、`health-ui` 3、`stats-host` 7、`remote-surface` 16（全量 37 / 537）。

已知 P2（下一轮顺手补）：save 删除列表仍漏 `priceMultiplier`（顶层残留、宿主只读嵌套、功能无损），flat→nested 迁移缺回退；`{...raw}` 保留任意旧 flat 键（宿主忽略）。

复验结论（task-86，2026-12-01）：全量门禁 37 files / 537 tests / 537 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 406 tests / 368 pass / 0 fail / 38 skipped 退出码 0；`free-ui-chain` 14、`health-ui` 3、`stats-host` 7、`remote-surface` 16；宿主 normalize 只读探针确认 6 字段 + `priceMultiplier` / `weight` 生效、链路键集合相等。结论：**GO**。

## 补丁轮（2.22.8）：客户端 P2 清理（一）

落地内容（工作区已改，2.22.8 待提交/未推送）：
- **flat ranking 残留**：保存删除列表扩为 9 键（6 核心 + `priceMultiplier` / `weight` / `priceOverrides`），读取 nested 优先、flat 回退迁移，测试覆盖「保存后无 flat 键」。
- **health 关闭空态**：`enabled:false` 时 Overview / AccountsTab 显示专用文案（7 语言），空态只在 enabled 且 `count===0` 时出现。
- **cost pill dock**：按真实 `conversation.input.dock` 判断（兼容旧 `input.dock`）。
- **ru 词表**：`virtualModel.smart` 与客户端内联对齐（`Интеллектуальный`）。
- **实测计费显示**：`bestTag` 选择器（free measured / declared / weak + 实测付费 `level:'none'` + 真实 source 记 1、`source:'none'` 哨兵 0），`freeForAccount` / `freeForRoute` 委托 `accountHealthTag` / `routeHealthTag`，经账号表与路由表两个真实调用点到达 `freeTagText` → `health.paidMeasured`；`source:'none'` 仍「暂无数据」，ledger 免费 / declared / 无 tag 路径不变。测试改为经真实调用链。
- **测试**：`free-ui-chain` 16、`health-ui` 3、`stats-host` 7、`remote-surface` 16（全量 37 / 539）。

复验结论（task-94 / task-95，2026-12-01）：全量门禁 37 files / 539 tests / 539 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致，且 `git diff --check` exit 0）；`--unit` 23 files / 408 tests / 370 pass / 0 fail / 38 skipped 退出码 0；7 语言成对检查；真实调用链测试覆盖账号 / 路由两表。结论：**GO**。

## 补丁轮（2.22.9）：客户端 P2 清理（二）

落地内容（工作区已改，2.22.9 待提交/未推送）：
- **i18n**：策略 / 预设改 `labelKey` / `descKey`（28 键）+ costPill 3 键，7 语言内联补齐；渲染只经 `t()`，三数据区无 CJK；`MODEL_LABELS` 去中文括号只留品牌名。
- **cost pill**：统计起点缺失显示「无通道」空态；手动刷新有 disabled / 刷新中 / 已刷新 / 错误反馈；正常轮询不变。
- **`injected()` 合并**：单次 `smartProvider` 解析，`costService` 同源。
- **死代码**：删除 `VIRTUAL_MODEL_IDS` / `DEFAULT_VIRTUAL_MODEL` / `jsonParse` / `FREE_MODEL_STATUS` / `cfg.cost` 回退；`CUSTOM_PROVIDERS` / `CUSTOM_MODELS` 因 `scripts/gen-custom-routes.mjs` marker 与 registry 引用保留。
- **README 入口口径**：`fallbackMaxAttempts` / `fallbackBudgetMs` / `timeoutMs` / `costDir` / `costEnabled` 无自定义设置页控件，走插件配置表单 / 配置文件（volatile 生效无需重启）。
- **测试**：`free-ui-chain` 19、`health-ui` 3、`stats-host` 7、`remote-surface` 16（全量 37 / 542）。

已知轻微（不阻塞发布）：`locale/*.json` 打包镜像未同步 31 个新键（当前无消费方，未来宿主侧 surface 需补）；刷新 notice 常驻不清空。

复验结论（task-97，2026-12-01）：全量门禁 37 files / 542 tests / 542 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 411 tests / 373 pass / 0 fail / 38 skipped 退出码 0；7 语言成对检查、三数据区无 CJK、cost pill 状态机测试。结论：**GO**。

## 功能轮（2.23.0）：设置页高级参数

落地内容（工作区已改，2.23.0 待提交/未推送）：
- **`AdvancedSettingsCard`**：路由 Tab 新增 5 个 volatile 控件——`timeoutMs`（占位 30000，留空 / 非法不写，clamp ≥1）、`fallbackMaxAttempts`（占位 32，clamp 1..500）、`fallbackBudgetMs`（占位 60000，clamp ≥1000）、`costDir`（文本，占位默认 `~/.dsh/smart-provider`，trim 空不写）、`costEnabled`（开关默认 true）。写入经 `ADVANCED_VOLATILE_KEYS` 白名单 + 唯一 `mutate([{op:'set', path:[key], value}], revision)`，只写宿主 schema 的 volatile 键；保存即生效、无需重启。
- **i18n**：18 个 `advancedParams.*` 键 × 7 语言，渲染路径无 CJK。
- **测试**：`free-ui-chain` 20（ADV-1：白名单 / 唯一 mutate / 留空不写 / clamp / 控件挂载 / 18 键 × 7 语言 / 无 CJK）。

已知 P3（不阻塞发布）：`costDir` 清空后不写（设置过自定义目录后无法清空回退默认，help 文案只在从未设置时成立）；保存进行中的第二次 blur 被 busy 守卫丢弃；数值仅在 blur 时提交。

复验结论（task-101，2026-12-01）：全量门禁 37 files / 543 tests / 543 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 412 tests / 374 pass / 0 fail / 38 skipped 退出码 0；控件路径与 i18n 成对检查。结论：**GO**。

## 补丁轮（2.23.1）：客户端 P3 清理

落地内容（工作区已改，2.23.1 待提交/未推送）：
- **`costDir` 清空回退**：trim 空时写 `''`（schema 默认即默认目录），「留空使用默认目录」对已设置过自定义目录的情况也成立；仍走白名单 + 唯一 mutate。
- **cost pill notice**：`manualRefresh` 先清旧 notice；提示 4 秒后自动清除（定时器替换 + 卸载清理），不再常驻。
- **locale 镜像同步**：7 文件各 41 个扁平键、键集合一致；覆盖命名空间值与内联一致，JSON 独有 meta / setting 保留。
- **测试**：`free-ui-chain` 22（locale 键数 / notice 定时器 / costDir 写空），全量 37 / 545。

复验结论（task-105，2026-12-01）：全量门禁 37 files / 545 tests / 545 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 414 tests / 376 pass / 0 fail / 38 skipped 退出码 0；locale 键数 7×41。结论：**GO**。

## 补丁轮（2.23.2）：收尾两项

落地内容（已提交 b9f5450，本地，未 push）：
- **`CostMeter.closeSync` 在途 flush 顺序**：flush 在飞时置 `closePending` 返回，flush 的 finally（`flushing=false` 后）同步写剩余队列并清 flag，账本行严格按 `seq` 升序、不丢数据；无在途 flush 行为不变，异步 `close()` 不变，重复 closeSync 不重复写。
- **高级参数 busy 补存**：`busyRef` 单飞 + `pendingRef` 记最新值 + `revisionRef` 最新 revision；当前保存完成后若 pending 与刚保存值不同才补存一次，不并发 mutate、不产生重复键；删除未使用的 `busy` state。
- **测试**：`ledger-read` 12（`seq` [1,2,3,4] 顺序用例）、`free-ui-chain` 23（ADV-2）、`fallback-intelligence` 33；全量 37 / 547。

已知轻微（不阻塞发布）：`pendingRef` 单槽（一次保存期间连续 blur 两个不同字段只保留最后一个，按「记最新值」口径可接受）。

复验结论（task-109 + task-112，2026-12-01）：全量门禁 37 files / 547 tests / 547 pass / 0 fail / 0 skipped 退出码 0（独立跑 3 次一致）；`--unit` 23 files / 416 tests / 378 pass / 0 fail / 38 skipped 退出码 0。结论：**GO**。

## 功能轮（2.24.0）：账号池四档策略（多账号池化一期）

落地内容（工作区已改，2.24.0 待提交/未推送）：
- **`account.ranking.poolStrategy`**（auto / rotate / failover / cost-perf）：按账号可配，只对同提供商（`provider ===` hop provider）账号子序列生效；hop-provider 无标注逐字节不变；非本 hop 标注对该 hop 无效。
- **分组与排序**：hard priority 层先行 → 层内按配置出现序分连续组（无标注各自默认组）→ 组内策略排序；`auto` = 全局最佳比较器（AUTO 为插件智能扩展点，一期语义即全局最佳，后续按维度数据演进）、`rotate` = 使用量升序 tie 配置序、`failover` = 本账号 priority 升序忽略全局 strategy/legacy、`cost-perf` = cost-first 评分含 reliability / speed（订阅账号按 quotaCost 折算）。只重排 `plan()` 账号顺序，模型 / hop / 冷却 / 健康 / 首成功语义不变。
- **账本维度**：`attempt_index`（成功 / 失败、请求内从 1、fallback 累计、新请求复位）、`retry_after_ms` / `cooldown_until_ms`（仅失败行），旧行容忍。
- **设置页**：池策略枚举 + priority 帮助文案修正（hard 模式 priority 压在含等级总分之上）；i18n 7 语言成对。
- **测试**：`account-pool` 47、`ranking` 54、`ledger-read` 13、`free-ui-chain` 24（全量 37 / 561）。

已知轻微（不阻塞发布）：hop 子序列内部分标注时，未标注的 hop 账号各自成默认组按配置序；`poolStrategyOrder` 假设 cfg 已归一化（生产路径已归一化）。

复验结论（task-117 + task-121，2026-12-01）：全量门禁 37 files / 561 tests / 561 pass / 0 fail / 0 skipped 退出码 0（真实 HOME 2 次 + 空 HOME 1 次一致）；`--unit` 23 files / 420 tests / 382 pass / 0 fail / 38 skipped 退出码 0。结论：**GO**。

## 补丁轮（2.24.1）：账号维度聚合（AUTO 数据基座）

落地内容（已提交 a88545b，本地，未 push）：
- **`observedAccountAttempts(rows,{minSamples=5})`**：按账号聚合 `attempts` / `failures` / `rate429` / `cooldownUntilMs {median,max}`（到期时刻，非时长）/ `retryAfterMs` / `attemptsToSuccess` / `firstTrySuccessRate`；`minSamples` 可注入、无效值逐指标剔除、样本不足省略键、空输入 `{}`。
- **接线**：`publicRankingView` 恒含 `accountDimensions`（无账本 `{}`，不泄内部键）；`index.js` 同窗口注入、仅非空写、计入「无证据跳过 reconfigure」与日志；`smart-status` 自动带上。
- **只读**：不改 `plan()` / 选择行为，为 AUTO 策略提供数据基座。
- **真实账本**：116,243 行 / 70,099,107 bytes，3 天窗口 48,971 行 → 7 个账号；主账号 48,286 attempts / 41 failures / rate429=0。
- **测试**：`ranking` 56、`d1d2-wiring` 10（全量 37 / 565）。

复验结论（task-123，2026-12-01）：全量门禁 37 files / 565 tests / 565 pass / 0 fail / 0 skipped 退出码 0（真实 HOME 2 次 + 空 HOME 1 次一致）；`--unit` 23 files / 424 tests / 384 pass / 0 fail / 40 skipped 退出码 0。结论：**GO**。

## 文档轮（2.24.2）：订阅多开可行性调研

落地内容（已提交 6edf4eb）：
- 新增 `docs/调研报告-同提供商多账号与订阅多开可行性.md`：API-key 型同厂商多账号结构可行已实证（`providers` 字典 route key 唯一身份、双路由各自 `apiKeyEnv`、每请求 resolve + 快照冻结、记录同 scope 共存）；OAuth / 订阅型双会话在 `llm-pi-ai` 家族内结构不可行（登录流只按 catalog provider id 注册、每厂商一个记录地址、第二条路由无登录流/不复用 oauth auth、重复登录覆盖、登出真删、手写 grant 无效）；厂商专属池插件已内置多开；锁与安全边界。
- README §四池策略末尾加指引；路线图关闭「多账号池化二期：订阅登录多开」。
- 验证：`node --check` exit 0；`--unit` 424 / 384 / 0 / 40 exit 0；版本四处一致；文档无 key / token / grant 值。

本版本连同 2.15.0–2.24.1 一并首次打 tag 发布（上个 tag 为 v2.14.0；中间版本只进 CHANGELOG，未单独发 tag）。

## 下一批候选（2026-11-30 更新）
- ✅ **D3 缓存友好度**：已完成（2.22.0：`observedCacheShare` + prompt 权重折算，见「智能决策数据维度扩展」D3 与「本轮（2.22.0）落地」）。
- **D4 效果/质量维度**（保留，需单独立项）：只能靠行为信号，本期不承诺。
- ✅ **证据窗口长度调优**：已完成（2.20.0：`ranking.evidenceWindowDays` 默认 3 天、clamp [1,365]，四类证据统一时间窗；读取期配置，见本轮落地）。
- ✅ **请求级失败码从证据排除**：已完成（2.21.0：每请求 `request_id` + `dropRequestLevelFailures`，见本轮落地）。
- **缓存占比口径调优**：当前 `minSamples=20`、走 evidenceRows（时间窗 + 请求级剔除）；可评估按账号样本量自适应门槛，以及付费路由 <20 样本时是否回退全局 mix。
- **账本体积增长与归档**：当前 116,243 行 / 70MB、日增约 10MB；256MB 读取上界约覆盖 25 天，可评估按天归档 / 压缩，或让读取上界与证据窗口联动。
- **测试 hermetic 化（P2）**：6 处既有 `apply` 用例未传 `costDir`，会只读用户真实账本（实测无环境依赖，+0.75s）；后续补空临时 `costDir` 即可隔离。
- **审计 P2 清理（二）**：按 verifier 清单继续清理剩余 P2（本轮已完成五项：签名统一、分层轮转、未来时间上界、smart-status 公开视图、token 清洗）。
- **pricing yaml 包锚定（P2）**：`findYamlPackage` 写死 `/opt/DSH NEXT`、`/usr/lib/dsh-next`，本机从 passwd 真实 home 的 profile 命中；跨机器布局变化会失效（有 passwd 兜底）。后续改为从 DSH 安装根解析，缺失时 skip。
- **健康回放与前 3 家证据（P2）**：冷启动按请求整体剔除，live 阶段前 3 家写入的有界健康证据重启后不回放（保守方向）；可评估是否保留前 3 家或加窗口。
- **pricing yaml 缺失的 CI 断言**：无 yaml 的安装上 2 条 gen 用例会 skip；CI 建议显式断言 yaml 可用。
- **成本统计增量读取（P2）**：detail 翻页到新 offset 仍整读一次账本（≤200 行/页、8 条上限）；可评估按行偏移增量读取，或把分页结果与账本身份绑定得更细。
- ✅ **客户端契约审计（二）**：已完成（2.22.8：9 键删除 + flat→nested 回退迁移 + 保存后无 flat 键测试；另含 health 空态 / dock slot / ru 词表 / 实测计费显示）。
- ✅ **客户端契约审计（三）**：已完成（2.22.9：i18n 28+3 键 + cost pill 空态/刷新 + injected 合并 + 死代码清理 + README 入口口径）。
- ✅ **客户端 P3 清理**：已完成（2.23.1：costDir 清空回退 + notice 4s 自动清除 + locale 镜像同步）。
- **高级参数 P3（剩余）**：数值实时提交 / 防抖（busy 补存已在 2.23.2 完成）。
- ❌ **多账号池化二期：订阅登录多开**：已调研关闭——`llm-pi-ai` 家族结构不可行（登录流按 catalog provider id 唯一注册、同厂商第二条路由无 oauth auth），详见 `docs/调研报告-同提供商多账号与订阅多开可行性.md`；trae / qoder / workbuddy 等厂商专属池插件已内置多开。
- ✅ **截断超时的健康信号去噪**：已完成（2.19.0：`timeout_truncated` 标记 + 冷却/健康/outcome/reliability 全链路跳过；口径差异与维护提示见本轮落地）。
- **上限与早停阈值标定**：`fallbackMaxAttempts=32` 与「code+message 签名 / 4 个不同 provider」目前由两次 422 风暴证据推导，需更多真实故障样本回放标定。
- **速度 SLA 标定窗口与样本门槛调优**：当前 effective 数据是 `evidenceWindowDays` 时间窗（默认 3 天），`observedSpeedSla` 自身默认 `window=0` / 200 样本；可评估更长 / 自适应窗口与样本门槛（历史备选 `window=50000` 口径 4195 / 5650 / 8802）。
- **兜底预算与超时联动标定**：默认 60s 预算 / 30s 单次超时 ≈ 2 次挂起尝试；可评估按交互 / background 分档预算，以及与 `timeoutMs` 的联合调优。

## 明确不做（设计已否决 / 条件未满足）
- 被否决：独立第四 reasoning 档、全局强度开关、请求级强度状态、关键词/长度/轮次启发式、judge 模型、六因素线性加权、ML/多臂老虎机、预装免费链首、thrifty/swift 自动推导。
- 条件未满足：机器级探测分组二期（判定口径需用户先拍板）；probe 自动判计费的根因在宿主透传，插件侧只能降级与诚实标注。

## 验证 / 验收标准
1. 用真实 cost.jsonl 回放对比：P0-1 上线后模拟 502，失败耗时从 ~96s 降到超时阈值附近；兜底日志出现且切到第二路由。
2. P0-2：配 ranking + positionOverrides 的 profile 下，`request.start` 之前的路由决策日志显示 layer-1 参与；回归测试断言 routing.enabled 保持 true。
3. P1-1：同一任务分别用 cost / speed / smart 跑，48h 统计里 outer_model 与 actual_model 不再是 100% 单一映射；无用户配置时不硬编码任何具体 provider。
4. P1-2：账本反哺后 estimateTypicalCost 使用 observedMix，用户显式 tokenMix 仍能覆盖。
5. 全部门禁保持绿（复验实测：全量 37 files / tests 565 / pass 565 / fail 0 / skipped 0，退出码 0；`--unit` 23 files / tests 424 / pass 384 / fail 0 / skipped 40，退出码 0），每步按语义 bump + CHANGELOG + 本地提交；发布流程沿用已固化口径。

## 下一步
P0/P1、D1/D2、D3、兜底轮次智能化、速度 SLA、兜底墙钟预算、预算截断 + 证据 3 天窗口、截断超时去噪、统一证据时间窗、请求级失败剔除、2.21.1 精确化、缓存占比折算、账本读取流式化 + 退出同步落盘、审计 P0/P1 修复、审计 P2 清理（一）、测试 hermetic + 健康命令权威源、健康层请求级去噪、成本统计缓存、客户端契约修复（一）、客户端 P2 清理（一）、客户端 P2 清理（二）、设置页高级参数、客户端 P3 清理、收尾两项、账号池四档策略（多账号池化一期）、账号维度聚合、订阅多开可行性调研均已落地；v2.24.1 已提交（a88545b，本地，未打 tag、未 push），2.24.2 已提交（6edf4eb，docs-only）并完成版本 / 文档检查，发版收尾（版本 / CHANGELOG / 文档）已完成，**2.24.2 已随发布推送**（tag v2.24.2 + GitHub Release，2026-12-01）。下一步：按既定发布流程推送/发版 → 从「下一批候选（2026-11-30 更新）」里挑 D4、缓存占比口径调优、账本体积归档、审计 P2 清理（二）、高级参数 P3 剩余、健康回放前 3 家、pricing yaml 锚定/CI 断言、成本统计增量读取、SLA 标定窗口/样本门槛调优，或兜底预算/超时联动标定。本文档只规划，不含任何代码改动。
