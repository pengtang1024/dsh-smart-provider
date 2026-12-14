# 模型级免费选路设计简报

## 1. 问题与目标

当前“免费”必须按 `(provider, model)` 判定，而不是按 provider 判定：同一 provider 可以同时提供免费、付费、试用和未知成本模型。目标是让 Smart 在发现、探测、价格、账本否决和最终候选选举之间形成一致闭环，并能解释每次为什么选择某个模型。

成功标准：
- 同一 provider 下免费/付费/未知模型被独立分类。
- 成本优先只把有充分证据的免费模型排在付费或未知模型前；未知成本不得伪装成免费。
- 探测、精确价格、倍率声明冲突时有固定优先级，付费证据可否决免费信号。
- 没有已确认免费模型时，系统明确记录“无免费候选”，再按显式降级策略选择，而不是静默声称成本优先已生效。

## 2. 现状分析

- `lib/free-policy.js` 已提供模型级 `freeSignal`，支持模型名、倍率/成本声明、精确零价和 probe verdict，并允许付费证据否决。
- `lib/adapter.js` 的 fallback 排序已对具体 hop 调用 `isFreeRoute(provider, model, ...)`，方向正确。
- 当前运行时的主要缺口在 live route 发现和候选池接线：白名单中的 provider/model 不等于已经注册的 live route；`chains: {}` 时 Smart 只能从运行时发现的 routes 选举。
- 当前账本 `price_known=false` 只能说明插件没有精确价目，不能证明免费或收费。

## 3. 方案分析

### 方案 A：证据分层的模型级选举（推荐）

对每个 live `(provider, model)` 建立独立证据记录：`probeVerdict`、exact price、declared multiplier/costModel、账本 paid veto、证据时间与来源。按 `measured-free > declared-free > weak-name > unknown` 分层；正价/计费/`metered` 始终否决。成本优先的候选顺序为：已确认免费 → 声明免费 → 未知成本 → 已确认付费（除非用户显式允许付费回退）。

优点：模型粒度正确、可解释、与现有 `freeSignal` 兼容；同 provider 混合定价可处理。缺点：需要补齐 live catalog、probe 结果和 exact pricing 的接线；探测可能增加请求。适用：当前 Smart 默认路由。

### 方案 B：用户显式维护 `(provider, model)` 免费表

优点：行为确定、无额外探测。缺点：维护成本高、模型变更即过期，无法满足“靠检测、决策和测试”。适用：临时安全闸门或离线环境。

### 方案 C：只按 provider 的统一免费策略

优点：实现简单。缺点：错误地把同一 provider 的付费模型当免费，正是当前要避免的问题。不推荐。

## 4. 约束与规则

### 4.1 价格来源必须区分模型官方与提供商官方

价格证据的主体不是一个平面来源，而是三元组 `(provider, model, source)`：

1. **模型官方价格**：模型原厂/模型官方发布的公开价格，作为模型基准价，优先级最高；
2. **提供商官方价格**：实际调用 provider 对该模型的价格，可能有折扣、加价、套餐换算或中间计量单位；
3. **推导/估算价格**：当两类官方价格缺失或模型映射不完整时，由模型规格、同系列价格、上下文档位、provider 换算规则等推导。

“模型官方优先”表示它是**基准参考**，不是实际账单真值；实际成本排序还必须考虑 provider 官方价格及其计量/折扣规则。若 provider 明确公布了实际调用价格，应同时保留 modelOfficial 与 providerOfficial，不能互相覆盖。

### 4.2 不确定价格不是未知，而是带误差的估计

每条价格证据都应携带：

- `value`：统一换算后的 USD/token 或 USD/百万 token；
- `source`: `model-official` / `provider-official` / `user-table` / `third-party` / `derived`；
- `confidence`: `confirmed` / `high` / `medium` / `low`;
- `errorRate` 或上下界 `lowerBound` / `upperBound`；
- `unit` 与 `mapping`: provider 的中间词、倍率、请求/字符/积分到 token 的换算说明；
- `observedAt`、`expiresAt`、原始来源 URL 或配置引用。

例如，模型官方价是 1.0，provider 官方价折算为 0.7，provider 的“点数”换算存在 20% 误差，则不能只存 0.7；应存 `estimated=0.7`、`confidence=medium`、`range=[0.56,0.84]`。

### 4.3 选路证据优先级

| 证据 | 作用 | 选路权重 |
|---|---|---|
| probe metered / 正价账本 | 付费否决 | 最高，直接否决免费 |
| provider 官方实际调用价 | 运行成本估计 | 高 |
| 模型官方基准价 | 跨 provider 基准 | 高，但低于实际 provider 价 |
| 精确用户价格表 | 用户明确覆盖 | 高，可按配置覆盖 |
| probe free / 精确零价 | 免费确认 | 高 |
| provider 计量换算推导 | 可能价格 | 中 |
| 第三方价格 | 可能价格 | 中低 |
| 模型名/规格启发式 | 弱估计 | 低 |
| 完全未知 | 无价格证据 | 中性，不能标免费 |

模型官方价与 provider 官方价冲突时：

- 账单/实际调用成本估计使用 provider 官方价；
- 跨 provider 能力比较保留模型官方基准价；
- 两者都进入决策日志，不能简单覆盖；
- provider 计量规则无法可靠换算时，降低 confidence 并扩大误差区间。

| 约束 | 规则 |
|---|---|
| 粒度 | 所有证据和候选键均为 `(provider, model)` |
| 免费判定 | 只有 probe free、精确零价或明确倍率/成本声明可授予免费；可能价格不能授予免费 |
| 成本优先 | 以估计成本的期望值 + 置信度 + 误差区间排序，不把 unknown 伪装成 free |
| 探测 | probe 必须针对具体 provider/model；失败为 unknown，不是 free |
| 精确价格 | exact tuple 优先；跨 provider 裸模型价只能作模型官方基准，不能冒充 provider 实价 |
| 降级 | 无免费候选时记录原因，并按配置决定是否允许 unknown/paid |
| 可观测性 | 决策日志记录候选、来源、置信度、区间、换算规则和淘汰原因 |
| 兼容 | 保留旧链路；先补纯函数和回归测试，再接运行时 |

### 4.4 中间计量词与换算不确定度

provider 常用中间计量词报价，例如“点数 / 积分 / 额度 / 请求次数 / 字符数 / 千万 token 包”。这类报价不能直接当作 USD/token，必须显式建模换算：

- `unitKind`: `usd-per-token` / `usd-per-million-tokens` / `credits` / `requests` / `characters` / `subscription-quota`；
- `conversion`: 中间词到 token 的换算系数或区间（`creditsPerRequest`、`tokensPerCredit`、`charsPerToken` 等）；
- `conversionConfidence`: 换算规则本身的可靠度，与价格置信度分开记录；
- `conversionSource`: provider 官方文档 / 用户实测 / 推导；
- 换算不确定度必须传递到最终区间：最终 `lowerBound`/`upperBound` 同时包含价格误差与换算误差。

当换算只能估到一个区间时，输出区间而不是单点；排序使用区间中点作为期望成本，并按区间宽度降低置信度。区间宽度超过阈值（例如 2 倍）时，该证据只能作为“可能价格”，不得进入已确认层。

## 5. 推荐实施计划

1. 抽取/统一 `classifyRouteCost(provider, model, evidence)` 结果结构，复用 `freeSignal`，明确 `free/paid/unknown` 与 level/source。
2. 检查 live route discovery：确保每个模型条目独立进入候选池，不能因 provider 级元数据覆盖模型级证据。
3. 接入 probe 与 exact price：按具体 tuple 缓存，标记时间和来源；unknown 只保留为 unknown。
4. 修改候选选举：免费 confirmed/declarative 优先；unknown 与 paid 只能按显式降级策略进入。
5. 增加回归测试：同 provider 混合免费/付费/未知、探测冲突、精确价格冲突、provider 名称误导、无免费候选。
6. 用独立 verifier 跑 unit/full gate，并在真实账本中核对实际 provider/model 分布。

## 5.1 模块契约（lib/price-evidence.js）

纯函数、无 IO、无时钟依赖（时间由调用方传入），便于在任何 Node 下测试：

```text
normalizePriceEvidence(input) -> PriceEvidence
```

`input` 可包含：`provider`、`model`、`modelOfficial`、`providerOfficial`、`userTable`、`derived`、`probeVerdict`、`billing`、`multiplier`/`priceMultiplier`、`costModel`、`observedAt`、`expiresAt`。

返回：

```
{
  provider, model,
  status: 'free' | 'paid' | 'unknown',
  level: 'measured' | 'declared' | 'weak' | 'none',
  confidence: 'confirmed' | 'high' | 'medium' | 'low' | 'unknown',
  paidVeto: boolean,
  costUsdPerToken: number | null,
  lowerBound: number | null,
  upperBound: number | null,
  sources: [{ kind, confidence, value, unit, conversion, citation }],
  reason: string
}
```

约束：

1. `paidVeto` 为真时 `status` 必须是 `paid`，不得因任何免费信号翻回 `free`；
2. 只有 probe free、精确零价、倍率/成本声明可产生 `free`；`derived` 与 `third-party` 最高只能到 `unknown`；
3. `costUsdPerToken` 只在有可用换算时为数字，否则 `null`；区间存在时必须 `lowerBound <= costUsdPerToken <= upperBound`；
4. 无任何证据时返回 `status:'unknown'`、`confidence:'unknown'`、`costUsdPerToken:null`，且 `reason` 明确说明缺什么；
5. 函数不抛异常：非法输入按“缺少该证据”处理，并在 `reason` 里记录。

排序辅助（同一模块）：

```text
compareByCost(a, b) -> number   // free < low-cost high-confidence < unknown < paid
```

排序规则：

1. 先按 `status` 分层：`free` = 0、`unknown` = 1、`paid` = 2；
2. `free` 层内按证据等级：`measured` > `declared` > `weak`；同等级按 `costUsdPerToken` 升序；
3. `unknown` 层内先按**当前策略规则**排序，绝不写死某一个因子：
   - `cost-first`（默认）：先估计成本升序，再置信度降序；
   - `confidence-first`：先置信度降序，再估计成本升序；
   - `speed-first`：先实测延迟升序，再置信度、再成本；
   - `load-first`：先负载/使用次数升序，再置信度、再成本；
   - 传入未知策略时回退 `cost-first`，而不是静默采用某个历史默认；
   - 排序函数接受策略参数（`compareCostConfidence(a, b, policy)` / `rankByCostConfidence(candidates, policy)`），策略由上层配置决定，模块只负责按规则执行；
4. `paid` 层内按 `costUsdPerToken` 升序；
5. 所有层内 `null` 排在已知值之后，最后用 `provider/model` 做稳定次序。

降级选择由 `rankByCostConfidence` 的结果表达，不另设改写函数：调用方从已排序列表里挑第一个 unknown 时，该候选的 `costClass`/`free` 字段必须原样保留，绝不改写为 `free`。是否允许降级由配置决定，模块本身不做策略判断。

`mergePriceEvidence(modelOfficial, providerOfficial)` 的冲突判定：两个官方源都存在且数值不同时 `conflict=true`；数值一致时为 `false`。

输出契约：`modelOfficial` 与 `providerOfficial` 两个槽位**原样保留调用方传入的对象**（不重命名字段、不补默认值、不扩展区间），这样调用方存下来的证据与再次读到的完全一致；规范化只发生在 `effective` 上。`effective` 恒取 provider 官方价（缺失时退回模型官方价并标注 `derived`），携带 `value`/`source`/`confidence`/`lowerBound`/`upperBound`；`errorRate` 会按比例展开区间并把置信度降一档。

## 6. 风险与回退

| 风险 | 缓解 |
|---|---|
| 探测误报免费 | paid veto、短 TTL、失败回 unknown |
| 免费模型质量不足 | 免费层内部再按可靠性/速度排序，失败后按策略降级 |
| 目录刷新导致证据陈旧 | tuple + catalog revision + TTL，刷新时失效 |
| 没有精确价格 | 不假设免费；在 UI/决策日志明确 unknown |
| 改动影响旧链路 | 保留 legacy 分支，先纯函数测试后接线 |

## 7. 待确认事项

请确认是否采用方案 A，并确认一个关键策略：当没有“已确认免费”模型时，是否允许自动回退到 unknown 成本模型？默认建议为：允许 unknown 作为最后降级，但必须在决策日志/UI 明确标记，不允许把它显示成免费。