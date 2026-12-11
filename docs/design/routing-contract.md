# 路由契约：虚拟模型、账号池与两层选路

> 归属：开发者参考文档。面向使用者的介绍见 [`../DETAIL.md`](../DETAIL.md)。
> 现行契约以 `SPEC-2026-11-27-smart-provider.md` §0 为准；本文是其实现层面的展开。

## 1. 虚拟模型与思考强度

| 维度 | 契约 |
|---|---|
| 虚拟模型 | **1 个**：`smart`（provider `smart`；`lib/tier-ids.js` 的 `DEFAULT_MODEL_TIER='smart'`）。`balanced` / `cost` / `speed` 不是目录条目。 |
| 思考强度 | **6 档**：`auto`（默认）+ 关闭 `off` / 低 `low` / 中 `medium` / 高 `high` / 极高 `max`（`EFFORT_IDS`）。由 `defaultEffort` 选择，**不进模型目录**。 |
| 目录形态 | `listModels()` 只返回 1 个单段模型 `smart`；`<model>/<effort>` 组合 id（如 `smart/auto`）仅作内部解析与历史会话兼容。 |
| `auto` 语义 | 按任务信号与链路真实支持的 effort 集合动态裁决，**不是模型→固定强度的死映射**；手动档完全覆盖 auto。 |
| 旧 id 迁移 | 旧默认模型 `auto` 经 `LEGACY_MODEL_ALIAS` 归一到 `smart`；持久化 `chains.auto` 迁移为 `chains.smart`。 |

`virtualReasoningDeclaration()` 给 `smart` 补 `reasoning.efforts`，满足宿主 `ModelSelect` 的 `reasoning !== undefined` 条件，对话框原生 Effort 行因此出现（受宿主 `z.string()` 限制：zh 中文，其余语种英文）。

名称走 `virtualModel.smart` / `virtualEffort.*`，zh/en/de/es/fr/pt/ru 七语键集一致，缺键回退 en。

## 2. 账号池 —— 多账号是池化，不是扁平跳链

**模型与账号是两个正交维度。** 切换链决定**试哪个模型**；账号池决定**用哪个凭据/路由**服务该模型。某账号 402 不再冻结整个模型。

DSH/pi-ai 每条 provider 路由只绑定一个 key（单 `apiKeyEnv`），因此**同厂商第二个账号 = 第二条 provider 路由**。池记录 `model -> account[]`，账号形如 `{id, provider(route), credentialRef, models[], health}`。

### 选择逻辑

1. **模型层** —— `resolveChain(outerModel, chains)` 产出有序 `{provider, model}` 跳次；未配置时用 `buildAutoChain()` 从实时注册表全量建池、证据排序后按预算截断成 `smart` 链。
2. **账号层** —— 每跳展开为该模型所有健康账号：本跳自身路由上的优先，其次最少使用优先；转向下一模型前会试完该模型的每个健康账号。
3. **冷却是账号级的** —— 键是 `accountId`（不是 `provider/model`），账号 A 的 402 只跳过 A。
4. 一旦有任意内容块发出，响应即提交 —— 仅在建立前回退。

### 池策略（`account.ranking.poolStrategy`）

四档 `auto` / `rotate` / `failover` / `cost-perf`，按账号可配，只对**同提供商**（`provider ===` 当前 hop provider）的账号子序列生效；hop-provider 无标注时行为逐字节不变。

分组顺序：hard priority 层先行 → 层内按配置序分连续组 → 组内按各自策略排序：

- `rotate` —— 使用量升序；
- `failover` —— 本账号 `priority` 升序，忽略全局 strategy；
- `cost-perf` —— cost-first 评分含 reliability / speed 证据，订阅账号按 `quotaCost` 折算；
- `auto` —— 一期即全局最佳比较器。

策略只重排 `plan()` 的账号尝试顺序；模型 / hop 顺序、冷却与健康门禁、首成功即返回语义不变。

`observedAccountAttempts(rows, { minSamples = 5 })` 按账号聚合账本尝试维度（`attempts` / `failures` / `rate429` / `cooldownUntilMs` / `retryAfterMs` / `attemptsToSuccess` / `firstTrySuccessRate`），只读、不改选择行为，是 `auto` 策略的数据基座。

### 配置示例

```json
{
  "chains": { "smart": [{ "provider": "my-route", "model": "my-model" }] },
  "accounts": [
    { "id": "primary", "provider": "my-route",     "credentialRef": "MY_KEY_A", "models": ["my-model"] },
    { "id": "backup",  "provider": "my-route-alt", "credentialRef": "MY_KEY_B", "models": ["my-model"] }
  ]
}
```

- `id` 是**冷却键**，也是跳次记录与成本行里的 `accountId`；
- `provider` 是已存在的 DSH 路由名；
- `credentialRef` 仅用于文档与脱敏展示（真实 key 始终留在 DSH 凭据中）；
- `models` 是该账号可服务的模型 id 列表。

显式账号会替换同一路由上的隐式跳次账号；`normalizeAccounts()` 丢弃格式错误条目（缺 id/provider/models、id 重复），而不是让请求失败。

### 向后兼容

`accounts` 缺失或为空时 `AccountPool` 处于隐式模式：每个链跳次对应一个账号，id 为 `hop:<provider>/<model>`，尝试顺序即链顺序。**只有配置池路径是新行为；默认路径逐字节不变。**

## 3. 两层智能路由（P2，默认启用 + 默认 `cost-first`）

`lib/routing.js` 四个纯函数：`classifyTask`（请求分类）、`derivePosition`（位置标签）、`selectTiers`（层一候选层选择）、`resolveRoutingPolicy`（预设解析）。配置嵌在 `ranking.routing` 下（volatile）。无用户 `ranking` 配置时由 `index.js` 注入 `DEFAULT_RANKING_CONFIG.routing`（`enabled:true` / `cost-first` / 权重 cost .7 / speed .05 / tier .1 / load .15）；显式配置仍可覆盖，`balanced` 是用户可选的中性预设（四因子各 .25）。只有显式 `ranking.routing.enabled !== true`（含 `null`）才逐字节走 legacy。

| 字段 | 语义 |
|---|---|
| `strategy` | 8 预设之一：`balanced` / `cost-first` / `speed-first` / `reasoning-first` / `longctx-first` / `vision-first` / `legacy` / `custom` |
| `tierPolicy` | 层一强制层（`auto` 不强制）。**只改「先试哪层」，不能凭空造出没有路由携带的标签** |
| `weights` | 层二账号评分权重，自定义时归一化；routing 启用时覆盖 ranking 权重 |
| `positionOverrides` | 手填位置标签，键用 `provider/model` 或裸 model；**对象形态 `{tags:[...]}` 与数组形态 `[...]` 都支持**，均与 catalog 自动推导结果**保守合并**（不是替换） |
| `tierLimit` | 最多选几个候选层（默认 2）；`NaN` / `-1` / `0` 回落默认，小数向下取整 |
| `longContextTokens` | 长上下文判定阈值（默认 200000；tokens 用 chars/4 估算，仅用于选路、不用于计费） |
| `dynamicAuto` | 动态 auto 链；只在没有显式配置该 outer model 与 `*` 时生效 |

**位置标签**：`derivePosition()` 从 catalog 自动推导 `reasoning`（`reasoning===true`）、`longctx`（`contextWindow>=200000`）、`vision`（input 含 image）、`tool`（`tool!==false`）与全员 `general`。`thrifty` / `swift` **永远无法自动推导**（catalog 没有这两个字段），只能手填；手填也适合 catalog 元数据缺失或不准确时纠正。设置页只**只读展示**定位结果，不提供手填控件。

**层一无匹配时 relax 不阻断请求**：所有可用路由原样放行。告警首行字面不变（`grep 'relaxing to all available routes'` 继续有效），续行给出缺失标签、每个候选实际携带的标签、无法自动推导的原因、可复制的两种 `positionOverrides` 写法与 `tierPolicy` 边界。

**向后兼容**：P2 全部逻辑前置于 `if (this.routing)`，未启用时四个纯函数一个都不会运行；`resolveChain` 的 `dynamicAuto` 也只在没有显式链时介入。**未配置 routing 且无用户 ranking 配置时，宿主注入的是启用的 `cost-first` 默认 routing，并非 legacy；仅在显式 `ranking.routing.enabled !== true`（含 `null`）时才逐字节走 legacy**；配置错误只会 WARN 并回退 legacy。

## 4. 链路解析与兜底

默认链在 `lib/chains.js`，内置表刻意为空 `DEFAULT_CHAINS={smart:[]}`。未配置时由 `buildAutoChain()` 从实时注册表**全量**建池：先按 `deriveEvidenceChain()` 的证据规则排序（证明从未成功的路由直接排除，全死时保留池子作安全阀），再按 `ranking.strategy` 偏置，最后才按尝试预算（`ranking.autoChainLimit`，默认 32，`0` = 不设限）截断成 `smart` 链。截断发生在排序**之后**，所以第 5 跳之后的模型不会再被字母序预先淘汰；预算只回答「一次请求最多走几跳」，与兜底轮 `DEFAULT_FALLBACK_MAX_ATTEMPTS`(32) 同口径。适配器侧 `#effectiveChain()` 在「链为空」或「唯一一跳被账本证明从未成功」时同样改用 evidence 排序链，两跳以上的显式链永远原样返回。

`chains` 只编辑/保存 1 个外层键 `smart`（旧 4 键仍可读）；`chains` / `accounts` / `ranking` / `ranking.routing` / `health` 都是 volatile，改完即时生效。

兜底轮排序：免费/零价优先 → 账本成功历史 → 发现顺序，再按 provider 层内轮转（同 provider 的最佳路由先于其第 2 条），避免预算被单一 provider 吃满；无证据时比较器与旧版一致。三个限制（`fallbackMaxAttempts`、`fallbackBudgetMs`、同类失败签名早停）彼此独立、取最先触发者；早停口径与 `dropRequestLevelFailures` 共用 `failureSignature`（≥4 个不同 provider 覆盖同一签名即结束该轮，`ABORTED` 与已发内容后的失败不计入）。逐键默认值见 [`configuration.md`](configuration.md)。

## 5. 三处关键修复（历史 P0）

这三点当年是 P0 级缺陷，如今已是稳定的实现契约，记录在此供维护者理解「为什么这么写」：

### P0-1 —— 重试叠加

`providerRetryPolicy()` 返回显式零重试策略 `resolveRetryPolicy({mode:'normal', maxRetries:0, retryableCodes:['SERVER']})`；`retryableCodes` 必须非空（normal 策略 schema 要求 `.min(1)`）。`maxRetries: 0` 下外层无法把整条链重放多次，`ABORTED` 永远不会被转换成可重试的 finish。

### P0-2 —— 虚拟模型的可发现性与元数据

`SmartAdapter` 覆写：

- `listModels()` —— 只声明 1 个单段虚拟模型 `smart`，并带真实 `contextWindow`（取链首跳的缓存值，缺失时用保守下限），否则宿主压缩预检会以「no context capacity」拒绝切模型。
- `imageRequestPricing()` —— 委托给第一跳真实 hop，避免图片请求被字符数启发式错误计价。
- `resolveModel()` → 委托 `runtime.resolveModelInfo()`，**不是** `runtime.resolveModel()`（后者在 `LlmRuntime` 上不存在，第一跳就抛 TypeError）；首跳解析失败时降级为下限窗口，不让整个 catalog group 失败。

### P0-3 —— 真实跳次的可见性

每次跳次尝试前追加一条可忽略插件记录 `plugin:dsh-smart-provider/hop-selected`，载荷 `{event:'smart/hop-selected', hopIndex, provider, model, accountId, failureCode, at}`。

用插件记录而不是原始事件，是因为会话持久化层拒绝恢复含未知**不可忽略**事件类型的日志；插件记录可忽略、fork/恢复时保留、可用 `pluginRecordOf()` 读取。

**验证口径**：在解压后的会话日志上 `grep 'hop-selected'`；不存在名为 `smart/hop-selected` 的顶层事件。
