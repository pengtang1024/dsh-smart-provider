# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/dsh-smart-provider?logo=npm&color=cb3837)](https://www.npmjs.com/package/dsh-smart-provider)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> DSH 元提供商：在你**已配置的供应商路由**之间按序故障转移，并提供离线成本统计。
> 它是**通用智能路由**，不是某一个账号的「省钱脚本」。

虚拟目录只暴露一个智能模型 `smart`。旧别名 `balanced` / `cost` / `speed` 是智能路线下的偏向，不是独立目录条目——偏向入口是 `ranking.strategy`：`cost-first` 用真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余保持中性池顺序。

```bash
dsh plugin --profile <profile> add dsh-smart-provider
```

---

## 文档导航

这个 README 只是入口。**面向使用者**的内容在插件详情页，**面向开发者**的设计契约在 `docs/design/`。

### 给使用者

| 文档 | 内容 |
|---|---|
| [详情页（中文）](docs/DETAIL.md) | 功能特性、安装与配置方式——插件市场详情页正文 |
| [Detail (English)](docs/DETAIL.en.md) · [Español](docs/DETAIL.es.md) · [Français](docs/DETAIL.fr.md) · [Deutsch](docs/DETAIL.de.md) · [Русский](docs/DETAIL.ru.md) · [Português](docs/DETAIL.pt.md) | 同上，七语版本 |

### 给开发者

| 文档 | 内容 |
|---|---|
| [路由契约](docs/design/routing-contract.md) | 虚拟模型与思考强度、账号池（池化而非扁平跳链）、两层智能路由（P2）、链路解析与兜底 |
| [健康管理层](docs/design/health-layers.md) | L1 路由健康（P0–P4 故障分类、免费证据等级）、L2 账号半开恢复、L2a 拓扑分类、探测与冷启动水合 |
| [成本与择优](docs/design/cost-and-ranking.md) | 计量链路、账本字段与分片、`query-cost` 报表、P1 多因子评分与速度 SLA 标定 |
| [配置参考](docs/design/configuration.md) | 关键配置键默认值与作用边界、自建路由、导入真实价格表 |
| [诚实边界](docs/design/caveats.md) | 尚未验证的部分与已知限制——我们不保证什么 |
| [现行契约 SPEC](SPEC-2026-11-27-smart-provider.md) | §0 是唯一现行契约；历史设计稿与其冲突时以它为准 |
| [发布指南](RELEASE.md) | npm / GitHub Release / 社区市场上架操作步骤 |
| [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [Security (EN)](SECURITY.en.md) | 参与贡献与报告安全问题 |

---

## 快速事实

| 项 | 值 |
|---|---|
| 虚拟模型 | 1 个：`smart` |
| 思考强度 | 6 档：`auto`（默认）+ `off` / `low` / `medium` / `high` / `max`，由 `defaultEffort` 选择 |
| 内置默认链 | 刻意为空 `DEFAULT_CHAINS={smart:[]}`，未配置时由 `discoverAutoChain()` 从实时注册表生成 |
| DSH 兼容范围 | 见 `package.json` 的 `engines`（`dsh` + `node`） |
| 运行时硬依赖 | 只有 `llm` 服务；其余经 `ctx.get()` 按需降级 |
| 验证入口 | `npm test`（全量）· `npm run test:unit`（纯逻辑子集） |

## 包结构

```
dsh-smart-provider/
├── package.json              bundle 清单（main / exports / dsh.bundle.patch / dsh.client）
├── cordis.patch.yml          一条 Host 插件行 —— 刻意不写 smart: provider 块
├── index.js                  插件入口：registerAdapter(['smart'])、@Remote 服务、只读 host 命令、账本接线
├── schema.js                 配置 schema（schemastery；routing / health / fallback* 等字段 volatile）
├── client.js                 设置页（settings.section 三个 Tab）+ 对话页成本 pill，内联七语字典
├── lib/
│   ├── adapter.js            SmartAdapter：双层故障转移、仅在建连前回退、账号冷却、P0-1/2/3、P2 选路接入
│   ├── dsh.js                DSH 包加载器（createRequire 锚定真实 manifest，读得进 app.asar）
│   ├── chains.js             内置默认链（刻意空）、discoverAutoChain、evidence 派生链、链校验、resolveChain
│   ├── tier-ids.js           虚拟模型 / 六档强度 id、名称键、旧 id 别名、原生 effort 声明
│   ├── account-pool.js       账号模型、模型→账号池、poolStrategyOrder、双层 plan()
│   ├── ranking.js            多因子账号择优（默认启用、中立 .25）+ 账本派生证据 + speedSla
│   ├── routing.js            P2 两层路由四个纯函数：classifyTask / derivePosition / selectTiers / resolveRoutingPolicy
│   ├── availability.js       L1 路由健康注册表：故障分类 P0–P4、状态机、计费置信度
│   ├── account-health.js     L2 账号状态机：冷却 / 退避 / 半开恢复、账本重建
│   ├── provider-topology.js  L2a 拓扑分类：自带池 vs 直连，纯结构化证据（无白名单）
│   ├── health-*.js           taxonomy 失败分类与状态权重权威定义 / setup L7 接线与 opt-out /
│   │                         persistence 冷启动水合 / snapshot 快照纯函数（wire 形状）
│   ├── probe.js              极小真实探测（1 token）+ TTL 缓存，替代按名字猜免费
│   ├── free-policy.js        免费判据单一来源（规则版本 free-signal-v2）
│   ├── hop-*.js              hop 证据与评分：evidence 聚合 / dimensions 维度注册表 / scoring 排序 /
│   │                         recovery 统一时间策略 / quota 免费额度配速（不臆造配额上限）
│   ├── affinity.js           会话内亲和（同一会话优先黏住刚用过的 hop）
│   ├── task-weights.js       task_kind 权重收缩（小样本向全局权重收敛）
│   ├── cost-meter.js         非阻塞批量 JSONL 写入 + 有界流式读取 + dispose 同步落盘
│   ├── ledger-{schema,shard,snapshot,store}.js  账本字段定义 / 分片命名 / 聚合快照 / 增量窗口
│   ├── cost-stats.js         读取真实账本并聚合（供成本 Tab / @Remote / query-cost）
│   ├── stats-state.js        「从现在重新统计」的起点标记
│   ├── remote.js             @Remote 服务（cost / costDetail / accountHealth / modelPositions …）
│   ├── position-snapshot.js  modelPositions() 只读投影的 wire 形状
│   ├── pricing.js            离线价格查询 + 美元估算（零价默认表 + tier 粗估降级）
│   ├── pricing.json          产品默认价格表：仅零价（免费档）声明，不含真实单价
│   └── pricing.example.json  真实价格导出格式示例（不在默认加载路径）
├── registry/
│   ├── custom-routes.user.yaml       自建路由唯一人工编辑点
│   ├── custom-routes.yaml            由 user.yaml 生成的配置
│   ├── position-overrides.user.yaml  位置标签手填（registry 形态）
│   └── registry-lib.mjs              注册表读取工具库
├── scripts/                  query-cost / gen-custom-routes / validate-custom-routes / run-tests / replay-rank
├── test/                     *.test.mjs 放进来就会被全量门禁执行（无需注册）
├── locale/{zh,en,de,es,fr,pt,ru}.json  插件显示元数据镜像
├── docs/DETAIL*.md           插件市场详情页正文（七语）
├── docs/design/              开发者设计契约（上面「给开发者」那几张表）
├── icon.svg                  源图标（SVG）
└── assets/icon-180.png       市场条目用位图图标（由 icon.svg 渲染）
```

## 三处 P0 修复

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

## 安装与运行时契约

### 安装

DSH 的安装单位是「组合包」：profile 的 `dependencies` 里要有这个包，`dsh.profile.bundles` 里要选中它，它的 `cordis.patch.yml` 才会进入 patch 链。官方 `installBundle` 三件事一起做：

- 图形界面：插件 → 添加插件 → 选择本目录；
- `dsh plugin --profile <profile> add link:<本包绝对目录>`；
- 插件管理服务 / `plugin_manager` 工具的 `install_bundle`。

本地目录安装保存为 `link:`，源码改动直接生效、不必重装。装好并激活后 host 日志应出现：

```
declared smart configurable provider (Smart Gateway)
registered smart adapter with N chain keys
discovered N neutral auto hop(s) from live registry
```

卸载：`dsh plugin --profile <profile> remove dsh-smart-provider`。

### 运行时依赖契约

- **只硬依赖 `llm` 服务**（缺 `registerAdapter` / `stream` 会显式报错）。`sessions` / `commands` / `credentials` / `settings` 一律通过 `ctx.get()` 按需读取，缺失时对应能力降级（无 hop 记录 / 无只读命令 / 凭据名为空），**不会导致插件加载失败**。
- 用到的 DSH 包在 `peerDependencies` 里声明，兼容范围由 `package.json` 的 `engines` 表达；**没有** `dsh.compatibility` / `dsh.category` 之类字段 —— 分类由外部注册表决定。
- 这些包一律通过 `lib/dsh.js` 的 manifest 锚点解析（profile → Electron resources → 各平台安装根），**不依赖「当前 profile 恰好装了它」**，所以 `link:` 进任意 profile（含最小 headless）都能加载。

## 验证门禁

`scripts/run-tests.mjs` 是唯一验证入口，**不维护硬编码清单**：全量模式扫 `test/*.test.mjs` 并全部执行 —— 新增测试文件不需要注册。

光有自动发现不够：文件名拼错、扩展名写错、把一个 helper 停在 `test/` 里，都会变成「文件在磁盘上、却永远不执行」的假绿。所以门禁带**发现守卫**：`test/` 下只要有未被执行的 `.mjs` 文件，就非 0 退出并逐个点名；反向也兜住 —— 一个 `*.test.mjs` 都没有时同样非 0 退出。守卫在两种模式下都**先跑**。

`--unit` 是一个**白名单子集**（`UNIT_TESTS` 数组，只收纯逻辑套件；Electron-only 套件也登记在内，纯 Node 下自行 skip）。白名单里写了但文件不存在会打 `[warn]`（否则子集悄悄缩小又是一次假绿）；不在子集内的套件被明确打印成「not in the --unit subset」，不会被静默跳过。

```bash
npm test                 # 语法检查 + 全部自动发现的测试（自动选 Electron Node）
npm run test:unit        # 白名单子集，任何 Node 都行，不需要 DSH runtime

# 不带 npm 的等价写法
node scripts/run-tests.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" node scripts/run-tests.mjs
env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit

# 默认价格表自洽（_rows 与 entries 长度一致）
node -e 'const p=require("./lib/pricing.json"); if(p._rows!==p.entries.length)throw Error("mismatch")'
```

**两套门禁口径**：`--unit` 是纯逻辑子集（任何 Node 可跑，缺 Electron / DSH runtime 的用例自行 skip 并注明原因）；全量必须用 Electron 的 Node（`@deepseek-ai/*` 在 `app.asar` 内部）。

当前发现 **52** 个 `test/*.test.mjs`，`--unit` 白名单 **35** 条。**通过数以运行时输出为准，本文档不写死** —— 测试随时增删，写死的数字只会变成下一次的过时描述。

基线参考（2026-12-07 实测，仅作数量级锚点，不作长期承诺）：`test:unit` 580 tests / 519 pass / 61 skipped、退出码 0；`npm test` 52 个文件 / 762 tests / 762 pass / 0 skipped、退出码 0。两套门禁建议串行跑，便于读数对账。

DSH 运行时探针统一用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"`。`test/loading.test.mjs` 锁住两个真实缺陷：`inject` 只能有 `llm`（否则最小 profile 会卡在 `waiting for service`），以及 `lib/remote.js` 能在「profile 没有该包」时经锚点回退拿到 Typert 基类。注意 schemastery 的 schema 是可调用的（`Config({})`），不是 zod 风格的 `Config.parse()`；volatile 字段在加载器之外返回的是标记对象，`apply()` 做防御性强制转换。

## 本地化

设置页文案随 DSH 当前语言实时切换，不提供语言选择器：

- 七语键集合一致：zh / en / de / es / fr / pt / ru；
- 模型名走 `virtualModel.smart`，六档强度名走 `virtualEffort.auto|off|low|medium|high|max`（历史 `virtualModel.balanced/cost/speed` 键仅作旧配置文案兼容）；
- 渲染只经 `t()`，数据区不含 CJK；
- 缺译文或尚未支持的语言（如 ja）自动回退 en，绝不显示裸 key；
- 机制：`ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`；
- `locale/*.json` 是随包发布的镜像，与 `client.js` 内联字典保持同一键集（由 `test/free-ui-chain.test.mjs` 的 `I18N-3` / `P3-3` 用例守）。

## 发布

两套机制不要混：社区市场（awesome-dsh-plugin 的 YAML 条目，草稿在 `marketplace/`）与官方 format-1 索引（Discover 页 / `plugin_market`，无中央条目仓库、工具只读）。安装来源优先级：npm 包 → GitHub Release 的 `.tgz` → 源码归档。

版本三处必须同号：`package.json` version / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部标题，由 `test/free-ui-chain.test.mjs` 的门禁守。

操作步骤见 [`RELEASE.md`](RELEASE.md)；收录状态以 PR 页面与 npm registry 为准，文档不预写结论。

## 文档约定

- `SPEC-2026-11-27-smart-provider.md` §0 是**唯一现行契约**；与其冲突的旧稿一律以它为准。
- `docs/*-设计*.md`、`docs/调研报告-*.md`、`docs/根因分析-*.md` 是**只读历史记录**，随包分发但不代表现行口径。
- 数量型断言（版本号、测试条数、键数、账本行数）一律写机制或标注实测日期，不写死。

## 支持本项目

如果这个插件帮你省了心、省了钱，或者单纯觉得它做得还行，欢迎给仓库点个 star ⭐

仓库地址：[https://github.com/pengtang1024/dsh-smart-provider](https://github.com/pengtang1024/dsh-smart-provider)
