# 根因分析：跨适配器 thinking 回传契约报错

- 分析对象：`dsh-smart-provider` 工作区（2026-12-12），DSH `2.0.25-next`
- 现象：上游返回 `The content[].thinking in the thinking mode must be passed back to the API. (request_id: ...)`，导致 smart 路由的多轮会话失败
- 结论性质：**代码级根因已定位并有真实会话/账本/host 日志三重印证**；修复已落地并通过测试
- 分析方式：只读源码 + 真实账本/会话解压（只看结构不看正文）+ asar 内宿主源码；修复按 TDD 完成

---

## 0. 一句话结论

smart 把请求转发给 `deepseek-account` hop 时，宿主 `forAdapter()` 因 `source.provider='smart'` 与 hop 的 adapter 不匹配而剥掉 `source.replayState`（thinking 的 signature 存在这里），但 deepseek 序列化器仍把 reasoning 块发成**无签名的 `thinking` 块**，上游按契约拒绝。pi-ai 系 provider 有 `withoutSignedThinking` 保护所以不报，deepseek 系没有。

## 1. 证据链

1. **报错只在 deepseek 系出现**：账本 43 次该错误，全部是 `deepseek-flash`(37)、`deepseek-v4-pro`(7) 两个 `deepseek-account` 路由；同一 request 换 `dsh-opencode-go/deepseek-v4.1-flash` 即成功（如 `rid 12f3ae20`）。
2. **失败会话确有 reasoning 块**：解压 `session-f705cec6…`，assistant content 块 = 69 reasoning + 122 tool-call + 45 text；reasoning 的 `source.provider` = `smart`(46) / `dsh-opencode-go`(23)，全部带 replayState。一条真实消息：`source.provider='smart'`、`replayState.response.kind='pi-ai'`、`api='openai-completions'`、`provider='dsh-opencode-go'`。
3. **signature 的存放位置**（宿主 asar 源码）：
   - `dsh-llm/src/message.ts:8-19`：`AssistantProviderMetadata.replayState` 是 adapter 私有重放信封。
   - `dsh-llm-deepseek/src/translate.ts:52-55,79-82`：thinking 拆成 `reasoning` 正文块 + `replay.signature`。
   - `dsh-agent-loop/src/agent.ts:548-555` + `dsh-session-persistence-jsonl/src/generation.ts:572-573`：两者一起落盘并校验。
4. **剥落点**：`dsh-llm/src/index.ts:1021-1036` `forAdapter()` 把 `source.provider` 不属于目标 adapter 的消息的 `replayState` 整段删除；调用点 `:1117`。smart 的所有历史 assistant 都记在虚拟 `smart` 路由下，所以到任何真实 hop 都会被剥。
5. **发无签名块**：`dsh-llm-deepseek/src/serialize.ts:27-40` `assistant()`：有 reasoning 块但 `replay[index].signature` 缺失时，仍发出 `{type:'thinking', thinking}`（无 signature）——正是上游拒绝的形态。
6. **provider 差异**：`dsh-llm-pi-ai/src/prefix-binding.ts:50-58,82-110` 的 `withoutSignedThinking()` 在无法证明前缀绑定时**删除整个 signed thinking 块**；deepseek 适配器无对应保护。
7. **effort 是放大器非根因**：`serialize.ts:147-156` 注入 `low/high/max` → `thinking.enabled`，上游开始强制校验回传；历史无 reasoning 块时不会触发本错误。

## 2. 修复（插件层，TDD 落地）

- `lib/history-projection.js` 新增纯函数 `projectHistoryForHop(messages, hop)`：对 `source.provider !== hop.provider` 且含 reasoning 块的 assistant 消息，剥掉 reasoning 块并删除失效的 `source.replayState`；同 provider 历史原样返回（引用相等），不 mutate 输入。
- `lib/adapter.js` 唯一的 `runtime.stream` 调用点（~`:1858`）在转发前按当前 hop 投影 messages；`messages` 未传时不引入该键，保持原样转发契约。
- `lib/adapter.js` `inferCodeFromMessage()` 新增 thinking 契约识别（在 `SERVER` 兜底之前）：`thinking.{0,80}(passed back|signature|invalid)` → `INVALID_REQUEST`。此前它被误判为 `SERVER`，错误地触发 5 秒账号冷却 + 换账号；正确分类走 `REQUEST` 策略（不冷却、不冻结路由、继续换 hop）。
- 测试：`test/history-projection.test.mjs`（6 条，已加入 `--unit` 白名单）、`test/failure-matrix.test.mjs`（+2 条断言）。RED→GREEN 均实测。

## 3. 边界与限制

- 根治点在宿主包（`dsh-llm/src/index.ts::forAdapter` 剥 replayState 时应同步剥 reasoning 块，或 `dsh-llm-deepseek/src/serialize.ts::assistant()` 在 replay 不可用时连 reasoning 块一起删，与 pi-ai 对齐），本仓库不改宿主。
- 插件层修复只覆盖经 smart 路由的请求；直连 deepseek provider 仍可能复现。
- 剥 reasoning 块会改变模型看到的历史，但这是 pi-ai 已采用的既有做法，且只在 replayState 注定被剥（无法合法回传）时触发，不损失可用的 thinking 连续性。

## 4. 验证

- `test/history-projection.test.mjs`：6/6 pass。
- `test/failure-matrix.test.mjs`：8/8 pass。
- 我触及的 4 个测试文件（history-projection / failure-matrix / compaction / implicit-coupling，Electron node）：42/42 pass。
- 全量门禁：我引入的失败（`compaction` 的 "forwards options untouched"，因 `messages: undefined`）已修复；剩余失败来自并发的设置页 3.5.0 重构（5 个）与 HEAD 既有 `Session is not a constructor`（1 个），经干净 worktree 基线对照确认与本次修复无交集。
