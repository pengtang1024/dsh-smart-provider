# dsh-smart-provider 智能能力提升方向规划（2026-11-29）

## 背景与结论先行

当前版本 v2.12.0 已实现 8 大能力（模型选择、两层路由、账号池、健康状态机、冷却容错、链耗尽兜底、自动发现、成本）。三路只读盘点（能力代码盘点 + 48h 真实运行数据 + 设计文档核验）显示：代码能力面很全，但**「理论能力」与「默认实际生效」之间存在系统性落差**，用户感知到的"智能"目前远小于代码能力。

最该先解决的两件事，也是数据支撑最强的两件事：
1. **失败恢复**：SERVER 502 长尾平均 96.6 秒、无重试、无备用 hop（v2.12.0 兜底刚上线但尚未被真实故障验证）。
2. **分层路由名存实亡**：48h 内 cost / speed / auto 三个虚拟模型 100% 落到同一个真实模型 hy4-flash-free，balanced / smart 零请求。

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
- **真缺口**：dynamicAuto 接线、账本 token 配比反哺 estimateTypicalCost（C5）、首启三选一偏好向导、TTFT SLA 可配置、拓扑 P1 观测接线、probe 计费置信度（依赖宿主透传 billing_source）、quotaRemaining 额度硬健康（连占位都没有；设计写明 future）。
- **明确否决、禁止复活**：独立第四 reasoning 档、全局强度开关、请求级强度状态、关键词/长度/轮次启发式、judge 模型、六因素统一线性加权、机器学习/多臂老虎机跨模型全局择优、预装免费链首、thrifty/swift 自动推导、探测分组二期（需用户先拍板判定口径）。

## 推荐提升路径（按优先级；P0/P1 已落地，下一批见文末「数据维度扩展」）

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

### P2（下一批，先看 P0/P1 效果再定）：TTFT SLA 可配置（ranking.js:341-347 阈值 800/2500ms 硬编码）；拓扑 P1 观测接线（账本 provider/account_id 基数推断 aggregator）；首启三选一向导；probe 计费置信度根因（需确认宿主是否透传 billing_source）；quotaRemaining 占位与手填额度余量。

## 下一批候选：智能决策数据维度扩展

现状：当前选路评分 `scoreAccounts`（lib/ranking.js:392-430）实际只用 cost / speed / tier / load 四个维度。成本账本（lib/cost-meter.js:124-152）记录了 14+ 字段（failure_code / duration_ms / ttft_ms / cache_read_tokens / estimated_cost_usd 等），但真正进决策的极少。其中 speed 是进程内 EWMA（lib/account-pool.js:149），重启即丢，近 7 万行历史延迟从未回放——大量已记账的事实没有变成"智能"。

### D1（P1.5，最高优先）：可靠性维度进选路评分
- 问题：failure_code 目前只喂健康状态机做离散冷却，不进评分。48h 内 20 次 SERVER(502) 全压在 hy4-flash-free 一个模型上，选它时对"这条路由不稳"全然不知。
- 数据证据：账本 failure_code 已有 20 次 502 记录（平均 96.6s），按 provider/model 聚合即可得到近窗口失败率，无需新增采集。
- 做法与边界：从账本 failure_code 按 provider/model 聚合近窗口失败率，作为新 factor 进 scoreAccounts，或作为既有 cost/speed 的惩罚项；不引入新错误码，不改健康状态机的冷却语义；设样本门槛（如 ≥20）避免稀疏样本误判。不做：不改冷却语义、不新增错误码、不因少量样本给路由打"不稳"标签。
- 价值：让"老出 502 的路由"在评分里自然降权，不必等冷却触发才绕开。

### D2（P1.5）：时长长尾维度
- 问题：duration_ms 记了没用。7 条"成功"请求 duration>120s、ttft 最高 254s，事实卡死却算成功；速度评分只看 ttft/tps，抓不到这种长尾卡死。
- 数据证据：账本 duration_ms / ttft_ms 已有分布（duration p50 6.4s / p90 15.1s / p99 47.5s），7 条 >120s 的长尾可直接提取。
- 做法与边界：把 duration 的 p90/p99 或超时占比纳入 speed 惩罚（可与 D1 合并为一个 reliability factor）；必须区分"真成功但慢"与"失败"，不要把 502 的耗时当成功样本。不做：不把失败请求耗时混入成功样本、不引入 judge 模型或关键词/长度/轮次启发式来判定质量。
- 价值：长尾卡死路由降权，减少"请求成功但用户等到崩溃"的体感落差。

### D3（P2）：缓存友好度
- 问题：cache_read_tokens / cache_write_tokens 目前只进 P1-2 的 token 配比（estimateTypicalCost），没有做成"缓存命中率高 = 实际更便宜更快"的选路信号。
- 数据证据：账本已记录这两个字段，可算 cache read 占比；但近 48h 零计费、数据稀疏，需样本门槛才能下结论。
- 做法与边界：从账本算 cache read 占比，折算进 effectiveCost；设样本门槛避免稀疏误判。不做：证据尚弱，不把它做成独立高权重因子，不因单次缓存命中就永久偏向某路由。
- 价值：对重复上下文场景，缓存命中的路由更划算。

### D4（P2，需单独立项）：效果/质量维度
- 问题：账本完全没有质量信号，评分无法区分"答得好"与"答得差"。
- 数据证据：无现成字段；设计已明确否决 judge 模型与关键词/长度/轮次启发式（见「明确不做」清单），只剩行为信号可用。
- 做法与边界：只能靠行为信号（同一问题立刻重问、换模型、编辑后重发）反推质量，需新增采集管线；本期不做，只登记为未来方向。不做：不引入 judge 模型、不做关键词/长度/轮次启发式、不在本期承诺实现或排期。
- 价值：若将来能做，是"智能"的最终闭环；当前不承诺。

## 明确不做（设计已否决 / 条件未满足）
- 被否决：独立第四 reasoning 档、全局强度开关、请求级强度状态、关键词/长度/轮次启发式、judge 模型、六因素线性加权、ML/多臂老虎机、预装免费链首、thrifty/swift 自动推导。
- 条件未满足：机器级探测分组二期（判定口径需用户先拍板）；probe 自动判计费的根因在宿主透传，插件侧只能降级与诚实标注。

## 验证 / 验收标准
1. 用真实 cost.jsonl 回放对比：P0-1 上线后模拟 502，失败耗时从 ~96s 降到超时阈值附近；兜底日志出现且切到第二路由。
2. P0-2：配 ranking + positionOverrides 的 profile 下，`request.start` 之前的路由决策日志显示 layer-1 参与；回归测试断言 routing.enabled 保持 true。
3. P1-1：同一任务分别用 cost / speed / smart 跑，48h 统计里 outer_model 与 actual_model 不再是 100% 单一映射；无用户配置时不硬编码任何具体 provider。
4. P1-2：账本反哺后 estimateTypicalCost 使用 observedMix，用户显式 tokenMix 仍能覆盖。
5. 全部门禁保持绿（unit 286+、full 404+），每步按语义 bump + CHANGELOG + 本地提交；发布流程沿用已固化口径。

## 下一步
P0-1 + P0-2（58f3f89，含 24e190f 修复）已落地并发版 v2.13.0；P1-1 + P1-2 连同 index.js 接线、交叉覆盖 / volatile / accounts 单一真相源修复（7482b1c）也已本地提交。当前阶段：P0/P1 均已落地并本地提交，但尚未 push，也尚未打 v2.13.0 之后的新 tag（7482b1c 尚未发版）。下一批方向见「下一批候选：智能决策数据维度扩展」章节（D1/D2 优先）。本文档只规划，不含任何代码改动。
