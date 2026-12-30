# 变更记录

## 3.7.14

补丁版本（3.7.13 → 3.7.14，2026-12-30）：修复 DSH 0.4.0 下 `/smart-*` 宿主命令的结果契约，并补上命令回归门禁。

> 3.7.13 只打了 tag、未创建 Release 也未发布到 npm；3.7.14 一并包含 3.7.13 的 DSH 0.4.0 兼容修复。

### 修复

- **`/smart-*` 命令必抛 TypeError**：`smart-schema` / `smart-status` / `smart-credentials` / `smart-health` / `smart-cost` 五个宿主命令返回 `{ kind: 'text' }`，但 DSH 0.3 / 0.4 的 `CommandRuntime.normalizeResult()` 只接受 `kind: 'success' | 'error'`，真实执行任一命令都会抛 `command "..." returned unknown result kind "text"`。现全部改为 `kind: 'success'`，保留 `text` 中的 JSON 载荷。
- **命令契约回归测试**：`test/p1-wiring.test.mjs` 新增用例枚举五个命令，断言返回 `success` / `error` 且 `text` 为合法 JSON，避免只读 `.text` 的旧断言再次遮蔽结果契约。

### 验证

- `node scripts/run-tests.mjs`（DSH 0.4.0-rc.1 Electron 运行时）：944 tests，944 pass，0 fail，0 skip（新增的命令契约用例实际执行）。
- `evaluatePluginCompatibility`：0.4.0-rc.1 / 0.4.0-rc.2 / 0.4.1-alpha.1 / 0.3.0-rc.5 均通过。

## 3.7.13

补丁版本（3.7.12 → 3.7.13，2026-12-30）：适配 DSH 0.4.0，恢复新版运行时下的插件加载。

### 修复

- **DSH 0.4.0 下整包被跳过**：DSH 0.4.0 在加载 bundle 前校验 `engines.dsh`（缺省时回退 `@deepseek-ai/dsh-*` peer），3.7.12 的 `>=0.2.0-rc.2 <0.4.0-0` 不包含 `0.4.0-rc.1`，启动时触发 `bundle.skipped`，插件的设置页、会话成本胶囊与 smart 路由全部不加载。现将 `engines.dsh` 与四个 DSH peer 的上界统一放宽到 `<0.5.0-0`，保留 0.2 / 0.3 老宿主兼容。
- **Cordis 关联服务键名迁移**：DSH 0.4.0 起 `remote.<namespace>` 改为 `remote:<namespace>`（运行时仍把旧 `.` 键规范化为 `:`）。客户端软探测改为优先 `remote:smartProvider` / `remote:session` / `remote:models`，再回退旧点号键；`inject` 保留旧键，以同时支持 0.2 / 0.3 宿主。
- **兼容门禁回归测试**：新增 `test/dsh-compat-manifest.test.mjs`，锁定 `engines.dsh` 与 DSH peer 上界一致，并用已安装运行时的 `evaluatePluginCompatibility()` 实测清单可通过。

### 验证

- `node scripts/run-tests.mjs`（DSH 0.4.0-rc.1 Electron 运行时）：943 tests，943 pass，0 fail，0 skip（新增的 `test/dsh-compat-manifest.test.mjs` 两个用例均实际执行）。
- DSH `evaluatePluginCompatibility`：0.4.0-rc.1 / 0.4.0-rc.2 / 0.4.1-alpha.1 均通过，0.3.0-rc.5 仍通过。

## 3.7.12

补丁版本（3.7.11 → 3.7.12，2026-12-24）：多维度审查与功能完善。

### 修复

- **成本优先名存实亡**：两层路由开启时账号层把策略改成 `custom`，12 维 hop 层无此预设而静默回退 `balanced`（成本权重 0.46 → 0.18）；现在用 `hopStrategy` 保留用户策略。
- **legacy 预设**：此前与 `balanced` 完全等价，现在真正关闭两层路由，回到旧比较器。
- **HALF_OPEN 许可**：plan 预留但被早退、预算退出或证据排序丢弃的 attempt 不再泄漏许可；每个 attempt 只结算一次，避免重复归还。
- **账号层失败码**：`FREE_COOLDOWN` / `FREE_QUOTA` / `ACCOUNT_BANNED` 等 9 个符号码与 taxonomy 对齐，不再落到 UNKNOWN 导致无冷却、无同账号跳过；裸数字 HTTP 码在失败矩阵、恢复窗口与分类器间统一口径。
- **健康数值配置**：非有限值回退默认，`reserveHalfOpen` 对损坏记录失败关闭。
- **冷启动证据**：probe 缓存并发加载共享同一个 Promise；持久化结论回放按 TTL 过滤，过期 `free` 不再永久钉住路由；健康层关闭再开启时复用已测得的注册表。
- **配额节奏**：当前窗口的已用配额不再按已过分钟数打折，冷却后的计数只取冷却之后的份额。
- **E2A 冷却记账**：单冷却模式下账本记录 L2 实际冷却，旧 Map 仍不写。
- **账本证据**：快照补 `task_kind`（此前按任务类型的样本统计恒为空）；`price_known:true` 且成本为 `null` 不再被当成 $0；非法或负数费率整行拒绝；无时间戳行只计结果不再证明新鲜；归档清单字节数按实际内容、半完成归档重建不再双重计数；跨进程 `O_EXCL` 锁避免 offset 回退重复聚合。
- **路由打分**：软优先级仅作同分裁决、默认仍为硬优先；死路由判定改用衰减后的成功率；`reliability` 缺失 `successRate` 不再产生 NaN；`resolveChain` 容忍缺失 `chains`；`forceAccountLayer` 不再丢失，拓扑告警进入日志。
- **设置页**：账号草稿按内容签名同步；刷新间隔清空不再被当成 0 静默关闭；统计明细读取失败显示错误、回收后聚合明细重读；保存队列按字段去重回放；已选模型不在目录里也始终可见；拖动权重滑杆自动切到 `custom`；状态点按真实状态着色。
- **并行测试竞态**：生成脚本改为原子写入，消除读到半写 `lib/pricing.json` 的间歇性失败。

### 性能与重构

- **流式账本统计**：`cost-stats` 改为 64 KiB 分块读取 + 单遍聚合，分页只保留尾部窗口，不再将整本账本读入内存；节省估算由 O(N·M) 降为单遍。
- **死代码清理**：删除 3.5.0 重构后已下线却仍在给它们背书的组件、helper、样式 token、99 个七语孤儿 key 及对应测试，client.js 净减约 1625 行。

### 验证

- `node scripts/run-tests.mjs`：941 tests，941 pass，0 fail，0 skipped（Electron 运行时完整门禁）。
- 详细审查结论与保留项见 [`docs/功能审查-2026-12-23-多维度审查.md`](docs/功能审查-2026-12-23-多维度审查.md)。

## 3.7.11

补丁版本（3.7.10 → 3.7.11，2026-12-23）：返回前提示未保存草稿。

### 新增

- **未保存草稿保护**：设置页的返回按钮在账号池或链路有未保存修改时先弹出确认，可选择「切换（丢弃修改）」或「留在此页」；两个 Tab 分别上报脏状态，按任一为脏判定。补齐七语「留在此页」文案。

### 验证

- `node scripts/run-tests.mjs`：925 tests，925 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：763 tests，701 pass，0 fail，62 环境性 skip。

## 3.7.10

补丁版本（3.7.9 → 3.7.10，2026-12-23）：深度审查剩余项继续清理。

### 修复

- **迟到的成本服务**：`$mount` 完成后才出现的服务现在进入整个设置组件的读取点（可用性投影、探测、明细、两个 Tab），不再只传给 Tab。
- **空模型列表**：账号行没有模型时保存会逐行报错并阻止，读回时也不再假装已选第一个模型（新增七语文案）。
- **行级草稿状态**：删除账号行时按位置存储的搜索词/只看免费/行错误同步左移，重置时一并清空。
- **HALF_OPEN 许可**：已输出内容后从 finish 或异常分支结束的路径也归还本 attempt 预定的许可。
- **配额口径**：额度节奏的滑动窗口按桶与窗口的重叠比例折算，不再整桶累加导致高估。
- **打包**：随包脚本所需的 `yaml` 声明为可选 peer 依赖。

### 验证

- `node scripts/run-tests.mjs`：925 tests，925 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：763 tests，701 pass，0 fail，62 环境性 skip。

## 3.7.9

补丁版本（3.7.8 → 3.7.9，2026-12-23）：继续处理深度审查剩余项。

### 修复

- **模型选择器共享 store**：包装原样透传 updater 函数与非对象值，不再把函数展开成 `{ value: undefined }` 清空 catalog；卸载时只还原自己的包装。
- **配置写入串行化**：多张卡并发保存不再共用同一 revision，第二笔会在第一笔落地后重新读取，不再被 settings-conflict 拒绝并覆盖成功提示。
- **回收审计补全**：L0 标记重置、L2 归档与 L3 拒绝都会写 `reset-events.jsonl`；审计事件构造抽成 `resetAuditEvent()` 单一实现，`resetStatus` 能看到所有等级。

### 文档

- `docs/design/configuration.md` 与 `registry/custom-routes.yaml`：user 注册表由运行时直接读取，`gen-custom-routes.mjs` 只处理随包空模板，不再暗示「改 user 文件后跑 gen」。

### 验证

- `node scripts/run-tests.mjs`：925 tests，925 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：763 tests，701 pass，0 fail，62 环境性 skip。

## 3.7.8

补丁版本（3.7.7 → 3.7.8，2026-12-23）：深度审查后续批量修复。

### 修复

- **健康层**：失败计数按「连续失败」语义在成功时重置；健康记录改用结果时刻而非请求起点；HALF_OPEN 许可在无惩罚类失败、以及计划后未派发（更早的 hop 成功、取消、提前停止读取）时都会归还；异步 hop 记录的 rejection 被接住；已输出内容后抛错也写账本行；最终失败统一为 `{code, message}`。
- **账本**：归档清单只在快照文件确实缺失时才解压校验；`reset-events.jsonl` 改为有界尾部读取。
- **探测**：探测缓存路径每次使用都重新解析，跟随 `costDir` 热更新。
- **客户端**：按提供商汇总表在明细未返回时「模型数」显示「—」；旧的扁平 `priceOverrides` 在保存前迁移进 `ranking`；保存不再原地修改与配置快照共享的 `ranking` 子对象。
- **注册表**：`existing_route` 模型不再写入自动链、显式链与零价价格表。
- **打包**：现行契约 `SPEC-2026-11-27-smart-provider.md` 与 `CHANGELOG.md` 随包发布。

### 文档

- 新增 `docs/功能审查-2026-12-22-深度审查.md`：六轨审查结论、已修项与未修清单。

### 验证

- `node scripts/run-tests.mjs`：925 tests，925 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：763 tests，701 pass，0 fail，62 环境性 skip。

## 3.7.7

补丁版本（3.7.6 → 3.7.7，2026-12-22）：多轨道深度审查后的批量修复，覆盖计费口径、健康许可账本、路由排序、客户端契约与发布门禁。

### 修复

- **缓存计费行被误判为免费**：免费判据与 `priceFor`/`priceForExact` 只看 input/output，一个只声明了 cacheRead/cacheWrite 价格的真实付费行会被当成「已确认免费」。现在四个费率一起判定。
- **上游没回 usage 的成功调用记成已知 $0**：`estimateCost(undefined)` 对有价路由仍返回 `known:true, 0`，账本写成 `price_known:true`，统计与成本证据都把它当免费调用。现在 usage 缺失时价格保持未知（`usage_complete` 已记录原因）。
- **短账本文件每次都触发全量重建**：文件头探测按固定 128 字节比较，快照时文件更短就永远不相等。改为前缀比较（账本只追加）。
- **非法 `since` 变成 0 次调用**：超出 Date 范围的毫秒数会让 `toISOString()` 抛 RangeError，最终显示成零摘要。现在按「未设置」处理。
- **节省估算跨提供商串价**：免费行按 `provider/model` 分组，单位成本参照却用裸模型名，A 家的免费调用会套用 B 家同名的付费单价。
- **显著性检验在 n≥1024 时变 NaN**：二项尾概率改为对数域累加。
- **HALF_OPEN 许可被永久吞掉**：无惩罚类失败（请求构造、模型层、UNKNOWN）既不冷却也不归还许可，账号会停在半开 0 许可直到重启。现在这类结果会把本 attempt 预定的许可交回。
- **已声明免费的账号对回退排序不可见**：`declaredFreeEvidence` 只读扁平 `priceMultiplier`，而 UI 与持久化都写在 `ranking.*` 下。
- **弃用的 `ranking.health` 覆盖了新配置面**：健康配置合并顺序反转，现行 `health.accountHealth` 优先。
- **`reasoning.efforts` 真实宿主形状被忽略**：宿主返回 `{id,name}` 对象数组，代码只认字符串，导致 auto/手动 effort 全部静默失效。现在两种形状都接受。
- **hop 层拿不到自己的 12 维权重**：`normalizeRankingConfig` 丢弃 `hopWeights`，hop 打分又用账号 4 因子 `weights` 兜底（只共享 `cost` 一个 id），策略预设被整体替换。
- **排除的模型会吃掉证据预算**：自动链在完整注册表上排序后按过滤后的池大小截断，被排除的路由占掉名额，允许的路由永久丢失。
- **真实零价路由在成本优先下排到最后**：档位代理把名字猜出的 free 与真实零价声明一起排除；现在真实零价声明排最前，名字猜测仍不参与。
- **`@Remote` 参数契约不一致**：成本胶囊与统计回收的调用多传了未声明的参数（`statsSince({}, signal)`、`clearStats(signal)`），`resetPreview`/`resetStats` 却没声明 `opts`，网关按参数个数直接拒绝；`resetStats` 还把未等待的 Promise 存进状态，`resetStatus` 在线上序列化成 `{}`。现在调用与描述符一致，结果以真实值结算且不抛错。
- **设置页挂载失败永远显示「正在连接」**：挂载诊断是模块级变量，失败时没有任何重渲染。现在重试循环会驱动渲染，并在 `$mount` 拒绝后停止退避、显示原因。
- **统计回收的预览/执行/刷新不一致**：预览恒为 L2 计划却可能以 L1 确认执行；回收成功后总额与明细仍是旧账本。现在确认绑定预览计划等级、L1 走显式确认、完成后重拉总览与明细。
- **首屏策略下拉只列 4 个策略**：已保存的 `tier-first`/`custom` 显示为空白，碰一下就被别的预设覆盖。
- **其它小修**：链排除保存后的脏标记基线形状、RankingForm 重复 React key、节省行 key 缺 provider、亲和性守卫对非数组输入抛 TypeError。
- **注册表把付费档无价模型写成零价**：零价行在免费判据里是「已确认免费」，付费档模型没写价格时不再产出该行。
- **发布门禁覆盖不全**：7 个纯逻辑套件（含 3.7.6 的 `hop-cost-tier`）加入 `--unit` 白名单；市场索引脚本不再在找不到本包时静默改写 `plugins[0]`。

### 验证

- `node scripts/run-tests.mjs`：925 tests，925 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：763 tests，701 pass，0 fail，62 环境性 skip。
- `node --check client.js` / `index.js` / `schema.js`：退出码 0。

## 3.7.6

补丁版本（3.7.5 → 3.7.6，2026-12-22）：修复「成本优先」策略在价格表无数据时成本权重空转。

### 修复

- **跳级打分的成本维度在没有价格证据时对所有路由恒为中性**：出厂价格表为空（不再随包携带作者价格），账本行的 `price_known` 全为 false，成本维度因没有 `costKnown` 证据而对每个 hop 返回 null；`成本优先` 策略里 0.46 的权重乘上的是常数，模型选择实际由其它维度决定。现在当整个候选域都没有已知价格时，用模型 id 的粗档位（`pricing.js` 的 low/mid/high 形状提示）做**相对排序**，并以 0.35 的弱置信度参与打分；只要存在任意真实价格，仍完全按真实价格排序，档位提示不参与。粗档位永远不当作金额、计费依据或免费声明（名字带 free 的模型不参与代理）。

### 验证

- `node --check client.js` / `index.js` / `schema.js`：退出码 0。
- `node --test test/hop-cost-tier.test.mjs`：4 tests，4 pass，0 fail（无价格时低成本优先、真实价格压过档位、free 名字不参与、维度置信度为弱证据）。
- `node --test test/hop-scoring.test.mjs`：24 tests，24 pass，0 fail。
- `node scripts/run-tests.mjs --unit`：717 tests，655 pass，0 fail，62 环境性 skip。
- `node scripts/run-tests.mjs`：920 tests，920 pass，0 fail。

## 3.7.5

补丁版本（3.7.4 → 3.7.5，2026-12-19）：修复设置页「数据服务未就绪: mount-fail:Cannot read properties of undefined (reading 'length')」。

### 修复

- **`$mount` 描述符的 strict codec 缺少 `typeSymbol`**：`resetPreview` / `resetStats` / `resetStatus` 三个描述符的 `result` codec 只写了 `mode: 'strict'` 与 `create`，漏了宿主 DSH 0.3.0-rc.3 `validateCodec` 必读的 `typeSymbol`（读 `undefined.length` 抛 TypeError）。整个 `smartProvider` 命名空间因此挂载失败，首屏只显示挂载错误。现补齐 `dsh-smart-provider/types#ResetPreview` / `#ResetResult` / `#ResetStatus`。

### 验证

- `node --test test/settings-render-smoke.test.mjs`：16 tests，16 pass，0 fail（新增 M：直接校验传给 `$mount` 的真实贡献项，每个 strict codec 都必须有非空 `typeSymbol` 与 `create()`）。
- `npm run test:unit`：717 tests，655 pass，0 fail，62 skip（环境性跳过）。
- `node scripts/run-tests.mjs`：916 tests，916 pass，0 fail，0 skip。

## 3.7.4

补丁版本（3.7.3 → 3.7.4，2026-12-18）：修复 DSH 0.3.0 下设置页与会话胶囊整体失效。

### 修复

- **设置页一直停在「正在了解你的模型…」且所有内容不可用**：3.7.3 把 `remote.session` 从客户端 inject 白名单移除后，`injected()` 与详细设置的模型目录回退仍直读 `ctx.remote?.session`。DSH 0.3.0 的 inject 门禁对点号属性同样生效，抛出 `cannot get property "remote.session" without inject`，宿主一次性摘除 slot（`abdicated`），设置页与会话胶囊整块消失。现统一改走 `softSessionService()`（`ctx.get` 软探测 + try/catch），保留老宿主 `session.modelCatalog()` 回退。
- **失败原因不可见**：`statsSince` / `accountHealth` 返回 `ok:false` 或抛错时，页面过去把 `stats`/`health` 留在 null 永久转圈。现在首屏直接显示错误码；`inject()` 额外透传 `probeMountDiag` 实时读取 `$mount` 状态（原值是 inject 时的过期快照），挂载失败也显示原因。补齐 7 语言文案。

### 验证

- `node --check client.js` 退出码 0。
- `node --test test/settings-render-smoke.test.mjs`：15 tests，15 pass，0 fail（新增 J/K/L：Remote 失败文案、`$mount` 失败实时状态、被门禁的 `remote.session` 不越权）。
- `npm test`：915 tests，915 pass，0 fail，0 skip。

## 3.7.3

补丁版本（3.7.2 → 3.7.3，2026-12-18）：面向 DSH 0.3.0 的前向兼容加固。

### 修复

- **客户端不再硬依赖 `remote.session`**：宿主自 0.2.3-alpha.3 起把模型目录迁到 `remote.models`，设置页已软探测新 namespace 并保留老宿主回退，但模块 `inject` 白名单仍把 `remote.session` 列为硬依赖。新宿主若移除该 namespace，客户端会一直 pending、设置页空白。现在从白名单移除它，仍经已注入的 `ctx.remote` 软读老宿主目录；测试的同构门禁同步。

### 兼容性

- 对照当前运行版 DSH 0.3.0-rc.3 的升级指南与实际导出逐项审计：`registerAdapter` / `stream` / `resolveModelInfo` / `listModels` 签名、`LlmAdapter` 继承、`resolveRetryPolicy`、`schemastery` 与 Remote marker 均无断点；`engines.dsh` 保持 `>=0.2.0-rc.2 <0.4.0-0`，无需放宽。

### 验证

- `node --check client.js` / `node --check index.js` / `node --check schema.js`：全部 exit 0。
- `node scripts/run-tests.mjs --unit`：717 tests，655 pass，0 fail，62 环境性 skip。
- `npm test`：912 tests，912 pass，0 fail。
- `node --test test/settings-render-smoke.test.mjs`：12 tests，12 pass，0 fail（含老宿主 `session.modelCatalog()` 回退用例）。

## 3.7.2

补丁版本（3.7.1 → 3.7.2，2026-12-16）：修复设置页在异步 `$mount` 完成前求值时永远停在加载态的问题。

### 修复

- **设置页一直停在「正在了解你的模型…」**：`$mount` 是异步的，`inject()` 可能在其完成前求值，此时 `costService` 为 undefined；组件内重试却直读 `remote.smartProvider`，会被 Cordis inject 门禁拦下并抛错，重试永远拿不到服务。现在 `inject()` 额外透传 `probeCostService`（走 `ctx.get` 软探测，并在 `$mount` 成功时缓存实例），极简首屏、详细设置与花费 pill 的重试都改用它；`CostPill` 也把迟到的服务写入本地状态，拿到后立即恢复数据读取。

### 验证

- `node --check client.js` 通过。
- `node --test test/settings-render-smoke.test.mjs`：12 tests，12 pass，0 fail（新增用例 I 覆盖「迟到服务可被 `probeCostService` 发现」）。
- 全量 `npm test`：912 tests，910 pass，2 fail；两个失败都在 `test/custom-routes.test.mjs`（隔离 profile 未提供用户注册表，shipped 模板为空 ⇒ validate 读到 0 条路由），与本改动无关，属既有测试可移植性问题。

> 真机复验说明：当前运行中的应用加载的是 `~/.dsh/profiles/desktop/node_modules` 下的插件副本，本修复需重新安装/重载插件后才在界面生效。

## 3.7.1

补丁版本（3.7.0 → 3.7.1，2026-12-15）：修复统计页因软探测固定窗口过短而永远显示「正在读取账本…」的问题。

### 修复

- **统计页账本加载卡住**：软探测原采用固定 2 秒等待窗口，而 `$mount` 是异步完成，挂载可能晚于窗口关闭，导致探测误判失败、统计页永远停留在「正在读取账本…」，重置入口也会报 `resetPreview failed`。现改为无限退避重试，持续等待异步 `$mount` 完成，挂载结束后统计加载与重置预览恢复正常。

## 3.7.0

功能版本（3.6.0 → 3.7.0，2026-12-14）：统计数据回收从只做缓存清理扩展到安全归档，并提供用户可确认的手动入口。

### 新增

- **统计数据回收**：设置页统计详情新增回收入口，先预览可归档分片、字节数与保留期下限，确认后才执行；自动回收在激活与配置更新时评估，默认开启但最高只到 L1 缓存回收。
- **L2 安全归档**：只归档决策证据窗口之外的按日分片，永不处理 legacy `cost.jsonl`、当天分片、近 10 分钟写入文件与尚未被快照消费的文件；归档前做 gzip 往返校验，原子写 `archive-manifest.json` 后再删除源文件。
- **归档不降低统计口径**：manifest 记录每个分片的行数与 token 聚合，`ledger-store` 在重建快照时回放这些聚合，归档后 `tokenTotals` / `totalRows` 单调不减。
- **独立审计**：每次重置写 `reset-events.jsonl`，记录策略版本、触发维度、请求级别与实际生效级别、保留期下限、结果与失败原因；审计与成本账本物理分离。

### 修复

- **归档 manifest 完整性**：`archive-manifest.json` 中被篡改或伪造的条目不再被信任——只有 gzip 可解压且 bytes / records / tokens 与 manifest 完全一致的归档才计入统计，也才把缺失分片视为「预期归档」。
- **成本趋势图溢出**：天数增多时时间趋势改为横向滚动，不再挤压其他列。

### 变更

- **L3 删除明确拒绝**：`resetStats` 对 `L3` 返回 `L3_NOT_SUPPORTED`，不做静默降级，避免界面承诺一个不会执行的删除。

### 验证

- `node --check` 覆盖 `client.js` / `index.js` / `lib/remote.js` / `lib/reset-remote.js` / `lib/ledger-archive.js` / `lib/stats-reset.js` 全部通过。
- 单元门禁 `node scripts/run-tests.mjs --unit`：717 tests，655 pass，0 fail，62 环境性 skip。
- 全量门禁 `node scripts/run-tests.mjs`：911 tests，911 pass，0 fail。

## 3.6.0

功能版本（3.5.2 → 3.6.0，2026-12-14）：模型发现与统计归档链路增强。

### 新增

- **默认自动发现**：默认启用模型自动发现，用户仅需维护 `excludedModels` 排除项。
- **发现结果稳定性**：对模型发现结果去重并排序，避免重复项与顺序抖动。
- **设置页 UI 重置**：提供设置页配置重置入口，便于恢复默认发现与排除项。

### 修复

- **归档 token totals 修复**：归档聚合并入 token totals，避免归档降低路由 token mix 统计。

### 验证

本文档记录 `dsh-smart-provider` 的发布变更。版本号采用语义化版本（SemVer）。格式基于 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## 3.5.2

补丁版本（3.5.1 → 3.5.2，2026-12-14）：修复功能审查确认的 18 项问题（P1 7 项、P2 11 项），并清除随包分发的用户资源数据。

### 修复

- **任务择优不再空操作**：运行期构建模型定位前先做 `projectModelForPosition()` 投影，真实 Host 记录的 reasoning / longctx / vision 标签可被 `derivePosition()` 识别，`rankRoutesForTask()` 真正改变尝试顺序。
- **请求期派生链补 TTFT 证据**：`speed-first` 在该路径也能读取已测 TTFT；健康从关闭切回开启时 probe 重新绑定新注册表，探测证据不再丢。
- **半开许可与兜底早停**：归还许可改为在当前值上 +1 且封顶用户配置；request 层失败（含跨适配器 thinking 契约）按 `repeatStop` 早停，`EMPTY_RESPONSE` 因无可用证据显式排除。
- **免费排序判据统一**：adapter 与自动发现链的免费判断统一走 `freeSignal`，纳入探测结论与账号倍率，精确零价行仍只作价格证据。
- **统计与计费口径**：Host `costDetail()` 透传 `since`，清空统计后明细不再显示全历史；客户端采信 Host 的付费否决标签，不再把已证付费模型重判免费；账本写入改用精确价格行，跨 provider 的同名零价不再写成已知免费；节省账本按 `(provider, model)` 分组。
- **客户端可见功能恢复**：成本 pill 在配置初始即开启时也注册（金额与清统计入口不再刷新后消失）；排序策略与两层路由组各自提供可见保存按钮，改动不再静默丢失；模型目录新接口抛错或 `ok:false` 时回退老接口；详细设置补显式「重新探测」入口；七语帮助文案与元数据同步现行界面。
- **发布包不再夹带用户数据**：默认价格表清空，生成器只读随包的空模板、只输出 id；用户的 `registry/*.user.yaml` 不再入库也不进 npm 包（本机文件保留）；七语产品文档去掉把特定用户路由说成默认行为的描述。

### 文档与验证

- 新增五份功能审查报告（汇总、路由、计费、客户端、文档一致性），见 `docs/功能审查-*.md`。
- 新增四个回归套件并登记进 unit 白名单，覆盖路由接线、计费口径、客户端保存/注册与发布包卫生。
- `node scripts/run-tests.mjs --unit`：667 tests / 605 pass / 0 fail / 62 skipped，退出码 0。
- `npm test`（含 Electron）：857 / 857 pass / 0 fail，退出码 0；`git diff --check` 干净；`npm pack --dry-run` 确认包内无 `*.user.yaml`、`lib/pricing.json` 为空表。

## 3.5.1

补丁版本（3.5.0 → 3.5.1，2026-12-13）：适配 DSH 0.3.0-rc.1 的模型目录 namespace 迁移，并补齐会话存储包的依赖声明。

### 修复

- **设置页模型发现在新宿主不再静默失效**：宿主自 0.2.3-alpha.3 起把模型目录从 `remote.session.modelCatalog()` 迁到 `remote.models.catalog()`；插件改为优先读新 namespace，0.2.x 老宿主回退旧调用。namespace 经软探测获取、不进 inject 白名单，避免老宿主加载期因缺失服务被拒。
- **补齐 `dsh-session-store` peer 声明**：代码已实际加载 `@deepseek-ai/dsh-session-store`，但 `peerDependencies` 未声明；按升级指南第 4 步补为 optional peer，同时保留 `dsh-session` 旧兜底给声明范围内的老宿主。

### 验证

- `test/settings-render-smoke.test.mjs`：新增 F2（inject 透传 models namespace）与 F3（真执行 effect，断言新接口优先 / 旧接口回退）两个行为级用例。
- `npm test` 全量门禁：829/829 通过，退出码 0。
- 逐版本核对 0.2.0-rc.2 → 0.3.0-rc.1 的 DSH 升级指南：其余变更项与本插件无关；`engines.dsh` 区间已覆盖 0.3.0-rc.1，无需放宽。

## 3.5.0

功能版本（3.4.1 → 3.5.0，2026-12-12）：「详细设置」重构为**纯配置清单**。用户的口径是「详细设置顾名思义就是详细设置，不是详细描述」——它现在按配置域组织，每一项都是可改动的配置控件，不再是老版本的三 Tab 描述页。另含三项稳定性与判据修复：发现刷新、thinking 回传、免费判据收紧。

### 重构

- **去掉三个 Tab（总览 / 路由设置 / 花费与健康）与跨面板草稿守卫**：详细设置改为一列纵向设置组——排序策略、两层路由、链路、账号池、高级参数；组标题即配置域契约，组内只放能改的设置。
- **只读描述全部移出详细设置**：状态/健康、探测说明与结论、模型定位只读表、花费明细与统计从本页移除；这些能力在首屏「统计」页与首屏状态区已有等价呈现，配置能力一项不减。
- **去重与合并**：预设按钮（含兼容旧行为）统一放进「排序策略」组；`RankingForm` / `RoutingForm` 分别归属「排序策略」/「两层路由」组；模型定位的只读表格删掉，其说明文字内联为路由表单上方的帮助文字；`account.generateAll` 空按钮移除。
- **SectionBoundary 保留并改标 `where='detail'`**：去掉随 Tab 重建的 key，任一组出错仍在本页边界内消化，不会让宿主一次性摘除整个设置条目。
- **七语新增 5 个配置域标题键**：`detail.group.ranking/routing/chains/accounts/advanced`，zh/en/de/es/fr/pt/ru 一致；既有词条复用，不使用硬编码中文。

### 修复

- **provider 自更新不再陈旧到重启**：宿主 `commit()` 在 `sameRoutes` 时不发任何 `llm/*` 事件，`dsh-opencode-go` 等 provider 自行 `registration.replace()` 刷新模型目录后，smart 的路由表长期不更新。新增 60s 低频轮询（`unref` + effect disposer 清理）重扫 LIVE 注册表；`refreshDiscoveredChains()` 幂等覆盖，重复 tick 无害。
- **跨适配器 thinking 回传不再导致 INVALID_REQUEST**：smart 转发历史到 deepseek hop 时，宿主 `forAdapter()` 剥掉 `source.replayState`（签名在其中），序列化器仍发无签名 thinking 块，上游以「thinking must be passed back」拒绝。转发前按目标 hop 投影历史、剥离该 hop 无法 replay 的 reasoning 块（同 provider 历史原样保留）；同时把此契约错误从误判 `SERVER` 改为 `INVALID_REQUEST`，不再错误冷却账号。
- **免费判据收紧为只认模型名 + 倍率 + 价格**：provider / group 名信任度最低，不再授予免费；`hasFreeName` 与 `tierGuess` 只看模型 id / 显示名，client.js 镜像与向量表同步。模型名含 free、倍率或真实价格为 0、探测判 free 仍是三类有效证据，硬付费证据继续一票否决。
- **会话记录适配新宿主包**：宿主把 `Session` / `appendPluginRecord` / `pluginRecordOf` 从 `@deepseek-ai/dsh-session` 迁到 `@deepseek-ai/dsh-session-store`，导致 `hop-selected` 记录在新宿主上静默失效；写入侧优先取 store 包并在老宿主回退到旧包，相关测试同步改用新 API。
- **恢复两处被详细设置重构误删的入口**：自动刷新间隔控件回到详细设置的「高级参数」组（首屏仍只保留开关与位置）；逐笔调用明细与节省账本回到「统计」二级页，不再是不可达的死代码。
- **thinking 契约错误分类下移**：`thinking ... invalid/passed back` 的 `INVALID_REQUEST` 判据移到 AUTH / QUOTA / 余额等具体规则之后，避免「thinking mode: invalid api key」被误判为请求形状错误而跳过账号冷却。

### 验证

- `test/settings-render-smoke.test.mjs`：C/D/E/F/H 从「三 Tab 切换」改为「一次完整配置组渲染」的断言，继续覆盖 TDZ / 边界 / style 工厂 / 子组件真执行与链路保存行为。
- `test/free-ui-chain.test.mjs`：结构与 i18n 门禁同步到新布局。
- `test/discovery-refresh.test.mjs`：无事件下仍应用新 provider 列表的回归测试，并锁定定时周期与导出常量一致。
- `test/history-projection.test.mjs` / `test/failure-matrix.test.mjs`：跨 provider reasoning 剥离、同 provider 历史字节不变与 `INVALID_REQUEST` 分类断言。
- `test/free-policy.test.mjs` / `test/free-signal-tuple.test.mjs`：provider / group 名判 none、模型名判 weak 以及 Host / 浏览器镜像一致。
- `test/account-pool.test.mjs`：会话记录用例改用 `@deepseek-ai/dsh-session-store` 的最小 data 构造，不再依赖宿主已删除的旧导出。
- `npm test` 全量门禁：本次改动涉及的 settings-render-smoke / free-ui-chain / chain-editor / model-picker-visibility 断言全部通过。

## 3.4.1

补丁版本（3.4.0 → 3.4.1，2026-12-11）：修正 3.4.0 默认省钱策略引入的一致性缺口、统计页口径与极简首屏的保存问题。

### 修复

- **显式 balanced 用户不再被省钱默认翻转**：只写顶层 `ranking.strategy`、没有 `routing` 的老配置，现在按用户自己的策略推导两层路由默认；此前会注入 cost-first routing，让账号计分悄悄切到省钱（而链顺序仍按均衡）。
- **统计页失败率与均价口径修正**：分布条改用账本真实 `records` 作分母并封顶 100%（失败多于成功时不再溢出），均价只用已知价格的调用作分母、无样本显示 `—`；统计明细与顶部花费共用同一 `since`，清空统计后不再显示全历史。
- **极简首屏连续保存不再撞 settings-conflict**：保存时不传显式 revision fence，交给配置控制器按排队后的 revision 取；失败仍显示错误提示。
- **默认策略的权重元数据自洽**：`normalizeRankingConfig` 在缺省权重时取当前策略的预设权重，不再出现「策略 cost-first、权重 .25×4」；适配器派生链也走同一策略排序，空链/死单跳边缘同样省钱优先。
- **一键预设按钮不再空点**：详细设置的「省钱 / 快速」按钮曾传 `cost` / `speed` 两个不存在的策略 id，被 `applyPreset` 静默忽略；现改为 `cost-first` / `speed-first`，并把四个选预设入口统一到同一写入 helper（策略与权重同时落两层）。
- **七语文档同步默认策略**：详细文档七语与设计文档统一改为「默认省钱、balanced 为用户可选项」；历史决策文档追加 2026-12-11 supersede 标注保留溯源。
- **对话页总额显示回到首屏**：「在对话页显示累计花费」开关 + 位置选择（输入框右侧 / 标题栏 / 输入框上方）从「详细设置」折叠层提到极简首屏，与智能模式、思考强度、专注推荐并列；开启后才显示位置下拉，刷新间隔等微调仍在详细设置。

### 验证

- `test/ranking.test.mjs` / `test/routing-tier.test.mjs`：锁定「config 默认 == 策略预设 == routing 预设」三者一致，显式 balanced / cost-first 不被默认值翻转。
- `test/settings-render-smoke.test.mjs`：新增 G2 行为级统计测试——真实执行 effect 加载 fixture，断言表格数据、失败占比不超 100%、均价只按已定价调用计算、明细仅在二级页加载、返回后首屏不残留统计表。
- `test/evidence-chain.test.mjs`：锁定派生链走同一策略排序。
- `npm test` 全量门禁：820/820 通过（稳定快照、退出码 0）。

## 3.4.0

功能版本（3.3.0 → 3.4.0，2026-12-11）：设置界面彻底重构。按苹果设计理念（而非外观）重新组织——默认即可用、决策点极少、复杂能力全部内置，重心从「调参数」转向「看智能与统计」。视觉仍保持 DSH 自身的中性工具面板，不模仿任何厂商的样式。

### 重构

- **默认视图极简**：首屏只有 3 个决策项——智能模式（均衡 / 省钱 / 快速）、思考强度（自动 / 精简 / 深入）、专注推荐开关；加 1 个花费数字与 1 条免费/付费/失败分布条。没有 Tab、没有卡片网格、没有折叠层。所有改动即时生效，无保存按钮。
- **复杂能力下沉**：原三-Tab 完整设置（链路编辑器、账号池、排名权重、两层路由、健康明细、模型定位、日志、诊断）整体收进唯一的「详细设置」入口，数据能力与编辑能力一项不减。
- **统计前置**：花费从第三屏提到首屏，主数字 + 分布条 + 「调用次数 · 免费占比 · 起始日期」脚注，全部来自真实账本 `statsSince()`；读取失败显示状态，不编造 0。
- **智能状态上移**：账号数 / 冷却数压成头部一行状态，来自真实 `accountHealth()`。
- **默认省钱**：未配置时的默认策略从均衡改为省钱（cost-first），UI 与宿主共用同一默认值，不再出现「界面显示一套、实际路由另一套」。权重同步采用 cost-first 预设。
- **统计二级页**：首屏只留一个花费数字和入口；点开是独立统计页，按提供商 / 模型列出调用次数、成本、均价、状态，另有每日趋势与账号健康（冷却剩余、最近成功），数据全部来自真实 `statsSince()` / `costDetail()` / `accountHealth()`。

### 修复

- **空链保存 = 自动发现**：草稿里 0 个 hop 时保存直接写 `chains: {}`，恢复自动发现，不再报「有 N 组链路没填完整，这次没有保存」。Host 侧同步修正 volatile 更新：`chains` 被显式清空时不再保留旧链，并在当前会话立即重跑发现，无需重启。
- **加载时丢弃不完整 hop**：配置里残留的缺 provider / model 的 hop（与 Host `normalizeChains` 一致）在进编辑器前就被过滤，不再显示成待手填的红字行。
- **空配置不再回填示例链**：已保存的空 `chains` 视为「未配置」（0 个 hop），不再把内置 4 条示例 hop 显示成用户草稿，避免再次保存时把从未选过的示例链写进配置。
- **`chains.errNoHop` 文案下线**：空链不再是错误，七语字典同步删除该键。
- **智能模式下拉显示原始 key**：`cost-first` / `speed-first` 曾用不存在的 `preset.*` 键拼接，下拉会显示英文原始 key；现统一走 `STRATEGY_LABEL_KEYS` 的正规文案。







### 验证

- `test/settings-render-smoke.test.mjs`：新增 G 用例锁定「默认首屏恰好 3 个决策项 + 1 个详细入口、无 Tab / 无卡片网格」；A–F 全部改为在新结构下验证 TDZ、inject 边界、SectionBoundary、style 工厂与子组件无崩溃；另加链路编辑器行为用例锁空链保存 / 不完整 hop 阻断 / 失败提示。
- `test/chain-editor.test.mjs`：CE-8 锁定「空链分支在校验前写 `{}`、不完整 hop 仍阻断、加载过滤不完整 hop、空配置不回填示例链」。
- `test/p1-wiring.test.mjs`：新增 Host 级回归——volatile 清空 `chains` 后当前会话重建发现链。
- `npm test` 全量门禁通过。

## 3.3.0

功能版本（3.2.3 → 3.3.0，2026-12-10）：对话模型下拉框可只显示 Smart 提供商，默认关闭。

### 新增

- **对话模型选择器只显示 Smart（`hideOtherProviders`，默认关闭）**：开启后，对话输入框与 `/model` 弹窗的模型目录只保留 `smart` 提供商分组；其它提供商仍照常配置、参与路由、链路与成本统计，只是不出现在选择器里。若 `smart` 分组缺失或没有模型，选择器自动回退显示完整目录，避免把用户困在空列表。
- **设置页开关**：总览「对话页显示」区新增卡片，即时保存、无需重启；配置为 volatile，七语文案齐全。
- **实现边界**：过滤挂在 DSH 客户端的 `modelDirectories` 模型目录上，只影响选择器，不修改 Host 路由。


### 验证

- 新增 `test/model-picker-visibility.test.mjs`：覆盖目录过滤、fail-open、目录 store 打补丁与恢复、设置卡唯一写入点、七语 key 完整性。
- `npm test` 全量门禁通过（813 tests / 813 pass / 0 fail）。

## 3.2.3

文档版本（3.2.2 → 3.2.3，2026-12-10）：README badge 按开源惯例重做，并补齐七语 README。代码与路由行为不变。

### 变更

- **README badge 重做**：状态 badge 一行排开、统一 `flat-square` + 各自 logo、label/value 精简；语言 badge 双色短标签（zh/en/es/fr/de/ru/pt）并指向对应多语言 README。license 图标从无效的 `logo=license` 换成有效的 `open-source-initiative`。
- **七语 README**：新增 `README.{en,es,fr,de,ru,pt}.md`，badge 区与中文主 README 逐字符一致，正文翻译、命令与链接路径原样保留。

### 验证

- badge URL 全部有效（17/17）；7 份 README 的 badge 区逐字符一致
- 门禁与全量测试见本版本发版记录

## 3.2.2

修复版本（3.2.1 → 3.2.2，2026-12-09）：修复 Web 客户端模块注册 id 与 scoped 包名不一致导致的 `client-modules: could not load`，并加门禁防止复发。

### 修复

- **client.js 模块注册 id 跟随 scoped 包名**：`window.__ModuleLoader__.load()` 的 `id` 从 3.0.0 起漏改为旧名 `dsh-smart-provider`。`client-modules` 用 boot graph 的 entry id（即包名 `@pengtang1024/dsh-smart-provider`）匹配 factory 注册 id，两者不等时 bundle 虽执行但注册缺失，报 `loaded without registering "@pengtang1024/dsh-smart-provider" via __ModuleLoader__.load`，插件客户端同步失败。现 id 与包名一致。3.2.1 只修了 `cordis.patch.yml` 的 row name，漏掉了 client 这一处。

### 新增门禁

- `test/implicit-coupling.test.mjs` 新增 `client __ModuleLoader__.load id matches package.json name (scoped rename guard)`：把 client 注册 id 钉死为 `package.json` 的 `name`，今后 scoped 改名漏改任一侧都在单测阶段失败。与 3.2.1 的 patch-row 门禁互补（一个管 Host row name，一个管 Web client id）。

### 验证

- `npm test`（全量）：797 tests / 797 pass / 0 fail / 0 skipped，EXIT=0
- `node --test test/implicit-coupling.test.mjs`：9 tests / 9 pass / 0 fail，EXIT=0（新增的 `client __ModuleLoader__.load id matches package.json name (scoped rename guard)` 用例通过）

## 3.2.1

修复版本（3.2.0 → 3.2.1，2026-12-09）：修复市场安装后插件 `not-loaded`，并加门禁防止同类问题复发。

### 修复

- **cordis.patch.yml row name 跟随 scoped 包名**：3.0.0 把 npm 包名改为 `@pengtang1024/dsh-smart-provider` 时，补丁 row 的 `name` 漏改为旧名 `dsh-smart-provider`。此前 `link:` 安装时 profile 里恰好有裸名软链把错名兜住；市场安装删掉旧软链后 host 按旧名解析不到包，报 `ERR_MODULE_NOT_FOUND`，插件直接 `not-loaded`。现改为正确包名，市场安装可正常加载。
- **新增隐式耦合门禁**：`test/implicit-coupling.test.mjs` 断言 `cordis.patch.yml` 的 row name 等于 `package.json` 的 name；今后 scoped 改名漏改补丁会在 `npm run test:unit` 阶段直接失败，不再等到用户装完才发现。

### 验证

- `npm run test:unit`：612 tests / 551 pass / 0 fail / 61 skipped，EXIT=0（新增的 `cordis.patch.yml row name matches package.json name (scoped rename guard)` 用例通过）
- `npm test`（全量）：796 tests / 796 pass / 0 fail / 0 skipped，EXIT=0
- `node --check client.js`：EXIT=0

## 3.2.0

功能版本（3.1.0 → 3.2.0，2026-12-07）：设置页可直接调整 hop 打分层的 12 维权重，不用再手写配置。

### 新增

- **设置页可调 12 维 hop 权重**：Ranking 卡片新增 hop 打分层的维度滑杆（未设置时跟随策略预设，可一键恢复），写入 `ranking.hopWeights`；client 的静态镜像由 `test/free-ui-chain.test.mjs` 对照 `lib/hop-dimensions.js` 校验，7 种语言文案齐全。

### 验证

- `node --test test/free-ui-chain.test.mjs`：29/29 pass，EXIT=0
- `node scripts/run-tests.mjs --unit`：tests 611 / pass 550 / fail 0 / skipped 61，EXIT=0
- `npm test`（全量）：792→795 用例全绿，EXIT=0

## 3.1.0

功能版本（3.0.1 → 3.1.0，2026-12-07）：新增 shadow 决策日志，让「打分是否选对」第一次有决策级证据；并补齐决策级离线指标。**路由行为不变**（只多写一份诊断日志；默认权重、聚合系数、半衰期均未改动）。

### 新增

- **Shadow 决策日志（`lib/decision-log.js`）**：每次排序决策同步追加一行到 `decisions.jsonl`（与账本同目录），记录**真实候选集**（hopKey、最终分、是否 gated、12 维 value/confidence）与每决策一次的权重向量。它解决的是结构性问题：账本只记「实际尝试过」的 hop，请求在首个成功处结束，所以离线回放的 oracle 退化、决策级只有约 15% 的桶可评。文件上限 10 MiB 且只保留一代轮转；写失败只记 WARN，绝不影响选路；不含 prompt、回复文本或 token。
- **决策级离线指标（`lib/accuracy-panel.js`、`lib/accuracy-metrics.js`）**：`buildDecisionPanel` 按 `(t, t+labelMs]` 把决策日志与账本标签对齐；`decideDecision` / `decisionLogQuality` / `decisionPredictionQuality` 输出 top-1 命中（含随机基线）、失败率、平均 regret、Brier、校准分桶与逐维秩相关。
- `scripts/replay-accuracy.mjs` 第 5 节：读取决策日志并输出上述指标；日志为空时明确说明「尚无决策」，不伪造证据。
- `test/decision-log.test.mjs`（12 条）：写入/解析/轮转、越界目录不抛错、标签窗口不取未来行、决策指标数学；已注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单。
- **成功率先验可参数化并完成 A/B**：`buildAccuracyPanel` 可选透传 `priorSuccess` / `priorWeight`（生产调用方不传，默认不变），回放脚本新增 4 个先验变体。实测 `prior=.5/.7`、`w=2/8` 的 eval 决策指标与默认完全一致，Brier 只从 0.1851 变到 0.1792–0.1852，**不改默认先验**。

### 修复

- 回放工具的两处空操作：`defaultWeights` 丢弃权重 override、`scoredEntries` 未传 `variant.ctx`，使 `freshness=0` / `stability=0` / `trend=0` / `latencyRef=*` 变体全部等于默认。已修并补回归测试；此前这些变体的「无效果」结论作废后重跑，结论仍是 no eval gain。

### 文档

- `docs/design/scoring-accuracy.md` 新增「Shadow 决策日志」一节：记录内容、隐私边界、评估口径，以及「未选中候选的标签来自其它请求、不是反事实」的诚实边界。
- `SECURITY.md` 补充 `decisions.jsonl` 的写入方式与敏感级别；`docs/design/project-structure.md` 登记新模块与 `replay-accuracy` 脚本。

### 真实账本复核（168,080 行 / 316 桶；train 221 / eval 95）

- label=6h：默认 eval top-1 63.2%（随机 42.1%）、失败 26.3%、regret 6197ms；`worst=topHalf` 为 5268ms / 21.1% / 68.4%，但 train 打平、eval 仅 19 个可评桶，仍不足以改默认。
- label=2h：默认 eval top-1 71.4%，同样没有任何变体同时改善 train 与 eval；`halfLife=6h` 再次被判为过拟合（train 2456ms → eval 9531ms）。
- 同桶配对 + 精确符号检验：`worst=topHalf` 只在 1 个桶胜出、其余全平（p=1.0），此前的均值优势由该桶单独贡献；`latencyRef` 调到 2500 / 5000 反而更差；剪掉 `stability` / `trend` / `freshness` 后 19 个桶全部打平。
- 高置信区间持续过自信（预测 ≈0.97 / 实际 0.56–0.62）；`stability`、`trend`、`freshness` 仍呈反预测。
- 决策日志当前为空（功能刚落地），决策级结论待真实流量积累后重跑。

### 验证

- `node --test test/decision-log.test.mjs`：12/12 pass，连跑 2 次，EXIT=0
- `node scripts/run-tests.mjs --unit`：tests 605 / pass 544 / fail 0 / skipped 61（Electron-only 套件自跳过），EXIT=0
- `node scripts/replay-accuracy.mjs --label-hours=6 --min-evidence=10` 与 `--label-hours=2 --min-evidence=20`：在真实账本上均 EXIT=0（47–48s）；加入先验变体后再次运行 EXIT=0（110.8s）
- `npm test`（全量）：tests 790 / pass 790 / fail 0 / skipped 0，EXIT=0

## 3.0.1

诊断/测试版本（3.0.0 → 3.0.1，2026-12-07）：把 hop 打分的「准确性」从不可测量变成可测量，并修复零权重维度通过 worst-of 项决定排序的缺陷。**默认权重、聚合系数与路由行为不变**（除显式把某一维权重设为 0 的自定义配置）。

### 修复

- **零权重维度不再经 worst-of 主导排序（`lib/hop-scoring.js`、`lib/replay-scoring.mjs`）**：`hardFail` 的最差项占最终分 60%，此前只要该维度有证据就参与取最小，即使调用方把它的权重设成 0；现在只统计 `weight > 0` 的维度。四套内置预设的权重全部大于 0，因此默认行为逐字节不变；把某维权重归零的 `hopWeights` / `weights` 自定义配置恢复正确语义。回归测试 2 条（`scoreHop` 与回放 `rankCandidates` 各一条）。

### 新增

- **前向准确性校验**：`lib/accuracy-panel.js`（每小时桶只用桶前账本行建证据、标签只取桶后真实行）、`lib/accuracy-metrics.js`（Brier / 校准分桶 / Spearman / MAE / 非退化 top-1 决策）、`scripts/replay-accuracy.mjs`。`test/accuracy-panel.test.mjs` 9 条，已注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单。
- **真实账本基线**（168,080 行 / 329 个 hop / 316 个小时桶）：可靠性排序 ρ≈0.7 但绝对概率系统性高估（预测 0.97 档实际 0.62，Brier 仅与常数基线持平）；延迟与输出速度 ρ 0.4–0.7、MAE 1.9–2.3s；`stability` / `trend` / `freshness` 呈反预测；决策级只有 14–19 个可评桶，未证实。

### 文档

- 新增 `docs/design/scoring-accuracy.md`（口径、基线、已验证与未验证边界），登记到 `docs/design/README.md`，并在 `docs/design/caveats.md` 增加「决策级准确性未证实」条目。

### 验证

- 全量 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/run-tests.mjs`：tests 777 / pass 777 / fail 0 / skipped 0，EXIT=0
- `node scripts/run-tests.mjs --unit`：tests 593 / pass 532 / fail 0 / skipped 61（Electron-only 套件自跳过），EXIT=0
- `node --test test/accuracy-panel.test.mjs`：10/10 pass，EXIT=0；`node --test test/hop-scoring.test.mjs`：23/23 pass，EXIT=0
- `node --check` 覆盖 `lib/hop-scoring.js`、`lib/replay-scoring.mjs`、`lib/accuracy-panel.js`、`lib/accuracy-metrics.js`、`scripts/replay-accuracy.mjs`、`client.js`：EXIT=0
- 真实账本前向校验（`node scripts/replay-accuracy.mjs --label-hours=6 --min-evidence=10`）：168,067 行 / 316 桶；基线与 A/B 数字见 `docs/design/scoring-accuracy.md`

## 3.0.0

破坏性变更版本（2.28.3 → 3.0.0，2026-12-07）：npm 包名改为 scoped，发布流程改为双 registry；运行时行为与 2.28.3 完全一致。

### 变更（破坏性）

- **npm 包名改为 scoped：`@pengtang1024/dsh-smart-provider`**。GitHub Packages 强制要求 `@owner/name` 形式，为使仓库 Packages 页能显示发布物，包名从无 scope 的 `dsh-smart-provider` 改为带 owner scope；发布流程改为 npmjs.com + GitHub Packages 双发（`.github/workflows/release.yml`）。7 语详情页与 README 的安装 / 卸载命令同步更新。旧的非 scoped 包在 npmjs.com 保留作过渡、不删除；插件 slug 与日志前缀 `dsh-smart-provider` 保持不变（它们是插件身份，不是 npm 包名）。
- **已装用户无需迁移**：DSH 按 profile 依赖键（如 `link:` 的旧名）解析包，不按 `package.json` name；已 link 安装的用户依赖键未变，照常加载。同一 profile 不要同时启用新旧两包（patch 行 id 与 `smart` adapter 完全相同，会触发 `DUPLICATE_ADAPTER`）。

### 文档

- README 极简化为入口索引（21 行），包结构、开发指南等拆到 `docs/design/`；补齐 GitHub About（description / homepage / 8 个 topics）、`package.json` 的 homepage / bugs、Issue 与 PR 模板。
- 修正七语详情页「无默认四因子 .25」的错误表述（与 `DEFAULT_RANKING_CONFIG` 矛盾）；葡语页重复段落与缺章节已修。

## 2.28.3

文档与测试同步版本（2.28.2 → 2.28.3，2026-12-07）：把文档里的免费判定口径对齐到 v2.28.2 的真实实现，并修掉冷启动 ledger 证据注入连线族的 8 条既有测试失败。**无产品代码变更**，运行时行为与 2.28.2 完全一致。

### 文档

- **免费判定口径同步（`README.md`、`docs/DETAIL.md`、`docs/DETAIL.en.md`、`docs/免费模型探测分组可行性调研报告.md`）**：真免费只认三类可验证证据——名称含 `free`、倍率/价格为 0、探测 `verdict=free`。`priceTier=free` 声明、账本/上游 `billingSource` 推断、20+ 零成本样本推断均已不再算免费。免费标签的实测来源只剩「价格表 / 探测」两种后缀。
- **免费样本累加口径（`lib/availability.js`）**：补充说明已不再用裸 `cost <= 0` 累加免费样本，只接受来源确认过的真实零成本。

### 修复

- **冷启动 ledger 证据注入连线族（`test/d1d2-wiring.test.mjs`、`test/efficiency-wiring.test.mjs`、`test/p1-wiring.test.mjs`）**：修复 8 条既有失败。根因是测试用固定 tick（`setImmediate`/`setTimeout`）等待异步分片读取，而读盘实际约需 5ms、断言点只推进约 2ms，因此必然读到「尚无证据 → skip reconfigure」。改为轮询真实完成信号（`ledger read` 日志）加计数稳定判定，设 10s 硬上限，超时抛错而不是静默放过。
- **两条断言旧行为的用例对齐当前契约**：`default costDir…` 的日志格式断言、`cold-start ledger mix…` 的基线 fixture（补 `cacheRead`/`cacheWrite` 单价）。

### 验证

- 全量 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/run-tests.mjs`：tests 762 / pass 762 / fail 0 / skipped 0，EXIT=0（修复前 754 pass / 8 fail）；连跑 6 次稳定
- `npm run test:unit`：tests 580 / pass 519 / fail 0 / skipped 61，EXIT=0
- `node --check test/d1d2-wiring.test.mjs`、`node --check test/efficiency-wiring.test.mjs`、`node --check test/p1-wiring.test.mjs` 逐个执行：EXIT=0

## 2.28.2

修复版本（2.28.1 → 2.28.2，2026-12-07）：修复准入判据与免费判定。2.28.1 用 `allowPaidFallback` 开关把主链回退限制在「免费路由」上，判据本身是成本推断，既会放过未配置的发现路由，又会因推断失真把已配置的备份 hop 一起挡掉；本版把准入判据换成「用户是否配置过」，并把免费判定收紧为只有三类可验证证据。

### 修复

- **回退不再越过用户配置（`lib/adapter.js`）**：新增 `#configuredHopKeys()`，主链回退只允许 `chains` 各链声明过的 `provider/model`——判据是「配置/未配置」而不是成本，`this.routes` 里未配置的发现路由一律不派发。同时删除 2.28.1 引入的 `allowPaidFallback` 开关及其全部闸门、默认值与日志。链挂掉且没有已配置的备份 hop 时诚实报错，不再自行降级到发现路由。
- **免费判定收紧（`lib/free-policy.js`，`client.js` 镜像同步）**：只有三类算真免费——名称含 `free`、倍率/价格为 0、探测 `verdict=free`。删除「账本 billing 推断」「20+ 零成本样本」「`priceTier=free` 声明」三条实测推断路径，这三类此前会把未经确认的成本当成免费依据。付费硬否决保持最高优先级，任何付费证据（`verdict=metered`、账本付费来源、正价格）仍然一票否决。
- **未知成本不再冒充免费样本（`lib/availability.js`）**：`cost <= 0` 不再累加 `freeSamples`，只接受来源确认过的真实零成本；`billingTier=FREE` 只由 `confirmedFree`／真实免费来源推出，`billingTierOf()` 的置信度同步修正——单靠 `freeSamples` 无法再抬高 tier。付费否决优先级不变。

### 验证

- `npm run test:unit`：tests 580 / pass 519 / fail 0 / skipped 61，EXIT=0
- `node --check client.js`、`node --check lib/adapter.js`、`node --check lib/availability.js`、`node --check lib/free-policy.js`、`node --check lib/ranking.js` 逐个执行：EXIT=0

## 2.28.1

修复版本（2.28.0 → 2.28.1，2026-12-07）：账单止血版。2.28.0 的「只允许免费资产进兜底」契约只压在最末兜底轮，主链回退漏了同一道闸门，配置链免费路由不可调度时唯一有账号的付费模型被静默派发（单日 93% 流量走付费）；同时 `price_known:false` 的占位 0 被当成免费，账单页把未知成本显示成 `$0.000000`，成本明细时间还按 UTC 截断。本版把闸门补到主链回退、成本是否已知统一按账本 `price_known` 判定，并修掉设置页白屏。

### 修复

- **主链回退不再静默选中付费路由（`lib/adapter.js`）**：`#planFallbackAttempts` 新增免费闸门——只有 `isFreeRoute()` 为真的 hop 才允许进入自动回退，除非用户显式开启新增配置 `ranking.routing.allowPaidFallback: true`（默认 `false`，`lib/ranking.js` 显式声明）；过滤后为空时返回零 attempt 并打印 `smart: no FREE route is dispatchable ...` 诊断，绝不回退到未过滤列表。此前 P3 契约只压在最末兜底轮，主链回退漏了，导致配置链免费路由不可调度时，唯一有账号的付费模型（`deepseek-account/deepseek-flash`）被静默派发，单日 93% 流量走付费。
- **未知成本不再被当成免费（`lib/cost-stats.js`）**：成本是否已知的唯一判据改为账本 `price_known === true`（与 `lib/hop-evidence.js:169` 一致）。`price_known:false` + `estimated_cost_usd:0` 的占位 0 一律视为未知，不计入 `freeCalls`、不计入 `costUsd`、不进 savings 免费模型，单列 `unknownCalls`。
- **成本明细时间按本地时区显示（`client.js`）**：原先直接截断 UTC 字符串显示，UTC+8 下差 8 小时；改为按浏览器本地时区现算并自行 pad（不用 `toLocaleString`，避免各 locale 输出格式不一致）。
- **未知成本显示 `—` 而非 `$0.000000`（`client.js`）**：明细行按 `costKnown`、按模型分组按 `unknownCalls` 判定，未知一律显示 `—`，只有已知免费才写 `$0.000000`。
- **设置页白屏修复（`client.js`）**：`SmartSettingsSection` 直读 `remote.smartProvider` 会撞 Cordis inject 守卫抛错，崩一次 `settings.section` 即被 abdicate → 整页空白；改为项目既定的 try/catch 软探测（同 `CostPill` / `inject()`），两处读取点均覆盖。

### 验证

- `npm run test:unit`：tests 577 / pass 517 / fail 0 / skipped 60，EXIT=0
- `node --check client.js`、`node --check lib/adapter.js`、`node --check lib/cost-stats.js`、`node --check lib/ranking.js` 逐个执行：EXIT=0
- `npm pack` 产物解包核对：`package/package.json` 的 version 为 2.28.1，`package/lib/`、`package/client.js`、`package/registry/` 均存在

## 2.28.0

功能版本（2.27.0 → 2.28.0，2026-12-06）：路由打分从单一效率维度升级为 provider/model 级多维证据，未知成本与已知免费显式区分，补上会话缓存亲和、任务类型权重收缩、账本分片增量读取与任务类型记录，并用离线回放锁定聚合算法与死路由清理。

### 新增

- **provider/model 级多维打分（`lib/hop-evidence.js`、`lib/hop-dimensions.js`、`lib/hop-scoring.js`）**：激活时从窗口内账本一次性聚合 12 个维度——TTFT（冷缓存口径）、输出速度、成功率（置信度收缩 + 24h 半衰期）、真实成本、缓存命中、能力、限流恢复、稳定性、错误构成、新鲜度、趋势、额度节奏；主链与兜底轮共用同一份 hop 证据，无证据保持中立，配置链 `priority` 仍是硬分层。
- **hardFail 聚合与死路由清理**：综合分改为 `0.4·加权和 + 0.6·最差有证据维度`，由离线回放选定；账本证明从未成功的 hop（0 成功且 ≥3 次失败）从主链前置与兜底候选淘汰，保留「淘汰导致空集时回退未过滤列表」的安全阀；冷缓存 TTFT 单独成维，避免把缓存命中误当成普遍低延迟。
- **离线回放（`scripts/replay-rank.mjs`，`npm run replay`）**：按 `request_id` 重建历史候选集与请求前可见证据，比较 linear / geometric / power / hardFail / rankNorm，训练与评估切片分离，输出 p50/p90/p99、失败路由比例、综合 regret、缓存命中与主链顺序；只读账本，不进入请求路径。
- **会话缓存亲和（`lib/affinity.js`）**：同一会话优先回到上一次成功且未过期的 hop（TTL 30 分钟、分数差 ≤0.08、负载不超 `2×最小+4`）；硬门禁与死路由优先，不因亲和把已失效路由拉回。
- **任务类型权重收缩（`lib/task-weights.js`）**：`λ=n/(n+1000)`，`W=(1-λ)·全局+λ·类型`，n 为带 `task_kind` 且 ≥2 跳的有效样本；类型权重默认休眠，只有回放出现显著成对改善才允许激活，无证据一律保持全局。
- **账本记录任务类型（`lib/ledger-schema.js`、`lib/cost-meter.js`）**：新增可选 `task_kind` 与 `task_signals`，只包含分类枚举与信号标签（image/tools/longctx 等），不记录 prompt、会话或可反推输入的字段；旧行缺字段按未知处理、不回填，分类元数据异常不影响整行写入。
- **账本分片与增量聚合（`lib/ledger-shard.js`、`lib/ledger-snapshot.js`、`lib/ledger-store.js`）**：按日分片、持久化读取偏移与小时聚合快照，正常启动只读新增尾部；token mix 仍按全历史累计，统计口径不变。
- **限流恢复与额度节奏（`lib/hop-recovery.js`、`lib/hop-quota.js`）**：失败区分限流/参数/其它，恢复时长优先采用声明的 `retry_after`，其次观测中位数；额度节奏仅在存在真实冷却/限流事件时启用，无数据显式关闭，不臆造额度上限。

### 修复

- **未知成本不再当 0（`lib/pricing.js`、`lib/cost-meter.js`、`lib/cost-stats.js`）**：没有真实价格行时成本为 `null`（未知），与已知免费（0）区分；成本因子、统计与免费判定不再把未知当作免费。
- **兜底链收紧（`lib/adapter.js`）**：兜底只使用已配置的 provider/model 资产，不再自动插入付费路径；与死路由淘汰、请求级早停和账号层冷却保持一致。
- **失败分类补齐（`lib/availability.js`、`lib/health-taxonomy.js`、`lib/chains.js`）**：补齐额度/免费冷却、账号封禁、模型退役、地区限制、报文/工具调用解析失败、网络/DNS/TLS、上下文溢出/内容策略/能力缺失等真实账本码；请求形状失败不再计入账号或模型健康。

### 验证

- `node scripts/run-tests.mjs`：tests 575 / pass 516 / fail 0 / skipped 59（Electron-only 用例在无 DSH runtime 环境自跳过），EXIT=0
- `npm run replay -- --random=0`：同一批 2,766 个 eval 请求，before p50 333 / p90 2646 / p99 21819ms，失败 3.2%，综合 965ms；after p50 340 / p90 2833 / p99 21819ms，失败 1.0%，综合 304ms（-68.5%）；请求数不变，匹配成功样本缓存命中 0.7324 未下降。
- `node --check` 覆盖 `client.js`、`index.js`、`schema.js`、`lib/*.js`、`scripts/run-tests.mjs`、`scripts/replay-rank.mjs`：EXIT=0

## 2.27.0

功能/可靠性版本（2.26.2 → 2.27.0，2026-12-03）：把请求进入 smart 之后的失败处理收敛为唯一决策表，完成 11 项隐式耦合的显式契约化，并修复设置页「可用账号数」口径与 Tab 导航渲染稳定性。

### 新增

- **失败矩阵（`lib/adapter.js`）**：新增 `FAILURE_MATRIX` 与 `failureStrategy()`，按 401/403 鉴权、402 配额、429 限流、5xx、超时、传输错误、流中断、空响应、用户取消、模型不可用、请求构造错误逐类定义：冷却时长、是否切账号、是否在本次请求内封杀该目标、是否计入提前停止。`cooldownFor()` 改为直接读矩阵，删除分散的四个码集。**403 Forbidden 现归入 AUTH**（24h 账号冷却 + 本次请求跳过该凭证），不再误判为 5s SERVER 抖动。`inferCodeFromMessage` 导出供测试直接校验。
- **失败矩阵回归套件 `test/failure-matrix.test.mjs`**：覆盖每类策略、未知码兜底、与 `health-taxonomy` 的 `CREDENTIAL_KINDS` / `NON_RETRYABLE_KINDS` 一致性，以及 401/403/429/5xx/超时/流中断/空响应/取消的消息推断。
- **11 项隐式耦合显式化**：adapter 新增 `setRoutes/setProbe/setMeter/applyHealthDeps`，`index.js` 不再直接写 adapter 字段；`enabled→enabled` 保留旧健康注册表引用的规则随 `applyHealthDeps` 收进 adapter；晚状态统一经 `commitLateState()`；`remote.js` 复用 `loadDshPackageAsync()`；`pricing.js` / `cost-stats.js` 增加显式缓存重置；新增 `lib/ledger-schema.js` 单源账本字段名；`account-health.js` 复用 `health-taxonomy` 的状态/权重/别名/冷却常量；`availability.js` 与 taxonomy 的码集差异显式注释保留。
- **隐式耦合回归套件 `test/implicit-coupling.test.mjs`**：锁定 client `PLUGIN_VERSION` 与 package 版本、client Remote 方法集合与 Host `SmartProviderRemote` 方法集合、生成 marker 成对、`adapter.reconfigure` 单入口、L2 不反向 import L1 等契约。
- **文档**：新增 `spec.md` / `tasks.md` / `checklist.md`，记录 11 项耦合的目标、任务与验收；原有「文档统一为单一 smart 模型与偏向语义」条目并入本版本。

### 修复

- **设置页「可用账号数」口径**：统计从「ACTIVE 数量」改为「非 COOLING 的可调度账号数」，HALF_OPEN / UNKNOWN 不再被误显示为不可用；标题与 7 语占位符同步改为 `available/total`。
- **设置页 Tab 导航与渲染稳定性**：Tab 状态与未保存草稿守卫收敛到 `useSettingsTabNav`，三个面板拆为独立 render 函数，未知 tab id 静默忽略；仅重构，不改变现有交互。

### 验证

- `node --check client.js index.js schema.js lib/*.js scripts/run-tests.mjs`：EXIT=0
- `node scripts/run-tests.mjs`：tests 527 / pass 470 / fail 0 / skipped 57（57 个 Electron-only 用例因本机无 DSH runtime 自跳过），EXIT=0
- `node scripts/run-tests.mjs --unit`：tests 527 / pass 470 / fail 0 / skipped 57，EXIT=0

## 2.26.2

bugfix 版本（2.26.1 → 2.26.2，2026-12-03）：修复 Smart Gateway 在模型选择器里加载失败、无法选模型的问题。

### 修复

- **resolveModel 首跳委托容错**：宿主构建模型目录时会对 Smart Gateway 的每个 tier 调用 `resolveModelInfo`；此前 `resolveModel` 直接把链首跳的 `runtime.resolveModelInfo(first.provider, …)` 异常原样抛回宿主，一旦首跳 provider（如 opencode-go）的 adapter 尚未注册或临时下线，宿主就把整个 Smart Gateway 组标记为加载失败（「Smart Gateway 加载失败: no adapter registered for provider opencode-go」），导致该组在模型选择器中不可选，且重试按钮每次都重建目录、必然重复同一抛错路径而无效。现在首跳委托包 try/catch，失败时降级到与无链分支一致的保守 contextWindow（128000 floor），4 个 tier 无论首跳是否就绪都能解析；首跳正常时信息仍逐字透传。该 catch 仅作用于目录/元数据解析路径，不吞掉真实模型调用错误。
- 新增回归 case：`test/compaction.test.mjs` 覆盖「首跳 adapter 未注册抛错时 resolveModel 降级到 floor window 且不抛」。

### 验证

- `node scripts/run-tests.mjs`：680/680 pass，EXIT=0
- `test/compaction.test.mjs`：19/19 pass

## 2.26.1

bugfix 版本（2.26.0 → 2.26.1，2026-12-02）：修复 account-layer 失败触发 fallback 轮早停的根因——智能路由必须保证可用性，「本轮 QUOTA 已用尽」不是把错误抛给用户的理由。

### 修复

- **账号层失败（QUOTA / RATE_LIMIT / AUTH / INVALID_CREDENTIAL / SERVER_JITTER）不再触发 fallback 轮早停**：`noteFallbackFailure` / `isRequestLevelFailure` 仅对 taxonomy layer='request' 的 kind（SESSION_HEADER / PARAM_COMPAT）累加 distinct-provider 计数。account / model / none 层 kind 一律让 fallback 预算跑完——A provider 账户没钱 ≠ B provider 免费路由也没钱，PI_AI / volc / zhipu 等免费 provider 在同一次请求里完全可能成功。早停语义收敛为「request shape 本身被所有 provider 同拒」这一真铁证场景。
- 核心修复点：`lib/adapter.js` fallback 内部新增纯函数 `isRequestShapeFailure(code, sanitizedMessage)`（try/catch 兜底，健康关闭时不抛），双保险过滤早停计数入口。不改动 taxonomy 单源、不改动 `failureSignature`、不改动任何 cooldown / health 写入路径（改的只是「要不要继续尝试其它 provider」这一件事）。

### 验证

- `node scripts/run-tests.mjs`：679/679 pass，EXIT=0
- 新增 2 例防回归 + 6 例旧测试适配：ERROR-POLICY 覆盖「QUOTA 不早停，fallback 切到免费 provider 成功」与「PARAM_COMPAT 早停行为保留」；FALLBACK-INTELLIGENCE 早停 / ledger 共享签名既有测试全部改为 PARAM_COMPAT 驱动，防回归。

## 2.26.0

功能版本（2.25.0 → 2.26.0，2026-12-02）：路由层按失败分类差异化处理（「根据不同的错误有不同的处理方案」）——补上三个一刀切缺口：账号级错误后同账号的后续 hop 跳过、结论性死模型一次判 OFFLINE、taxonomy 的 retryable 语义接入兜底轮决策。分类定义只在 `lib/health-taxonomy.js` 单源新增（`CREDENTIAL_KINDS` / `NON_RETRYABLE_KINDS` 两个派生常量），四个消费模块零字面表复制；健康层关闭 = legacy 逐字节不变（跳过是调度决策，不写任何冷却/健康状态）。

### 新增

- **账号层错误后，同账号的后续 hop 在当前请求内被跳过（缺口 1）**：`QUOTA / ACCOUNT_QUOTA / AUTH / INVALID_CREDENTIAL / RATE_LIMIT`（taxonomy `layer:'account'` 且 `affectsModelHealth:false` 的凭证级分类，单源新导出 `CREDENTIAL_KINDS`）失败后，本次请求内后续解析到**同一账号**的 hop 不再真实上游调用，改为诚实记录为 skipped——不产生账本行（`attempt_index` 仍是真实上游调用计数）、不写冷却 Map、不写 L1/L2 健康，仅记录一条 `skippedHops`（带 provider/model/reason/failureCode/hopIndex）与 debug 日志；被规划时预留的 HALF_OPEN permit 原样归还，恢复探测记账不受影响。账号身份由新纯函数 `account-pool.js#accountIdentityKeys` 给出：**隐式账号**（无 `accounts` 配置的常态）以「每条 provider 路由一把 key」（`credential:<provider>::`）为身份——同一 vendor 的两个模型是两个隐式账号但共享一把 key，这正是原缺陷的真实形态（`claude/opus` 402 后 `claude/haiku` 必然同败）；**显式账号**带 `credentialRef` 时用 `account:<id>` + `credential:<provider>::<ref>` 双身份，不带 ref 时只用 pool id（无法证明两条配置共用一把 key 时不冒进）。跳过判定在 **dispatch 时**按当时最新的 skip 集合做（`requestSkipVerdict`，纯函数、无 DSH 依赖、可脱离 Electron 单测），不冻结在 plan 时刻；L2 健康开着时 noteFailure 已即时置 COOLING、逐 hop 的健康门本来就会拦住同账号后续 hop，本门在 legacy Map 冷却路径（健康关闭）下补齐同样行为，两条路径一致。**仅限当前请求**：skip 集合随 stream() 结束销毁，跨请求仍由冷却机制管理；SERVER_JITTER 刻意不触发（账号级但影响模型健康——某模型 5xx 不代表该账号其它模型也坏）。
- **结论性死模型一次判 OFFLINE（缺口 2）**：`classifyFailure` 的 OFFLINE 判定新增 `conclusive` 字段——裸 `404`/`410` 状态码直接命中、或 `MODEL_GONE_RE`（`ModelDeprecated` /「isn't included in <plan>」等锚定 model 主语的指纹）/ `HTTP_410_RE` 命中时为结论性证据，一次即铁证；文本推断的 `UNKNOWN_MODEL`（仍保留 id 列表要求）与 RENAMED（改名的另一个名字还在用）维持非结论性。`updateHealth` 的 OFFLINE streak 阈值改为按此字段取值：结论性 1 次、其余保持历史 3 次（单源新导出 `FAILURE_STREAK_THRESHOLDS`，`OFFLINE_THRESHOLD` 导出保持 3 不变，既有 parity/回放口径不受扰动）。消费端不建平行结构、直接读 L1 已落好的判定（`#isConclusivelyDeadHop`：availabilityRegistry 中该 (provider, modelId) 记录 health=DEPRECATED 且 0 成功）——空链推导 `#deriveEvidenceChain` 与兜底轮 `#discoveredFallbackHops` 都按它淘汰（继承既有安全阀：淘汰导致空集时回退未过滤列表，兜底永不变成零候选）；单 hop 配置链替换（`#isDeadSingleHop`）同样一次即换。健康关闭时无 L1 registry，该淘汰自动为 no-op，legacy 行为逐字节不变。
- **retryable 语义接入兜底轮决策（缺口 3）**：taxonomy `retryable:false` 的四类（AUTH / INVALID_CREDENTIAL / RENAMED / OFFLINE，单源新导出 `NON_RETRYABLE_KINDS`；layer 'none' 的 UNKNOWN 与永不成为 attempt 的 VIRTUAL 排除在外）失败后，**同一 (provider, model) 不再在本请求的兜底轮里重新规划**（`#planFallbackAttempts` 的候选列表直接剔除该 pair，不占用 32 次预算），链上其它 hop 不受影响——一次 AUTH 失败不会放弃整个兜底轮。可重试类（QUOTA / RATE_LIMIT / SERVER / TIMEOUT / TRANSPORT / STREAM_CLOSED）照旧重试。与既有 request-level 早停（同签名 ≥4 provider）、死路由淘汰正交：arming 只发生在非风暴分支（`!requestLevelFailure`），4-provider 风暴不会扩大 skip。
- **evidence-ranked smart 链（lib/chains.js）**：新纯函数 `deriveEvidenceChain(routes, outcomeEvidence)` 从实时路由表 + 账本逐 hop 成败历史推导 `smart` 链——有成功的按成功率（同率取更大绝对样本）领先、无历史的中立组居中、只有失败的按失败数升序，账本证明从未成功的路由（0 成功 + ≥`EVIDENCE_DEAD_MIN_FAILURES`(3) 次失败，即 `isProvenDeadHop`）直接排除；派生链上限 `EVIDENCE_CHAIN_LIMIT`(8)，永不一次请求走完整目录。解决的是 `smart` 链头模型已被证明死掉时「每次请求先浪费一跳再进兜底轮」（真实账本：单头 5231 次 attempt / 0 成功）。adapter 侧 `#deriveEvidenceChain` 在其上再按 `#isConclusivelyDeadHop` 淘汰，继承安全阀：淘汰导致空集时回退未过滤列表，兜底永不变成零候选；`#isDeadSingleHop`（单 hop 配置链替换）改用同一 `isProvenDeadHop` 规则避免双源阈值漂移。配套回归套件 `test/evidence-chain.test.mjs`（纯逻辑层 + Electron runtime 层，已注册 run-tests.mjs `--unit`）。
- **隐式账号池接入 ranking（lib/account-pool.js + lib/ranking.js）**：`accounts: []`（最常见的无配置形态）下 `AccountPool.plan()` 曾是链序 1:1 回显，`ranking.enabled / strategy / weights / ledger reliability` 全是「写了没人读」的死配置。现在 ranking 开启且非 `legacy` 时，对**已生成的 attempts** 只做一次稳定重排（`ranking.js` 新纯函数 `rankHopEntriesByScore`：逐 entry 按各自 model 估 cost、域内归一化，与显式分支同一套 scoreAccounts 因子；reliability 由 `implicitReliabilityMultiplier` 应用——无账本证据的中立映射 0.75，严格介于证明差（0）与证明好（1）之间，修复「从未试过的账号静默排最前」）。成员集合、hopIndex、tierProviders 过滤、健康门与 HALF_OPEN permit 一律在重排前已定、重排不触碰；ranking 关闭或 `legacy` 时返回逐字节相同的数组。配套回归套件 `test/implicit-ranking.test.mjs`（已注册 `--unit`）。
- **任务感知的路由排序（lib/routing.js）**：新纯函数 `rankRoutesForTask(task, positions, routes)` 把 `classifyTask` 的分类结果接进候选路由的**尝试顺序**——此前 `selectTiers` 只做过滤、adapter 折进 Set 无序，推理请求与廉价请求走完全相同的路由序，分类对行为不可观测。排序桶：主任务 kind 的匹配路由领先，各 secondary kind 依次随后，仅带 `general` 的路由再后，无任何匹配标签的垫底（只降序、永不丢弃路由，`selectTiers` 的兜底语义不受影响）；`opts.tierLimit` 可选地收拢 wanted 桶数。回归契约：`general` / 无任务 / 全不匹配时逐字节返回输入序。配套回归套件 `test/task-rank.test.mjs`（已注册 `--unit`）。
- 新增回归套件 `test/error-policy.test.mjs`（run-tests.mjs 自动发现）：23 用例覆盖同账号跳过与诚实账本、结论性一次判 OFFLINE、不可重试类同目标不进兜底轮、可重试类照旧、健康关闭兼容（source-level pin：dispatch 门不写任何证据、arming 只在非风暴分支、无字面表复制）。纯逻辑用例 plain Node 可跑，SmartAdapter 用例按既有约定 Electron 下跑、plain Node 自跳过。
- 版本收口：package.json / client.js `PLUGIN_VERSION` / CHANGELOG 顶部条目 / FX3-5 守卫四处一致为 2.26.0（client.js 只改版本行）。

### 验证

- `node --check lib/adapter.js lib/availability.js lib/health-taxonomy.js lib/account-health.js`：EXIT=0
- `node scripts/run-tests.mjs`（全量门禁，含 Electron runtime）：tests 677 / pass 677 / fail 0 / skipped 0，EXIT=0
- `node scripts/run-tests.mjs --unit`：pass 448 / fail 0 / skipped 57（Electron-only 用例自跳过），EXIT=0
- `node --test test/error-policy.test.mjs`（plain Node）：11/11 通过（12 个 SmartAdapter 用例自跳过）；Electron runtime 下 23/23 通过
- 既有失败分类口径回归：`node --test test/health.test.mjs test/model-gone.test.mjs` 80/80（其中 2 个用例按新语义更新：结论性 410 一次判 DEPRECATED、文本推断 UNKNOWN_MODEL 保持 3-streak——全账本 17019 条 UNKNOWN→OFFLINE 迁移不受影响，只影响其中已判 OFFLINE 行的去质化时机）

## 2.25.0

功能版本（2.24.4 → 2.25.0，2026-12-02）：路由设置的链路编辑器新增「按模型定位一键生成顺序」与整套智能编辑（模型搜索、provider 收窄、批量增删、拖动排序）。

### 新增

- **一键按「模型定位」全部模型生成某档链路的备用顺序**：每个链路分组头部新增按钮，点击后把 `modelPositions()` 返回的**全部** rows 按 `{provider: row.group, model: row.id}` 依次写进该组的 hops。排序是确定性的（先按 `group`、再按 `id` 升序），同 provider + model 只保留一次；空行（缺 group 或 id）直接跳过，不编造。生成结果**仍是草稿态**，必须用户点「保存」才落库（沿用现有 `dirty` / `save` 机制，不自动保存），并走两段式确认避免误覆盖手写顺序。数据源不可用（`costService.modelPositions` 缺失、`res.ok !== true`、`enabled === false` 或抛错）时按钮禁用并给出 `S.muted` 说明，绝不造假数据。
- **hop 行模型搜索**：每行一个搜索框，实时过滤该行模型下拉的候选项（模型 id / 名称大小写不敏感模糊匹配）。搜索词存在独立的 `hopQuery` 状态，不写进 `groups`，因此纯搜索不会把草稿误判成「未保存」。
- **按 provider 收窄模型候选**：沿用现有「provider 下拉 + model 下拉」语义，直接用当前 hop 的 provider 值收窄模型候选（`pi.models[].group` 归属），没有新增独立过滤控件；目录里查不到该 provider 的模型时保持全量，避免下拉变空。
- **批量添加**：可折叠的「批量添加」区域，按当前搜索词过滤出的候选模型列表（checkbox），支持全选 / 清空后一次加入多个 hop，provider 归属随候选一起写入。
- **批量删除**：hop 行前新增 checkbox + 「删除所选」按钮，仍然走两段式确认（`confirmKey = b{组号}`），任何结构变更后自动清空勾选以免序号漂移删错行。
- **拖动排序**：hop 行支持 HTML5 `draggable` + `onDragStart` / `onDragOver` / `onDrop` / `onDragEnd` 重排；**保留现有 ↑ ↓ 按钮**作为可访问 / 无拖拽环境的回退。
- **逐台模型定位表客户端分页**：`PositionCard` 的「逐台模型定位表」超过 20 行时按 `PAGE_SIZE = 20` 客户端分页（上一页 / 下一页），仅数据行 `tbody` 分页，表头、置顶说明与规则区保持不变；数据行变化时回到第 1 页，并有 `safePage` 越界自纠（行数减少不会停在无效页）。文案复用既有 `cost.prevPage` / `cost.nextPage`，首页禁用上一页、末页禁用下一页。纯前端切片，`modelPositions()` 仍一次返回全量 rows，未改 Remote API / 服务端。
- 新增 5 个纯函数（`filterModelOptions` / `narrowByProvider` / `withSelected` / `buildAllModelHops` / `reorderHops`）与带 provider 归属的 `modelCatalog`；新增 `chains.*` 共 19 个 key 的 7 语（zh/en/de/es/fr/pt/ru）内联字典文案（`chains.*` 现有 33 个 = 原有 14 + 新增 19，七语完全一致），`locale/*.json` 未加入 `chains.*`。

### 验证

- `node --check client.js`：EXIT=0
- `node scripts/run-tests.mjs`（全量门禁，43 个 suite 含 Electron runtime）：tests 654 / pass 654 / fail 0 / skipped 0，EXIT=0
- `node --test test/chain-editor.test.mjs`：8/8 通过，EXIT=0
- `node --test test/free-ui-chain.test.mjs`（既有守卫回归，含 P1-2 / I18N-1..5）：25/25 通过，EXIT=0
- 版本三处一致：package.json / client.js `PLUGIN_VERSION` / CHANGELOG 均为 2.25.0
- 独立验证者复跑：全量门禁 654/654 pass, EXIT=0

## 2.24.4

补丁版本（2.24.3 → 2.24.4，2026-12-02）：修复设置页账号池表格溢出外层卡片、失败分类漏判「模型永久失效」、兜底轮把已证明必死的路由排在前面；按语义 patch 递增。

### 修复

- **设置页账号池表格宽度超出外层卡片**：根因是表格滚动外层的 `overflowX: 'auto'` 写在了 `style` 对象**外面**（React 散落 prop，永不产生 CSS），横向滚动兜底从未生效，叠加 `minWidth: 640` 把外层撑破。修复：新增共享 `S.tableScroll`（`minWidth:0` / `maxWidth:'100%'` / `overflowX:'auto'`）统一账号表 / 路由表 / 成本明细 / 模型定位四处滚动外层；`S.wrap` 与 `S.card` 补 `minWidth:0` / `maxWidth:'100%'` / `boxSizing:'border-box'`；账号表 `minWidth` 640 → 500。headless Chromium 实测 520px / 380px 两档：修复后 `documentElement.scrollWidth == clientWidth`（0 溢出）且表格滚动兜底生效；忠实还原修复前的对照组溢出 +134px / +274px。
- **失败分类漏掉「模型永久失效」，死路由被反复重试**：`classifyFailure` 的 `MODEL_ABSENT_CODES` 只有 `['404','UNKNOWN_MODEL']`，漏了 410；「模型不在套餐白名单」（`Model X isn't included in <plan>`）也没有任何指纹。这两类真实报文全部落进 P4 `UNKNOWN`（`affectsModelHealth: false`），健康度完全不动，死路由永远留在候选池。真实账本 14.8 万行实测：smart 行级失败率 81.92%（auto 0.21% / speed 0.16%），其中 95.3% 是这类确定性错误（不在套餐 40.97% / ModelDeprecated 21.02% / 缺 session 头 19.24% / 404 14.09%）。修复：`MODEL_ABSENT_CODES` 补 `'410'`；404/410 **不再要求 `ctx.currentIdList`**（无 id 列表也判 OFFLINE，不再掉 UNKNOWN），但文本推断出的 `UNKNOWN_MODEL` 仍保留 id 列表要求（避免把参数不兼容误降成死模型）；新增 `MODEL_GONE_RE`（不在套餐 / 已废弃 / 无权限 / 模型不存在，全部锚定 model 主语或 plan 范围词，避免误伤 `the store parameter has been deprecated` 这类请求形状错误）与 `HTTP_410_RE`（从 message 文本认 410 状态位——真实账本里 410 写在 message 内而 code 字段是 `PI_AI_ERROR`）。全账本回归：17019 条失败从 `UNKNOWN` 正确迁移为 `OFFLINE`，仅 8 个签名变化且 `suspicious=0`，`SESSION_HEADER` / `RATE_LIMIT` / `QUOTA` / `SERVER_JITTER` / `AUTH` 计数全部不变。
- **兜底轮把已证明必死的路由排在前面**：`#discoveredFallbackHops` 的 `outcomeRank` 只分「有过成功 / 无历史 / 只有失败」三组，组内不区分失败 1 次与失败 5000 次且 0 成功，死路由只要在发现列表里靠前就反复被先试。账本实测：302 条路由 0 成功却被打了 15264 次；smart 的 28848 次尝试里 12885 次（44.67%）落在从未成功过的路由上。修复：新增 `DEAD_ROUTE_MIN_FAILURES = 3`（与 `availability.js` 的 `OFFLINE_THRESHOLD` 同语义；阈值经敏感性实测——取 2 会误杀 279 条只失败 2 次的冷路由，取 3 精准命中 24 条真死路由、覆盖 20.74% 的尝试）；`fail >= 3 && ok === 0` 直接不进候选；「只有失败」组内改按绝对失败数升序；**安全阀**——过滤后若候选为空则回退完整列表，最后兜底永不变成零候选。反事实验证：跳过前两跳后成功请求数不变（5215 → 5215），总尝试 -36.3%，失败行 -44.2%。

### 验证

- `node --check` 五个文件（client.js / index.js / lib/adapter.js / lib/availability.js / scripts/run-tests.mjs）全部退出码 0
- `node scripts/run-tests.mjs --unit`：tests 447 / pass 399 / fail 0 / skipped 48，退出码 0
- `node scripts/run-tests.mjs`（全量门禁，含 Electron runtime）：tests 588 / pass 588 / fail 0 / skipped 0，退出码 0
- `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/fallback-intelligence.test.mjs test/dead-route-skip.test.mjs`：41/41 通过
- 版本两处一致（package.json / client.js PLUGIN_VERSION）

## 2.24.3

补丁版本（2.24.2 → 2.24.3，2026-12-01）：修复紧凑会话槽位中的消耗显示；按语义 patch 递增。

### 修复

- **消耗显示在紧凑会话槽位中不可见**：宿主 `dsh-client-ui-conversation` 的会话标题栏工具区 / 输入框右侧是紧凑 flex、不换行的单行槽位，原先注入的整排「监控 + 金额 + 多个按钮」横条被挤压/裁切而看不见。现在这两个槽位改为渲染**单个紧凑金额按钮**：显示真实估算金额（带 `$` 前缀，加载中显示 `…`，不伪造数值），`title` 提示统计起点 / 刷新状态 / 错误信息 / 重新统计通知，点击即手动刷新；输入框上方条目（`conversation.input.dock`）仍保留原来的完整横条与全部按钮。仅按挂载点分流渲染，账本读取、估算口径与自动刷新逻辑不变。
- **7 语 `compactHint` 同步**：zh / en / de / es / fr / pt / ru 全部补齐 `costPill.compactHint`，紧凑按钮的 `title` 提示在各语言下都是本地化文案，不回退成裸键。
- 新增 **BX2-3** 回归测试（`test/free-ui-chain.test.mjs`）：静态证明 `CostPill` 接受 `compact`、紧凑分支只返回一个 `button`、带 `title` 提示与点击刷新、展示真实金额、标题栏工具区强制紧凑、只有输入框上方条目拿完整横条，且紧凑分支不会产出 `S.costPill.bar/dock` 或 `span` 标签。

### 验证

- `node --check client.js`：EXIT=0。
- `node --test test/free-ui-chain.test.mjs`：25/25 通过，EXIT=0。
- `npm test`：37 suites，566/566 pass，0 fail，EXIT=0。
- `git diff --check`：EXIT=0。

## 2.24.2

文档版本（2.24.1 → 2.24.2，2026-12-01）：订阅多开可行性调研报告落库；docs-only patch。

### 文档

- 新增 `docs/调研报告-同提供商多账号与订阅多开可行性.md`：**API-key 型同厂商多账号结构可行已实证**（`providers` 字典以 route key 为唯一身份、双路由各自 `apiKeyEnv`、每请求独立 resolve 并随快照冻结、记录同 scope 可共存）；**OAuth / 订阅型双会话在 `llm-pi-ai` 家族内结构不可行**（登录流只按 catalog provider id 注册、每厂商一个记录地址、第二条路由没有自己的登录流也不复用 catalog 的 oauth auth、重复登录覆盖同一记录、登出真删、手写 grant 无 oauth 方法可挂）；trae / qoder / workbuddy 等厂商专属池插件已内置多开，不经本层；`.credentials.yaml` 文档级锁（`wx` + PID + 指数退避，等待上限 30s）保证双会话刷新串行而非写坏。
- README §四池策略小节补一句指引：同厂商第二账号 = 第二条 provider 路由 + 两个独立 `credentialRef`，详见调研报告。
- 路线图「多账号池化二期：订阅登录多开」标记为已调研关闭（llm-pi-ai 家族结构不可行；厂商专属池插件已内置）。

### 验证

- `node --check client.js` 退出码 0。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 424 / pass 384 / fail 0 / skipped 40，退出码 0（2026-12-01 实测；本轮 docs-only，未改测试）。
- 版本四处一致；文档内无 key / token / grant 值（凭据只列 ref 名）。
- 全量门禁未因 docs 变化重跑；最近一次基线 37 files / 565 tests / 565 pass / 0 fail（task-123，真实 HOME 2 次 + 空 HOME 1 次一致）。

## 2.24.1

补丁版本（2.24.0 → 2.24.1，2026-12-01）：账号维度聚合 `observedAccountAttempts`（AUTO 数据基座，只读）；按语义 patch 递增。

### 新增

- **账号维度聚合 `observedAccountAttempts(rows, { minSamples = 5 })`**：按 `account_id` 聚合 `attempts` / `failures` / `rate429`（`failure_code === '429'` ÷ attempts）/ `cooldownUntilMs { median, max }`（`cooldown_until_ms` 到期时刻的中位与最大，**非时长**）/ `retryAfterMs` 中位 / `attemptsToSuccess`（按 `request_id` 取组内首个可用 `attempt_index` 的中位）/ `firstTrySuccessRate`；`minSamples` 默认 5 可注入；无效值逐指标剔除；样本不足 / 无值省略键；空 / 畸形输入 → `{}`。
- **接线**：`publicRankingView` 恒含 `accountDimensions`（无账本 → `{}`，不泄内部键）；`index.js` evidence 注入同窗口、仅非空写 `ranking.accountDimensions`、计入「无证据跳过 reconfigure」与注入日志；`smart-status` 自动带上。
- **只读性**：不改 `plan()` / 选择行为，为 AUTO 策略提供数据基座。
- **真实账本口径**：116,243 行 / 70,099,107 bytes，3 天窗口 48,971 行 → 7 个账号；主账号 48,286 attempts / 41 failures / rate429=0；旧行缺新字段时可选指标省略。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 565 / pass 565 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；真实 HOME 2 次 + 空 HOME 1 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 424 / pass 384 / fail 0 / skipped 40，退出码 0（2026-12-01 实测）。
- 套件：`ranking` 56、`d1d2-wiring` 10。
- 聚合数字验证（真实账本口径如上）。

## 2.24.0

功能版本（2.23.2 → 2.24.0，2026-12-01）：账号池四档策略 `account.ranking.poolStrategy` + 账本维度字段；按语义 minor 递增。

### 新增

- **账号池四档策略 `account.ranking.poolStrategy`**（`auto` / `rotate` / `failover` / `cost-perf`）：按账号可配，只对同提供商（`provider ===` 链跳 provider）的账号子序列生效；hop-provider 无任何标注 → 行为逐字节不变；非本 hop 提供商账号上的标注对该 hop 无效（等它成为 hop 才生效）。分组规则：hard priority 层先行 → 层内按配置出现序分连续组（无标注各自默认组）→ 组内按策略排序：`auto` 全局最佳比较器；`rotate` 使用量升序、tie 配置序；`failover` 本账号 priority 升序、忽略全局 strategy/legacy；`cost-perf` cost-first 评分（含 reliability / speed 证据，订阅账号按 quotaCost 折算）。策略只重排 `plan()` 的账号尝试顺序，模型 / hop 顺序、冷却 / 健康门禁、首个成功即返回语义不变。
- **AUTO 是插件智能扩展点**：一期语义 = 全局最佳比较器，后续按账本维度数据演进。
- **账本维度字段**：`attempt_index`（成功 / 失败都写，请求内从 1、fallback 继续累计、新请求复位）、`retry_after_ms` / `cooldown_until_ms`（仅失败行），支撑 429 率、冷却时长分布、「第 N 次才成功」聚合；旧行缺字段容忍。
- **设置页**：账号 ranking 新增「池策略」枚举（留空 = 跟随全局）；池策略 i18n 7 语言成对。

### 修复

- 设置页两处 `priority` 帮助文案：hard 模式下 priority 是压在含等级总分之上的硬层，不是「只影响同等级内部」。
- `cost-perf` 对订阅账号按 `quotaCost` 折算的说明补齐。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 561 / pass 561 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；真实 HOME 2 次 + 空 HOME 1 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 420 / pass 382 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`account-pool` 47、`ranking` 54、`ledger-read` 13、`free-ui-chain` 24。
- 四策略语义验证；无标注逐字节等价。
- 已知轻微：hop 子序列内部分标注时，未标注的 hop 账号各自成默认组按配置序；`poolStrategyOrder` 假设 cfg 已归一化（生产路径已归一化）。

## 2.23.2

补丁版本（2.23.1 → 2.23.2，2026-12-01）：`CostMeter.closeSync` 在途 flush 顺序、设置页高级参数 busy 补存；按语义 patch 递增。

### 修复

- **`CostMeter.closeSync` 在途 flush 顺序**：若 flush 在飞，closeSync 不再抢写，置 `closePending` 返回；flush 的 finally（`flushing=false` 后）同步写掉剩余队列并清 flag，账本行严格按 `seq` 升序落盘、不丢数据；无在途 flush 时行为不变；异步 `close()` 路径不变；重复 closeSync 不重复写。
- **高级参数 busy 补存**：保存进行中的第二次 blur 不再丢值（`busyRef` 单飞 + `pendingRef` 记最新值 + `revisionRef` 最新 revision），当前保存完成后若 pending 与刚保存值不同才补存一次；不并发 mutate、不产生重复键。
- **清理**：删除 `AdvancedSettingsCard` 未使用的 `busy` state（只触发无意义 re-render），ADV-2 增补静态断言。
- 已知轻微：`pendingRef` 单槽（一次保存期间连续 blur 两个不同字段只保留最后一个，按「记最新值」口径可接受）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 547 / pass 547 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-109 + task-112 后独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 416 / pass 378 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`ledger-read` 12、`free-ui-chain` 23、`fallback-intelligence` 33。
- 顺序 / 补存验证：closeSync 在途 flush 用例断言 `seq` [1,2,3,4]、无丢失、重复 closeSync 不重复写；ADV-2 断言 `busyRef` / `pendingRef` / `revisionRef` 与单次 mutate。

## 2.23.1

补丁版本（2.23.0 → 2.23.1，2026-12-01）：高级参数 `costDir` 清空回退、cost pill notice 自动清除、locale 镜像同步；按语义 patch 递增。

### 修复

- **`costDir` 清空回退默认**：高级参数里 `costDir` trim 为空时现在写 `''`（schema 默认即默认目录），「留空使用默认目录」对已设置过自定义目录的情况也成立；非空写 trim 后字符串；仍走白名单 + 唯一 mutate。
- **cost pill notice 自动清除**：`manualRefresh` 先清旧 notice；手动刷新提示 4 秒后自动清除（定时器替换 + 卸载清理，无泄漏），不再常驻。
- **`locale/*.json` 镜像同步**：7 个文件各 38→41 个扁平键（新增 `costPill.noChannel` / `refreshed` / `refreshing`），7 文件键集合一致；覆盖命名空间（nav / costPill / virtualModel / virtualEffort）的值与内联一致；JSON 独有 meta / setting 保留。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 545 / pass 545 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-105 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 414 / pass 376 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`free-ui-chain` 22、`health-ui` 3、`stats-host` 7、`remote-surface` 16。
- locale 键数：7 文件均 41 leaves、键集合一致。

## 2.23.0

功能版本（2.22.9 → 2.23.0，2026-12-01）：设置页新增「高级参数」区块，暴露 5 个 volatile 键控件；按语义 minor 递增。

### 新增

- **设置页路由 Tab「高级参数」区块（`AdvancedSettingsCard`）**：5 个 volatile 键控件——`timeoutMs`（占位 30000；留空 / 非法不写，有限值 clamp ≥1）、`fallbackMaxAttempts`（占位 32；clamp 1..500）、`fallbackBudgetMs`（占位 60000；clamp ≥1000）、`costDir`（文本，占位默认 `~/.dsh/smart-provider`；trim 后为空不写）、`costEnabled`（开关，默认 `true`）。写入经白名单 `ADVANCED_VOLATILE_KEYS` + 唯一 `mutate([{op:'set', path:[key], value}], revision)`，只写宿主 schema 的 volatile 键，不产生宿主不认的键；走 volatile 路径保存即生效、无需重启。
- **i18n**：新增 18 个 `advancedParams.*` 键 × 7 语言（title / help、5 组 label / help / ph、saved / saveFailed），渲染路径无 CJK。
- **测试**：`free-ui-chain` 20（新增 ADV-1：白名单、唯一 mutate、留空不写、clamp、控件挂载、18 键 × 7 语言、无 CJK）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 543 / pass 543 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-101 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 412 / pass 374 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`free-ui-chain` 20、`health-ui` 3、`stats-host` 7、`remote-surface` 16。
- 控件路径与 i18n 成对检查。
- 已知 P3：`costDir` 清空后不写（一旦设置过自定义目录，清空无法回退默认，help 文案「留空使用默认目录」只在从未设置时成立）；保存进行中的第二次 blur 会被 busy 守卫丢弃；数值仅在 blur 时提交。

## 2.22.9

补丁版本（2.22.8 → 2.22.9，2026-12-01）：设置页 i18n 化、cost pill 空态/刷新反馈、`injected()` 合并、死代码清理、配置入口口径修正；按语义 patch 递增。

### 修复

- **设置页标签 i18n 化**：策略 / 预设改 `labelKey` / `descKey`（28 键）+ costPill 3 键（`noChannel` / `refreshed` / `refreshing`），7 语言内联字典补齐；渲染路径只走 `t()`，三数据区无 CJK；`MODEL_LABELS` 去掉中文括号、只留中性品牌名，英文 / 其它语言按 UI 语言显示。
- **cost pill 空态与刷新反馈**：统计起点缺失时显示「无通道」空态（不再静默早退）；手动刷新有 disabled / 刷新中 / 已刷新 / 错误反馈；正常轮询不变。
- **`injected()` 合并**：单次解析 `smartProvider`，`costService` 同源，行为不变。
- **死代码清理**：删除 `VIRTUAL_MODEL_IDS` / `DEFAULT_VIRTUAL_MODEL` / `jsonParse` / `FREE_MODEL_STATUS` / `cfg.cost` 回退（含 `snapCost` / `hasSnapCost`）；`CUSTOM_PROVIDERS` / `CUSTOM_MODELS` 因被 `scripts/gen-custom-routes.mjs` 的 marker 块与 registry 引用而保留。
- **README 配置入口口径**：自定义设置页没有 `fallbackMaxAttempts` / `fallbackBudgetMs` / `timeoutMs` / `costDir` / `costEnabled` 控件，这些键通过插件配置表单 / 配置文件修改（无需重启）；不再宣称设置页有入口。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 542 / pass 542 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-97 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 411 / pass 373 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`free-ui-chain` 19、`health-ui` 3、`stats-host` 7、`remote-surface` 16。
- 7 语言成对检查；三数据区无 CJK 断言；cost pill 状态机测试。
- 已知轻微：`locale/*.json` 打包镜像未同步这 31 个新键（当前代码无消费方，未来宿主侧 surface 需补）；刷新 notice 常驻不清空。

## 2.22.8

补丁版本（2.22.7 → 2.22.8，2026-12-01）：客户端 P2 清理（flat ranking 残留、健康层关闭空态、dock slot、ru 词表、实测计费显示）；按语义 patch 递增。

### 修复

- **保存后不再残留账号顶层 flat ranking 键**：删除列表扩为 9（6 核心 + `priceMultiplier` / `weight` / `priceOverrides`）；读取保留 flat 回退（nested 优先），下次保存迁移；测试覆盖「保存后无 flat 键」。
- **健康层未启用时的空态**：`enabled:false` 时 Overview / AccountsTab 显示专用文案（`overview.healthDisabled` / `accounts.healthDisabled`，7 语言），不再误报「账号 0 · 冷却 0 / 尚未配置 API Key」；空态只在 enabled 且 `count===0` 时出现。
- **cost pill dock 版式**：按真实 slot `conversation.input.dock` 判断（兼容旧 `input.dock`）。
- **ru 词表**：`virtualModel.smart` 与客户端内联标签对齐（`Интеллектуальный`）。
- **实测计费显示接通**：`bestTag` 选择器（free measured 3 / declared 2 / weak 1 / 实测付费 `level:'none'` + 真实 source 记 1 / `source:'none'` 哨兵 0），`freeForAccount` / `freeForRoute` 委托 `accountHealthTag` / `routeHealthTag`，付费 / 实测 tag 经账号表与路由表两个调用点到达 `freeTagText` → `health.paidMeasured`；`source:'none'` 仍显示「暂无数据」；ledger 免费 / declared / 无 tag 路径不变。测试改为经真实调用链（非直调函数）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 539 / pass 539 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-94 + task-95 后独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 408 / pass 370 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`free-ui-chain` 16、`health-ui` 3、`stats-host` 7、`remote-surface` 16。
- 7 语言成对检查（`healthDisabled` / `paidMeasured` 等键在 7 语言齐全）；真实调用链测试覆盖账号 / 路由两表。

## 2.22.7

补丁版本（2.22.6 → 2.22.7，2026-12-01）：修复设置页账号级 ranking 字段嵌套路径与链路外层键契约；按语义 patch 递增。

### 修复

- **账号级 ranking 字段静默无效**：设置页把 `tier` / `speedTier` / `priceTier` / `costModel` / `quotaCost` / `priority` 写在账号顶层，宿主只读 `account.ranking.*`，6 字段静默失效（`subscription` / `quotaCost` 被按 metered 计）。现改为嵌套读写，顶层旧值作为只读迁移回退（保存时迁移并删除 flat 副本）；宿主 `normalizeAccountRanking` 探针确认 6 字段 + `priceMultiplier` / `weight` 全部生效；`free-ui-chain` 的假绿断言改为真查嵌套。
- **链路外层键被宿主丢弃**：外层键此前用真实 model id，宿主 `migrateChainKeys` 只保留 `balanced` / `cost` / `speed` / `smart`，3 组默认链与新增组被静默丢弃。现客户端 `CHAIN_KEY_IDS` 与宿主 `CHAIN_MODEL_KEYS` 集合相等（测试锁定），两处下拉改用虚拟档位，新增组默认 `smart`，Overview 未配置显示「自动发现」（7 语言补齐）。
- 已知 P2（下一轮顺手补）：save 的删除列表仍漏 `priceMultiplier`（顶层残留但宿主只读嵌套、功能无损），且 `priceMultiplier` 的 flat→nested 迁移缺回退；`{...raw}` 会保留任意旧 flat 键（宿主忽略）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 537 / pass 537 / fail 0 / skipped 0，退出码 0（2026-12-01 实测；task-86 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 406 / pass 368 / fail 0 / skipped 38，退出码 0（2026-12-01 实测）。
- 套件：`free-ui-chain` 14、`health-ui` 3、`stats-host` 7、`remote-surface` 16。
- 宿主 normalize 只读探针：6 字段 + `priceMultiplier` / `weight` 全部生效；链路键集合相等（`CHAIN_KEY_IDS` ≡ `CHAIN_MODEL_KEYS`）。

## 2.22.6

补丁版本（2.22.5 → 2.22.6，2026-11-30）：成本统计结果缓存（30s，写入自动失效）；perf，按语义 patch 递增。

### 性能

- **`readCostStats` / `readCostDetail` 结果缓存**：模块级结果缓存（不是行缓存，避免内存翻倍）；键含 `source|mtimeMs|size` 与查询参数（stats 的 `since`、detail 的 `offset`/`limit`）；每次 `statSync` 取 mtime/size，命中且未过 TTL 返回同一对象；TTL 默认 30s（`opts.ttlMs` 可注入）；最多 8 条、命中刷新、淘汰最旧；写入 / 创建文件自动换键失效；缺文件用 `missing` 身份键，零统计行为不变。
- **`smart-cost` 改用 `readCostStats(meter.dir)`**：输出字段与旧实现逐项一致；remote / settings 自动共享缓存。
- 实测（真实 70MB 账本）：`readCostStats` 首次 310.3ms → 命中 0.080ms；`readCostDetail` 首次 379.4ms → 命中 0.091ms；命中返回同一对象；append 后 records 1→2、自动失效。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：37 个测试文件 / tests 535 / pass 535 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-81 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：23 个测试文件 / tests 404 / pass 366 / fail 0 / skipped 38，退出码 0（2026-11-30 实测）。
- 套件：`query-cost` 11、`cost-stats-cache` 6。
- 缓存契约：同一对象、mtime 失效、TTL 过期、参数独立键、8 条上限、缺失 / 空账本零统计不变。

## 2.22.5

补丁版本（2.22.4 → 2.22.5，2026-11-30）：健康层请求级去噪（实时 + 冷启动回放）+ pricing 测试基建去 home 依赖；按语义 patch 递增。

### 修复

- **实时健康写入去噪**：adapter 新增 `isRequestLevelFailure`（复用早停签名与阈值 4）；finish / catch 分支对请求级失败跳过 `#noteAttemptOutcome` / `#setCooldown`，签名照常记录、早停照常触发；前 3 次无法判定仍写（有界）。实测 6 provider 风暴：cooldowns / L1 / L2 只含前 3 个，第 4 个不写。
- **冷启动回放去噪**：`hydrateHealthEvidence` 在 `timeout_truncated` 过滤后调用 `dropRequestLevelFailures`，风暴组不再回放（日志 `request-level-skipped=N`）；与 ranking 证据同函数同阈值。
- **pricing 测试基建**：`findYamlPackage` 从 `process.execPath` / `DSH_NODE_EXECUTABLE` 推导 app root（asar / unpacked / 已知安装根），删除 passwd 真实 home 依赖；asar 内 yaml 复制到临时 fixture + `createRequire` 校验；不可用时 `t.skip('yaml package not available')`。本机实测命中 `/opt/DSH NEXT/resources/app.asar/node_modules/yaml`，真实 / 空 HOME 均 skipped=0。

### 验证

- `node --check client.js` 退出码 0。
- 全量（真实 HOME）：36 个测试文件 / tests 529 / pass 529 / fail 0 / skipped 0，退出码 0（2026-11-30 实测，独立跑 2 次一致）。
- 全量（空临时 HOME）：36 个测试文件 / tests 529 / pass 529 / fail 0 / skipped 0，退出码 0（独立跑 3 次一致，关键证据）。
- `node scripts/run-tests.mjs --unit`：22 个测试文件 / tests 398 / pass 360 / fail 0 / skipped 38，退出码 0（2026-11-30 实测）。
- 套件：`fallback-intelligence` 33、`persistence` 22、`pricing` 12。
- 风暴实时 / 回放合成验证：6 provider 实时只写前 3 家健康；冷启动回放 `request-level-skipped` 生效、风暴组不回放；yaml 包锚定命中 app.asar、空 HOME 不 skip。

## 2.22.4

补丁版本（2.22.3 → 2.22.4，2026-11-30）：测试 hermetic 化 + 健康命令改读权威源 + 两处死代码清理；按语义 patch 递增。

### 修复

- **`smart-health` / `smart-status` 改读权威健康源**：两者此前只读 legacy `adapter.cooldowns` Map；`healthSingleCooldown` 开启时该 Map 从不写入，命令会误报「全健康」，与设置页 health-snapshot 相反。现统一走 `healthReader()`（与设置页同源：L2 account-health 优先、legacy cooldown 兜底）；`smart-health` 每行新增 `state`，`smart-status` 的 `cooldowns` 改为 snapshot 的 COOLING 行并新增 `health:{enabled,accounts,cooling}` 摘要，旧字段保留。
- **测试 hermetic 化**：`p1-wiring` 4 处、`timeout-wiring` 2 处 `apply` 改传空临时 `costDir`，不再读用户真实账本（套件耗时 0.91s → 0.16s）；`pricing` gen fixture 改用临时 `DSH_HOME`（从 `DSH_NODE_EXECUTABLE` / 安装根定位真实 yaml 包，不依赖 `$HOME`），整套门禁在空临时 HOME 下也全绿。
- **清理**：删除两处死代码（adapter 的无效 `relatedId` 三元、ranking 的未用 `values` 聚合）。

### 验证

- `node --check client.js` 退出码 0。
- 全量（真实 HOME）：36 个测试文件 / tests 527 / pass 527 / fail 0 / skipped 0，退出码 0（2026-11-30 实测，独立跑 2 次一致）。
- 全量（空临时 HOME）：36 个测试文件 / tests 527 / pass 527 / fail 0 / skipped 0，退出码 0（关键证据）。
- `node scripts/run-tests.mjs --unit`：22 个测试文件 / tests 396 / pass 359 / fail 0 / skipped 37，退出码 0（2026-11-30 实测）。
- 套件：`p1-wiring` 10、`timeout-wiring` 2、`pricing` 12。
- 连续 3 次 wiring 套件稳定；`smart-health` 在 `singleCooldown` 下报告 L2 COOLING（`healthy=false`、`state=COOLING`、`remainingMs>0`），`smart-status` 的 `cooldowns` 含该账号且 `health.cooling≥1`。

## 2.22.3

补丁版本（2.22.2 → 2.22.3，2026-11-30）：五项审计 P2 清理 + 早停签名测试补强；按语义 patch 递增。

### 修复

- **早停与请求级剔除统一签名**：新增 `failureSignature(code, sanitizedMessage)`（脱敏、300 字符 + `…[truncated]`、幂等、code 空 → UNKNOWN），adapter 早停与 `dropRequestLevelFailures` 共用；消除旧 160 字符前缀导致「早停触发但账本剔除 0 行」的缝隙，README 的「同一判定口径」现在成立。早停用例补强为 6 provider + `fallback stopped early` 信号 + 反例（前 160 字符相同、尾部不同不触发，6 行全保留）。
- **兜底 provider 轮转分层**：轮转改为层内轮转（free → outcome → discovery），付费路由不再越过其它 provider 的免费路由；层内仍按 provider 交错，覆盖公平性不变。
- **未来时间戳上界**：`filterRecentRows` 新增 `maxFutureMs`（默认 1 小时），未来时间戳行丢弃（时钟偏移不是「最近」证据），缺失 / 非法 `timestamp` 仍保留。
- **`smart-status` 公开视图**：新增 `publicRankingView`，返回时剔除 `effectiveMix` / `tokenMixExplicit` / `*Evidence`，不再序列化内部证据。
- **token 清洗**：cost-meter 的 `tokenCount` 对 NaN / Infinity / 非数字字符串 / 负数归 0（数字字符串会被强转，口径是「非有限数值归 0」），不再写出 null。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：36 个测试文件 / tests 526 / pass 526 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-71 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：22 个测试文件 / tests 396 / pass 359 / fail 0 / skipped 37，退出码 0（2026-11-30 实测）。
- 套件：`fallback-intelligence` 32、`ranking` 52、`d1d2-wiring` 8、`ledger-read` 11、`evidence-recency` 6。
- 真实账本回放：rows 116,243 / truncated=false / bytes 70,099,107；recent 55,231、dropped 0；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4154/5626/8797。
- 五项合成验证：早停 6 provider 4 跳停止且同签名账本行全剔、前缀反例不触发；免费层先于付费层；未来行丢弃；`smart-status` 不含内部证据键；token 非法值归 0。

## 2.22.2

补丁版本（2.22.1 → 2.22.2，2026-11-30）：修复默认 `costDir` 下账本证据从未注入（P0），以及冷启动 L2 时间戳、outcome 键契约、ABORTED 证据口径三项（P1）；按语义 patch 递增。

### 修复

- **默认配置下账本证据从未注入（P0）**：未设置 `costDir` 时 `readCostConfig()` 返回 `dir: undefined`，证据读取用 `dir ? ... : []` 直接跳过整个账本证据族；此前所有 wiring 测试都显式传了 `costDir`，故六轮验收未发现。修复：默认路径解析为 meter 的目录（`initialCost.dir ?? meter.dir`，即 `~/.dsh/smart-provider`），2.15 兜底历史排序、2.16 SLA 标定、2.20 证据时间窗、2.21 请求级失败剔除、2.22 缓存占比折算在生产默认配置上首次真正生效；补不传 `costDir` 的 wiring 用例（临时 HOME 子进程隔离）与「有账本行但证据为空」的 info 防静默日志。真实账本默认路径回放：rows 116,243 / bytes 70,099,107 / truncated=false；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4155/5627/8800；主路由 failRate 0.000807。
- **冷启动 L2 回放时间戳口径（P1-1）**：`rebuildFromLedger` 对缺失 / 非法 `timestamp` 的行原按 `Date.now()` 处理，会覆盖 live success、制造启动冷却；改为 `fallbackNow=0`（`hydrateAccountEvidence` 传入），与 L1 的 `replayTimestamp()` 一致——无时间戳行输给任何 live 证据。
- **outcome 证据键契约（P1-2）**：`observedOutcomes` 键统一为 `hop:provider/model`（行含 `actual_provider` / `actual_model` 时），否则回退 `account_id`；与 adapter 的 `outcomeRank` 查找一致，显式 accounts 配置下兜底排序信号不再 MISS。
- **ABORTED 不计入证据（P1-3）**：新增 `isRouteEvidenceFailure`；`observedReliability` / `observedOutcomes` 跳过 ABORTED 行（reliability 连分母也不计），与实时路径「用户取消不是证据」一致；其它失败码行为不变。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：36 个测试文件 / tests 519 / pass 519 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-63 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：22 个测试文件 / tests 389 / pass 354 / fail 0 / skipped 35，退出码 0（2026-11-30 实测）。
- 套件：`d1d2-wiring` 8、`fallback-intelligence` 30、`ranking` 48、`persistence` 21、`health` 66、`ledger-read` 10。
- 真实账本默认路径回放：见「修复」段（rows 116,243 / bytes 70,099,107 / truncated=false；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4155/5627/8800；主路由 failRate 0.000807）。
- ABORTED 与显式账号键合成验证：20 成功 + 3 ABORTED → samples 20、failRate 0、outcomes `{ok:20,fail:0}`；显式 account 行聚合到 `hop:prov-a/model-x`；再加 5 SERVER → samples 25、failRate 5/25、slowRate 0。

## 2.22.1

补丁版本（2.22.0 → 2.22.1，2026-11-30）：账本证据读取改为异步流式并加上界，插件退出时同步落盘队列；perf + fix，按语义 patch 递增。

### 性能

- **账本读取异步流式化**：`readLedgerRows` 改为 `createReadStream` + `readline` 逐行解析，把 70MB 账本的读+parse 从主线程同步执行（连续阻塞约 273–310ms）挪到异步 I/O；默认路径的事件循环最大间隔实测 4.4–6.1ms。`≤4MB` 小账本仍走同步快路径（实测约 19ms，低于 50ms 激活预算）；读取上界 `256MB`，超过时只读尾部并 warn（当前 70,099,107 bytes / 116,243 行不触发，语义不变）。`smallSyncBytes` 是测试注入 seam，上界夹到 4MB 同步预算（`1e9` 也只影响小账本快路径判定）。
- **退出同步落盘**：插件 dispose 调用 `CostMeter.closeSync()`，把队列剩余记录（≤16 条 / 2s 一批）用 `appendFileSync` 落盘并清掉 flush timer，避免退出丢最后一批；之后 `record` 被忽略，重复调用不抛。

### 修复

- **激活路径被大账本同步阻塞**：旧 `readFileSync` + `split` 在 70MB 账本上会卡住宿主约 310ms；改为异步流式后主线程连续阻塞 <10ms，证据计数与 2.22.0 完全一致（reliability 6、speed 1、cacheShare 1、outcomes 309、mix.input 7.334404、SLA 4157/5631/8805）。上界实测：`smallSyncBytes:1e9` 读 70MB 仍走异步，timer 延迟 0.2ms（修复前 256ms）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：36 个测试文件 / tests 515 / pass 515 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-60 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：22 个测试文件 / tests 385 / pass 351 / fail 0 / skipped 34，退出码 0（2026-11-30 实测）。
- 套件：`ledger-read` 10、`d1d2-wiring` 7、`fallback-intelligence` 30。
- 真实账本（116,243 行 / 70,099,107 bytes / truncated=false）：默认异步读事件循环最大间隔 4.4–6.1ms（旧同步路径 310ms 级）；证据计数与 2.22.0 完全一致（见「修复」段）。

## 2.22.0

功能版本（2.21.1 → 2.22.0，2026-11-30）：新增 `observedCacheShare` 与缓存占比折算进典型成本估算（D3）；按语义 minor 递增。

### 新增

- **`observedCacheShare`**：从账本成功行按账号聚合 prompt 的缓存命中占比 `share = Σcache_read_tokens / Σ(input_tokens + cache_read_tokens)`，默认 `minSamples=20`；失败行 / 无效 usage / 零 prompt 跳过，样本不足无条目；返回 `{accountId:{share,samples}}`，不改入参。
- **缓存占比折算进成本估算**：`estimateTypicalCost` 在**非显式 tokenMix**且该账号有有效 `cacheShareEvidence` 时，把 prompt 部分（input + cacheRead 权重之和）按 share 重分配（`input' = prompt*(1-share)`、`cacheRead' = prompt*share`，prompt 总量不变、output/cacheWrite 不变），再按价格表 blend；显式 tokenMix 不重分配；cacheRead 价格缺省回退 input 时数学上是 no-op。`tokenMixExplicit` 是归一化配置里的内部 provenance（默认/派生 false、用户显式 true、二次归一化保持），只存在于 adapter 内部 ranking 对象，**不进用户配置 / 序列化 / 表单**。
- **接线**：`index.js` 用 evidenceRows 计算 `observedCacheShare` 并注入 `cacheShareEvidence`（与 reliability / speed 同路径，volatile 编辑会 carry），日志含 `cache-share accounts=N`。

### 修复

- **全局 tokenMix 把缓存路由成本估高**：付费路由约 79% 的 prompt token 是缓存命中，DEFAULT mix 按普通 input 计价会估高；按账号真实命中率重分配后，在合成价格表 `{input:3e-6, cacheRead:3e-7, output:1.5e-5}` + DEFAULT mix 下，无证据 `2.735294e-6` → 有证据 `1.645558e-6`（-39.84%）。**这不是普适折扣**：换成账本观测 mix（约 96% 缓存）时，同一付费路由的 79% 低于全局口径，估算反而约 **+92.75%**（主路由因接近全局口径约 -0.2%）——规则是「按账号真实命中率重分配 prompt 权重；命中率低于全局口径的账号更贵、高于的更便宜」。免费路由价格 0，有无证据均为 0，D3 无成本影响；付费路由 / 账号池在价格表含 cacheRead 时生效。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 505 / pass 505 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-48 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 375 / pass 341 / fail 0 / skipped 34，退出码 0（2026-11-30 实测）。
- 套件：`ranking` 46、`d1d2-wiring` 7、`fallback-intelligence` 30。
- 真实账本回放（116,243 行）：主路由 `hop:x-opencode-free/hy4-flash-free` 全账本 share=0.960008（115,272 样本）、3 天窗 0.952886（54,721）；付费路由 `opencode-go/deepseek-v4.1-flash` share=0.790753（87）。
- 合成价格表对比：见「修复」段（DEFAULT mix `2.735294e-6` → `1.645558e-6`，-39.84%）；观测 mix 方向性见同段。

## 2.21.1

补丁版本（2.21.0 → 2.21.1，2026-11-30）：请求级失败剔除改为按签名精确剔除，`resolveEvidenceWindowDays` 显式拒绝 boolean/array；按语义 patch 递增。

### 修复

- **请求级剔除按签名精确化**：`dropRequestLevelFailures` 不再「某请求有任意签名达到阈值就剔该请求全部失败行」，改为对同 `request_id` 内每个失败签名（`failure_code` + 完整脱敏 `failure_message`）分别统计 distinct provider，只剔除「该签名覆盖 ≥4 个不同 provider」的行；同请求其它签名（如单 provider 的 QUOTA）保留，成功行保留，历史唯一 id no-op。避免把同请求里的账号级失败（QUOTA）误剔。
- **`resolveEvidenceWindowDays` 显式拒绝 boolean/array**：`true` / `false` / `[]` / `[7]` 一律回落默认 3 天，不再被 `Number()` 强转成 1 / 0 / 7；数字与数字字符串行为不变（`"7"`→7、`"3.9"`→3，数字 clamp [1,365]）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 502 / pass 502 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-44 独立跑 3 次一致，条数未变）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 372 / pass 339 / fail 0 / skipped 33，退出码 0（2026-11-30 实测）。
- 套件（未变）：`ranking` 44、`fallback-intelligence` 30、`d1d2-wiring` 6。
- 回放：历史 116,243 行剔除 0；近 3 天 55,477 行剔除 0；合成「storm(4 provider) + QUOTA + 成功」6 行 → 保留 2（QUOTA + 成功）、只剔 storm 4 行；端到端 41 行 → evidenceRows 21 行、dropped=20，QUOTA 证据保留。

## 2.21.0

功能版本（2.20.0 → 2.21.0，2026-11-30）：新增「每请求一个 request_id」与请求级失败剔除 `dropRequestLevelFailures`，请求级失败（如 422 风暴）不再污染可靠性 / outcome 证据；按语义 minor 递增。

### 新增

- **每请求一个 `request_id`**：adapter 在 `stream()` 开始时生成一次 UUID，同一请求的配置链尝试与兜底轮尝试共享同一个 id 写入账本；`CostMeter.record` 缺省 / 空串仍回退 `randomUUID()`，旧调用与旧行行为不变。
- **请求级失败剔除 `dropRequestLevelFailures(rows,{minProviders:4})`**：回读证据时按 `request_id` 分组；同一请求内同一失败签名（`failure_code` + 完整脱敏 `failure_message`）覆盖 ≥4 个不同 provider 时，剔除该请求的失败行（成功行保留）。与兜底同类失败早停同一判定口径；历史行 `request_id` 唯一 → 对旧账本 no-op。`index.js` 只把剔除后的 evidenceRows 用于 outcome / reliability / speed / SLA，`tokenMix` 仍用全量；日志含 `request-level dropped=N`。
- **测试**：`fallback-intelligence` 28→30（CostMeter 显式 requestId 共享 / 空值 UUID、一次请求多跳同 id）、`ranking` 43→44（4 provider 剔除、3 provider 保留、不同签名不聚合、同 provider 重复算一个、无 id / 历史行保留、`minProviders` 生效）。

### 修复

- **请求级失败不再污染证据**：422 风暴类失败会同时盖在数百条路由上，旧行为把它当每路由失败写进 reliability / outcome；现在按请求级签名剔除失败行（成功行保留），减少误惩罚。限制（保守方向）：一个请求级请求会剔除其全部失败行（含同请求内不同签名，如 QUOTA）；账号级冷却 / 健康仍由 adapter 单独写入，不受影响；签名用完整脱敏 message，若同类失败在 4 个 provider 上各带 provider 前缀则不聚合（保守；真实风暴主签名覆盖 10 provider 仍成立）；`cost-stats` / `query-cost` 的失败笔数仍包含这些行（行照写），与证据层剔除是两套口径；`minProviders` 是内部参数、无配置入口，暂不做上下限保护。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 502 / pass 502 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-40 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 372 / pass 339 / fail 0 / skipped 33，退出码 0（2026-11-30 实测）。
- 套件：`fallback-intelligence` 30、`ranking` 44、`account-pool` 37、`query-cost` 11。
- 账本回放：历史 116,243 行 / 116,243 唯一 `request_id` → 剔除 0；近 3 天 55,477 行 → 剔除 0；合成风暴 5 行 → 保留 1 条成功行、剔除 4 条失败行；一次请求 3 跳 → 同一 `request_id`；两次请求 → 两个 id。

## 2.20.0

功能版本（2.19.0 → 2.20.0，2026-11-30）：新增统一的账本证据时间窗 `ranking.evidenceWindowDays`，并修复可靠性/速度证据被 row-window=200 与历史风暴挤空的问题；按语义 minor 递增。

### 新增

- **统一证据时间窗 `ranking.evidenceWindowDays`**：默认 3 天，clamp [1,365]，非法 / 0 / 负数回落默认；统一覆盖账本派生的 outcome、速度 SLA、可靠性与速度证据（都用时间窗内全部行，`window:0`）；`observedTokenMix` 仍用全量聚合配比（口径差异有意为之）。写在 `ranking` 对象里，但它是**读取期配置**：账本证据在激活时一次性注入，改完需重启才生效；`normalizeRankingConfig` 不保留该键，`index.js` 从原始 config 读取。解析只建议用数字（数字字符串 `"7"`→7 可用；boolean/array 会被 `Number()` 强转，不建议依赖）。

### 修复

- **可靠性/速度证据被最后 200 行挤空**：两者原来用 row-window=200；真实账本最后 200 行被历史风暴占满，主路由 `hop:x-opencode-free/hy4-flash-free` 仅 16 样本 <20 门槛 → 两个证据实际失效（旧接线回放 reliability/speed 均 null、0 账号）。改为用「时间窗内全部行」（`window:0`）后恢复：3 天窗 55,487 行，reliability 6 账号、speed 1 账号；主路由 samples=54,775、failRate=0.000803、slowRate=0.0368、ttft 中位 4,484ms、tps 中位 48.04。同一时间窗的 SLA 标定为 4157/5631/8806。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 499 / pass 499 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-36 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 369 / pass 337 / fail 0 / skipped 32，退出码 0（2026-11-30 实测）。
- 套件：`ranking` 43、`d1d2-wiring` 6、`fallback-intelligence` 28、`persistence` 20、`evidence-recency` 6、`speed-sla` 12、`config` 7。
- 账本回放（116,243 行）：近 3 天 55,487 行；旧接线（全量 + window 200）reliability/speed 均 null（0 账号），新接线 reliability 6 账号、speed 1 账号；主路由 samples=54,775、failRate=0.000803、slowRate=0.0368、ttft 中位 4,484ms、tps 中位 48.04。
- Electron wiring：1 天窗排除 2 天前行、默认 3 天保留；`window:0` 保住被 last-200 丢掉的主路由 20 行（`acc-main` samples=20）。

## 2.19.0

功能版本（2.18.0 → 2.19.0，2026-11-30）：修复兜底预算截断被当成路由失败写进冷却/健康/排序证据的问题（截断是「没预算」不是「路由坏」）；按语义 minor 递增。

### 新增

- **截断超时去噪（`timeout_truncated` 标记）**：兜底预算截断（我们自己的 deadline）不再写账号冷却、模型健康（L1/L2）、outcome 证据与可靠性证据；账本行新增可选 `timeout_truncated: true`，仅截断时写，旧行/普通行该键不存在。`observedOutcomes` 与 `observedReliability` 跳过标记行（可靠性里不进任何分母），截断失败也不计入同类失败早停签名；最终错误仍是 SERVER 并保留 lastFailure，截断轮的最终错误文案追加 ` (fallback budget)`（普通 per-attempt 超时无后缀）。
- **冷启动健康回放同样跳过标记行**：`hydrateHealthEvidence` 在入口过滤 `timeout_truncated` 行，日志打 `budget-skipped=N`。实测 1 成功 + 5 条标记 SERVER → L1 HEALTHY / L2 ACTIVE、fails=0；对照 5 条无标记 → DEGRADED / COOLING、fails=5。
- **测试**：`fallback-intelligence` 27→28、`ranking` 41→42、`persistence` 19→20 条。

### 修复

- **截断是「没预算」不是「路由坏」**：2.18.0 起预算到点会截断单次尝试超时并按 SERVER 归类；若沿用普通失败路径，会给健康路由写冷却/健康降权（自伤）。现在截断失败只保留「最终错误」语义，不进入冷却、健康、outcome/reliability 证据与早停签名；普通 per-attempt 超时仍走原路径。
- **口径差异（有意为之）**：`cost-stats` / `query-cost` 的失败笔数仍包含截断行（成本视角：这次尝试确实失败/没产出），只有健康/排序证据去掉它。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 497 / pass 497 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-34 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 367 / pass 336 / fail 0 / skipped 31，退出码 0（2026-11-30 实测）。
- 套件：`fallback-intelligence` 28、`ranking` 42、`persistence` 20、`health` 66、`health-snapshot` 16、`account-pool` 37、`evidence-recency` 6、`speed-sla` 12、`config` 7。
- 截断场景实测：截断末跳无冷却、无 L1/L2 健康失败、账本行带 `timeout_truncated: true`；普通 100ms per-attempt 超时仍写冷却/健康且不带标记；冷启动 1 成功 + 5 标记 → HEALTHY/ACTIVE/fails=0，对照 5 无标记 → DEGRADED/COOLING/fails=5；`observedReliability` 20 成功 + 10 真实失败 + 10 标记失败 → samples=30、failRate=10/30、slowRate=0。

## 2.18.0

功能版本（2.17.0 → 2.18.0，2026-11-30）：兜底预算升级为真正墙钟上限（每次兜底尝试的 deadline 被剩余预算截断），账本派生证据加 3 天时效窗口；按语义 minor 递增。

### 新增

- **兜底预算升级为真正墙钟上限**：2.17.0 的预算只在下一次 dispatch 前检查（最坏等待 = 预算 + 一次完整超时）；2.18.0 起每次兜底尝试的超时 = `max(1, min(该次配置超时, 剩余预算))`，最坏等待收敛到约预算。实测 3 路由 ×160ms、预算 240ms → 兜底末跳 79–81ms（脚本 160ms）、兜底轮 ≈240ms = 预算；配置链 2 跳 ×200ms、预算 50ms → 两跳各 200/201ms 都跑满、不受影响。仍不 abort 已发出内容的请求；只有已 emit 内容（establishment boundary 后超时解除）或宿主忽略 AbortSignal 时才可能超出预算。
- **账本派生证据加 3 天时效窗口**：`observedOutcomes` 与 `observedSpeedSla` 只使用最近 3 天的账本行（`filterRecentRows`；缺失/非法 timestamp 的行保留），避免 6 天前的成功长期压制近期表现。`observedTokenMix` 仍用全量聚合配比，`observedReliability` / `observedSpeed` 仍用全量 + 各自 last-N 窗口（window=200）——口径不同是有意为之。窗口内有效 ttft <200 时 SLA 回落默认 800/2500/8000，并在有近期行时打一条 info 说明样本不足（无账本则静默）。
- **测试**：新增 `test/evidence-recency.test.mjs`（6 条纯逻辑：窗口边界含端点、无/非法 timestamp 保留、epoch 毫秒、消费方只吃近期证据）并注册进 `--unit` 白名单；`test/fallback-intelligence.test.mjs` 25→27 条（预算截断末跳 deadline、大预算不截断）。

### 修复

- **旧成功长期压制近期路由**：真实账本 116,243 行、3 天窗口 55,511 行（47.8%，有效 ttft 54,774）；SLA 由全量 4205/5855/9848 收敛到近 3 天 4158/5631/8809；`opencode-go/deepseek-v4.1-flash` 的 `{ok:87,fail:2}` 变为 `{ok:0,fail:2}`（6 天前成功不再压制近期路由），成功组 5→4。
- **截断超时按 SERVER 归类**（与既有 30s 超时同口径），会为该账号写冷却/健康证据——这是自有 deadline 的自伤信号，属已知取舍；最终错误保留最后失败。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：35 个测试文件 / tests 494 / pass 494 / fail 0 / skipped 0，退出码 0（2026-11-30 实测；task-28 独立跑 3 次一致）。
- `node scripts/run-tests.mjs --unit`：21 个测试文件 / tests 364 / pass 334 / fail 0 / skipped 30，退出码 0（2026-11-30 实测）。
- 新/相关套件：`fallback-intelligence` 27 条、`evidence-recency` 6 条、`speed-sla` 12 条、`d1d2-wiring` 5 条、`config` 7 条。
- 账本回放：3 天窗口 55,511/116,243 行（47.8%，有效 ttft 54,774）；SLA 4205/5855/9848 → 4158/5631/8809；outcome 成功组 5→4、`opencode-go/deepseek-v4.1-flash` {ok:87,fail:2}→{ok:0,fail:2}。
- 预算截断实测：3 路由×160ms/预算 240ms → 兜底末跳 79–81ms、兜底轮 ≈240ms；配置链 2 跳×200ms/预算 50ms → 200/201ms 均跑满。

## 2.17.0

功能版本（2.16.0 → 2.17.0，2026-11-30）：新增兜底轮墙钟预算 `fallbackBudgetMs`，修复 attempt 上限不约束实际等待时长的问题；按语义 minor 递增。

### 新增

- **兜底轮墙钟预算 `fallbackBudgetMs`**：新增 volatile 配置（默认 `60000`ms），从**第一次兜底尝试**起累计计时，达到预算即停止本轮并保留最后一个失败。只约束「发现路由兜底轮」，配置链语义完全不变（配置链不读预算）；与 `fallbackMaxAttempts`、同类失败签名早停是三个独立限制，取最先触发者。**到点只跳过下一次 dispatch，不 abort 进行中的尝试**——最坏等待 = 预算 + 一次进行中尝试（默认 30s 单次超时下 60s≈2 次挂起尝试），不是硬 60s 上限。非法 / 0 / 负数回落默认 60s（不是关闭保护）；**无上限**——显式设极大值等于用户自行关闭保护，属用户选择。

### 修复

- **attempt 上限不约束实际等待时长**：`fallbackMaxAttempts` 只限制「尝试多少次」，不限制「等多久」——32 次 × 默认 30s 单次超时最坏约 16 分钟（background 120s 更久），历史账本出现过 300s TIMEOUT 长尾。新增 `fallbackBudgetMs` 把兜底轮的墙钟等待收敛到默认 60s（最坏 60s + 一次在途尝试），不再只靠次数间接兜底。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：34 个测试文件 / tests 486 / pass 486 / fail 0 / skipped 0，退出码 0（2026-11-30 实测）。
- `node scripts/run-tests.mjs --unit`：20 个测试文件 / tests 356 / pass 328 / fail 0 / skipped 28，退出码 0（2026-11-30 实测）。
- `test/fallback-intelligence.test.mjs` 25 条（20→25：预算触发、不影响配置链、cap/预算先触发、非法值回落、零可调度账号路径），Electron 下 25/25；纯 Node 下 2 pass / 23 skip。`test/config.test.mjs` 7 条；`test/speed-sla.test.mjs` 12 条；`test/d1d2-wiring.test.mjs` 5 条，均退出码 0。
- 版本四处一致 `2.17.0`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.16.0

功能版本（2.15.0 → 2.16.0，2026-11-30）：新增可配置 + 账本自动标定的速度 SLA（`ranking.speedSla`），修复硬编码 800/2500/8000ms 在大上下文 agent 负载下「快档不可达」的问题；按语义 minor 递增。

### 新增

- **速度 SLA 可配置 `ranking.speedSla`**：新增 5 个字段——`fastMs` / `normalMs` / `extremeMs`（TTFT 分档阈值，默认 800 / 2500 / 8000ms）与 `fastTps` / `normalTps`（只有 tps 时的分档阈值，默认 40 / 12）。缺省字段合并默认值；出现的字段必须是有限正数，且合并后必须满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整个对象判为无效。`ranking` 是 volatile 配置，改完即时生效、无需重启；优先级为「用户显式合法 `speedSla` > 账本标定 > 默认阈值」，`rankAccountsForHop`（live comparator）、`scoreAccounts`、`explainScore` 使用同一套有效 SLA，live 排序与「为什么」面板不会各说各话。
- **账本自动标定 `observedSpeedSla`**：从 `cost.jsonl` 的成功请求 ttft 取 p40 / p75 / p95 作为 `fastMs` / `normalMs` / `extremeMs`（nearest-rank，取整并强制严格递增；tps 阈值不参与标定、保持默认）。样本门槛 200；`window=0`（默认）聚合全账本，`>0` 只取最后 N 行，样本不足不标定、回落默认。这是**负载级相对分位，不是绝对 SLA**：fast 恒约 40%，大上下文负载下「fast（ttft 4205ms）」是相对该负载的快，不是 4205ms 就绝对快；`explainScore` 按标定后的档位显示。诚实边界：账本速度样本约 99.98% 来自单一账号（`hop:x-opencode-free/hy4-flash-free`），标定是工作负载观测，不是全局 provider 能力声明。
- **配置错误可见但不阻断**：`{}` / `null` / 全非法类型字段 = 「未配置」→ 静默，账本标定照常生效；有可用字段但排序/类型非法（如 `{fastMs:3000}` 与默认 `normalMs:2500` 冲突）= 配置错误 → 激活时 warn 恰好 1 次，并回落到「账本标定或默认阈值」，既不静默也不吞掉标定。
- **测试**：新增 `test/speed-sla.test.mjs`（12 条纯逻辑：默认阈值 byte-identical、自定义/部分 SLA、p40/p75/p95 标定与样本门槛、window、非法值、用户优先、live comparator 接线）并注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单；`test/d1d2-wiring.test.mjs` 增至 5 条，新增 1 条 SLA wiring（证据注入、用户优先、非法配置 warn 恰好 1 次、空对象静默、volatile 编辑保留标定）。

### 修复

- **硬编码速度阈值在大上下文 agent 负载下「快档不可达」**：默认 800/2500/8000ms 假设交互式请求；真实 24h 账本 ttft p50 4529ms / p90 6865ms，硬编码下 fast 0 条 / normal 18392 / slow 14373（fast 0.0%）。全账本回放（116243 行 / 92056 条有效 ttft）标定出 `fastMs 4205 / normalMs 5855 / extremeMs 9848`（fastTps 40 / normalTps 12）后，分档变为 fast 36829 (40.0%) / normal 40864 (44.4%) / slow 14363 (15.6%)；同一批数据用硬编码 800/2500/8000 对照为 fast 0 (0.0%) / normal 51083 (55.5%) / slow 40973 (44.5%)。无标定且无用户配置时默认阈值保持不变（回归锁定 byte-identical）。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：34 个测试文件 / tests 480 / pass 480 / fail 0 / skipped 0，退出码 0（2026-11-30 实测）。
- `node scripts/run-tests.mjs --unit`：20 个测试文件 / tests 351 / pass 328 / fail 0 / skipped 23，退出码 0（2026-11-30 实测）。
- 新套件：`test/speed-sla.test.mjs` 12/12；`test/d1d2-wiring.test.mjs` 5/5（含 1 条 SLA wiring），均退出码 0。
- 账本回放（全账本 `window=0`，116243 行 / 92056 条有效 ttft）：`observedSpeedSla` → fastMs 4205 / normalMs 5855 / extremeMs 9848；备选口径 `window=50000` → 4195 / 5650 / 8802（分档 39.7% / 42.6% / 17.7%）。
- 版本四处一致 `2.16.0`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.15.0

功能版本（2.14.0 → 2.15.0，2026-11-30）：新增账本派生速度证据与 TTFT 主导分档、兜底轮次智能化（账本结果排序 + provider 轮转 / 轮次上限 / 同类失败签名早停）；按语义 minor 递增。

### 新增

- **账本派生速度证据与 TTFT 主导分档**：速度因子改为四段取值——进程内实测 EWMA > 账本派生速度证据（`observedSpeed` 从 `cost.jsonl` 的 `ttft_ms` / `tokens_per_second` 按账号聚合中位数）> 手填 `speedTier` > 中性 0.5；分档改由 measured TTFT 主导（≤800ms fast / ≤2500ms normal / 2500–8000ms 最多 normal / ≥8000ms slow），只有 tps 的样本保留旧 tps 分档，高 tps 不再把慢首字节洗成快档。阈值是启发式、非 A/B 标定；失败行不进速度证据，派生证据是单账号观测而非全局能力声明。
- **兜底轮次按账本结果排序并轮转 provider**：配置链耗尽后的最后一轮兜底先按「免费/零价优先 → 账本成功历史 → 发现顺序」排序，再按 provider 轮转——所有 provider 的最佳路由先于任何 provider 的第 2 条路由，避免 `fallbackMaxAttempts=32` 的预算被单一 provider 的几十个模型吃满（实测轮转后前 32 跳覆盖 13/14 个 provider，轮转前只覆盖 2/14）。有成功记录的 hop 优先（成功次数多、失败率低者靠前），从未成功的排后，无历史的居中；失败率只作同成功次数内的次级比较，绝不单独否决一条路由——一次请求级拒绝可能把同一个失败签名同时盖在数百条路由上。排序主键仍是 cost-first（免费/零价先于付费），轮转只在其上按 provider 交错；无证据时排序比较器与旧版一致，轮转只在同一 provider 有多条路由时产生交错（每 provider 1 条路由时与旧版等价）。排序与轮转只影响兜底轮，不改变配置链语义。
- **兜底轮次上限 `fallbackMaxAttempts`**：新增 volatile 配置（默认 32、上限 500），限制单次请求在配置链耗尽后最多尝试多少条已发现路由；非有限值 / 0 / 负数回落默认 32（不是关闭兜底），小数向下取整，超过 500 按 500 硬顶。真实账本中两次风暴各让一轮兜底走过 300 条路由（已发现 305 条、5 条被过滤），耗时 58.1s / 58.6s（约 194–195ms/跳）；按 32 的上限，同样一轮收敛到 32 跳（约 6s）。
- **同类失败签名跨 provider 早停**：兜底轮内同一失败签名出现在 ≥4 个不同 provider 上即提前结束该轮，保留最后一个失败作为最终错误。签名 = 失败码 + 上游 message（message 截 160 字符；message 为空时等价 code-only）——只看 code 会在 4 个仅共享 `RATE_LIMIT`、message 各不相同的 provider 上误停，那不是请求级签名。早停只作用于兜底轮，配置链仍逐跳尝试；`ABORTED`（用户取消）与已发出可见内容后的失败不计入早停。
- **测试**：新增 `test/fallback-intelligence.test.mjs`（20 条：纯账本/归一化 2 条 + SmartAdapter 行为 18 条），并注册进 `scripts/run-tests.mjs` 的 `--unit` 白名单（Electron-only 套件在纯 Node 下自跳过，全量门禁必跑全部 20 条）。

### 修复

- **兜底轮无上限空转**：修复配置链耗尽后的兜底轮没有轮次预算、单个请求级失败会走完全部已发现路由（真实账本两次风暴各 300 跳、约 58s）的问题；现在受 `fallbackMaxAttempts` 约束，并按同类失败签名跨 provider 早停。

### 验证

- `node --check client.js` 退出码 0。
- `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`：33 个测试文件 / tests 467 / pass 467 / fail 0 / skipped 0，退出码 0（2026-11-30 实测）。
- `node scripts/run-tests.mjs --unit`：19 个测试文件 / tests 338 / pass 316 / fail 0 / skipped 22，退出码 0（2026-11-30 实测；`fallback-intelligence` 进入 --unit 子集：纯逻辑 2 条通过、adapter 18 条在纯 Node 下自跳过）。
- Electron 子套件复跑：`fallback-intelligence` 20/20、`account-pool` + `fallback-intelligence` 57/57、四个 wiring 套件 18/18、`config` + `loading` 10/10，均退出码 0。
- 版本四处一致 `2.15.0`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.14.0

功能版本（2.13.0 → 2.14.0，2026-11-29）：新增虚拟模型链差异化与账本 token 配比择优、可靠性与时长长尾证据进选路评分、账本真实零成本样本升级为实测免费信号，并修复设置页账号健康表残缺行；按语义 minor 递增。

### 新增

- **虚拟模型链差异化并按账本 token 配比择优（历史版本说明）**：当时按均衡、省钱、效率、智能四类目标给出差异化路由链，账本样本充足时按真实 token 配比估算成本。当前目录与链路已收敛为单一 `smart`，旧四类名称只作为偏向/兼容标识保留。
- **可靠性和时长长尾证据进选路评分**：选路评分纳入账号可靠性与耗时长尾证据，减少偶发抖动或长期偏慢的路由被选中，提升请求稳定性。
- **账本真实零成本样本升级为实测免费信号**：免费路由判定不再依赖推测，只有带已知价格且非估算的真实零成本样本或明确免费的账单来源才计入免费证据，样本充足后升级为实测免费信号；付费硬证据仍优先，避免误把付费路由当免费推荐，设置页与宿主展示保持同步。

### 修复

- **账号健康表 provider 内联避免残缺行**：设置页「花费与健康」tab 的账号健康表改为行内展示 provider 列，避免布局异常时出现残缺行。

### 验证

- `node scripts/run-tests.mjs --unit` 302 tests / 298 pass / 0 fail / 4 skipped，退出码 0（含 FX3-5 版本一致性用例）；全量门禁 `npm test`（脚本自动用 Electron，`DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next'`）420 tests / 420 pass / 0 fail / 0 skipped，退出码 0；`git diff --check` 退出码 0；版本四处一致 `2.14.0`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.13.0

功能版本（2.12.0 → 2.13.0，2026-11-29）：新增「可配置请求超时」，并修复两层智能路由在配置了 ranking 键时静默退回 legacy 的问题；按语义 minor 递增。

### 新增

- **可配置请求超时**：新增 `timeoutMs` 配置（默认 30s，`volatile()` 支持热更新），每跳请求注入 AbortController；超时归类为 SERVER_JITTER，走既有 cooldown + 兜底链路。首字节到达即解除定时器（establishment boundary）；用户主动取消仍按 ABORTED 处理、不触发 cooldown 与兜底。

### 修复

- **两层智能路由静默退回 legacy**：修复 `withRouting()` 合并时丢失 `routing.enabled`，导致用户配置 ranking 键与 positionOverrides 后两层路由被跳过的问题；显式 `enabled:false` 仍被尊重。
- **超时经 aborted finish chunk 上报时跳过兜底**：修复宿主用 `finish{reason.kind:'aborted'}` 上报超时时被误判为用户取消、跳过 cooldown 与兜底的问题。

### 验证

- `node scripts/run-tests.mjs --unit` 267/267；全量门禁 `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs` 373/373；`git diff --check` 退出码 0；版本四处一致 `2.13.0`。

## 2.12.0

功能版本（2.11.2 → 2.12.0，2026-11-29）：新增「配置链耗尽后自动兜底」能力，除非所有提供商的所有模型都不可用，否则请求成功；按语义 minor 递增。

### 新增

- **配置链耗尽后自动兜底**：配置链的 hop 全部失败后，自动从实时发现的可用路由再试一轮，保证除非所有提供商所有模型都不可用否则请求成功。实现要点：兜底只跑一轮防死循环；排除 smart 自引用、虚拟 provider、已尝试 hop；免费/零价路由优先；复用现有账号池的冷却/健康/拓扑过滤；不套用 routing tier 过滤以保证触达全部已发现路由；routes 为空或未启用 health 时行为与旧版逐字节一致。
- **零可调度账号场景同样兜底**：兜底覆盖两种触发场景——一是配置链各 hop 全部尝试失败后转从已发现路由兜底；二是配置链在规划阶段就没有任何可调度账号（账号全部冷却 / 被 tier 过滤排除）时，同样改为从已发现路由继续尝试，而不是直接返回错误。

### 验证

- `node --check lib/adapter.js` 退出码 0；`node --test test/account-pool.test.mjs` 28 tests / 28 pass / 0 fail；`node scripts/run-tests.mjs --unit` 264 tests / 264 pass / 0 fail；全量门禁 `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs` 362 tests / 362 pass / 0 fail；`git diff --check` 退出码 0。

## 2.11.2

修复版本（2.11.1 → 2.11.2，2026-11-29）：修复设置页「花费与健康」tab 概览卡空白的问题（成本数据已计算但未渲染）；按语义 patch 递增。

### 修复

- **概览卡恢复渲染成本数据**：恢复 `{overview}` 渲染，概览卡重新显示「预估成本 / 记录数 / 节省」三行数据及 loading / error / 空态（此前 11-26 加刷新按钮时丢失）。

### 验证

- `node --check client.js` 退出码 0；`node --test test/free-ui-chain.test.mjs` 11 tests / 11 pass / 0 fail；`node scripts/run-tests.mjs --unit` 264 tests / 264 pass / 0 fail；全量门禁 `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs` 355 tests / 355 pass / 0 fail；`git diff --check` 退出码 0；版本四处一致 `2.11.2`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.11.1

修复版本（2.11.0 → 2.11.1，2026-11-29）：修复设置页「花费」tab 两个翻译键缺失导致显示裸键的问题；按语义 patch 递增。

### 修复

- **补齐花费页两个缺失的翻译键**：`cost.overviewTitle` / `cost.detailTitle` 补齐中英德西法葡俄七语翻译，消除设置页「花费」tab 显示裸键的问题。
- **放宽 I18N 门禁正则覆盖驼峰段名键**：修正静态扫描正则以识别驼峰命名的段名键，防止同类缺键再次漏检。

### 验证

- `node --check client.js` 退出码 0；`node --test test/free-ui-chain.test.mjs` 11 tests / 11 pass / 0 fail；`node scripts/run-tests.mjs --unit` 264 tests / 264 pass / 0 fail；全量门禁 `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs` 355 tests / 355 pass / 0 fail；`git diff --check` 退出码 0；版本四处一致 `2.11.1`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.11.0

功能版本（2.10.3 → 2.11.0，2026-11-29）：智能虚拟模型在模型选择器中置顶、恢复设置页「Smart 智能路由」分区，修复两个 failover / 冷却误报问题与 Node 24 schemastery ESM 加载竞态；按语义 minor 递增（含 feat）。

### 新增

- **智能虚拟模型排在模型列表首位（历史版本说明）**：当时模型选择器依次展示智能、均衡、省钱、效率，智能项居首；现行目录只列 `smart`，其余旧标识不再作为模型展示。

### 修复

- **半开名额耗尽导致的「全账号冷却」误报**：修正连接池半开名额耗尽时的状态判定，不再把所有账号误标为冷却，避免可用账号被错误跳过。
- **同步抛错时 catch 引用 try 作用域变量导致 failover 失效**：修复 `catch` 块引用 `try` 作用域内变量引发的 `ReferenceError`，同步抛错场景下的 failover 链恢复正常工作。
- **包名身份不匹配导致设置页「Smart 智能路由」分区消失**：`package.json` 的 `name` 统一为 `dsh-smart-provider`，patch / client 模块 id 与 gen 脚本正则同步，设置页分区重新注册并显示。
- **Node 24 schemastery ESM 加载竞态**：新增 `loadDshPackageAsync()`（解析后顺序 `await import`，不走 `require()`），`schema.js` 改用该函数并以 top-level await 完成构建，消除宿主激活时 `ERR_REQUIRE_ESM_RACE_CONDITION`。

### 验证

- `node --check client.js` 退出码 0；`node scripts/run-tests.mjs --unit` 264 tests / 264 pass / 0 fail；全量门禁 `DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs` 355 tests / 355 pass / 0 fail；`git diff --check` 退出码 0；版本四处一致 `2.11.0`（package.json / client.js / FX3-5 测试 / CHANGELOG）。

## 2.10.3

发布版本（2.10.2 → 2.10.3，2026-11-28）：走 GitHub Actions 可信发布链路（OIDC provenance）发布当前代码；按语义 patch 递增。

### 验证

- CI：`npm run test:unit`（281 tests / 281 pass / 0 fail）、`node --check client.js`、`npm publish --provenance` 均由 GitHub Actions 执行；版本三处一致 `2.10.3`。

## 2.10.2

文档版本（2.10.1 → 2.10.2，2026-11-28）：优化与美化项目文档，修正口径、统一七语、补现行规范索引；按语义 patch 递增。

### 变更

- **CI 发布链路**：GitHub Actions 发布流程对齐 dsh-paste-image：OIDC provenance 发布，CI 用单元门禁。
- **npm-first 安装口径**：README / RELEASE 按已发布的公共 npm 包（`dsh-smart-provider`、`publishConfig.access=public`）重述安装来源优先级；`tarball` 只在 GitHub Release 附件确实上传成功后填写、不写占位 URL，清掉「未发布 / private」旧口径。
- **七语默认行为与本地化口径**：README 明确设置页不提供语言选择器、自动跟随 DSH 当前语言，zh / en / de / es / fr / pt / ru 七语共用同一活跃键集、缺键回退 en（不回退中文、不显示裸 key）；七语 `docs/DETAIL.<lang>.md` 与 locale 描述同步美化，英文插件描述把「cheap provider routes」修正为「configured provider routes」，不把省钱写成默认行为。
- **卸载命令与状态口径**：按公共包名给出 `dsh plugin --profile <profile> remove dsh-smart-provider`；把「插件已安装启用 / 宿主会话默认智能」明确标注为本机开发环境实测，新安装用户以自身 profile 为准。
- **现行规范索引**：SPEC 标题下标注「✅ 现行规范（CURRENT SPEC）」，README 新增「现行规范与历史过程文档」小节，区分唯一现行规范与只读历史过程稿，冲突时以 SPEC 为准。
- **README 目录（TOC）与长段拆分**：新增折叠目录便于跳转；免费信号、positionOverrides、测试口径等长段按语义拆段，并同步 full 349 / unit 281 实测数与 `--outer smart` 示例。

### 验证

- `node --check client.js` 退出码 0；`node scripts/run-tests.mjs --unit` 281 tests / 281 pass / 0 fail；`DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs`（full）349 tests / 349 pass / 0 fail；`git diff --check` 退出码 0；版本三处一致 `2.10.2`。

---

## 2.10.1

修复版本（`2.10.0` → `2.10.1`，2026-11-28）：修复上游遗留的 FX3-5 版本一致性测试陈旧断言，按语义 patch 递增。

### 修复

- **FX3-5 版本字面量同步**：把 FX3-5 的版本字面量从 `2.9.0` 同步到 `2.10.1`（含正则转义形式），恢复版本三处一致门禁；不改动测试断言逻辑。

### 变更

- **公共 npm 发布配置与市场 npm-first 条目**：`package.json` 改为无 scope 公共包（`dsh-smart-provider`、`publishConfig.access=public`、`files` 白名单与 `prepublishOnly`），新增 GitHub Actions OIDC trusted publishing 发布流程（`.github/workflows/release.yml`，`--provenance`），市场条目移除 `tarball` 字段改为 npm-first；版本号与版本三处一致门禁不变。

### 验证

- `node --check client.js` 退出码 0；`node scripts/run-tests.mjs`（full）349 tests / 349 pass / 0 fail；`git diff --check` 退出码 0；版本三处一致 `2.10.1`。

---

## 2.10.0（2026-11-28）

### 变更

- **虚拟模型 / 思考强度规格反转（2026-11-27，历史版本说明）**：旧设计稿「3 模型档 × 3 强度 = 9 组合 id / 否决第 4 模型档与 auto 强度 / 中文只放自由文本不进 locale」的定稿结论曾被规格反转取代；当前产品口径见 `SPEC-2026-11-27-smart-provider.md` §0：虚拟目录只列单一 `smart` 模型（provider `smart`），旧四类目标退为 `ranking.strategy` 偏向，链路只编辑/保存 `chains.smart`。思考强度保留 `auto` 默认 + 关闭 `off` / 低 `low` / 中 `medium` / 高 `high` / 极高 `max` 六档，`defaultEffort` 独立选择、不进模型目录，历史 `<model>/<effort>` 组合 id 仅供内部解析与兼容。强度名走 `virtualEffort.*` 七语 i18n（zh/en/de/es/fr/pt/ru），模型名走 `virtualModel.smart`；旧 `virtualModel` 别名键仅兼容保留。宿主会话默认 `provider: smart` / `model: smart`，`smart/auto` 不是 profile 值。

---

## 2.9.0

功能版本（`2.8.1` → `2.9.0`，2026-11-27）：设置页新增模型定位只读展示，置顶任务识别四档规则与逐台真实定位表（Host @Remote modelPositions，读不到标未确认）；按语义化版本 minor 递增。

### 新增

- **模型定位只读展示**：设置页置顶展示任务识别四档规则与逐台真实定位表（@Remote modelPositions，读不到标未确认）。
- **发布到插件市场章节**：README 在「兼容性与分类」之后补充社区市场上架入口与条目格式、安装来源优先级、可选 `tarball` / `icon` 约束，以及官方 format-1 索引与社区市场的区别（只写机制与操作步骤，不代表已完成上架）。
- **`RELEASE.md` 发布指南**：说明 GitHub Release 与 `.tgz` 预构建包制作、awesome-dsh-plugin PR 步骤、CI 强制项清单和上架后验收要点。
- **市场条目草稿**：新增 `marketplace/pengtang1024__dsh-smart-provider.yml`，按社区市场 YAML 格式填写 `url` / `name` / `category: model` / 中英单句描述；`icon` 因仓库仅有 SVG（非位图）暂不填，`tarball` 保持注释——v2.8.1 Release 已发布但尚无 `.tgz` 附件，待附件上传后再填。
- **实际发布**：市场条目 PR 已提交到 awesome-dsh-plugin [#19362](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19362)，待审核收录。

---

## 2.8.1

修复版本（`2.8.0` → `2.8.1`，2026-11-27）：修复第二次打开设置页空白；按语义化版本 patch 递增。

### 修复

- **第二次打开设置页空白**：删除 AccountsTab 内 12 行重复的一键预设按钮块，消除未定义 `choices`/`strategy` 引发的 ReferenceError 与 `settings.section` slot 永久 abdicate。

### 验证

- `node --check client.js` 退出码 0；`node scripts/run-tests.mjs`（full）；`npm run test:unit`；独立验收 PASS。

---

## 2.8.0

功能版本（`2.7.0` → `2.8.0`，2026-11-27）：本轮把虚拟模型收敛为组合式档位 id；按语义化版本 minor 递增。

### 新增

- **组合式虚拟档位 id**：模型档 `auto` / `cost` / `balanced` × 强度 `off` / `medium` / `high`，全笛卡尔积 9 个 id，一次选择即完成模型档 + 思考强度。强度 id 采用宿主 `ReasoningEffortId` 规范值，中文展示走 `listModels.name` 自由文本、不进本地化字典；按首跳能力收缩，不支持不伪造不 clamp。

### 变更

- **虚拟模型目录不再随 chains 生成 `Smart/xxx`**：注册面不变（单 smart adapter），schema 12 key 不变，6 策略 / 8 预设顺序不变。

### 修复

- **off 哨兵缝隙**：`off` / `none` 都判为关，新增 off→general 断言。
- **compaction fixture 同步 9 组合 id**。

### 验证

- `node --check client.js` 退出码 0。
- `node scripts/run-tests.mjs` 退出码 0，full **331/331** 全绿、fail 0；unit **269/269** 全绿、fail 0（实施与独立验收均已跑）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.8.0`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.7.0

功能版本（`2.6.2` → `2.7.0`，2026-11-26）：设置页视觉精修与本地化 star 引导，并在 rebase 后恢复 v2.6.2 的 HIG 交互、修复账号健康表资费列错位；按语义化版本 minor 递增。

### 新增

- **设置页本地化 star 引导**：zh / en 内联字典补齐 star 文案，并在版本行整合唯一一个 `⭐ Star on GitHub` CTA（`target="_blank"` + `rel="noopener noreferrer"`）。
- **README 与七语 DETAIL 文档 star 支持段**：README 与 7 语 `DETAIL.*.md` 按各自语言补上 star 支持说明。

### 变更

- **设置页视觉精修**：tab 品牌下划线、卡片阴影、分区标题、未保存徽章、空态虚线、表头底色、中性状态徽标、focus-visible 反馈等视觉细节，全部仅使用 `--dsw-alias-*` token，不改任何配置语义与计费判据。

### 修复

- **恢复被 rebase 挤掉的 v2.6.2 HIG 交互**：Top10 折叠、健康表摘要 + 折叠明细、`hasLatency` 自适应列。
- **账号健康表错位与资费列**：修复账号健康表 4 表头 vs 8 单元格错位与 FX3-3 资费列显示。
- **版本号三处一致**：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.7.0`。

### 验证

- `node --check client.js` 退出码 0。
- `node scripts/run-tests.mjs` 退出码 0，full **324/324** 全绿、fail 0（24 个测试文件，`FX3-5` 版本一致性用例同步为 2.7.0）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.7.0`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.6.2

修复版本（`2.6.1` → `2.6.2`）：补齐本地化一致性并诚实说明桌面壳语言限制，纯修复与文档收口，代码路径、配置语义与计费判据零改动；按语义化版本 patch 递增。

### 修复

- **裸 key 修复（内容层 P0）**：补回 7 语字典此前遗漏的 18 个被引用 key（`tab.*` / `ranking.w.*` / `cost.col.*` / `health.freeMeasured*`），设置页不再显示英文裸 key；新增运行时求值 + 静态调用点扫描的覆盖门禁，防止后续新增调用点漏译。
- **双美元符号修复**：`zh` 的 `cost.overviewLine` 改为普通 `{total}` 占位，不再用 `${total}` 把调用方已带的 `$` 翻倍；七语占位符一致性纳入门禁。
- **本地化 JSON 与 client 对齐**：de / pt / ru 的 `nav` 改为 client.js 内联字典的实际值（以 client 为准）；de / es / fr / pt / ru 补齐 `costPill` 块（20 顶层键 + `pos` 三槽 = 22 键），与 zh / en 结构一致。
- **文档一致性**：`docs/DETAIL.en.md` 中 P1 账号择优 / P2 两层路由由「默认关闭」改正为「默认启用（中立等权、可显式关闭）」，与 README 和中文 DETAIL 一致；README 注意事项补充桌面壳 locale preference 恒 `null` 的诚实说明（语言跟随系统 / 浏览器设置，宿主是否可指定语言待验证，不做 hack）。

### 验证

- 独立复验：unit ≥266、full ≥324 全绿，fail 0、退出码 0。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.6.2`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.6.1

文档版本（`2.6.0` → `2.6.1`）：只补兼容性声明与文档分类口径，代码路径、配置语义与计费判据零改动；按语义化版本 patch 递增。

### 变更

- **补充 `engines.dsh/node` 兼容性声明**：`package.json` 新增 `engines`：`node ">=20"`、`dsh ">=0.2.0-rc.2 <0.4.0-0"`（含 rc 预发布，覆盖当前运行时 `0.2.2-rc.5`）。不改 `peerDependencies`，不臆造 `dsh.compatibility` / `dsh.category` 等宿主不读的字段。
- **文档分类口径**：README 新增「兼容性与分类」小节，说明支持版本范围；分类归属由外部注册表（如 `awesome-dsh-plugin`）的 YAML 决定，建议 `category: model`（模型与账号接入），本包 `keywords` 已承载中英文关键词。

### 验证

- 回归：unit ≥262、full ≥320 全绿，fail 0、退出码 0；`node --check client.js` 退出码 0。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.6.1`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.6.0

功能版本（`2.5.1` → `2.6.0`）：本轮补齐设置页文案的本地化内容，让界面**自动跟随当前 DSH 语言**，无需用户选择。机制层零改动——沿用 `ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`：切换 DSH 语言时 `t()` 实时读当前 active locale，缺译文或缺失语言（如 ja）自动回退 en，绝不显示裸 key，不提供、也不需要任何语言选择器。按语义化版本 minor 递增。

### 新增

- **七语设置文案**：zh / en / de / es / fr / pt / ru 内联同一 248 活跃 key 键集，逐个对应；此前只有 zh / en 有真实设置文案，de / es / fr / pt / ru 全量补齐。43 个死 key 全语种删除，只保留源码实际使用的活跃键。
- **四个原裸显 key 已本地化**：`cost.estimated` / `cost.records` / `cost.savings` / `field.model` 七语齐全，不再直接显示英文原文。
- **costPill 文案保留**：`test/free-ui-chain.test.mjs` 读取的 costPill 键（22 个）全语种齐全，位置/刷新/清理说明同步本地化。
- **日语回退 en**：ja 不注册字典，走 Host 的 en 回退链，符合「自动跟随、缺语回退」边界。

### 验证

- 独立复验（运行时求值为准）：七语字典 `Object.keys` 均 248、键集一一对应（miss=0 / extra=0）、4 个新 key 与 costPill 22 键全语齐全。`node --check client.js` 退出码 0。
- 回归：unit ≥262、full ≥320 全绿，fail 0、退出码 0。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.6.0`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.5.1

修复版本（`2.5.0` → `2.5.1`）：用户升级 2.5.0 后反馈的 checked 状态与连续写入三处缺陷全部修复。只修这三点，不引入新功能，也不改变任何既有配置语义、读写通道或计费判据；按语义化版本 patch 递增。

### 修复

- **P1 勾选 costPill 后 checked 不翻转**：设置页 `SmartSettingsSection` 此前只靠 CostPill slot 内部订阅刷新 pill，父组件不重渲染，勾选后「对话页消耗显示」的 checked 与摘要仍是旧快照。现在父组件订阅 `form.subscribe`，每次 `mutate` 触发重渲染并从当前快照重读；卸载时取消订阅。
- **P2 连续写入撞 settings-conflict**：`mutate` 的 revision fence 此前取父渲染时冻结的 revision；同一轮连续两笔写入时第一笔已推高 revision，第二笔被旧 fence 拒绝。现在每次 `mutate` 调用前现读 `form.getSnapshot().revision` 作为 fence；revision=0 的补偿语义保持不变。
- **边缘：遗留顶层 probeEnabled 显示与执行分叉**：schema 中不存在顶层 `probeEnabled`，但旧配置可能残留。现在 `RankingForm` 只在 `ranking.probeEnabled` 未设置时用顶层值作展示兜底（只读，不复制进 ranking），保存由 `AccountsTab.withOnDefaults` 把同一个 `!== false` 判据物化进 `ranking.probeEnabled`，让勾选与执行路径走同一读写口径。

### 验证（task-66 独立复验，2026-11-26 实测）

- 用户反馈的检查项：勾选 costPill 后 checked 与摘要即时翻转（旧用例 checkboxAfterLocalSetNotice=false → 现为 PASS=true）；父冻结 revision=3、host=4 时第二笔 `mutate` 成功（旧 mutateOk=false → 现为 true）；遗留顶层 `probeEnabled=false` 时勾选显示与执行路径一致（旧 PASS=false → 现为 true）。
- 回归：unit **262/262**、full **320/320**，均 fail 0、退出码 0；本轮修复改动仅 `client.js`（`baeaf32`）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.5.1`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

---

## 2.5.0

功能版本（`2.4.1` → `2.5.0`）：设置页三个 Tab 的视觉精简，以及版本号行的 GitHub star 入口。按语义化版本 minor 递增。只调整信息层级与入口，不改变任何既有配置语义、读写通道或计费判据；没有实测依据的结论仍不写成事实。

### 变更

- **设置页三 Tab 视觉精简（Apple HIG 风格）**：总览把配置事实与健康摘要并入同一张 hero（一行事实 + 一行可点击健康摘要），不再让独立事实 KV 卡与提示行各占一屏；已识别模型、诊断等长信息收进可展开区，预设按钮只在总览保留一处（账号卡不再重复）。「花费与健康」把逐笔明细 / 趋势 / 按模型 / 节省账本收进「详细数据」折叠，首屏只留总花费、笔数、节省与健康摘要；明细首屏展示 Top 10，其余与分页一起展开。账号健康面板的两张表（账号 / 路由）改为「摘要行 + details 明细」，异常时默认展开，不让冷却或降级状态藏起来；链路类信息按首组展开组织。所有折叠只改变信息层级，原字段、状态分家、诊断可得性与 FX3-3 资费证据链保持不变。
- **版本号行新增 GitHub star 链接**：总览 hero 的版本号后展示唯一一个 `⭐ Star on GitHub` 链接，指向 `https://github.com/pengtang1024/dsh-smart-provider`，`target="_blank"` + `rel="noopener noreferrer"` 安全打开；中英文文案均已补齐。

### 验证（2026-11-26 实测）

- 独立复验（收口前、未 push 的 `c4feb87` + `942e780`）：工作区干净，`node --check client.js` 退出码 0；unit **262/262**、full **320/320**，均 fail 0、退出码 0。
- 源码断言：star 链接全文件仅 1 处且 href / target / rel 正确；hero 内无独立事实 KV 卡；预设按钮只在总览一处；CostPill 设置卡为摘要行 + details；健康两表为摘要 + details，`strongestFreeTag` / 两处 `health.billing` 资费列 / `availProjection` 均在 `AccountHealthPanel` 内；逐笔明细首屏 Top 10 + details；`health.billingHint` 仅 1 处；`cost.freePaid` 0 处。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.5.0`（`test/free-ui-chain.test.mjs` 的 FX3-5 同步更新）。

## 2.4.1

修复版本（`2.4.0` → `2.4.1`）。用户重启 2.4.0 后反馈三处缺陷，本版全部是修复，不引入新功能。

### 修复

- **自动探测复选框显示与行为分叉**：账号/择优卡的「新模型自动探测」复选框此前用 truthy 读值，未配置时显示关闭，而执行路径按 `probeEnabled !== false` 视作开启；用户看到「关」却在后台探测。现在复选框也按 `c.probeEnabled !== false` 渲染，只有显式保存 `false` 才取消勾选，显示与实际执行口径一致。
- **CUSTOM_PROVIDERS 重复声明导致 HMR 杀死整个客户端模块**：生成脚本插入的 `const CUSTOM_PROVIDERS` / `const CUSTOM_MODELS` 位于浏览器模块顶层，DSH 热更新重新求值模块时触发 `Identifier ... has already been declared`，设置页与对话页 pill 的整个插件命名空间一起消失。现在候选声明移入 `window.__ModuleLoader__.load({ factory })` 作用域，HMR 重估不再与旧声明冲突，生成器仍以标记块为唯一插入锚点。
- **设置页缺 pill 开关且默认位置与 slot 名不匹配**：`costPillEnabled` / `costPillPosition` / `costPillRefreshMs` 虽在 schema 中存在，设置页却没有控件，新手找不到开启入口；README 曾写默认 `input.right`，实际 schema 与 Host slot 名是 `conversation.input.right`。现在总览首屏新增「对话页消耗显示」卡片，三个控件都经 `form.mutate` 即时写回；默认位置统一为 `conversation.input.right`，并与三个真实对话插槽名逐字一致。

### 验证（2026-11-26 实测）

- 独立复验（修复后、版本收口前）：`env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit`：**17 个测试文件 / 262 条，pass 262 / fail 0，退出码 0**；`DSH_NODE_EXECUTABLE='/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT' node scripts/run-tests.mjs`：**24 个测试文件 / 320 条，pass 320 / fail 0，退出码 0**。
- 源码断言：探测复选框 `checked: c.probeEnabled !== false`；`CUSTOM_PROVIDERS` 仅出现在 factory 内；总览首屏挂载 `CostPillSettingsCard`，三个 costPill 控件均调用 `mutate`，默认位置 `conversation.input.right` 在 schema 与 slot 列表中一致。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.4.1`。

## 2.4.0

本轮为 RC1 收口版本，由 `2.3.1` 升级到 `2.4.0`（含新功能，按语义化版本 minor 递增）：一部分是 2.3.x 免费判据遗留的三处串标 / 假免费修复，另一部分是新增的对话页可配置预估总额 pill。未实现的能力（例如让 probe 在所有路由上都能给出确定结论）不在本版承诺内。

### 修复（免费标签链路）

- **跨 provider 串标：`workbuddy/hy4flash-free` 显示 `已确认免费`**：`availabilityStatus()` 曾按裸 modelId 取「全 provider 最强」的免费标签，于是 `x-opencode-free/hy4-flash-free` 那条真实零价声明被安到了 workbuddy 的同名模型上。现在 Host 侧逐 `(provider, modelId)` 元组投影，顶层仍保留全 provider 最强标签供老客户端读取；客户端 `strongestFreeTag()` 按元组查 `providers[provider]`，只在当前元组内取最强档，老 Profile 没有 providers 映射时仍走顶层标签的兼容分支。弱信号不会被别人的实测证据抬成「已确认免费」。
- **`unavailable` 声明模型的零价行进入免费证据**：注册表中标为 `status: unavailable` 的条目（促销 badge id `hy4-flash-free-trial-202611`、顶层搜索插件 `web-search-free` 等，不是可调用的模型）此前会被生成成零价声明行，让判据误报 `measured` 免费。现在默认价格表 `lib/pricing.json` 只保留确有可用调用的声明免费模型（`hy4-flash-free` / `hy4flash-free`），生成侧与回归测试共同拦截 `unavailable` 重新入库；这些名字仍可保留「可能免费（未实测）」的弱信号，但不算价格表实测声明。
- **「已确认免费」不说明证据来源**：实测档标签现在按 `freeSignal.source` 加一句短后缀 —— 价格表声明 `已确认免费·价格表`、探测 `已确认免费·探测`、账本 `已确认免费·账单`；未知来源回落到基础文案 `已确认免费`。`weak` / `declared` / `none` 三档文案不变，不把价格表声明伪装成调用实测。

### 新增（对话页预估总额 pill）

- **可配置挂载点**：`costPillEnabled: false`（默认关闭，只有显式 `true` 才显示）、`costPillPosition: 'input.right'`（默认；另可选 `conversation.session.header.utilities` 会话标题栏工具区、`conversation.input.dock` 输入框上方条目；非法值回落默认档）、`costPillRefreshMs: 60000`（默认 60 秒，最小 1000 毫秒）。三个键都是 volatile，设置页改完即时生效、无需重启。pill 读 `@Remote` 的 `statsSince()` 真账汇总，显示两位小数美元金额与当前统计起点；`clearStats()` 用于「从现在重新统计」。
- **手动刷新常驻，定时监控默认关**：「立即刷新」按钮一直在；定时刷新只在显式配置了刷新间隔后运行，页面不可见时暂停（`visibilitychange` 清掉定时器并中止在途请求，回到前台再续），卸载时清理，避免后台空转与定时器泄漏。读取失败显示错误行，不拿估算占位冒充真账。
- **清理只写统计起点，不删账本**：「从现在重新统计」先二次确认，确认后 `clearStats()` 只在 `stats-state.json` 写新的 `since` / `clearedAt`，`cost.jsonl` 逐字节不变；随之显示的累计金额从新起点重新计数，历史账本与健康证据不受影响。这不是「清空账本」，也没有回滚或删除能力。

### 验证（2026-11-26 实测，含文档收口前的一次预期红）

写本段之前两套门禁各有一条 **预期失败**：`FX3-5` 校验版本号三处一致，而本文档尚无 `## 2.4.0` 标题（`package.json` / `client.js` 已是 2.4.0）。文档补齐后复跑已全绿：

- `env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit`：**17 个测试文件 / 260 条，pass 260 / fail 0，退出码 0**（补文档前 259/1，唯一 fail 是 FX3-5）。
- `DSH_NODE_EXECUTABLE='/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT' node scripts/run-tests.mjs`：**24 个测试文件 / 318 条，pass 318 / fail 0，退出码 0**（补文档前 317/1，同一条 FX3-5）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.4.0`。

## 2.3.1

修复版本（`2.3.0` → `2.3.1`）。用户反馈「重启没变化 / UI 没改完」：2.3.0 已承诺的免费链路只接了一半 —— Host 的实测/声明免费标签在 UI 合并时被丢掉、账号倍率没进入三处判据、健康面板没有资费列、价格倍率输入框埋在两层折叠里。本版把这些已承诺但未接通的链路补完，不是新能力、没有新增配置字段；健康面板「资费」列只是接通既有声明，属修复非 feat。

### 修复

- **免费标签在双源合并处丢失**：`availProjection` 合并现在透传 Host 行的 `freeSignal` 标签（账本源无标签，不能覆盖 Host 证据），实测 / 声明信号才能到达下游判据与面板。
- **账号倍率 / costModel 未进判据**：概览候选、账号「只看免费」筛选、自动探测三处统一使用同一份账号声明与 Host 标签；倍率输入框移到账号卡顶层可见处，仍是单一输入点（写回 ranking 嵌套字段）。
- **健康面板接通资费列与端到端门禁**：账号 / 路由两张表都展示来自 `availProjection` 的 `freeSignal` 最强档；新增 `test/free-ui-chain.test.mjs`，从源码断言合并透传、三处调用实参、表头与倍率输入位置，并纳入 `--unit` 白名单。
- **文档口径补齐**：README / `docs/DETAIL.md` / `docs/DETAIL.en.md` 明确免费标签分实测 / 声明 / 未实测三档、账号倍率 0 属声明级且可被实测付费证据推翻；probe 71/71 `unknown` 仍是【待验证】根因，不宣称探测已能下结论。

### 验证（2026-11-26 实测）

- `env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit`：两轮均退出码 0、fail 0（轮次与断言数以实测输出为准）。
- `DSH_NODE_EXECUTABLE='/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT' node scripts/run-tests.mjs`：两轮均退出码 0、fail 0（轮次与断言数以实测输出为准）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.3.1`。

## 2.3.0

本轮为免费判据统一版本，由 `2.2.0` 升级到 `2.3.0`（新增设置页价格倍率编辑与 Host/浏览器一致性门禁，按语义化版本 minor 递增）。用户口径「名字带 free 或者倍率为 0 的可以默认认为免费」被裁决为弱信号 / 用户声明默认值，不是硬证据。

### 修复

- **免费判据两份实现会漂移**：Host `lib/free-policy.js` 与 `client.js` 内联镜像共用规则版本 `free-signal-v1` 与 24 条固定向量，但此前没有自动比对。现在 `test/free-policy.test.mjs` 在纯 Node 下抽取浏览器内联 `freeSignal` 与向量表，逐例比对 free + level（evidence / source 文案允许不同），并额外覆盖 NaN / Infinity / 字符串零 / unknown probe / 正价推翻等对抗输入；该套件已加入 `--unit` 白名单。
- **`probeReader` 是惰性闭包却按实例调用**：`lib/remote.js` 的 `projectFreeSignal` 曾把 `() => adapter?.probe` 当 probe 实例，对闭包直接 `.peek?.()`，导致实测 verdict 永远进不了 `availabilityStatus.freeSignal`。现在先解包 `probeReader?.()?.peek?.()`；行为级门禁从源码抽取该函数、注入惰性闭包验证 free / metered / 无 probe 三种结论（由 free-host 修复并验证）。
- **client strict codec 与 Host 投影可能静默脱钩**：新增逐字段门禁，确认 `AVAIL_STATUS_SCHEMA` 行只声明 `health/tier/confidence/freeSignal`，`freeSignalCodec` 恰好是 `{free,level,source}.nullable()` 且为必填键；Host `projectFreeSignal` 仅返回三字段，`evidence` 不上线。

### 新增

- **设置页价格倍率可直接编辑**：账号行的「价格倍率」可填 `0`（声明免费）、`0.8`（八折）等，留空 / 非法值回落到 1；中英文文案与 README 已同步说明「默认免费（未实测）」口径。
- **免费/资费文档口径同步**：README / `docs/DETAIL.md` / `docs/DETAIL.en.md` 写明名字含 free 或倍率 0 只是弱信号（可被真实付费证据推翻），`unknown` 不阻断弱信号、估算零价不算证据；probe 现状只说「根因待验证」，不下定论。

### 迁移与注意

- **弱信号不写 L1 billingTier=FREE**：`weak` / `declared` 只用于候选收录、筛选、排序代理与显示「可能免费（未实测）」；probe `metered`、正成本账本、付费 `billingSource`、真实正价都会推翻它。
- **`priceMultiplier=0` 只认有限数值 0**：字符串 `'0'` / `null` / 负数 / `NaN` / `Infinity` 都不是零价声明。

### 验证（2026-11-26 实测）

- `env -u DSH_NODE_EXECUTABLE node --test test/free-policy.test.mjs`：**37 条 / pass 37 / fail 0，退出码 0**（含镜像一致性 3 条新增用例）。
- `env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit`：**15 个测试文件 / 244 条，pass 244 / fail 0，退出码 0**。
- `DSH_NODE_EXECUTABLE='/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT' node scripts/run-tests.mjs`：**20 个测试文件 / 291 条，pass 291 / fail 0，退出码 0**。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.3.0`。

## 2.2.0

本轮为设置页重构 + Host 韧性修复版本，由 `2.1.0` 升级到 `2.2.0`（含新增功能，按语义化版本 minor 递增）。九个提交覆盖三个方向：设置页从四 Tab 合并到三 Tab 并修复一批「看起来保存成功了其实没有」的问题，Host 侧自动链路发现 / 热更新 / 自建路由生成的韧性修复，以及探测缓存与成本趋势口径的修正。

### 修复

- **保存账号会静默把 `ranking.enabled` 写成 `false`（连带关掉择优）**：账号卡保存时无条件构造整块 `ranking` 并写回，块一旦出现，Host 读的是 `enabled === true` —— 用户只是加个账号，择优就被关掉且界面不说。现在只有用户真的改过 `ranking` / `routing` 才写该键（指纹比对），且写之前把默认值为「开」的开关物化（`withOnDefaults`：`enabled`、`routing.enabled` 未显式关就写 `true`）。「加个账号」不再顺手改择优配置。
- **开关默认值显示与 Host 相反**：界面把缺省当作「关」，Host 把缺省当作「开」，同一份配置两边读法相反。现在界面与 Host 同口径读缺省。
- **一键预设不写 `routing.strategy`**：点预设只改了权重，策略字段仍为空，Host 回落到默认值，界面显示的策略与真正生效的策略不是同一个。现在预设同时写 `strategy` 并立即回显该预设权重；`balanced` 的权重与 Host 的 `BALANCED_WEIGHTS`（四因子 .25）对齐，不再各写一套。
- **英文界面保存失败显示绿色**：失败态用了成功色常量，英文文案路径下尤其明显。现在失败一律走错误色，与中文一致。
- **保存静默丢弃不完整行**：账号行缺 `provider`（只有名字）或缺 `id`（只有 provider）时，旧实现把它 `filter` 掉、仍提示「已保存」，用户输入凭空消失。现在这种行被标红并拦住整次保存，提示缺什么；确实不想填的空行需要用户自己删。
- **`costDetail` 降级形状违反 strict codec，成本面板永久加载**：`lib/remote.js` 的 catch 路径手写了一个降级对象，缺 `savings.priceSource` / `savings.note`，客户端 strict schema 解析失败 → 整个成本区块停在 loading。现在降级形状抽成冻结常量 `EMPTY_COST_DETAIL`（`total` / `offset` / `limit` / `rows` / `timeline` / `byModel` / `savings{estimated,priceSource,note,models}`），由测试按 schema 逐字段守。
- **成本行 6 个延迟字段被客户端 codec 丢弃**：strict codec 没列 `started_at` / `first_token_at` / `finished_at` / `ttft_ms` / `duration_ms` / `tokens_per_second`，Host 明明返回了、过线即被剥掉，成本明细的 ttft / tok/s 两列永远是空的。现在 6 个字段都在 schema 里。
- **探针 `unknown` 永不缓存，每次开设置页都真打上游**：未命中缓存的 unknown 结论写不进缓存，设置页每挂载一次就发一轮 1 token 探测。现在 unknown 走短 TTL（`DEFAULT_UNKNOWN_TTL_MS` = 10 分钟，与 free/metered 的长 TTL 分开），TTL 内不再重复打上游。
- **自动链路发现被单个无适配器 provider 整轮中止**（日志实证）：`listModels` 对 `trae-enterprise` / `qoder-global` / `workbuddy-global` / `trae-global` 抛 `no adapter registered for provider X`，旧实现一个 provider 抛错就整轮中止，`auto` 链直接空。现在逐 provider 容错（抽成可导出的纯函数 `collectProviderRoutes()`：失败即跳过并计数、`continue`），循环外无条件写 `adapter.routes` 并 reconfigure，收尾打一条汇总（成功 N / 跳过 M，跳过清单截断 8 个），只有**全部**失败才 warn。
- **自建路由生成器在已有同名 provider 时 `DUPLICATE_KEY` 崩溃且写前不校验**：现在生成是幂等的（同名 provider 复用而不是再插一条），写入前先校验目标文件可解析、结构合法，失败则不落盘。
- **成本趋势按 UTC 日切桶**：时间线用 `ts.slice(0,10)` 按 UTC 切日，东八区用户在 00:00–08:00 的花费被算到前一天。现在 `localDayOf()` 按**本地自然日**分桶（offset 可注入；逐时刻取 offset，DST 行不会错位）。
- **水合同毫秒竞态**：`lib/health-persistence.js` 的账号层用 `>` 比较时间戳、路由层与探测层用 `>=`，同一毫秒内重放会覆盖实时证据。现在统一抽出 `liveWins()`：平局判给实时证据。
- **`gen-custom-routes` 替换 `chains` 时丢 `ranking` 兄弟键**：写入 `chains` 时整体重建配置对象，把同级的 `ranking` 一起冲掉。现在只替换自己负责的键，兄弟键原样保留。

### 新增

- **设置页四 Tab → 三 Tab**：原「切换链」与「账号池 + 择优」合并进**路由设置**（两张卡各自保留自己的保存按钮与语义），与**总览**、**花费与健康**一起构成 `总览 / 路由设置 / 花费与健康`。`locale` 的 zh / en 文案同步；三 Tab 的 id 为 `overview` / `routing` / `cost`。
- **首屏主操作上移**：「看完状态 → 选一个策略」在总览首屏即可完成，不必先滚到账号卡；总览上的花费入口一键跳到「花费与健康」。
- **保存按钮常驻可见 + 未保存标记 + 切 Tab 保护**：两张卡都在卡片头放保存入口（不展开任何折叠区也看得见），草稿与打开时快照有差异时显示「未保存」，切 Tab 前二次确认（「切换（丢弃修改）」/「留在本页」），不静默丢改动。
- **删除二次确认**：删除链路组 / 单个跳次 / 账号，第一次点变成确认按钮，3 秒不确认自动回退，不再单击即删。
- **加载 / 空 / 错三态分家**：加载中、真的没有数据、通道出错三种状态各有各的文案与颜色，不再用空表冒充「没有数据」。
- **诊断折叠**：`form` / `state` / 代码这类内部串收进默认折叠的「诊断」，只在失败时默认展开，正常界面不再被内部细节淹没。
- **成本概览 + ttft / tok-s 两列**：「花费与健康」先给概览（总花费 / 笔数 / 免费·付费·失败 / 按 provider），再给逐笔明细，明细列为 时间 / 模型 / tokens / ttft / tok/s / 花费 / 状态；缺值显示 `—`，不当 0。
- **账号计费与等级字段可编辑，且保留未知字段**：`speedTier` / `priceTier` / `costModel` / `quotaCost` / `priority` 在账号行内直接可改（取值来自 `lib/ranking.js` 的 `ACCOUNT_RANKING_FIELDS`，与 Host 同源）；保存时按 Host 默认值补全，`quotaCost` 只在 `costModel=subscription` 时才写；整行以展开方式重建，**用户手写的、模版里没有的字段不会被丢掉**。
- **`credentialRef` 可输入**：账号行里能填凭据引用名（只写引用，不写明文 key）；留空则不写该键，表示用 DSH 已登录的账号。
- **模型选择器支持搜索 / 只选免费 / 全选**：每个账号的模型列表可按关键字过滤、只看免费档、一键全选/全不选，不必在长列表里翻。
- **清空自定义链路**：路由设置提供「清空自定义链路」，二次确认后写 `chains: {}`（**不是** `undefined`——不赌 `set` 对 undefined 的语义；Host 侧 `{}` 会归一到默认空 `auto` 链并走自动发现），只有写入成功才提示已清空。
- **实测 ttft 接入账号择优**：`lib/account-pool.js` / `lib/adapter.js` 把账本里按 `account_id` 归集的实测延迟（`ttft_ms` / `tokens_per_second`）作为速度证据 `speedEvidence` 传给评分，取值顺序为「实测 → `speedTier` → 中性 0.5」；没有证据时评分与旧版逐字节一致。
- **热更新覆盖面补全**：volatile 热更新键从 `chains` / `accounts` / `ranking` 扩到 `health`、顶层 `routing` 与 `costEnabled` / `costDir` / `costBatchSize` / `costFlushIntervalMs`。`health` 变更保留既有 registry 引用、只换选项（opt-out 仍由 `buildHealthDeps` 唯一解析）；`cost*` 重建 `CostMeter` 并把 adapter / reader / remote 重指到新实例（旧 meter 关闭）。
- **`positionOverrides` 缺省回退随包模板**：用户文件优先，缺失或为空时回退到随包 `registry/position-overrides.yaml`（与 `registry-lib.mjs` 的 custom-routes 口径一致），两者都空才是 `{}`。

### 迁移与注意

- **老账本不迁移**：成本趋势改为按本地自然日分桶后，历史行仍按**读时的本地时区**重新分桶，不做数据迁移、不重写 `cost.jsonl`。
- **未知 verdict 缓存 10 分钟**：`probe-cache` 里 `unknown` 结论的 TTL 是 10 分钟（`DEFAULT_UNKNOWN_TTL_MS`），到期后才会重新探测；期间上游恢复也不会立刻反映到「可能免费」分区。
- **清空链路写的是 `{}`**：若你手工把 `chains` 写成 `null` / `undefined`，Host 同样归一到默认空链；两者等价，但界面产生的是 `{}`。
- **未配置 `health` / `routing` / `cost*` 时行为与日志逐字不变**：热更新扩面只影响「改了这些键」的路径。

### 验证（2026-11-26 实测）

- 全量门禁 `DSH_NODE_EXECUTABLE="/Applications/DSH NEXT.app/Contents/MacOS/DSH NEXT" node scripts/run-tests.mjs`：**19 个测试文件 / 254 条测试，pass 254 / fail 0，退出码 0**。
- 纯逻辑子集 `env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit`：**14 个测试文件 / 207 条测试，pass 207 / fail 0，退出码 0**。
- `node --check client.js`：退出码 0。
- 相对 2.1.0 记录的 233 / 197 条，两套门禁分别增加 21 / 10 条断言（新增覆盖：`costDetail` strict schema 形状与 catch 路径、本地日分桶、水合同毫秒平局、探针 unknown 短 TTL、自建路由生成幂等与写前校验、实测 ttft 择优）。
- `test/probe.test.mjs` 的 TTL 用例改为**注入时钟**推进过期（原写法用 5ms 真实 TTL 卡「刚写完还算新鲜」，与 `appendFile` 落盘排队竞速，并发负载下 25 次跑出现过 2 次假红）。断言一条没删、语义未放宽，过期靠推进 `Date.now` 而不是睡眠。稳定性证明：`--unit` **连跑 10 次全部 exit 0**（每次 207/207）、全量 **连跑 3 次全部 exit 0**（每次 254/254）。
- 版本号三处一致：`package.json` / `client.js` 的 `PLUGIN_VERSION` / 本文档均为 `2.2.0`。

## 2.1.0

本轮为合并基线版本，由 `2.0.0` 升级到 `2.1.0`（含新增功能，按语义化版本 minor 递增）：合并远端 1.x 健康管理等提交（任务单记 12 个，`fetch` 后实测为 28 个，远端 `master` 由 `4e0f79d` 前进到 `bcad446`）+ 工程标准补齐完整基线。两侧内容逐文件合并保留，未丢弃任何一方：

- **远端 1.x 工作（1.1.0 / 1.2.0 / 1.2.1 / 1.3.0 及后续健康 converge 提交）**：延迟度量六字段与实测速度因子、冷启动健康水合、tier 诊断可行动化、query-cost 报表两段、`positionOverrides` 双形态、健康单一分类法与 parity guard、冷却权限收敛、`@Remote` 账号健康面板、真实账号数显示等全部功能 / 文档 / 测试；新增 `lib/health-persistence.js`、`lib/health-snapshot.js`、`lib/health-taxonomy.js`、`lib/pricing.example.json`、`scripts/run-tests.mjs` 与 18 个测试套件。
- **本地 v2.0.0 工程标准**：签名 tag、Wiki 文档、安全配置（SECURITY / dependabot / CODEOWNERS）、Git Flow 分支模型、7 语言本地化（`zh` / `en` / `es` / `fr` / `de` / `ru` / `pt`，无 `ja`）、star 提示、CHANGELOG 2.0.0 段、多语详情页与 README 七语切换行。
- **冲突修复**：`test/health.test.mjs` 中远端测试对 `/home/pt` 用户目录的硬编码假设改为按 `homedir()` 动态校验（原始断言在用户为 `pt` 的机器上必然失败，已在 `origin/master` 原始 worktree 上独立复现）。

**版本变更**：`2.0.0 → 2.1.0`。验证：全量 `node --check` 45/45、7 语 locale 解析与键一一对应、全量测试 233/233 通过（退出码 0）。

## 2.0.0

本轮为工程标准补齐版本，由 `1.0.0` 升级到 `2.0.0`。一次性补齐以下六项工程标准：

1. **签名 tag**：配置 SSH 签名（`gpg.format=ssh`、`user.signingkey` 指向 `id_ed25519_github_docker_panel.pub`、`tag.gpgSign=true`、`.git/allowed_signers`），发布 tag 全部带签名并可本地验签。
2. **Wiki 文档**：补齐 GitHub Wiki 页面，集中说明安装、配置、路由与健康管理等主题。
3. **安全配置**：补齐仓库安全配置与依赖/凭据检查，明确敏感信息不入库、日志脱敏等口径。
4. **Git Flow 分支模型**：落地以 `master` 为发布分支、`develop` 为本地集成分支的分支模型；`feature/*` / `fix/*` 从 `develop` 开合回 `develop`，`release/*` / `hotfix/*` 双向合流（`master --no-ff`、`develop` fast-forward 保持 divergence 0/0）。
5. **7 语言本地化**：`locale/` 覆盖 `zh`、`en`、`es`、`fr`、`de`、`ru`、`pt` 共 7 种语言。
6. **star 提示**：在文档中补充对仓库 star 的提示，方便用户支持项目。

**版本变更**：`1.0.0 → 2.0.0`。

### 语义化版本口径

- `feat`（新功能）→ minor 递增（如 `1.0.0 → 1.1.0`）
- `fix` / `docs`（修复、文档）→ patch 递增（如 `1.0.0 → 1.0.1`）
- major 递增（如本轮 `1.0.0 → 2.0.0`）**由用户明确确认**，不由提交类型自动推导。

## [1.3.0] - 2026-11-25

### Added

- **设置页「账号健康 / 冷却」面板读取真实运行时数据**：此前该区块只有一段占位说明。现在 `lib/remote.js` 新增第 5 个 `@Remote` 方法 `smartProvider.accountHealth()`（`invocation: direct`、零参数；任何异常都降级成显式的「未启用 / 一无所知」快照而不是抛出 —— 线上契约没有错误通道，抛出去只会让设置页永久空白且不给原因），`client.js` 新增对应的 strict codec 描述符（`@local/dsh-smart-provider#smartProvider/accountHealth`，`mode:'strict'` + 非空 `typeSymbol` + `create()`，三者缺一整个命名空间挂不上）与 `AccountHealthPanel` 渲染。`index.js` 注入的是**惰性** `healthReader`：适配器在下方才构造，提前求值会捕获 `undefined` 并让面板整场会话冻结在空快照上。
- **README 补充 ranking 字段说明**：补记 `costModel`（`metered` / `subscription` / `free`，默认 `metered`；订阅制以额度消耗代价代替价格）与 `quotaCost`（0–1，仅 `costModel=subscription` 时显示）两项账号级计费 / 额度字段，源自 `f386493`。
- **`lib/health-snapshot.js` 纯函数快照构建器**：`buildHealthSnapshot(input)` 无 I/O、不 import DSH、不改入参、永不抛错，`now` 由调用方注入以便测试确定性。读路径**不写注册表**：`COOLING` 且 `until` 已过期时纯推导为 `HALF_OPEN`（这正是 `account-health` 的 `stateOf()` 规则，但 `stateOf()` 会把状态写回容器，读路径不能用它）；有效冷却取 `max(账号记录 until, adapter.cooldowns until)` 两层取大 —— 两层都能阻断派单，UI 必须与派单一致；虚拟副本（`isVirtual === true`）永不作为真实路由出现在列表里。畸形或缺失的输入降级为空数组 + `enabled:false`，不抛错。

### Changed

- **设置页不再显示占位说明文案**：改为「账号池状态」表（账号 / 路由 / 状态 / 剩余冷却 / 连续失败 / 尝试次数 / 成功·失败样本；链路派生的隐式账号带「自动派生」标记）与「各模型路由健康」表（路由 / 模型 / 健康 / 计费档 / 可信度 / 样本），并显示快照时间与手动「重新读取」按钮 —— **刻意不用 `setInterval` 倒计时**，避免定时器泄漏。
- 版本号 `1.2.1 → 1.3.0`（本次为 feat 级，minor）；`client.js` 的 `PLUGIN_VERSION` 常量同步到 `1.3.0`。
- 文档同步实测数字（2026-11-25，退出码 0）：全量门禁 **14 个 suite / 188 条断言全过**，纯逻辑子集 **9 个 suite / 152 条断言全过**；新增 `test/health-snapshot.test.mjs`（13 条）与 `test/remote-surface.test.mjs`（7 条），两者都已注册进 `--unit` 白名单。

**诚实性契约（本次一并保留，新面板必须遵守）：**

- **零样本显示「暂无数据」，绝不显示「不可用」**：状态为 `UNKNOWN`、字段缺失或值畸形时一律中性色 +「暂无数据」；只有 `ACTIVE` / `HEALTHY` 用绿色，冷却与降级用警告色（**不用 error 红**），未知值退中性灰。
- **健康层关闭时明说关闭**：`health: false` / `health.enabled: false` / `ranking.health.enabled: false` 时面板显示「健康层当前是关闭的」，不假装正常、不拿空表冒充健康。
- **通道不可用时显示诊断行**：失败原因不隐藏，也不静默留白。

## [1.2.1] - 2026-11-25

### Fixed

- **P1 水合误判免费**：`lib/health-persistence.js` 回放 `cost.jsonl` 时，过去只读 `estimated_cost_usd`，把无价表粗估（`price_known:false` / `estimated:true`）的占位 0 当成实测免费证据，20 行即可让 `deepseek-account/deepseek-flash` 进入 UI「可能免费」区。现在只有 `price_known===true && estimated!==true` 的零成本行才作为免费证据回灌 L1；正成本无论价格标记如何仍计入 metered。`probe-cache.jsonl` 的 `free` / `metered` verdict 已带上游 billingSource 证据，保持不变；`unknown` + cost=0 继续按 probe.js 口径保持 UNKNOWN。历史旧行（无 `price_known`）统一按「无证据」处理，不回放为免费（正成本仍回放为 metered）。真实免费不受影响：`x-opencode-free` 零价声明、`billingSource=free` 的上游确认、真实 20 条 `cost=0 && price_known=true` 仍判 FREE。核对 `cost-stats` 的 savings：无价表零成本行仍标记 `known:false` / `estimatedUsd:null`，不会把估算 0 当成实际节省金额。
- **回归测试**：新增 `test/hydration-billing.test.mjs`（9 条：估算零成本 21 行 UNKNOWN、真实零价 21 行 FREE、`estimated:false` 零价 FREE、probe 上游 free 高置信 FREE、probe unknown 零成本 UNKNOWN、旧行无价格标记不算免费、旧行正成本 METERED、savings 不伪造金额，以及无价表 deepseek 估算零触发证明），并注册进 `--unit` 白名单；`test/persistence.test.mjs` 中「20 条零成本→FREE」的夹具显式写 `price_known:true`，保持原有真实免费断言。npm test 168/168、test:unit 132/132，退出码 0；README 英文摘要同步实测数字。

## [1.2.0] - 2026-11-25

### Added

- **冷启动健康水合**：新增 `lib/health-persistence.js`。插件激活时从 `cost.jsonl` + `probe-cache.jsonl` 纯读重放已持久化的健康证据 —— L1 逐行走 `updateHealth()`（与实时路径、探测共用同一个分类入口，键保持 `(provider, modelId)` 元组粒度），L2 交给既有的 `rebuildFromLedger()` 重建后合并进适配器持有的同一注册表对象，探测结论（free / metered / unknown）回灌 L1。此前 `buildHealthDeps()` 交出空注册表、`rebuildFromLedger()` 没有调用方，每次重载都会清零已经由真实流量证明过的路由判决、计费置信度与账号冷却/连击。读取上界 = 4 MiB 尾部字节窗 + 5000 行（`DEFAULT_HYDRATION_BOUNDS`，常量、不可配）；只读，文件缺失 / 目录不存在 / 损坏行 / 半行 / 尾部截断都不抛错；`health=false` 时完全不水合（连文件都不打开）；重放不覆盖更新的实时证据（按时间戳比对）；一行 info 汇总重放与跳过计数。
- **tier 诊断可行动化**：新增 `explainTierMiss()`。层一没有候选匹配时 relax 行为不变（不阻断请求、所有路由可用），但告警从「只报任务类型」升级为可照做的诊断：缺失的位置标签、每个候选路由实际携带的标签（超过 8 个截断并注明剩余数量）、该标签为什么无法自动推导（`thrifty` / `swift` 永远只能手填）、可复制的 `positionOverrides` 两种写法、`tierPolicy` 只能改尝试顺序而不能凭空造标签的边界说明，以及明确的 NOT blocked。首行字面保持不变，`grep 'relaxing to all available routes'` 仍然有效；空路由列表也会留一行可行动告警而不是静默返回 `[]`。
- **query-cost 报表追加两段**：`scripts/query-cost.mjs` 在原有花费汇总与分组花费表之后新增 **failure rate**（每组 `failed / calls`，只有真实 `failure_code` 才算失败，缺失或空串算成功）与 **latency**（ttft 均值、nearest-rank `p50`、ttft 样本数、tok/s 均值、tps 样本数）。缺延迟键的老行被排除在延迟统计之外、绝不当 0ms；样本 <3 打 `*`；无样本打 `-`；整次选择无样本给诚实空态文案；垃圾值不产生 `NaN` / `Infinity`。
- **测试门禁自动发现 + 发现守卫**：`scripts/run-tests.mjs` 全量模式扫 `test/*.test.mjs` 自动执行（**新增测试文件无需注册**）；`test/` 下存在未被执行的 `.mjs` 即非 0 退出并逐个点名，`test/` 下一个 suite 都没有也非 0 退出（避免「跑 0 个测试=成功」）。

### Changed

- **`positionOverrides` 双形态**：对象形态 `{ "vendor/model": { "tags": [...] } }`（主推，与 `registry/position-overrides.user.yaml` 的 `overrides` 同形）与数组形态 `{ "vendor/model": [...] }` 都受支持；两者都经小写/去空格/白名单过滤后与 catalog 自动推导结果**保守合并**（不是替换）。README §七 的配置示例改为对象形态，并点明两种写法都有效。
- **`tierLimit` 语义明确化**：非有限值（`NaN`）、`-1`、`0` 回落默认 2 层，小数向下取整（`2.9 → 2`），`1` / `2` 正常切片；该语义写进配置字段说明与 `selectTiers()` 的 JSDoc。
- **文档与包结构同步**：README / docs/DETAIL.md 同步以上改动、包结构（`lib/health-persistence.js`、`test/persistence.test.mjs`、`test/routing-tier.test.mjs`、`test/query-cost.test.mjs`）与实测验证数字（`npm test` 159/159、`npm run test:unit` 123/123，2026-11-25，退出码 0）；README §十 改写为「自动发现 + 发现守卫」门禁说明，§十一 新增两条已知限制。
- 版本号 `1.1.0 → 1.2.0`（本次三块改动均为 feat 级）。

### Fixed

- **`positionOverrides` 数组形态静默无效**：实现此前只读 `.tags`，用户照 README 文档写的数组形态被完全忽略 —— `selectTiers` 依旧报 `no tier matches ... relaxing`，且没有任何提示。现在两种形态等价生效。**这是一处可感知的行为变化**：以前「配了等于没配」的数组写法开始真正影响选路。
- **`tierLimit` 非法值让层一自相矛盾**：`-1` 会静默丢掉最后一层、`0` 会在已有匹配的情况下一层都不选，与「层一永不阻断请求」的契约打架；现在统一回落默认值。
- **测试门禁假绿**：新测试文件躺在 `test/` 却没注册进清单时，门禁照样全绿而测试从未执行（连续三个 task 踩过）；现在自动发现 + 发现守卫把「存在但永不执行」变成非 0 退出。

## [1.1.0] - 2026-11-25

### Added

- **延迟度量**：`cost.jsonl` 每条记录新增 `started_at` / `first_token_at` / `finished_at`（ISO 时间戳）、`ttft_ms`（首 token 延迟）、`duration_ms`（尝试总耗时）与 `tokens_per_second`（输出吞吐）字段；缺数据时整段不写（不留 0 或 null），无延迟键的旧行聚合行为不变。
- **实测速度因子**：账号择优 ranking 的速度因子改为「实测优先 → `speedTier` → 中性回退」三级取值——优先用本次会话账本的真实延迟证据（`ctx.speedEvidence`，按 `account_id` 归集），无实测再选手填档位，两者皆无取中性值；未启用 routing 时评分与旧版逐字节一致（回归测试锁定）。

### Changed

- **定价产品化（用户数据不再随包分发）**：随包默认表 `lib/pricing.json` 降级为仅含零价免费档声明（当前 4 行，由 `scripts/gen-custom-routes.mjs` 从本地注册表生成）；作者 151 行真实价格导出降级为 `lib/pricing.example.json`，仅作导入格式示例、不在默认加载路径。
- 新增价格表解析顺序：`DSH_SMART_PRICING_FILE` 环境变量 → `registry/pricing.user.json` → 产品默认表；无表可查的模型返回 tier 粗估（`known:false` / `estimated:true`，金额恒 0），绝不用账号历史价格冒充单价。
- `scripts/gen-custom-routes.mjs` / `scripts/validate-custom-routes.mjs` 对「无 providers 锚点」的 app-managed cordis 形态诚实降级（可见 WARN + 跳过 providers 块 + 退出码 0），不再静默失败。
- README / docs/DETAIL.md 同步以上功能点、包结构（`pricing.example.json`、`test/pricing.test.mjs`、`test/latency.test.mjs`、`test/compaction.test.mjs`）与验证数字（npm test 109/109、test:unit 79/79）；§十一删除「自动测速属于未来计划」的旧口径，改为已落地说明（实测优先 → `speedTier` → 中性回退）。

### Fixed

- 修复价格查询在默认表缺失真实单价时的行为：此前可能回退到账号历史价格，现在明确走 tier 粗估并标记 `estimated:true`。
- 修复延迟数据缺失时的账本污染：时间戳无效或不有序时不再写出无意义的 `ttft_ms` / `duration_ms`。
- **虚拟模型 contextWindow（task-5，工作树内验证）**：`lib/adapter.js` 为虚拟模型声明真实 `contextWindow`（首跳 catalog 缺失时取保守下限 128000），修复宿主压缩预检因 `context === undefined` 报 "no context capacity" 的问题；`test/compaction.test.mjs` 锁定该行为，全套测试 109/109 通过。

## 1.0.0

首个发布版本：智能模型路由元提供商，支持额度自动切换、多账号池、账号择优与离线成本统计，提供三层健康自动管理能力。
