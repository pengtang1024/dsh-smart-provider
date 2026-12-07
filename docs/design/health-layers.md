# 健康管理层：L1 路由 / L2 账号 / L2a 拓扑

> 归属：开发者参考文档。默认开启，只能显式关闭；关闭后代码路径逐字节回到 legacy。

## 0. 三层分工

旧实现只有一个 `isHealthy = !cooldown`，把「模型坏了」「账号坏了」「这一路由自带池、别插手」混成一团。现在分开记账：

| 层 | 模块 | 负责什么 | 粒度 |
|---|---|---|---|
| L1 路由健康 | `lib/availability.js` | 模型/端点是否可用、计费档 | 精确 `(provider, modelId)` 元组 |
| L2 账号健康 | `lib/account-health.js` | 凭据/额度、冷却与半开恢复 | `accountId` |
| L2a 拓扑 | `lib/provider-topology.js` | 是否自带账号池（是就别再包一层） | `provider`（仅作证据标签） |
| L7 接线 | `lib/health-setup.js` | 默认开启、opt-out、注册表共享 | —— |

三个注册表**共享同一个对象引用**：适配器写入的就是设置页首屏读取的。

## 1. L1 —— 故障分类

`classifyFailure()` 按 P0→P4 顺序判定，**请求形状问题绝不连累模型健康**：

| 优先级 | 类别 | 影响模型健康 | 例子 |
|---|---|---|---|
| P0 | `SESSION_HEADER` / `PARAM_COMPAT` | 否 | 缺 session 头、`max_completion_tokens` 不支持、上下文溢出、内容过滤、能力不匹配 |
| P1 | `RENAMED` / `OFFLINE` | 是 | 404/410、模型已下线或不在套餐内 |
| P2 | `QUOTA` / `RATE_LIMIT` / `AUTH` | 否 | 402、429、401/403 —— 账号层问题 |
| P3 | `SERVER_JITTER` | 连续 3 次才降级 | 5xx、timeout、stream closed、上游畸形输出 |
| P4 | `UNKNOWN` | 否 | 无特征指纹的裸 400 |

旧实现把所有 4xx 塞进 `SERVER` 粗桶，一个参数不兼容的请求就能把好模型打成不可用。

状态机：任意成功 → `HEALTHY`；`OFFLINE` 连续 3 次 → `DEPRECATED`；`SERVER_JITTER` 连续 3 次 → `DEGRADED`。

- **双源零样本一定是 `UNKNOWN` 且 confidence 0**，绝不判成「不可用」；
- `DEPRECATED` / `DEGRADED` 不从候选池删除，只排到后面；
- `updateHealth()` 是纯函数，虚拟路由副本（`smart` 自身）永不写健康。

## 2. L1 —— 免费/付费的证据等级

不靠模型名猜。真免费只认三类证据：

1. 名称含 `free` —— `weak`，未实测；
2. 倍率或价格为 0 —— `declared`；真实价格表零价行 `measured`；
3. 探测 `probeVerdict === 'free'` —— `measured`。

弱信号与声明可用于收录/排序并显示「可能免费（未实测）」，**不写 L1 `billingTier=FREE`**，可被真实付费证据推翻。

不再算免费信号的：`priceTier=free`、`billingSource` 的 billing 推断。账本零成本样本只作否决方向，占位零从不作证。**重命名强制清零计费证据**（旧价格不能顺延给新 id）。标签按 `(provider, modelId)` 元组取，同名模型不跨 provider 串标。

## 3. L2 —— 半开恢复

| 状态 | 权重 | 含义 |
|---|---|---|
| `ACTIVE` | 1.0 | 最近一次真实请求成功 |
| `UNKNOWN` | 0.8 | 还没有证据 |
| `HALF_OPEN` | 0.5 | 冷却到期，**允许一次**真实请求证明自己 |
| `COOLING` | 0 | 冷却中，不参与排序 |

冷却到期只变 `HALF_OPEN`，永不直接 `ACTIVE`；没有真实流量就一直停在 `HALF_OPEN`（**没有证据就没有恢复**）。每次真实请求消耗一个半开许可（`halfOpenPermits` 默认 1），成功才回 `ACTIVE` 并清零连击，失败则继续冷却。全程不需要探测请求。

基础冷却与连击退避：`base × backoffFactor^(streak-1)`，`backoffFactor` 默认 2，上限 `maxCooldownMs` 默认 24h。

| 失败类型 | 基础冷却 |
|---|---|
| 配额 `QUOTA` | 30min |
| 鉴权 `AUTH` | 24h |
| 限流 `RATE_LIMIT` | 1min |
| 抖动 `SERVER_JITTER` | 5s |

**第一次失败用基础值**，不是翻倍值。失败分层：`SESSION_HEADER` / `PARAM_COMPAT`（请求构造问题）、`RENAMED` / `OFFLINE`（模型层问题）都**不冷却账号**。

## 4. L2a —— 自带池的路由不要重复包一层

| 证据 | 优先级 | 判定 |
|---|---|---|
| `provider.aggregatesAccounts === true/false` | P0 | 直接采信声明 |
| 同一 provider+model 观测到 >1 个不同 `account_id` | P1 | 自带池 |
| 声明里有 `accounts` / `regions` 数组或 `pool` 能力 | P1 | 自带池 |
| 无任何结构化证据 | P2 | `UNKNOWN`（保守按 direct 处理，标记未确认） |

**硬规则：没有 provider 名字白/黑名单**，分类只能来自结构化证据，`provider` 字符串只用于挂证据与告警。

判定为自带池时不建账号层，但**不静默丢弃**用户配置的 account —— 产生 `AGGREGATOR_ACCOUNTS_IGNORED` 告警交由首屏展示。`forceAccountLayer: true` 可显式覆盖。

## 5. 探测与冷启动水合

**探测**在 Host 侧：每个 `(provider, model)` 发一次 `max_tokens=1` 请求，读 `usage.cost` / `billingSource` 得出 `free` / `metered` / `unknown`，缓存 7 天，单次调用最多 3 个真实探测；`unknown` **永不阻断**选路（「不能挡」优先于任何猜测）。已知限制见 [`caveats.md`](caveats.md)。

**冷启动水合**（`lib/health-persistence.js`）在激活时**纯读重放**一次账本：

- L1 逐行走 `updateHealth()`（与实时路径、探测共用同一分类入口）；
- `probe-cache.jsonl` 结论回灌 L1（同键只取最新一条）；
- L2 交给 `rebuildFromLedger()` 后**合并进适配器持有的那个注册表对象**。

上界 `DEFAULT_HYDRATION_BOUNDS`（4 MiB 尾部字节窗 + 5000 行，**常量、不可配**）。只读、缺失/半行/损坏行都不抛错；重放前比对时间戳，**已有的更新实时证据不会被覆盖**。`health=false` 时不水合、连文件都不打开。

## 6. 关闭方式

`health` 与 `ranking.health` 都是 volatile，设置页改完即时生效。任一种写法即关闭（三选一，不是单个 JSON 对象）：

```text
{ "health": false }
{ "health": { "enabled": false } }
{ "ranking": { "health": { "enabled": false } } }
```

`health` 里可调：

- `accountHealth` —— `halfOpenPermits` / `backoffFactor` / `maxCooldownMs` / `defaultCooldownMs`；
- `topologyOpts` —— 拓扑分类参数；
- `virtualProviders` —— 额外虚拟路由（`smart` 永远在内）；
- `currentIdList` —— 判定重命名用。
