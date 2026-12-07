# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/%40pengtang1024%2Fdsh-smart-provider?logo=npm&color=cb3837)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> DSH 元提供商：在你**已配置的供应商路由**之间按序故障转移，并提供离线成本统计。它是**通用智能路由**，不是某个账号的「省钱脚本」。

虚拟目录只暴露一个智能模型 `smart`。旧别名 `balanced` / `cost` / `speed` 是路线偏向而非独立目录条目——偏向入口为 `ranking.strategy`：`cost-first` 用真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余保持中性池顺序。

安装（npm 包，需 DSH 插件管理命令）：

```bash
dsh plugin --profile <profile> add @pengtang1024/dsh-smart-provider
```

## 文档导航

本文件是**开发者入口索引**；使用者文档在插件详情页，设计契约在 `docs/design/`。

**给使用者** · 插件市场详情页正文（七语）：

[中文](docs/DETAIL.md) · [English](docs/DETAIL.en.md) · [Español](docs/DETAIL.es.md) · [Français](docs/DETAIL.fr.md) · [Deutsch](docs/DETAIL.de.md) · [Русский](docs/DETAIL.ru.md) · [Português](docs/DETAIL.pt.md)

**给开发者**：

| 文档 | 内容 |
|---|---|
| [路由契约](docs/design/routing-contract.md) | 虚拟模型与思考强度、账号池、P2 两层路由、链路解析与兜底、三处关键修复（历史 P0） |
| [健康管理层](docs/design/health-layers.md) | L1 故障分类与免费证据等级、L2 半开恢复、L2a 拓扑分类、探测与冷启动水合 |
| [成本与择优](docs/design/cost-and-ranking.md) | 计量链路、账本字段、`query-cost` 报表、P1 评分与速度 SLA |
| [配置参考](docs/design/configuration.md) | 配置键默认值与作用边界、自建路由、导入价格表 |
| [诚实边界](docs/design/caveats.md) | 尚未验证的部分与已知限制 |
| [现行契约 SPEC](SPEC-2026-11-27-smart-provider.md) | §0 为唯一现行契约，历史设计稿与其冲突时以它为准 |

其他：[发布指南](RELEASE.md) · [贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) / [Security (EN)](SECURITY.en.md)

## 快速事实

| 项 | 值 |
|---|---|
| 虚拟模型 | 1 个：`smart` |
| 思考强度 | 6 档：`auto`（默认）+ `off` / `low` / `medium` / `high` / `max`，由 `defaultEffort` 选择 |
| 内置默认链 | 刻意为空 `DEFAULT_CHAINS={smart:[]}`，未配置时由 `discoverAutoChain()` 从实时注册表生成 |
| DSH 兼容范围 | 见 `package.json` 的 `engines`（`dsh` + `node`） |
| 运行时硬依赖 | 仅 `llm` 服务；其余经 `ctx.get()` 按需降级 |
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
│   ├── adapter.js            SmartAdapter：双层故障转移、仅在建连前回退、账号冷却、虚拟模型元数据、P2 选路接入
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
├── docs/design/              开发者设计契约（见「文档导航」）
├── icon.svg                  源图标（SVG）
└── assets/icon-180.png       市场条目用位图图标（由 icon.svg 渲染）
```

## 安装与运行时契约

DSH 的安装单位是「组合包」：profile 的 `dependencies` 里要有这个包，`dsh.profile.bundles` 里要选中它，它的 `cordis.patch.yml` 才会进入 patch 链。

**包名**：npm 包名已改为 `@pengtang1024/dsh-smart-provider`（npmjs.com 与 GitHub Packages 均已发布 2.28.3）。社区市场索引目前仍指向过渡期的旧名 `dsh-smart-provider`（[同步 PR #19449](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19449) 待合并后自动切换）。旧包保留不删（仍是 2.28.3，为改名前构建的产物）；新安装优先用 scoped 名。

官方 `installBundle` 三件事一起做：

- 图形界面：插件 → 添加插件 → 选择本目录；
- `dsh plugin --profile <profile> add link:<本包绝对目录>`；
- 插件管理服务 / `plugin_manager` 工具的 `install_bundle`。

本地目录安装保存为 `link:`，源码改动直接生效、不必重装。激活后 host 日志应出现：

```text
declared smart configurable provider (Smart Gateway)
registered smart adapter with N chain keys
discovered N neutral auto hop(s) from live registry
```

卸载：`dsh plugin --profile <profile> remove @pengtang1024/dsh-smart-provider`。

运行时依赖：

- **只硬依赖 `llm` 服务**（缺 `registerAdapter` / `stream` 会显式报错）。`sessions` / `commands` / `credentials` / `settings` 经 `ctx.get()` 按需读取，缺失时对应能力降级，**不会导致插件加载失败**。
- 用到的 DSH 包在 `peerDependencies` 声明，兼容范围由 `package.json` 的 `engines` 表达；分类由外部注册表决定，包内没有 `dsh.compatibility` / `dsh.category` 字段。
- 这些包经 `lib/dsh.js` 的 manifest 锚点解析（profile → Electron resources → 各平台安装根），**不依赖当前 profile 恰好装了它**，`link:` 进任意 profile（含最小 headless）都能加载。

## 验证门禁

`scripts/run-tests.mjs` 是唯一验证入口：全量模式扫 `test/*.test.mjs` 并全部执行，新增测试文件**无需注册**。

- **发现守卫**：`test/` 下只要有未被执行的 `.mjs` 文件，就非 0 退出并点名；一个 `*.test.mjs` 都没有时同样非 0 退出。两种模式都先跑守卫。
- **`--unit` 白名单**（`UNIT_TESTS`）：只收纯逻辑套件，Electron-only 套件也登记在内、纯 Node 下自行 skip。白名单里的文件不存在会打 `[warn]`；不在子集内的套件会明确打印，不会静默跳过。
- **两种口径**：`--unit` 任何 Node 可跑；全量必须用 Electron 的 Node（`@deepseek-ai/*` 在 `app.asar` 内部）。两套建议串行跑。

```bash
npm test                 # 语法检查 + 全部自动发现的测试
npm run test:unit        # 白名单子集，任何 Node 都行

# 不带 npm 的等价写法
node scripts/run-tests.mjs
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" node scripts/run-tests.mjs
env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit

# 默认价格表自洽（_rows 与 entries 长度一致）
node -e 'const p=require("./lib/pricing.json"); if(p._rows!==p.entries.length)throw Error("mismatch")'
```

测试数量与通过数**以运行时输出为准**，本文件不写死（历史基线见 `CHANGELOG.md`）。

`test/loading.test.mjs` 锁住两个真实缺陷：`inject` 只能有 `llm`（否则最小 profile 卡在 `waiting for service`），以及 `lib/remote.js` 能在 profile 没有该包时经锚点回退拿到 Typert 基类。注意 schemastery 的 schema 是可调用的（`Config({})`），不是 zod 风格的 `Config.parse()`。

## 本地化

设置页文案随 DSH 当前语言实时切换，不提供语言选择器：

- 七语键集合一致：zh / en / de / es / fr / pt / ru；
- 模型名走 `virtualModel.smart`，强度名走 `virtualEffort.auto|off|low|medium|high|max`（历史 `balanced/cost/speed` 键仅作旧配置文案兼容）；
- 渲染只经 `t()`，数据区不含 CJK；缺译文或未支持的语言（如 ja）回退 en，不显示裸 key；
- 机制：`ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`；
- `locale/*.json` 是随包发布的镜像，与 `client.js` 内联字典保持同一键集（由 `test/free-ui-chain.test.mjs` 的 `I18N-3` / `P3-3` 守护）。

## 发布

两套收录机制彼此独立：社区市场（awesome-dsh-plugin 的 YAML 条目，草稿在 `marketplace/`）与官方 format-1 索引（Discover 页 / `plugin_market`，无中央条目仓库、工具只读）。安装来源优先级：npm 包 → GitHub Release 的 `.tgz` → 源码归档。

版本三处必须同号：`package.json` version / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部标题，由 `test/free-ui-chain.test.mjs` 守护。

操作步骤见 [`RELEASE.md`](RELEASE.md)；收录与上架状态以 PR 页面及 npm registry 为准。

## 文档约定

`SPEC-2026-11-27-smart-provider.md` §0 为唯一现行契约；`docs/` 下的设计稿、调研报告与根因分析是只读历史记录，随包分发但不代表现行口径。数量型断言（版本号、测试数、键数、账本行数）一律写机制，或标注实测日期作为可过期锚点。

## 支持本项目

如果这个项目对你有帮助，欢迎点个 star ⭐ 让更多人发现它。

仓库地址：[https://github.com/pengtang1024/dsh-smart-provider](https://github.com/pengtang1024/dsh-smart-provider)
