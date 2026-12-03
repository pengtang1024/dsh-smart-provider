# Checklist: 消除 11 项隐式耦合

## 代码契约

- [x] 项 1+2：`index.js` 通过 `setRoutes/setProbe/setMeter/applyHealthDeps` 写入 adapter；无直接字段写赋值。
- [x] 项 2：`applyHealthDeps` 在 enabled→enabled 时保留旧 `availabilityRegistry/accountHealth` 引用。
- [x] 项 3：`index.js` 仅 1 处 `adapter.reconfigure({...})`，由 `commitLateState()` 统一提交。
- [x] 项 4：`client.js` `PLUGIN_VERSION` === `package.json.version`（免费向量锁步由既有 `test/free-policy.test.mjs` 覆盖）。
- [x] 项 5：`client.js` 的 `method:` 集合 === `lib/remote.js` `SmartProviderRemote` 方法集合。
- [x] 项 6：`client.js` candidates marker 成对；`cordis.patch.yml` marker 有则平衡；generator 常量一致。
- [x] 项 7：`lib/remote.js` 复用 `loadDshPackageAsync()`，移除 `createRequire/pathToFileURL/anchors` 直接依赖。
- [x] 项 8：`lib/pricing.js` 导出 `resetPricingCache()`；`lib/cost-stats.js` 导出 `clearCostStatsCache()`。
- [x] 项 9：`lib/account-health.js` 从 `lib/health-taxonomy.js` 导入并重导出常量；`kindFromLedgerCode` 委托 `normalizeKind`；`adapter.js` 复用 taxonomy `COOLDOWN_MS`；`availability.js` 补差异注释。
- [x] 项 10：新增 `lib/ledger-schema.js`；`cost-meter.js` writer 与 `cost-stats.js` 核心 reader 引用常量。
- [x] 项 11：测试证明 `account-health.js` 不 import `availability.js`。

## 验证

- [x] `node scripts/run-tests.mjs --unit`：522 tests，465 pass，0 fail，57 skipped（skip 均为需 DSH 运行时）。
- [x] `git diff --stat`：`client.js` 及 `test/health-ui.test.mjs`、`test/settings-render-smoke.test.mjs` 保持既有未提交改动，未被本次回退。
- [x] 全量 `npm test`：当前环境无 `DSH_NODE_EXECUTABLE`，Electron 专属套件无法执行，记录为未覆盖项（`--unit` 为 prepublish 门禁）。
