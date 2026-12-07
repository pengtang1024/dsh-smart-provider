# 变更说明

<!-- 一句话说清改了什么、为什么改。涉及界面请附截图或说明。 -->

## 关联 issue

<!-- 例如 Closes #12；没有就写「无」。 -->

Closes #

## 变更类型

- [ ] 缺陷修复（fix）
- [ ] 新功能 / 行为变更（feat）
- [ ] 文档 / 文案（docs）
- [ ] 重构 / 清理（refactor、chore，无行为变化）

## 验证清单

本仓库的唯一验证入口是 `scripts/run-tests.mjs`，带自动发现与发现守卫（新增 `test/*.test.mjs` 无需注册）：

- [ ] `npm test` 通过（全量；需 Electron 的 Node，脚本自动选择）
- [ ] `npm run test:unit` 通过（纯逻辑子集，任何 Node >= 20 可跑）
- [ ] 若改了 `package.json` version：三处同号（`package.json` / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部）
- [ ] 若改了 `locale/*.json` 或内联字典：七语键集合一致（`I18N-3` / `P3-3` 用例守护）

<details>
<summary>本地验证命令</summary>

```bash
npm test
npm run test:unit
node -e 'const p=require("./lib/pricing.json"); if(p._rows!==p.entries.length)throw Error("mismatch")'
```

无需 `npm install`：本包没有运行时依赖与构建步骤。测试数量与通过数以运行时输出为准。

</details>

## 是否影响已存数据

<!-- 账本 cost.jsonl、健康证据、profile 配置、宿主会话；若无影响写「无」。 -->
