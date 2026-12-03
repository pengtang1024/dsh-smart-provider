# Spec: 消除 11 项隐式耦合

## 1. 目标与硬约束

**目标**：针对前期依赖分析列出的 11 项隐式耦合，逐项落地可验证的显式契约，保持运行时行为不变。

**硬约束**：
- 工作区已有未提交修改，**不得覆盖或回退**：
  - `client.js`
  - `test/health-ui.test.mjs`
  - `test/settings-render-smoke.test.mjs`
- 本次不改 `client.js`（仅新增测试对它做锁步校验）。
- 不提交 Git。
- 每批改动后至少跑通 `node scripts/run-tests.mjs --unit`；在有 `DSH_NODE_EXECUTABLE` 时尽量跑 `npm test`。

**当前 Git 状态**：仅上述 3 个文件为 M，无未跟踪文件。

## 2. 现状结论（已核实）

- 静态 import 图无环。
- 底座模块（无本地依赖）：`account-health`、`availability`、`chains`、`dsh`、`free-policy`、`health-snapshot`、`health-taxonomy`、`pricing`、`provider-topology`、`stats-state`、`tier-ids`。
- `test/free-policy.test.mjs` 已经覆盖：`FREE_SIGNAL_RULE_VERSION` 与 26 条 `FREE_POLICY_VECTORS` 的 Host↔client 锁步，以及 client 的 8 个 remote method 名称固定集合。
- `health-taxonomy.js` 是失败分类的规范来源（注释明确 “THIS IS THE CANONICAL DEFINITION”）。
- `account-health.js` 与 `health-taxonomy.js` 重复定义 `ACCOUNT_STATES/STATE_WEIGHTS/KIND_ALIASES/BASE_COOLDOWN_MS` 及层类别。
- `adapter.js` 的 `COOLDOWN_MS` 与 `health-taxonomy.js` 的 `COOLDOWN_MS` 数值完全一致。
- `remote.js` 自行用 `createRequire + anchors()` 加载 `@deepseek-ai/dsh-typert-protocol`，与 `lib/dsh.js` 的加载逻辑重复。
- `gen-custom-routes.mjs` 实际写 3 个目标：`cordis.patch.yml`、`client.js`、`lib/pricing.json`；`lib/chains.js` 只被读取用于保留既有 auto 链，不是生成目标。仓库内 `cordis.patch.yml` 本身不含生成 marker（生成发生在 profile 的 patch）。
- 账本字段名在 writer（`cost-meter.js`）与 readers（`cost-stats.js`、`ranking.js`、`health-persistence.js`、`index.js`、`account-health.js`）间大量以字面量重复（约 85 处）。

## 3. 逐项决策与改动

### 项 1 + 2：index.js 直接写 adapter 字段；共享注册表对象身份契约

**决策**：在 `lib/adapter.js` 增加显式方法，`index.js` 只通过方法写入。

**新增 `SmartAdapter` 方法**（放在 `reconfigure()` 附近）：
```js
setRoutes(routes) { this.routes = Array.isArray(routes) ? routes : [] }
setProbe(probe) { this.probe = probe }
setMeter(meter) { if (meter) this.meter = meter }
applyHealthDeps(health) {
  const wasEnabled = this.health !== undefined
  const isEnabled = health !== undefined
  if (!wasEnabled && !isEnabled) return
  let applied = health
  if (wasEnabled && isEnabled) {
    applied = { ...health }
    if (this.availabilityRegistry) applied.availabilityRegistry = this.availabilityRegistry
    if (this.accountHealth) applied.accountHealth = this.accountHealth
  }
  this.health = applied
  this.healthSingleCooldown = this.health?.healthSingleCooldown === true
  this.availabilityRegistry = this.health ? (this.health.availabilityRegistry ?? {}) : undefined
  this.accountHealth = this.health?.accountHealth
  this.virtualProviders = this.health && Array.isArray(this.health.virtualProviders)
    ? new Set(this.health.virtualProviders) : undefined
}
```

**`index.js` 替换点**：
- `adapter.probe = createProbe({...})` → `adapter.setProbe(createProbe({...}))`
- `adapter.routes = routes` → `adapter.setRoutes(routes)`
- `adapter.meter = meter` → `adapter.setMeter(meter)`
- `applyHealthUpdate()` 函数体改为 `adapter.applyHealthDeps(buildHealthDeps(config))`，删除本地字段写入逻辑。
- `adapter.availabilityRegistry` 在 `createProbe` 参数处仍为**只读**，保留。

`enabled→enabled` 时保留旧 `availabilityRegistry` / `accountHealth` 引用；`enabled→disabled` 才清空；`disabled→enabled` 用新对象。与原逻辑一致。

### 项 3：lateChains/lateAccounts/lateRanking 必须经 `commitLateState()`

**决策**：现有实现已是单一 `commitLateState()`，不改逻辑；新增源码守卫测试，断言 `index.js` 中 `adapter.reconfigure(` 仅出现 1 次。

### 项 4：client.js 为模块图外镜像

**决策**：免费策略向量/规则版本已被 `test/free-policy.test.mjs` 锁步，不重复造。补 `PLUGIN_VERSION` 锁步：新增测试断言 `client.js` 的 `const PLUGIN_VERSION = 'x'` 等于 `package.json.version`。

### 项 5：client ↔ Host @Remote 协议契约

**决策**：新增源码级锁步测试（`remote.js` 顶层 await 无法在纯 Node 直接 import）：
- 从 `client.js` 解析 `method: '<name>'` 集合。
- 从 `lib/remote.js` 解析 `class SmartProviderRemote` 内的方法名集合（`^  <name>(...) {`）。
- 断言两集合相等（`cost, statsSince, clearStats, costDetail, availabilityStatus, probeModels, accountHealth, modelPositions`）。

### 项 6：构建期生成耦合

**决策**：新增 marker 守卫测试：
- `client.js` 必须恰好包含一对 `// >>> custom-routes:candidates >>>` / `// <<< custom-routes:candidates <<<`。
- 对 `cordis.patch.yml`：若出现任一开始标记，则对应结束标记必须存在且各出现一次（仓库文件当前无标记，测试按“有则平衡”处理，不强制注入）。
- 同时断言 `scripts/gen-custom-routes.mjs` 中 marker 常量文本与测试期望一致。

### 项 7：动态加载宿主依赖

**决策**：仅重构 `lib/remote.js` 的 `loadTypertRemoteService()`，复用 `lib/dsh.js` 的 `loadDshPackageAsync()`，删除 `createRequire/pathToFileURL/anchors` 的直接依赖；保留 bare import 优先路径。其余动态加载（`schema.js` 顶层 await、`adapter` 的 `llmLib/sessionLib`、`client` 的 `require('react')`）保持现状并已有注释。

### 项 8：模块级单例/缓存

**决策**：
- `lib/pricing.js` 导出 `resetPricingCache()`：`INDEX = undefined; SOURCE = 'default'`。
- `lib/cost-stats.js` 导出 `clearCostStatsCache()`：`costCache.clear()`。
- 二者仅供测试/热更新使用，并在定义处注释说明。

### 项 9：重复失败分类常量

**决策**：以 `health-taxonomy.js` 为唯一来源。
- `account-health.js`：改为从 `health-taxonomy.js` 导入
  `ACCOUNT_STATES, STATE_WEIGHTS, KIND_ALIASES, BASE_COOLDOWN_MS,
   ACCOUNT_KINDS as TAXONOMY_ACCOUNT_KINDS, NO_PENALTY_KINDS as TAXONOMY_NO_PENALTY_KINDS,
   MODEL_LAYER_KINDS as TAXONOMY_MODEL_LAYER_KINDS, normalizeKind`；
  本地 `ACCOUNT_STATES/STATE_WEIGHTS` 删除并 `export { ACCOUNT_STATES, STATE_WEIGHTS }`；
  三个层集合改为 `new Set(<taxonomy array>)`；
  `kindFromLedgerCode()` 改为 `return normalizeKind(code)`；
  保留 `DEFAULT_HEALTH_CONFIG` 与默认导出。
- `adapter.js`：删除本地 `COOLDOWN_MS`，从 `health-taxonomy.js` 导入同名常量（数值一致）。
- `availability.js`：其码集包含原始数字码（`402/429/401/403`）与 `MISSING_CREDENTIAL`，与 taxonomy 别名**语义不同**，保留本地定义，仅补注释说明差异与原因。

### 项 10：账本 JSONL 跨模块字段契约

**决策**：新建 `lib/ledger-schema.js`：
```js
export const LEDGER_FIELDS = Object.freeze({ /* timestamp, outer_model, ... request_id, ... */ })
export const REQUIRED_LEDGER_FIELDS = Object.freeze([...])
export const OPTIONAL_LEDGER_FIELDS = Object.freeze([...])
```
- `cost-meter.js`：`REQUIRED_FIELDS/OPTIONAL_FIELDS` 与 `record()` 构造改为引用常量（输出字节不变）。
- `cost-stats.js`：核心字段读取改为引用常量（`failure_code, ttft_ms, actual_provider, actual_model, outer_model, estimated_cost_usd, input_tokens, output_tokens, hop_index, account_id, request_id, timestamp`）。
- 其余 reader 本轮不强制改写；新增测试断言 `LEDGER_FIELDS` 覆盖 writer 必填/可选字段，并覆盖 readers 使用的核心字段名清单。

### 项 11：L2 通过注入 hook 读 L1

**决策**：保留 hook 设计（`isCandidate/isAggregator`）。补测试证明 `lib/account-health.js` 源码不 import `availability.js`（无环），并在创建 registry 的注释处强化方向说明。

## 4. 新增/修改文件清单

修改：
- `lib/adapter.js`（项 1/2/9）
- `index.js`（项 1/2）
- `lib/account-health.js`（项 9/11）
- `lib/availability.js`（项 9 注释）
- `lib/pricing.js`（项 8）
- `lib/cost-stats.js`（项 8/10）
- `lib/cost-meter.js`（项 10）
- `lib/remote.js`（项 7）
- `scripts/run-tests.mjs`（把新测试加入 `UNIT_TESTS`）

新增：
- `lib/ledger-schema.js`（项 10）
- `test/implicit-coupling.test.mjs`（项 3/4/5/6/10/11 的源码级守卫）

明确不动：
- `client.js`
- `test/health-ui.test.mjs`
- `test/settings-render-smoke.test.mjs`

## 5. 验证步骤

1. `node scripts/run-tests.mjs --unit`（纯逻辑子集，含新测试）。
2. `git diff --stat`：确认 `client.js` 与两个既有测试文件未被本次改动触碰。
3. 若环境存在 `DSH_NODE_EXECUTABLE`：`npm test` 跑全量；否则记录为未覆盖项。
4. 逐项核对：
   - `index.js` 中不再出现 `adapter.<field> =` 写赋值（`reconfigure` 除外）。
   - `index.js` 中 `adapter.reconfigure(` 仅 1 处。
   - `account-health.js` 无本地 `ACCOUNT_STATES/STATE_WEIGHTS/KIND_ALIASES/BASE_COOLDOWN_MS` 定义。
   - `adapter.js` 无本地 `COOLDOWN_MS` 定义。
   - `remote.js` 不再 import `createRequire/pathToFileURL/anchors`。
   - `pricing.js` / `cost-stats.js` 导出 reset/clear。
   - `cost-meter.js` 记录输出字段集合与 `LEDGER_FIELDS` 一致。

## 6. 风险与回滚

- 风险最高：项 9（account-health 改导入）与项 10（cost-meter/cost-stats 字段常量）。二者均保持对象内容/输出字节不变，并有现有测试（`health-taxonomy.test.mjs`、`cost-stats-cache.test.mjs`、`ledger-read.test.mjs`）兜底。
- 若任一测试失败，按单项最小回滚（恢复本地常量定义），不牵连其他项。
- 行为兼容性：所有改动均为“同值重导出 / 同名方法转发”，无新增运行时分支。
