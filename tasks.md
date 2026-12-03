# Tasks: 消除 11 项隐式耦合

> 执行前需用户批准 `spec.md`。完成后统一跑 `node scripts/run-tests.mjs --unit`。

- [x] T1（项 1+2）`lib/adapter.js` 新增 `setRoutes/setProbe/setMeter/applyHealthDeps`；`index.js` 改用方法写入，`applyHealthUpdate` 委托 `applyHealthDeps`。
  - 验收：`index.js` 无 `adapter.probe/routes/meter/health/availabilityRegistry/accountHealth/virtualProviders =` 写赋值；enabled→enabled 保留旧注册表引用。
- [x] T2（项 3）新增守卫：`index.js` 中 `adapter.reconfigure(` 仅 1 处，全部晚状态经 `commitLateState()`。
- [x] T3（项 4）新增测试：`client.js` 的 `PLUGIN_VERSION` === `package.json.version`（免费向量锁步已在 `test/free-policy.test.mjs`）。
- [x] T4（项 5）新增测试：`client.js` 的 `method:` 集合 === `lib/remote.js` 中 `SmartProviderRemote` 原型方法集合。
- [x] T5（项 6）新增测试：`client.js` candidates marker 成对且各 1 次；`cordis.patch.yml` 若含 marker 则成对；generator marker 常量与期望一致。
- [x] T6（项 7）`lib/remote.js` 的 `loadTypertRemoteService()` 复用 `loadDshPackageAsync()`，删除 `createRequire/pathToFileURL/anchors` import，保留 bare import 优先。
- [x] T7（项 8）`lib/pricing.js` 导出 `resetPricingCache()`；`lib/cost-stats.js` 导出 `clearCostStatsCache()`。
- [x] T8（项 9）`account-health.js` 从 `health-taxonomy.js` 导入并重导出状态/权重/别名/基础冷却/层集合，`kindFromLedgerCode` 委托 `normalizeKind`；`adapter.js` 删除本地 `COOLDOWN_MS` 改导入；`availability.js` 仅补差异注释。
- [x] T9（项 10）新增 `lib/ledger-schema.js`；`cost-meter.js` 用常量构造字段与 record；`cost-stats.js` 核心字段读取用常量；新增契约测试。
- [x] T10（项 11）补测试证明 `account-health.js` 不 import `availability.js`；强化注释。
- [x] T11 把 `test/implicit-coupling.test.mjs` 加入 `scripts/run-tests.mjs` 的 `UNIT_TESTS`。
- [x] T12 验证：`node scripts/run-tests.mjs --unit`；`git diff --stat` 确认 `client.js` 及两个既有测试文件未被触碰；有 DSH 运行时则 `npm test`。

## 完成定义

- 11 项均有对应代码改动或“保留并注释/测试证明”的明确结论。
- `--unit` 全绿；全量测试在可用环境下全绿。
- `git status` 仍只显示原有 3 个 M 文件 + 本次新增/修改文件；`client.js` 与两个测试文件的内容未被回退。
