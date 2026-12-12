# 根因分析：provider 自更新不应用、路由表陈旧到重启

> 2026-12-12 调查。触发现象：用户已切到 `cost-first`（省钱优先），但兜底仍选中付费的
> `deepseek-account/deepseek-v4-pro`（31808 in + 794 out，TTFT 328ms）；追问后聚焦到
> 「provider 自身更新了模型目录，但 smart-provider 不应用新的、还在用老列表，为什么没有实时更新」。
> 本文记录根因与修复，结论经主 agent 与独立子 agent 两条路径交叉核对，证据均带文件:行号。

## 结论（TL;DR）

用户判断正确：存在一条真实断链——**provider 可以自己刷新模型目录而不发任何宿主事件，而
smart-provider 的路由表刷新只依赖事件 + 激活时那一次，没有任何兜底**。因此 provider 更新后
`this.routes` 一直陈旧到下次无关事件或插件重启。叠加「免费价格证据表挂在已消失的 provider 上」，
成本优先手里没有任何真实免费信号，最终落到唯一可用的付费路由。

## 三层根因（按证据强度）

### P0-a 免费判据表陈旧（为什么成本优先没有 free 可用）

- `lib/pricing.json:10,18`：产品默认价格表里仅有的两条零价行挂在 `x-opencode-free` 两名模型上，
  而该 provider 在当前机器早已不存在（profile 无此行，账本最后出现在 2026-12-10）。
- `lib/pricing.js:214-222`：`priceForExact()` 是 exact `(provider, model)` 匹配；查不到就返回
  `tierEstimate`（`estimated:true`，`:217`）。
- `index.js:767-770`：自动链的 `isFree` 要求 `price?.estimated !== true && priceTier === 'free'`，
  于是当前真实 provider（`dsh-opencode-go` / `dsh-opencode-free` / `deepseek-account`）全部判为非免费。
- 后果：`cost-first` 的「免费置前」对整个候选池空转；决策日志里所有 hop 的 cost 维度
  `raw=null / confidence=0`（中性 0.5）。这不是排序器 bug，是输入证据断供。
- 澄清：`decisions.jsonl` 是 shadow 决策日志（`lib/decision-log.js:28`），只读统计用，不参与选路，
  里面残留的老 provider hopKey 是噪音不是根因。

### P0-b 冷启动 hydration 无实时交叉过滤（老 provider 证据复活）

- 入口 `index.js:417-427`：`ctx.effect` 调 `hydrateHealthEvidence({ dir, health, ... })`。
- `lib/health-setup.js:97-145`：`availabilityRegistry` 是空 `{}`（`:139`），`currentIdList` 来自
  config（`:143`）而**非实时注册表**。
- `lib/health-persistence.js:359-468`：`hydrateHealthEvidence()` 的 options 里没有
  `listProviders/listModels`，即 hydration **不与实时注册表交叉过滤**。
  - `hydrateRouteEvidence()`（`:200-247`）按 `actual_provider/actual_model` 组 key，只做时间戳
    `liveWins`（`:220-224`）与 provenance 门控，`currentIdList` 只用于 RENAMED/OFFLINE 分类
    （`lib/availability.js:359-361,488-492`），不过滤消失的 provider。
  - `hydrateProbeEvidence()`（`:288-340`）把 `probe-cache.jsonl` 的 verdict 直接映射为
    `billingSource: 'free'|'metered'` 写进 L1（`:323-331`）。本机该文件有 `x-opencode-free` 154 条、
    `dsh-opencode-free` 58 条等陈旧记录。
  - `lib/probe.js:58-75,126-134`：`loadCache`/`ensureLoaded` 只按 TTL 过滤，不按实时注册表过滤；
    `probeOne()`（`:161-174`）缓存命中即返回旧 verdict。
- 这些 stale free/metered 证据经 `lib/adapter.js:170-180`（`isFreeRoute`）、`:2142`、`:2273`
  持续影响选路。
- 边界：已消失 provider 不在 `this.routes` 里，不会被 dispatch；此层的危害主要是对**同名/复活**
  provider 的旧证据污染，属于加重因素而非「选付费」的直接原因。

### P1 无兜底定时刷新（「不实时更新」的直接原因）— 本次修复点

- `refreshDiscoveredChains()`（`index.js:728`）从实时注册表 `listProviders()` + `listModels()`
  重建路由（`index.js:730-733`），`adapter.setRoutes(routes)` 全量覆盖（`index.js:740`，
  `lib/adapter.js:635/822`）。**只要被调用就是实时的**。
- 但它只在三处被触发：激活时（`:801`）、`llm/adapters-updated`（`:805-808`）、
  `llm/models-updated`（`:809-812`），以及设置页清空 chains（`:917`）。**没有任何 `setInterval`**。
- 宿主侧（asar 实测）：
  - `llm/adapters-updated` 由 `DshLlm.emitAdaptersUpdated()` 经
    `this.ctx.events.dispatch('emit', ['llm/adapters-updated'])` 发出，只在 adapter 注册/注销等
    commit 点触发。
  - `llm/models-updated` 的两个来源：宿主 `createModelListingCache` 的 `changed()` 回调（仅用
    dsh-llm-deepseek 系 listing cache 的 provider），以及 dsh-opencode-go 的 `onBadgeStale`
    （`node_modules/dsh-opencode-go/lib/index.js:11725-11726`，由 `armBadgeClock` 在资费 badge
    窗口翻转时触发，`:8055-8066`）。
  - **dsh-opencode-go 目录刷新的真实路径**：`GoCatalogManager.onRefresh`（`:11751`）→
    `refreshPickers()`（`:11673-11676`）→ `registration.replace([PROVIDER_ID])`。宿主的
    `piAiProviders` `handle.replace` 只改 route 后调 `commit()`；`commit()` 里 `sameRoutes`
    相同就 `return`，**不发任何事件**。配置可见性变化路径（`:11818-11827`）同理。
- 结论：provider 自己更新模型目录时，smart 的两个事件都不会来，`this.routes` 陈旧到重启。
  这条是用户所述现象的直接机制。

## 好消息（澄清不是 bug 的部分）

- 那笔 deepseek-v4-pro 调用不是 cost-first「主动选贵」：账本显示 attempt 1 是
  `dsh-opencode-go/deepseek-v4.1-flash-fast` 返回 429（服务过载），attempt 2 才落到 v4-pro 并成功。
- 今天便宜路由几乎全坏（来自 `~/.dsh/smart-provider/cost-20261212.jsonl`）：
  - `muse-spark-1.2/1.3-contributor` 400「Every provider serving this model trains on request data」
    → opencode.ai 组织控制台未开启「Allow paid endpoints that train on request data」；
  - `qwen3.7-plus` 400「Range of max_tokens should be [1, 131072]」，宿主给的是 `max_tokens=256000`；
  - `dsh-opencode-go` 多路由 429 / 账号冷却。
- `x-opencode-free` 早已不存在；当前免费路由由 dsh-opencode-go 插件注册为 `dsh-opencode-free`
  （`node_modules/dsh-opencode-go/docs/independent-package.md:9`，一个插件两个路由 id）。

## 本次修复

`index.js`：discovery effect 新增低频兜底轮询：

```js
export const DISCOVERY_REFRESH_MS = 60_000
// ... discovery effect 内
const discoveryTimer = setInterval(() => { void refreshDiscoveredChains() }, DISCOVERY_REFRESH_MS)
discoveryTimer.unref?.()
return () => { clearInterval(discoveryTimer); /* 原事件退订 */ }
```

- 为什么安全：`refreshDiscoveredChains()` 幂等（`setRoutes` 全量覆盖），重复 tick 无害；
  `unref()` 不阻塞进程退出；effect disposer 清理定时器。
- 回归测试：`test/discovery-refresh.test.mjs` —— patch `setInterval` 捕获回调，改实时注册表后
  手动触发，断言 `adapter.routes` 在无任何 `llm/*` 事件时仍更新；已加入 `scripts/run-tests.mjs`
  白名单，Electron-only（纯 Node 下 self-skip）。

## 未修（需用户决策，避免擅自改产品数据）

1. **P0-a 价格证据**：`pricing.json` 的零价行由 `scripts/gen-custom-routes.mjs` 从
   `registry/custom-routes.user.yaml` 生成，而后者声明的仍是死的 `x-opencode-free`。要让实测级
   （measured）免费信号真正回来，需用户确认当前哪个 **model** 是真免费并在自建路由里重新声明
   （不要手工改生成物，会被下次生成覆盖）。

### 2026-12-12 追加：免费判据口径收紧（provider 名称剔除）

用户明确口径：**「dsh-opencode-free 并不是（免费依据）；要以模型名称和倍率还有返回价格多方为准，
提供商名称是信任度最低的一种。」** 此前 `hasFreeName`（Host + client 镜像）把
`provider / model / name / group` 四个字段一视同仁做 `free` 子串匹配，provider 名带 `free`
即可单独判「可能免费」——与口径冲突（且 client 调用点 `group === provider`，group 一并剔除）。

改动（判据版本按先例保持 `free-signal-v2`，v2.28.2 收紧 wording 也未换号）：
- `lib/free-policy.js` `hasFreeName`：名称弱信号只认 `model` / `name`；provider / group 剔除。
  `FREE_POLICY_VECTORS` 的 `group-free` 正向向量改为 `provider-name-free-not-signal` 负向量。
- `client.js` 镜像 `freeSignal` 同步（含向量表与注释）。
- `lib/pricing.js` `tierGuess`：档位提示只看 model 名（provider 名不再命中 `free` 档）。
- `test/free-signal-tuple.test.mjs` mock classifier 同步只看 model。
- 结论：免费判据现在只认三方证据——**模型名称**（weak 未实测）、**倍率** `multiplier/priceMultiplier`
  （declared）、**返回价格/探测** `price/probeVerdict`（measured）；provider 名称不再授予免费。
2. **P0-b hydration 交叉过滤**：需给 `hydrateHealthEvidence`/`hydrateProbeEvidence` 传入当前 routes
   白名单并按 key 过滤，改面涉及 `health-persistence.js`/`health-setup.js`/`index.js`/`probe.js`，
   风险较高，单独排期。
3. **陈旧数据文件**：`~/.dsh/smart-provider/probe-cache.jsonl`（含 x-opencode-free 154 条等）、
   `cost.jsonl` / 日分片、`decisions.jsonl` 是历史积累。只清理是临时缓解——不做源码修复会被
   hydration 重建、且 pricing 死行仍在。
4. thinking 报错（`The content[].thinking in the thinking mode must be passed back to the API.`）
   只在 `deepseek-account/deepseek-v4-pro`/`deepseek-flash` 出现，0 入 0 出未扣费。可能原因是
   跨异构 provider 切换时历史 assistant 消息的 reasoning 结构与 DeepSeek 思考模式要求不符；
   本插件原样转发 messages（`lib/adapter.js` 不改 `.messages`），需进一步核实宿主 reasoning 落盘格式。
5. `qwen3.7-plus` 的 `max_tokens` 超限（宿主 256000 > 模型 131072），修在哪一层（宿主 clamp 还是
   dsh-opencode-go 目录）待定。
