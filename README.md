# dsh-smart-provider（DSH 智能模型路由）

`smart` 是一个 DSH 元提供商：它本身不调用任何大模型 API，而是在你**已配置的供应商路由**之间按序故障转移，并提供离线成本统计。它是**通用智能路由**，不是某一个账号的「省钱脚本」。虚拟目录只暴露一个智能模型 `smart`。

旧别名（`balanced`、`cost`、`speed`）是智能路线下的偏向，不作为独立目录条目。偏向入口是现有 `ranking.strategy`：`cost-first` 用真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余保持中性池顺序。

简体中文 → [docs/DETAIL.md](docs/DETAIL.md)
English → [docs/DETAIL.en.md](docs/DETAIL.en.md)
Español → [docs/DETAIL.es.md](docs/DETAIL.es.md)
Français → [docs/DETAIL.fr.md](docs/DETAIL.fr.md)
Deutsch → [docs/DETAIL.de.md](docs/DETAIL.de.md)
Русский → [docs/DETAIL.ru.md](docs/DETAIL.ru.md)
Português → [docs/DETAIL.pt.md](docs/DETAIL.pt.md)

<details>
<summary>目录</summary>

- [一、已落地能力（有验收证据）](#一已落地能力有验收证据)
- [二、包结构](#二包结构)
- [三、三处 P0 修复](#三三处-p0-修复)
- [四、账号池 —— “多账号” 是池化，不是扁平跳链](#四账号池-多账号-是池化不是扁平跳链)
- [五、账号择优 ranking（P1，默认启用 + 中立等权）](#五账号择优-rankingp1默认启用-中立等权)
- [六、三层健康自动管理（默认开启）](#六三层健康自动管理默认开启)
- [七、两层智能路由 routing（P2，默认启用 + 中立等权）](#七两层智能路由-routingp2默认启用-中立等权)
- [八、成本统计设计](#八成本统计设计)
- [九、配置说明](#九配置说明)
- [十、构建时已执行的验证](#十构建时已执行的验证)
- [十一、尚未验证 / 注意事项](#十一尚未验证-注意事项)
- [English summary (secondary)](#english-summary-secondary)
- [支持本项目](#支持本项目)

</details>

**本地化：自动跟随当前 DSH 语言（无需选择）。** 设置页文案随 DSH 当前语言实时切换，不提供语言选择器：zh / en / de / es / fr / pt / ru 七语设置文案内联同一键集（2.22.9 新增 31 键；策略 / 预设标签走 `labelKey` / `descKey`，渲染只经 `t()`，三数据区无 CJK；`MODEL_LABELS` 只留中性品牌名）；2.23.1 起 `locale/*.json` 打包镜像与内联字典同步（7 文件各 41 个扁平键、键集合一致）。缺译文或尚未支持的语言（如 ja）自动回退 en，绝不显示裸 key。机制沿用 `ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`，切换语言即时生效。

实现依据父工作区的设计文档：

- `meta-provider-设计方案.md` —— 核心骨架、错误分类、仅在响应建立前回退
- `多账号池设计方案.md` —— 跨账号即跨路由、跳级（hop 级）冷却
- `方案盲点审查.md` —— 三处 P0 修复，以及性能审查的后续项
- `可用性自动管理设计.md` —— L1 路由健康注册表：故障分类 P0–P4、状态机、计费证据等级
- `账号池自动管理深化设计.md` —— L2 账号四状态与半开恢复、L2a 拓扑分类
- `落地规格.md` —— 四稿合并后的分期规格与冲突裁决（开发强约束）

### 现行规范与历史过程文档

- **唯一现行规范**：`SPEC-2026-11-27-smart-provider.md`（标题下标注「✅ 现行契约（CURRENT SPEC）」；§0 为现行契约覆盖声明：虚拟目录只暴露 `smart` 一个模型，`balanced` / `cost` / `speed` 是偏向而非目录条目，链路为一条 `smart` 链）。凡与下方历史过程稿冲突之处，以该 SPEC 的 §0 为准。
- **历史过程稿 / 只读调研，不代表现行口径**：上方早期设计简报（`meta-provider-设计方案.md` / `多账号池设计方案.md` / `方案盲点审查.md` / `可用性自动管理设计.md` / `账号池自动管理深化设计.md` / `落地规格.md`）、`.agents/plans/2026-11-27-*.md` 四份设计稿、`diagnosis.md`、`docs/规格反转前置对照报告.md`、`docs/设计简报-模型定位与探测分组.md`、`docs/两层智能路由设计.md`、`docs/模型能力数据通路调研报告.md`、`docs/现状调研报告-模型定位只读展示.md`、`docs/免费模型探测分组可行性调研报告.md`、`docs/样式问题调研报告-账号池表格.md`、`docs/根因分析-第二次打开设置页空白.md` 等。它们保留作为决策来龙去脉的只读记录；具体行为与默认值一律以现行 SPEC 和本文正文为准。

**本项目开发环境实测状态（非所有用户的普适声明）：插件已安装并启用、插件状态 ACTIVE，宿主会话已落盘为智能虚拟模型；新安装用户请以自身 profile 为准。** 插件内默认虚拟模型为「智能」（`smart`），默认思考强度为 `auto`。历史上已落盘的宿主会话为智能虚拟模型：profile 的 `agent-default-model` 现为 `provider: smart` / `model: smart`（单段 catalog id）；思考强度由 `defaultEffort` 设置项决定，默认 `auto`；`smart/auto` 只是内部组合 id，不是 profile 里填的值。智能路由默认生效，省钱链路、配置页真读写、P1（资源自适应 / 中立默认 / 动态链）、P2（两层智能路由）、三层健康自动管理（默认开启）均已落地并独立验收。详见下文与 `docs/DETAIL.md`。

---

### 兼容性与分类

- **支持的 DSH 版本**：本包在 `package.json` 的 `engines` 里声明 `dsh: ">=0.2.0-rc.2 <0.4.0-0"` —— 大白话说，从 `0.2.0-rc.2`（含）到 `0.4.0` 正式版之前（不含）的 DSH 都支持，包含 `0.2.2-rc.5` 这类 rc 预发布版本；`node: ">=20"` 表示需要 Node 20 或更新。这只是给安装器 / 使用者看的兼容性声明，不改变 `peerDependencies`（它仍逐项声明实际用到的 DSH 包），也没有所谓的 `dsh.compatibility` / `dsh.category` 字段。
- **分类由外部注册表决定**：插件的分类不在本包里声明。若要收录到 `awesome-dsh-plugin` 之类的插件注册表，分类写在那份注册表的 YAML 里，建议归为 `category: model`（模型与账号接入）；本仓库只是被收录的插件源码，不代注册表做分类。本包的 `keywords` 已同时带有英文关键词（`model-router` / `meta-provider` / `failover` 等）与中文关键词（模型路由 / 智能调度 / 成本统计），便于注册表与搜索收录时识别。

### 发布到插件市场

本仓库只提供插件源码；收录由外部注册表决定，本包里没有 `dsh.category` 之类字段。本节记录上架机制与操作步骤；**当前上架 PR 已提交（[#19362](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19362)，状态 OPEN）、待 CI 与人工审核，尚未合并/收录**，后续状态以该 PR 页面为准。

- **社区市场上架入口**：向 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 提 PR，在 `data/plugins/` 下新增一条 YAML 条目即可；站点与市场会自动收录（通常一天内）。分类填 `category: model`（模型与账号接入）。不要把条目提到别处。本仓库的条目草稿见 [`marketplace/pengtang1024__dsh-smart-provider.yml`](marketplace/pengtang1024__dsh-smart-provider.yml)，字段自检与提 PR 步骤见 [`RELEASE.md`](RELEASE.md)。
- **条目文件与字段**：文件路径为 `data/plugins/<owner>__<repo>.yml`，须与 `url` 的 owner/repo slug 一致；本插件对应 `data/plugins/pengtang1024__dsh-smart-provider.yml`，`url` 为 `https://github.com/pengtang1024/dsh-smart-provider`，`name` 为 `pengtang1024/dsh-smart-provider`。`description.en` / `description.zh` 各一句话、非空、以句号结尾；`icon` / `tarball` 为可选字段。
- **安装来源优先级**：市场按 npm 包 → 作者在 GitHub Release 提供的 `.tgz` 预构建包 → GitHub 源码归档的顺序选择安装源。本包已按公共 npm 包配置/发布流程（`dsh-smart-provider`、`publishConfig.access=public`，首发正在 staging 审批中，不宣称已上架指定版本），市场条目按 npm-first 填写；`tarball` 仅在 Release 附件确实上传成功后填写，未上传时保持注释。
- **可选 `tarball`**：只在 GitHub Release 附件已上传成功后填写，值必须是 GitHub 托管的 `.tgz` 附件直链（如 `https://github.com/pengtang1024/dsh-smart-provider/releases/download/v<version>/<asset>.tgz`）；未上传时保持注释、不要写占位 URL。`icon` 同理，只接受 GitHub 托管的位图（png / jpg / jpeg / webp），本仓库目前只有 `icon.svg`，故暂不填。
- **社区市场与官方 format-1 索引是两套机制**：上面是社区市场（awesome-dsh-plugin YAML 条目 + 自动收录）。官方 DSH format-1 索引（`@deepseek-ai/dsh-plugin-market` / Web 的 Discover 页 / `plugin_market` 工具）是另一套：无中央条目仓库、默认零索引源、`plugin_market` 工具只读。本节 PR 不会生成 format-1 条目；上架后可把 Discover 页作为核对收录结果的查看入口，不要混淆两者的入口与写入方式。

## 一、已落地能力（有验收证据）

- **智能路由默认生效。** 插件内默认虚拟模型为智能（`smart` 单段 id），默认强度为 `auto`（由 `defaultEffort` 设置项决定）；组合 id `smart/auto` 保留作内部默认值与历史会话兼容，不再是 catalog 里的单段模型。本项目开发环境实测中，宿主会话已落盘为智能虚拟模型：`agent-default-model` 为 `provider: smart` / `model: smart`（单段 catalog id）；强度走 `defaultEffort`，默认 `auto`；`smart/auto` 只是内部组合 id，不是 profile 里填的值。选路、回退、成本记录与会话记录已在真实会话中验证；新安装用户以自身 profile 为准。
- **省钱真落地（用户可选，不是默认）。** 自建免费路由 `x-opencode-free`（`hy4-flash-free`）排在 `smart` 链首，真实账本里该路由的每一笔 `estimated_cost_usd` 都是 `0`（已核对 213+ 笔，最近一次全量统计 487 笔 cost=0）；遇到 402/配额错误自动 fallback 到付费路由（`opencode-go`）。链键按新契约改名，旧 `chains.auto` 自动迁移为 `chains.smart`。免费档由 `registry/custom-routes.user.yaml` 的 `tier: free` 自动排首，不需要改代码。
- **配置页真读写（2.2.0 起为三个 Tab：总览 / 路由设置 / 花费与健康）。** 设置页展示来自 pi-ai 的真实资源（当前约 49 provider / 58 model，数量随你的 DSH 实时注册表变化）、真实凭据名与账号健康，并可写回插件配置；「花费与健康」走 `@Remote` 真账通道（`lib/cost-stats.js` 读真实 `cost.jsonl` + `lib/remote.js` 暴露 `smartProvider.cost()` / `costDetail()`），明细带 ttft 与 tok/s 两列，不再依赖硬编码或空壳状态。保存按钮常驻卡片头、有「未保存」标记、切 Tab 会拦住未保存草稿；删除一律二次确认；加载 / 空 / 错三态分家，诊断信息收进默认折叠区。详见 §六末的设置页结构说明。
- **P1（资源自适应）。** `chains` 动态生成（`discoverAutoChain()` 从实时注册表按 provider/model 名排序建中立 `smart` 链，不内置任何具体用户的模型 id）；内置默认链刻意为空 `DEFAULT_CHAINS={smart:[]}`，没配时使用用户当前真实拥有的路由；老配置（`chains` / `accounts` / `custom-routes.user.yaml`）原样保留、不覆盖；定价表缺失字段有降级回退（reasoning / cacheOutput 回退到 output，cacheRead / cacheWrite 回退到 input）；策略默认中立 `.25`（`balanced`）。
- **三层健康自动管理默认开启。** 模型层（L1 `availability.js`）、账号层（L2 `account-health.js`）、拓扑层（L2a `provider-topology.js`）分开记账，注册表与设置页首屏共享同一对象引用。关键纠偏：参数不兼容/缺 header 的 4xx **不再连累模型健康**；冷却到期只变 `HALF_OPEN`，要一次真实请求成功才回到 `ACTIVE`（没有证据就没有恢复）；自带账号池的路由不会被再套一层。默认开启、可显式 opt-out，关闭后逐字节回 legacy。详见 §六。
- **P2（两层智能路由）。** `lib/routing.js` 四个纯函数：`classifyTask`（请求分类）、`derivePosition`（模型位置标签）、`selectTiers`（层一候选层选择）、`resolveRoutingPolicy`（预设解析）。**默认启用、中性排序**；`ranking.routing.enabled=false` 时走 legacy 路径。`ranking.strategy` 是偏向入口：`cost-first` 用真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余（`balanced` / `legacy` / `tier-first` / `custom` 等）保持中性池顺序。

### 虚拟模型与思考强度（现行契约：单一 `smart` 模型 + 排名策略偏向）

> 本节以 `SPEC-2026-11-27-smart-provider.md` 与当前实现为唯一契约来源；2026-11-27 的「4 虚拟模型 + 6 强度」规格已被后续产品决策取代，旧设计稿/历史报告仅作追溯。

| 维度 | 现行契约 |
|---|---|
| 虚拟模型 | **1 个**：智能 `smart`（provider `smart`，lib/tier-ids.js 中 `DEFAULT_MODEL_TIER='smart'`）。旧别名（`balanced`、`cost`、`speed`）是智能路线下的偏向，不作为独立 catalog 条目。 |
| 思考强度 | **6 档**：`auto`（默认）+ 手动档 关闭 `off` / 低 `low` / 中 `medium` / 高 `high` / 极高 `max`；`medium` 中文是「中」。强度通过 `defaultEffort` 独立选择，不进入模型目录。 |
| 目录形态 | host 目录**只列 1 个单段模型 `smart`**；`<model>/<effort>` 历史组合 id（如 `smart/auto`）仅作内部解析与向后兼容，不是目录条目。 |
| 偏向入口 | 现有 `ranking.strategy`（`balanced` / `cost-first` / `speed-first` / `legacy` / `tier-first` / `custom`），不新增下拉控件：`cost-first` → 免费 hop 置前（真实价格证据，不按名字猜）；`speed-first` → 已测 TTFT 升序、未测量排后；其余 → 中性池顺序。 |
| 链路 | **一条链**：`chains` 配置只编辑/保存 `smart` 键；旧 4 键配置仍向后兼容可读。 |
| 自动发现 | `discoverAutoChain()` / `refreshDiscoveredChains()` 产出中性池，再按 `ranking.strategy` 偏向排序成单链。 |
| `auto` 语义 | 按任务内容信号与已解析的偏向动态裁决强度，受链路真实支持的 effort 集合约束；**不是模型→固定强度的死映射**。用户手动选手动档时完全覆盖 auto 的偏向与任务信号。 |
| 名称本地化 | 模型名走 `virtualModel.smart`；强度名走 `virtualEffort.auto/off/low/medium/high/max`。历史 `virtualModel.balanced/cost/speed` 键仅用于旧配置文案兼容，不代表目录条目；zh/en/de/es/fr/pt/ru 七语，缺键回退 en，再缺回退原始 id。 |
| 旧 id 迁移 | 旧默认模型 `auto` 经别名归一到 `smart`（`auto/off`、`auto/medium`、`auto/high` → `smart/*`）；历史组合 id 后缀可继续解析，`parsed.effort ?? config.defaultEffort` 兼顾旧会话与新配置；持久化 `chains.auto` 迁移为 `chains.smart`。 |
| 默认模型两层 | **插件内**：默认虚拟模型 `smart` + 默认强度 `auto`（走 `defaultEffort`）；**宿主会话**：已落盘为 `agent-default-model` 的 `provider: smart` / `model: smart`（单段 catalog id），强度走 `defaultEffort` 默认 `auto`；`smart/auto` 只是内部组合 id，不是 profile 里填的值。 |

## 二、包结构

```
dsh-smart-provider/
├── package.json              bundle 清单（dsh.bundle.patch）
├── cordis.patch.yml          一条 Host 插件行 —— 刻意不写 smart: provider 块
├── index.js                  插件入口：registerAdapter(['smart'], adapter)，注册 @Remote 与只读 host 命令
├── schema.js                 配置 schema（schemastery 通过磁盘锚点加载，routing 字段 volatile）
├── lib/
│   ├── dsh.js                DSH 包加载器（createRequire 锚定真实 manifest）
│   ├── adapter.js            SmartAdapter：双层故障转移、账号冷却、P0-1/2/3、P2 选路接入
│   ├── chains.js             默认链（空）、动态 auto 链发现、链校验、resolveChain
│   ├── account-pool.js       账号模型、模型→账号池、双层 plan()
│   ├── availability.js       L1 路由健康注册表：故障分类 P0–P4、状态机、计费置信度、投影
│   ├── account-health.js     L2 账号状态机：冷却/退避/半开恢复、失败分层、账本重建
│   ├── provider-topology.js  L2a 拓扑分类：自带池 vs 直连，纯结构化证据（无白名单）
│   ├── health-setup.js       L7 接线：默认开启、opt-out 解析、注册表组装
│   ├── health-persistence.js 冷启动水合：从 cost.jsonl / probe-cache.jsonl 只读重放健康证据（task-6）
│   ├── probe.js              极小真实探测（1 token）+ TTL 缓存，替代按名字猜免费
│   ├── ranking.js            账号择优评分（默认启用，中立 .25 默认，可显式关闭）
│   ├── routing.js            P2 两层智能路由四个纯函数（默认启用、中立等权，可显式关闭）
│   ├── cost-meter.js         非阻塞批量 JSONL 写入（含 account_id 字段）
│   ├── cost-stats.js         读取真实 cost.jsonl 并聚合（供成本 Tab / @Remote）
│   ├── remote.js             @Remote 服务 smartProvider.cost()
│   ├── pricing.js            离线价格查询 + 美元估算（零价默认表 + tier 粗估降级）
│   ├── pricing.json          产品默认价格表：仅零价（免费档）声明，不含真实单价
│   └── pricing.example.json  作者 151 行真实价格导出（仅示例，不在默认加载路径）
├── registry/
│   ├── custom-routes.user.yaml  自建路由唯一人工编辑点（x-opencode-free 在此）
│   ├── custom-routes.yaml    生成后的自定义路由配置
│   └── registry-lib.mjs      注册表读取工具库
├── scripts/
│   ├── query-cost.mjs        “模型 X 花了多少钱 / 占比多少” 命令行工具
│   ├── gen-custom-routes.mjs 由 user.yaml 生成自定义路由配置
│   ├── validate-custom-routes.mjs 自定义路由配置校验
│   └── run-tests.mjs         统一验证入口：语法检查 + 自动发现的全部测试（含发现守卫，自动选 Electron Node）
├── test/                    放进来就会被执行（*.test.mjs，无需注册；见 §十）
│   ├── account-pool.test.mjs 账号池回归测试（需 DSH runtime 读 app.asar；全量门禁）
│   ├── compaction.test.mjs   虚拟模型 contextWindow / 压缩预检回归测试（task-5，需 DSH runtime；全量门禁）
│   ├── config.test.mjs       配置 schema 声明回归测试（E1A，2 条纯逻辑，--unit 白名单）
│   ├── cooldown-consistency.test.mjs 双冷却权威一致性契约回归测试（14 条纯逻辑，--unit 白名单）
│   ├── cost-stats-cache.test.mjs 成本统计结果缓存回归测试（6 条纯逻辑，--unit 白名单）
│   ├── custom-routes.test.mjs 自建路由生成 / 校验回归测试（需 DSH runtime；全量门禁）
│   ├── evidence-recency.test.mjs 证据 3 天窗口回归测试（6 条纯逻辑，--unit 白名单）
│   ├── fallback-intelligence.test.mjs 兜底轮次排序 / provider 轮转 / 轮次上限 / 墙钟预算 / 截断去噪 / 早停回归测试（纯逻辑 2 + adapter 30，--unit 白名单）
│   ├── health-snapshot.test.mjs 健康快照纯函数回归测试（16 条纯逻辑，--unit 白名单）
│   ├── health-taxonomy.test.mjs 健康失败码分类一致性回归测试（E0A1，10 条纯逻辑，--unit 白名单）
│   ├── health.test.mjs       健康层回归测试（65 条纯逻辑，--unit 白名单）
│   ├── hydration-billing.test.mjs 水合计费证据回归测试（12 条纯逻辑，--unit 白名单）
│   ├── latency.test.mjs      延迟度量与速度因子回归测试（需 DSH runtime；全量门禁）
│   ├── ledger-read.test.mjs  账本流式读取 / 上界 / 退出同步落盘回归测试（10 条纯逻辑，--unit 白名单）
│   ├── loading.test.mjs      加载路径回归测试（需 DSH runtime；全量门禁）
│   ├── note-failure-override.test.mjs noteFailure 冷却覆盖契约回归测试（E1D，3 条纯逻辑，--unit 白名单）
│   ├── persistence.test.mjs  冷启动水合回归测试（task-6，19 条纯逻辑，--unit 白名单）
│   ├── pricing.test.mjs      定价降级与解析顺序回归测试（纯逻辑，--unit 白名单）
│   ├── probe.test.mjs        probe 缓存新鲜度回归测试（D1，8 条纯逻辑，--unit 白名单）
│   ├── query-cost.test.mjs   query-cost 报表段回归测试（task-8，11 条纯逻辑，--unit 白名单）
│   ├── ranking.test.mjs      路由排序回归测试（纯逻辑，--unit 白名单）
│   ├── remote-surface.test.mjs @Remote 路由面契约回归测试（9 条纯逻辑，--unit 白名单）
│   ├── routing-tier.test.mjs tier 选择 / relax 诊断 / 手填标签回归测试（task-7，14 条纯逻辑，--unit 白名单）
│   └── speed-sla.test.mjs    速度 SLA 配置与账本标定回归测试（12 条纯逻辑，--unit 白名单）
│                             共 37 个测试文件 / 565 条断言（全量，2026-12-01 实测）；--unit 白名单 23 个测试文件 / 424 条（384 通过 / 40 跳过，2026-12-01 实测）
├── locale/{en,zh}.json       插件显示元数据
├── docs/DETAIL.md            插件管理器详情页
├── icon.svg                  原创图标
└── README.md                 本文档
```

---

## 三、三处 P0 修复

### P0-1 —— 重试叠加（代价最高的一处）

注册的 smart 路由使用显式零重试策略：
`resolveRetryPolicy({mode:'normal', maxRetries:0, retryableCodes:['SERVER']})`。

`retryableCodes` 必须非空，因为 normal 策略的 schema 要求 `.min(1)` —— 空数组会被拒绝。在 `maxRetries: 0` 下，外层 `agent/request-error` 永远无法把整条链重放 5 次（审查中最坏情况是 3 跳 × 6 = 18 次计费请求）。`ABORTED` 永远不会被转换成可重试的 finish。

### P0-2 —— 虚拟模型的可发现性

`SmartAdapter` 覆写了以下方法：

- `listModels()` —— 对外只声明 1 个单段虚拟模型（智能 `smart`，provider `smart`），让图形界面、ACP 与子代理的模型发现都能选中它；`balanced/cost/speed` 是偏向而非目录条目，由 `ranking.strategy` 表达，链路仍是一条 `smart` 链。思考强度不进目录，由 `defaultEffort` 设置项选择，`smart/auto` 等组合 id 仅保留内部解析与历史兼容。
- `imageRequestPricing()` —— 委托给第一跳真实 hop 的适配器，避免图片请求被 “4 chars/token” 兜底启发式错误计价。
- `providerRetryPolicy()` —— 返回 P0-1 解析出的零重试策略。

另外 `resolveModel()` 委托给 `runtime.resolveModelInfo()` —— **不是** `runtime.resolveModel()`；后者在 `LlmRuntime` 上并不存在，第一跳就会抛 TypeError（性能审查，task-25 捕获）。

### P0-3 —— 真实跳次的可见性

每次跳次尝试之前，适配器都会向当前会话追加一条可忽略（ignorable）的插件记录：
`plugin:dsh-smart-provider/hop-selected`，载荷为
`{event:'smart/hop-selected', hopIndex, provider, model, accountId, failureCode, at}`
（`accountId` 标识真正服务本次尝试的账号池账号）。

为什么用插件记录而不是原始 `smart/hop-selected` 事件：DSH 的会话持久化层拒绝恢复含有未知**不可忽略**事件类型的日志。插件记录是官方认可的仓库外扩展方式 —— 可忽略、fork/恢复时保留、可用 `pluginRecordOf()` 读取。所需的全部事实（hopIndex、实际 provider/model、触发的失败码）都在其中。

**验证口径：** 在解压后的会话日志上用 `grep 'hop-selected'`；不要期待存在一个名为 `smart/hop-selected` 的顶层事件。

---

## 四、账号池 —— “多账号” 是池化，不是扁平跳链

**模型与账号是两个正交维度。** 切换链决定**试哪个模型**；账号池决定**用哪个凭据/路由**服务该模型。某个账号遇到 402 不再冻结整个模型。

```
model: deepseek-v4.1-flash
  ├── account A  (route opencode-go,      key ref KEY_A)   健康
  ├── account B  (route opencode-go-alt,  key ref KEY_B)   冷却中
  └── account C  (route opencode-zen,     key ref KEY_C)   健康
```

DSH/pi-ai 每条 provider 路由只绑定一个 key（单 `apiKeyEnv` —— 已核实），因此**同一厂商的第二个账号 = 第二条 provider 路由**。池记录 `model -> account[]`，每个账号形如
`{id, provider(route), credentialRef, models[], health}`。

### 选择逻辑（两层）

1. **模型层** —— `resolveChain(outerModel, chains)` 产出有序的 `{provider, model}` 跳次；未配置 chains 时用 `discoverAutoChain()` 从实时注册表生成的中立 `smart` 链（旧 `chains.auto` 迁移为 `chains.smart`）。
2. **账号层** —— 对每一跳的模型，池把它展开为该模型所有健康账号，排序规则：本跳自身路由上的账号优先，然后最少使用优先（轮询）。转向下一个模型之前，会尝试该模型的每一个健康账号。
3. **冷却是账号级的** —— 只以 `SmartAdapter.cooldowns` 中的 `accountId` 为键（原来是 `provider/model`）。账号 A 上的 402 只跳过 A；同模型的账号 B、C 仍然可选。
4. 一旦有任意内容块（content chunk）发出，响应即提交 —— 仅在建立前回退的规则不变。

### 池策略（按账号，2.24.0）

`account.ranking.poolStrategy` 四档（`auto` / `rotate` / `failover` / `cost-perf`），按账号可配、只对**同提供商**（`provider ===` 当前链跳 provider）的账号子序列生效。hop-provider 无任何标注时行为逐字节不变；把标注写在非本 hop 提供商的账号上，对该 hop 无效（等它成为 hop 才生效）。

分组规则：hard priority 层先行 → 层内按配置出现序分连续组（无标注账号各自成默认组）→ 组内按各自策略排序：

- `auto` —— 全局最佳比较器（插件智能扩展点；一期语义即全局最佳，后续按账本维度数据演进）。
- `rotate` —— 使用量升序，tie 配置序。
- `failover` —— 本账号 `priority` 升序、忽略全局 strategy/legacy。
- `cost-perf` —— cost-first 评分（含 reliability / speed 证据）；订阅账号按 `quotaCost` 折算。

策略只重排 `plan()` 的账号尝试顺序；模型 / hop 顺序、冷却 / 健康门禁、首个成功即返回语义不变。已知轻微：hop 子序列内部分标注时，未标注的 hop 账号各自成默认组、按配置序；`poolStrategyOrder` 假设 cfg 已归一化（生产路径已归一化）。

**账号维度聚合（2.24.1）**：`observedAccountAttempts(rows, { minSamples = 5 })` 按账号聚合账本尝试维度：`attempts` / `failures` / `rate429`（429 失败 ÷ attempts）/ `cooldownUntilMs { median, max }`（`cooldown_until_ms` **到期时刻**的中位与最大，非冷却时长）/ `retryAfterMs` 中位 / `attemptsToSuccess`（按 `request_id` 取组内首个可用 `attempt_index` 的中位）/ `firstTrySuccessRate`。`minSamples` 默认 5 可注入；无效值逐指标剔除；样本不足 / 无值省略键；空 / 畸形输入 → `{}`。只读，不改 `plan()` / 选择行为，为 AUTO 策略提供数据基座；接入 `publicRankingView`（恒含 `accountDimensions`，无账本 `{}`，不泄内部键）、evidence 注入（同窗口、仅非空、计入「无证据跳过 reconfigure」与注入日志）与 `smart-status`。真实账本口径：116,243 行 / 70,099,107 bytes，3 天窗口 48,971 行 → 7 个账号；主账号 48,286 attempts / 41 failures / rate429=0。

同厂商要加第二个账号时，不要试图给同一条 route 配两把 key：注册**第二条 provider 路由**，并在 `accounts[]` 里给两个条目各自的 `credentialRef`；池策略只在这条同提供商子序列内生效。订阅 / OAuth 型双开在 `llm-pi-ai` 结构上不可行（登录流按 catalog provider id 唯一注册），详见 `docs/调研报告-同提供商多账号与订阅多开可行性.md`。

### 配置（可选）

在插件配置里加 `accounts` 数组，每一项即一个账号：

```json
{
  "chains": {
    "smart": [{ "provider": "opencode-go", "model": "deepseek-v4.1-flash" }]
  },
  "accounts": [
    { "id": "go-primary", "provider": "opencode-go",     "credentialRef": "OPENCODE_GO_API_KEY",  "models": ["deepseek-v4.1-flash", "glm-5.3-flash"] },
    { "id": "go-alt",     "provider": "opencode-go-alt", "credentialRef": "OPENCODE_GO_KEY_B",    "models": ["deepseek-v4.1-flash"] }
  ]
}
```

- `id` —— 稳定的账号标识；**这是冷却键**，也是跳次记录与成本行里写入的 `accountId`。
- `provider` —— 已存在的 DSH 路由名（一条路由 = 一个 key）。把第二个账号注册为 `llm-pi-ai.providers` 里的第二条路由即可，无需改动 DSH 生产代码。
- `credentialRef` —— 仅用于文档与脱敏展示；真实 key 始终留在 DSH 凭据中，绝不写入此配置。
- `models` —— 该账号可服务的模型 id 列表。

显式账号会替换同一路由上的隐式跳次账号，因此配置池不会重排既有链。`normalizeAccounts()` 会丢弃格式错误的条目（缺 id/provider/models、id 重复），而不是让请求失败。

### 向后兼容（未配置 `accounts` 时）

当 `accounts` 缺失或为空，`AccountPool` 处于隐式模式：每个链跳次恰好对应一个账号，id 为 `hop:<provider>/<model>`，尝试顺序即链顺序，冷却/可见性/成本保持原有的 per-hop 语义。**只有配置池路径是新行为；默认路径逐字节不变。**

---

## 五、账号择优 ranking（P1，默认启用 + 中立等权）

`ranking.js` 提供多因子账号评分（成本 / 速度 / 等级 / 负载），**默认启用、中性排序**；显式 `enabled:false` 或 `strategy:'legacy'` 时排序完全保持旧行为（路线优先 + 最少使用）。策略预设：`legacy` / `balanced` / `cost-first` / `speed-first` / `tier-first` / `custom`；`cost-first` 以真实价格证据把免费 hop 置前，`speed-first` 按已测 TTFT 升序、未测量排后，其余保持中性池顺序。权重可自定义并在保存时归一化到和 = 1；典型 token 配比仅影响排序、不影响计费；`historical` 账本反哺用最近 N 条真实成本记录校正配比，但**不能反推真实单价**。配置字段清单见 `lib/ranking.js` 的 `RANKING_CONFIG_SCHEMA`。账号级字段见同文件的 `ACCOUNT_RANKING_FIELDS`，其中计费 / 额度相关两项：

| 字段 | 标签 | 类型 | 取值 / 范围 | 默认 | 显示条件 | 说明 |
|---|---|---|---|---|---|---|
| `costModel` | 计费形态 | enum | `metered` / `subscription` / `free` | `metered` | —— | 订阅制用额度消耗代价代替价格 |
| `quotaCost` | 额度消耗代价 | number | 0–1（`min: 0`，`max: 1`） | —— | `costModel = subscription` | —— |

**速度因子的取值顺序（已落地）**：四段取值——① 本次会话进程内实测 EWMA（`ctx.speedEvidence`）> ② 账本冷启动派生的速度证据（`ranking.speedEvidence`，由 `observedSpeed` 从 `cost.jsonl` 的 `ttft_ms` / `tokens_per_second` 按 `account_id` 聚合中位数）> ③ 手填 `speedTier`（fast/normal/slow）> ④ 中性值 0.5。显式 `speed` 配置优先于账本派生 `speedEvidence`，但两者都低于进程内 EWMA。未启用 routing 或无任何证据时，评分结果与旧版逐字节一致（回归测试锁定：`speed factor fallback chain: measured > speedTier > neutral`、`byte-equivalence: no reliability evidence keeps scoreAccounts/rankAccountsForHop identical`）。2.2.0 起这条取值顺序在账号池的 `plan()` 阶段同样生效：`lib/account-pool.js` / `lib/adapter.js` 把按 `account_id` 归集的实测证据注入 `speedEvidence`，由 `test/account-pool.test.mjs` 与 `test/latency.test.mjs` 锁定。

**速度分档改为 ttft 主导（已落地；2.16.0 起阈值可配 + 可标定）**：实测样本按 measured ttft 分档（默认阈值）——≤800ms → fast(1.0)；≤2500ms → normal(0.6)；2500–8000ms 即便 tps≥40 也最多 normal(0.6)，不会判 fast；≥8000ms → slow(0.2)。只有 tps、没有 ttft 的样本保留 tps 分档（≥40 → fast / ≥12 → normal / 否则 slow）；无有效测量返回 null。旧版用 ttft/tps 取 OR（任一达标即 fast），把约 55%「首字慢但吐字快」的样本洗成快档、分档虚高。默认阈值 800/2500/8000ms 与 40/12 tps 是启发式分档，非 A/B 标定；2.16.0 起可用 `ranking.speedSla` 覆盖，或由账本自动标定（见下）。回归测试：`measuredSpeedScore bands real ttft/tps and returns null without data`、`measuredSpeedScore: high tps cannot whitewash a slow ttft`、`measuredSpeedScore: tps-only and no-data paths stay identical to before`（`test/latency.test.mjs`、`test/ranking.test.mjs`）。

**速度 SLA 可配置 + 账本标定（2.16.0）**：`ranking.speedSla` 五个字段——`fastMs` / `normalMs` / `extremeMs`（默认 800 / 2500 / 8000ms）与 `fastTps` / `normalTps`（默认 40 / 12）。缺省字段合并默认值，出现的字段必须有限正数且合并后满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整个对象无效。`ranking` 是 volatile 配置，改完即时生效、无需重启；优先级为「用户显式合法 `speedSla` > 账本标定 `speedSlaEvidence` > 默认阈值」，`rankAccountsForHop`（live comparator）、`scoreAccounts`、`explainScore` 用同一套有效 SLA。`{}` / `null` / 全非法类型 = 未配置（静默，标定照常生效）；有可用字段但非法（如 `{fastMs:3000}` 与默认 `normalMs:2500` 冲突）= 配置错误，激活时 warn 恰好 1 次并回落到「标定或默认」，不会吞掉标定。

**账本自动标定（`observedSpeedSla`）**：从 `cost.jsonl` 成功请求的 ttft 取 p40 / p75 / p95 作为 fastMs / normalMs / extremeMs（nearest-rank、取整、强制严格递增；tps 阈值不标定），样本门槛 200；`window=0`（默认）聚合全账本，`>0` 只取最后 N 行。2.20.0 起调用方只喂 `ranking.evidenceWindowDays` 控制的统一时间窗（默认 3 天，见 §九）。**这是负载级相对分位，不是绝对 SLA**：fast 恒约 40%，大上下文负载下「fast（ttft 4157ms）」是相对该负载的快；`explainScore` 也按标定后的档位显示。统一时间窗回放（55,477 行）实测 `fastMs 4157 / normalMs 5631 / extremeMs 8805`，全量口径对照为 `4205 / 5855 / 9848`；窗口内有效 ttft <200 时回落默认 800/2500/8000。诚实边界：账本速度样本约 99.98% 来自单一账号 `hop:x-opencode-free/hy4-flash-free`，标定是该账号所服务负载的观测，不是全局 provider 能力声明。

**证据时间窗统一（2.20.0）**：outcome / 速度 SLA / 可靠性 / 速度证据四类账本派生证据统一由 `ranking.evidenceWindowDays`（默认 3 天，clamp 1–365，非法回落默认）控制，且都用「时间窗内（剔除请求级失败行后的）全部行」（`window:0`），不再是 `observedReliability` / `observedSpeed` 各自的 last-200；`observedTokenMix` 仍用全量聚合配比。旧接线在真实账本上被最后 200 行里的历史风暴占满，主路由仅 16 样本 <20 门槛，reliability/speed 实际失效（回放均 null、0 账号）；改为窗内全部行后恢复：3 天窗 55,477 行，reliability 6 账号、speed 1 账号；主路由 samples=54,765、failRate=0.000803、slowRate=0.0368、ttft 中位 4,483ms、tps 中位 48.04。写在 `ranking` 对象里，但只在激活时读取一次，改完需重启；解析接受数字或数字字符串（`"7"`→7、`"3.9"`→3，数字 clamp [1,365]），boolean/array 显式回落默认 3（不做 `Number()` 强转）。

**速度证据的诚实边界（必须知道）**：当前生产账本 116243 行里，有效速度样本约 99.98% 集中在单一账号 `hop:x-opencode-free/hy4-flash-free`；这是该账号的观测，不是全局 provider 能力声明。失败行（`failure_code` 非空）绝不进速度证据。派生证据的 `samples` 计的是该账号所有成功且带 `account_id` 的行，真正带 ttft/tps 指标的约 92056 条——中位数基于有效指标值计算，`samples` 会偏高，别把它当「速度样本量」。回归测试：`observedSpeed aggregates the median ttft/tps of SUCCESS rows only`、`observedSpeed never lets a failed row into the speed evidence (red line)`（`test/ranking.test.mjs`）。

**账本读取与证据注入（2.22.1）**：激活时的账本读取改为异步流式（`createReadStream` + `readline`，逐行解析让出事件循环），主线程连续阻塞从 ~273–310ms 降到默认路径 4.4–6.1ms；`≤4MB` 小账本走同步快路径（实测约 19ms，低于 50ms 激活预算）；读取上界 256MB，超过时只读尾部并 warn（当前 70,099,107 bytes / 116,243 行不触发，语义不变）。证据计数与 2.22.0 完全一致（reliability 6、speed 1、cacheShare 1、outcomes 309、mix.input 7.334404、SLA 4157/5631/8805）。退出同步落盘见 §九。

**默认 costDir 解析与审计修复（2.22.2）**：`costDir` 默认空串时 `readCostConfig()` 返回 `dir: undefined`，旧代码用 `dir ? readLedgerRows(dir) : []` 把「空串=默认目录」当成「没有目录」，导致默认安装下账本证据从未注入（所有 wiring 测试都显式传了 costDir，六轮验收未发现）。2.22.2 起默认路径解析为 meter 目录（`initialCost.dir ?? meter.dir`，即 `~/.dsh/smart-provider`），2.15 兜底排序、2.16 SLA 标定、2.20 证据时间窗、2.21 请求级失败剔除、2.22 缓存占比在生产默认配置上首次真正生效；有账本行但证据为空时打一条 info，不再静默。另三项 P1：冷启动 L2 回放对缺失 / 非法 timestamp 行按 0 处理（输给 live 证据，不再制造启动冷却）；`observedOutcomes` 键统一为 `hop:provider/model`（显式账号配置下不再 MISS）；ABORTED（用户取消）不计入 reliability / outcome 证据。

**这些字段在设置页里直接可改。** 账号级字段（`tier` / `speedTier` / `priceTier` / `costModel` / `quotaCost` / `priceMultiplier` / `priceOverrides` / `priority` / `weight`）在「路由设置 → 账号池与择优」的账号行里编辑，取值来自 `lib/ranking.js` 的 `ACCOUNT_RANKING_FIELDS`（与 Host 同源，客户端不另写一份）。保存时按 Host 默认值补全、`quotaCost` 只在 `costModel=subscription` 时写入；整行按「展开原对象再覆盖」重建，所以用户手写的、模板里没有的字段会原样保留，不会被一次保存抹掉。

---

**账号级 ranking 嵌套路径（2.22.7）**：账号的 `tier` / `speedTier` / `priceTier` / `costModel` / `quotaCost` / `priority` 必须写在 `account.ranking.*` 里（宿主只读该嵌套块）；设置页 2.22.7 起按嵌套读写，顶层旧值只作为只读迁移回退（下次保存迁移并删除 flat 副本）。此前写在顶层会静默失效（`subscription` / `quotaCost` 被按 metered 计）。`priceMultiplier` / `weight` / `priceOverrides` 同样在 `ranking` 内。

## 六、三层健康自动管理（默认开启）

产品意图是“自动正确管理”，所以这套机制**默认开启**，用户只能显式关闭、不需要开启。它把「模型坏了」「账号坏了」「这个路由自带池，别插手」三种完全不同的故障分开记账：旧实现只有一个 `isHealthy = !cooldown`，把三者混成一团，且冷却中的账号永远收不到能证明它恢复的那次请求，恢复只能靠时间到点。

| 层 | 模块 | 负责什么 | 判定粒度 |
|---|---|---|---|
| L1 路由健康 | `lib/availability.js` | 模型/端点是否可用、是否免费 | 精确 `(provider, modelId)` 元组，绝不按 provider 或裸 modelId 合并 |
| L2 账号健康 | `lib/account-health.js` | 凭据/额度是否可用、冷却与半开恢复 | `accountId` |
| L2a 拓扑 | `lib/provider-topology.js` | 这个路由是不是自带账号池（是就别再包一层） | `provider`（仅作证据标签，不参与分类） |
| L7 接线 | `lib/health-setup.js` | 默认开启、opt-out、注册表共享 | —— |
| 探测 | `lib/probe.js` | 用一次真实极小请求替代“按模型名猜免费/付费” | `(provider, modelId)` |

三个注册表是**同一个对象引用**：适配器写入的就是设置页首屏读取的，没有第二份镜像。

### L1 —— 故障分类的关键纠偏

`classifyFailure()` 按 P0→P4 顺序判定，**请求形状问题绝不连累模型健康**：

| 优先级 | 类别 | 影响模型健康 | 例子 |
|---|---|---|---|
| P0 | `SESSION_HEADER` / `PARAM_COMPAT` | 否 | 缺 session 头、`max_completion_tokens` 不支持、`developer` role |
| P1 | `RENAMED` / `OFFLINE` | 是 | 404/UNKNOWN_MODEL，配合上游 id 列表判定重命名还是下线 |
| P2 | `QUOTA` / `RATE_LIMIT` / `AUTH` | 否 | 402、429、401/403 —— 这是账号层的问题 |
| P3 | `SERVER_JITTER` | 连续 3 次才降级 | 5xx、timeout、stream closed |
| P4 | `UNKNOWN` | 否 | 无特征指纹的裸 400 |

**这是设计里最重要的一条纠偏**：旧实现把所有 4xx 都塞进 `SERVER` 粗桶，于是一个参数不兼容的请求会把一个好模型打成不可用。现在裸 400 落 `UNKNOWN`，`max_completion_tokens` 这类消息落 `PARAM_COMPAT`，两者都不动模型健康。

状态机：`UNKNOWN → HEALTHY`（任意一次成功）；`OFFLINE` 连续 3 次 → `DEPRECATED`；`SERVER_JITTER` 连续 3 次 → `DEGRADED`。**双源零样本一定是 `UNKNOWN` 且 confidence 0，绝不判成“不可用”**。`DEPRECATED`/`DEGRADED` 也不从候选池删除，只是排到后面。

`updateHealth()` 是纯函数：返回新记录、不改入参；虚拟路由副本（如 `smart` 自身）**永不写健康**。

### L1 —— 免费/付费的证据等级

不靠模型名猜。**「真免费」自 v2.28.2 起只认三类证据（规则版本仍是 `free-signal-v2`，只收紧口径、未换版本号）**：① provider / model / name / group 名称含 `free`（大小写不敏感，等级 `weak`，未实测）；② 倍率或价格为 0 —— `priceMultiplier`/`multiplier === 0`、`costModel=free`（等级 `declared`，用户声明）或真实价格表零价行（等级 `measured`）；③ 探测 `probeVerdict === 'free'`（等级 `measured`）。名字与倍率两类可用于候选收录 / 筛选 / 排序代理，并显示「可能免费（未实测）」/「默认免费（未实测）」，**不写 L1 billingTier=FREE**；可被真实付费证据（probe `metered`、账本正成本、付费 billingSource、真实正价）推翻。**用户声明 `priceTier=free` 不再算免费信号**；账本/上游 `billingSource` 含 free/trial/bonus/allowance 的 billing 推断同样不再算。

`probeVerdict=unknown` 不阻断弱信号；估算零价（`estimated:true`）不是证据；只有有限数值 `0` 算倍率零。付费证据仍然最高优先，但只走否决方向：`verdict==='metered'`、真实正价行、正成本账本 / 付费 `billingSource`（高，0.95）> 自己的付费样本（高）。账本里 20 条以上 `cost=0` 样本（`confirmedFree`）**从 v2.28.2 起只作否决方向，不授予免费**；占位零从不作证。只有价格标记、没有任何真实样本时结论是 `UNKNOWN`，不是 `free`。L1 侧同步收紧：`lib/availability.js` 里裸 `cost <= 0` 不再累加 `freeSamples`，`billingTier=FREE` 只由 `confirmedFree` / 真实免费来源推出——「价格未知的占位 0」不再把模型标成免费档。

**重命名会强制清零计费证据**：旧价格不能顺延给新 id，必须重新确认，否则“省钱”就是假的。设置页账号行的「价格倍率」可直接修改（留空 / 非法值按 1，`0` = 声明免费）；当前部分路由 probe 多为 `unknown` 的根因已定论：探测经 `runtime.stream` 直连宿主未注册的 provider id，宿主未发上游即返回合成 error finish（`reason.failure.code=UNKNOWN`），故 verdict 恒为 unknown；即便透传 usage 也无 cost/billingSource，插件侧不在 verdictOf 放宽规则，不据此宣称任何模型一定免费。

免费标签分实测 / 声明 / 未实测三档；实测档按来源显示「已确认免费·价格表 / ·探测」后缀（v2.28.2 起 Host 不再产出 `billing` / `ledger` 两个来源标签，`client.js` 保留这两个键名只为新 client + 旧 Host 混版兼容），且按 `(provider, modelId)` 元组取证据（同名模型不跨 provider 串标）；账号倍率 0 属声明级，可被实测付费证据推翻。

### L2 —— 半开恢复，而不是时间到点自动复活

四个状态与排序权重：

| 状态 | 权重 | 含义 |
|---|---|---|
| `ACTIVE` | 1.0 | 最近一次真实请求成功 |
| `UNKNOWN` | 0.8 | 还没有证据 |
| `HALF_OPEN` | 0.5 | 冷却到期，**允许一次**真实用户请求来证明自己 |
| `COOLING` | 0 | 冷却中，不参与排序 |

冷却到期只会变成 `HALF_OPEN`，永远不会直接 `ACTIVE`；没有真实流量就一直停在 `HALF_OPEN`（**没有证据就没有恢复**）。每次真实请求消耗一个半开许可，结果是成功才回到 `ACTIVE` 并清零连击，失败则继续冷却。全程不需要探测请求。

基础冷却与连击退避（`base × 2^(streak-1)`，上限 24h）：配额 30min、鉴权 24h、限流 1min、抖动 5s。**第一次失败用基础值**，不是翻倍值。

失败分层：`SESSION_HEADER`/`PARAM_COMPAT`（请求构造问题）、`RENAMED`/`OFFLINE`（模型层问题）都**不冷却账号**——“谁的问题谁负责”。`UNKNOWN` 只加样本不惩罚。

### L2a —— 自带账号池的路由不要重复包一层

有些插件对外是一条路由、内部已经轮换多个账号。再给它套一层账号池，两个池会互相打架。所以先分拓扑，再决定要不要建账号层：

| 证据 | 优先级 | 判定 |
|---|---|---|
| `provider.aggregatesAccounts === true/false` | P0 | 直接采信声明 |
| 同一 provider+model 观测到 >1 个不同 `account_id` | P1 | 自带池 |
| 声明里有 `accounts`/`regions` 数组或 `pool` 能力 | P1 | 自带池 |
| 无任何结构化证据 | P2 | `UNKNOWN`（保守按 direct 处理，但标记未确认） |

**硬规则：没有 provider 名字白/黑名单**，分类只能来自结构化证据，`provider` 字符串只用于挂证据与告警。判定为自带池时不建账号层，但**不会静默丢掉**用户配置的 account —— 产生 `AGGREGATOR_ACCOUNTS_IGNORED` 告警交由首屏展示。用户可用 `forceAccountLayer: true` 显式覆盖，这是可逆的显式选择，不是产品默认。

### 探测 —— 一次 1 token，绝不挡人

客户端拿不到 `stream`（只有 Host 有），所以探测在 Host 侧：每个 `(provider, model)` 发**一次 max_tokens=1** 的请求，读 `usage.cost`/`billingSource` 得出 `free`/`metered`/`unknown`。结论写入 L1 并带正确的置信度；缓存 7 天，单次调用最多 3 个真实探测，超出返回诚实的 `unknown`（附身份，不隐藏）。`unknown` **永不阻断**——“不能挡”这条规则优先于任何猜测。

### 冷启动水合 —— 重放磁盘上已经证明过的证据（1.2.0）

`buildHealthDeps()` 交出的注册表是**空**的，于是 1.2.0 以前每次重载/重启插件，L1 的路由判决（`HEALTHY` / `DEGRADED` / `DEPRECATED`、免费还是付费的计费置信度）与 L2 的账号状态（冷却、连击、样本）全部清零 —— 而这些证据早已被真实流量证明过、就躺在 `cost.jsonl` 里，连 `rebuildFromLedger()` 都没有任何调用方。

现在激活时由 `lib/health-persistence.js` **纯读重放**一次：

- **L1 路由层** —— `cost.jsonl` 逐行走 `updateHealth()`，和实时路径、探测共用同一个分类入口（不另写第二套判定），键保持 `(provider, modelId)` 元组粒度，绝不按 provider 或裸 modelId 合并；`probe-cache.jsonl` 里记录的探测结论（`free` / `metered` / `unknown`）也回灌进 L1，同一 `(provider, model)` 只取最新一条，`unknown` 保持诚实样本、不硬判成免费。
- **L2 账号层** —— 同一批行交给 `rebuildFromLedger()` 重建冷却/连击/样本，结果**合并进适配器持有的那个注册表对象**，不是造一份新注册表：首屏读到的就是它。
- **上界 = 4 MiB 尾部字节窗 + 5000 行**（`DEFAULT_HYDRATION_BOUNDS`）。理由：最新几行才代表当前结论；两层本来就有样本上限（L1 滑窗 200、L2 按连击封顶），L1 的计费置信度 20 条免费样本即饱和，重放更老的行不会改变任何判决，只会增加启动耗时。字节窗从行中间开始的那半行会被丢掉，行窗超限时只保留最新 `maxLines` 行。**这两个是常量，没有暴露成用户配置**（见 §十一）。
- **只读 + 容错**：只 `open(file, 'r')` —— 不 mkdir、不 append、不改写。文件缺失（首次运行）、目录不存在、半行（进程被杀在 append 中途）、损坏行、非对象行一律不抛错：坏账本绝不能挡住插件激活。被跳过的行数与原因（`malformed` / `no-key` / `newer-live`）都进 info 汇总。
- **不覆盖更新的实时证据**：水合是 `ctx.effect` 里的 fire-and-forget（`apply()` 是同步的，激活不等磁盘），真实请求可能先落地。每行重放前都比对注册表已有记录的时间戳/`updatedAt`，已经有更新证据就跳过（`newer-live`）；时间戳缺失或非法的行按 0 处理，因此必输给任何实时记录。
- **`health=false` 时不水合**：显式关闭（`health:false` / `health.enabled:false` / `ranking.health.enabled:false`）时 `buildHealthDeps()` 返回 `undefined`，水合返回 `{hydrated:false, reason:'health-disabled'}`，**连文件都不打开**，legacy 路径逐字节不变。
- **一行 info 汇总**，可用来核对实际重放了什么（实际是一条单行，下面为便于阅读折了行）：

```
smart health hydrate: cost.jsonl rows=224 replayed(L1)=224 skipped(L1)=0 (malformed=0 no-key=0 newer-live=0)
  L2 accounts=3 (newer-live=0 no-account=0) | probe-cache.jsonl rows=3 replayed=1 skipped=0
  (malformed=0 duplicate=2 newer-live=0) | total skipped rows=0 | truncated lines=0+0 bytes=0+0
  | bounds maxBytes=4194304 maxLines=5000
```

这是本机 2026-11-25 对真实账本的一次只读重放：224 行只落到 **4** 个 `(provider, modelId)` 键 —— 行数不等于路由数，L1 是按元组归集的；`probe-cache.jsonl` 的 3 行里 2 行同键被 `duplicate` 计数、只回灌最新 1 条。

### 关闭方式

`health` 与 `ranking.health` 都是 volatile，设置页改完即时生效，无需重启。任一种写法即关闭，且关闭后代码路径逐字节回到 legacy：

```json
{ "health": false }
{ "health": { "enabled": false } }
{ "ranking": { "health": { "enabled": false } } }
```

`health` 里可调 `accountHealth`（`halfOpenPermits` / `backoffFactor` / `maxCooldownMs` / `defaultCooldownMs`）、`topologyOpts`（`declaredFlag` / `observedAccountIds` / `declaration`）、`virtualProviders`（额外虚拟路由；`smart` 永远在内）、`currentIdList`（判定重命名用）。

### 设置页结构（2.2.0：三个 Tab；2.5.0 视觉精简）

设置页的 Tab 从四个收敛到三个 —— 普通用户 30 秒内只需要「看状态 / 选怎么选 / 看花费」。原「切换链」与「账号池 + 择优」合并进同一个**路由设置**，但两张卡各自保留自己的保存按钮与保存语义（`chains` 与 `accounts`+`ranking` 是两个独立的写操作，不会一次改动牵连另一块）。2.5.0 起三个 Tab 按 Apple HIG 风格精简信息层级：总览 hero 合并配置事实与健康摘要、预设按钮只在总览一处；花费与健康把明细 / 趋势 / 账本收进「详细数据」折叠、明细首屏只看 Top 10，健康两表改为摘要行 + 可展开明细（异常默认展开）；版本号行新增 GitHub star 入口。所有折叠只改变信息层级，字段与读写语义不变。

| Tab | 内容 | 写什么 |
|---|---|---|
| **总览** | 当前链路与模型池状态、账号健康摘要、探测结论、一键策略预设（`balanced` / `cost-first` / `speed-first`）、花费入口 | 预设按钮同时写 `ranking.strategy`、`ranking.routing.strategy`（层一档位读的是后者，只写前者等于「点了一键预设但档位没变」）与该预设权重；首屏常驻，不必先滚到别的卡 |
| **路由设置** | **模型定位只读展示**：静态识别规则（三句说明 + 四档）+ 逐台真实定位表（`modelPositions()`，只读，详见 §七）<br>切换链卡：按模型分组的跳次编辑、保存、**清空自定义链路**（二次确认后写 `chains: {}`，回到默认空 `smart` 链 + 自动发现）<br>账号池与择优卡：账号行（`id` / `provider` / `credentialRef` / `models` / 等级与计费细节）/ 排序策略与权重 / 精选权重 | 模型定位区只读、无手填控件（手填仍走配置）；两张卡各写各的键；账号卡只有在你真的改过 `ranking` / `routing` 时才写该键，加个账号不会顺手关掉择优 |
| **花费与健康** | 成本概览（总花费 / 笔数 / 免费·付费·失败 / 按 provider）+ 逐笔明细（时间 / 模型 / tokens / **ttft** / **tok/s** / 花费 / 状态）+ 账号健康与冷却面板（见下） | 只读（`@Remote` 真账 + 实时注册表），唯一写操作是手动「重新读取」 |

交互约定（2.2.0 一并落地，都锁在 `client.js` 里、不需要配置）：

- **保存入口常驻卡片头**：不展开任何折叠区也看得见；草稿与打开时快照有差异即显示「未保存」。
- **切 Tab 保护**：路由设置里有未保存草稿时切 Tab 会先确认（「切换（丢弃修改）」/「留在本页」），绝不静默丢改动。
- **删除二次确认**：删链路组 / 跳次 / 账号，第一次点击变成确认按钮，3 秒不确认自动回退。
- **加载 / 空 / 错三态分家（`loading` / `ok` / `error`）**：加载中、真的没有数据、通道出错各有各的文案与颜色，不拿空表冒充「没有数据」；缺值一律显示「—」，空值 / 零值 / 读取失败三者不混说（零就是零、失败就说失败）。
- **诊断折叠**：`form` / `state` / 错误码这类内部串收进默认折叠的「诊断」，只有失败时默认展开。
- **对话页预估总额 pill（2.4.0，2.4.1 补齐设置入口）**：三个 volatile 配置项 `costPillEnabled`（默认 `false`，只有显式 `true` 才显示）、`costPillPosition`（默认 `conversation.input.right`；可选 `conversation.session.header.utilities` 会话标题栏工具区 / `conversation.input.dock` 输入框上方条目；非法值回落默认）、`costPillRefreshMs`（默认 60000 毫秒，最小 1000 毫秒）。2.4.1 起总览首屏有「对话页消耗显示」卡片，三个字段都有控件且即时写回，不必再手改配置。显示的是 `@Remote` 真账 `statsSince()` 的两位小数美元累计值与当前统计起点；「立即刷新」按钮常驻，定时刷新只在配置了间隔后运行且页面不可见时暂停。2.22.9 起统计起点缺失时显示「无通道」空态（不再静默早退），手动刷新有 disabled / 刷新中 / 已刷新 / 错误反馈，2.23.1 起提示 4 秒后自动清除（不再常驻）。详见 §六末「对话页预估总额 pill」。

> 配置入口说明：2.23.0 起自定义设置页的「路由」Tab 新增「高级参数」区块，提供 `timeoutMs` / `fallbackMaxAttempts` / `fallbackBudgetMs` / `costDir` / `costEnabled` 五个 volatile 控件（保存即生效、无需重启）；也可继续通过插件配置表单 / 配置文件修改。
- **对话框原生强度控件现在显示（2026-11-28 口径）**：`lib/tier-ids.js::virtualReasoningDeclaration()` 声明 6 档 `reasoning.efforts`（auto + 关闭/低/中/高/极高，默认 auto），`lib/adapter.js` 的 `listModels`/`resolveModel` 给 smart 条目补上 `reasoning` 字段，满足宿主 `ModelSelect.tsx:498` 的 `reasoning !== undefined` 条件——对话框原生 Effort 行出现，用户可在原位置像其他模型一样选强度。auto 涵盖 off：默认档省略参数、按模型与任务动态裁决；手动选档若首跳不支持（免费首跳只有 off）则降级注入合法的 off 档，不硬发高档。原生 effort 名受宿主 codec（`z.string()`）限制：zh 显示中文、其余语种英文回退；设置页 7 语 `virtualEffort.*` 文案键保留不动。不改选路链路、不换首跳。详见 `SPEC-2026-11-27-smart-provider.md` §7.1。
- **账号字段可编辑且不丢未知字段**：`speedTier` / `priceTier` / `costModel` / `quotaCost` / `priority` 直接在账号行里改（取值来自 `lib/ranking.js` 的 `ACCOUNT_RANKING_FIELDS`，与 Host 同源）；`quotaCost` 只在 `costModel=subscription` 时写入；整行按「展开原对象再覆盖」重建，用户手写的其他键原样保留。
- **`credentialRef` 可输入**（只写引用名，绝不写明文 key；留空表示用 DSH 已登录账号），模型选择器支持关键字搜索 / 只看免费 / 全选。
- **不完整行不再静默丢弃**：账号行缺 `id` 或缺 `provider` 会被标红并拦住整次保存，而不是被 `filter` 掉还提示「已保存」。

### 设置页「账号健康 / 冷却」面板（1.3.0）

这一块此前只有一段占位说明。现在它读的是 Host 的实时注册表，不是估算、也不是缓存镜像：`lib/remote.js` 的 `@Remote` 方法 `smartProvider.accountHealth()` 把 `index.js` 注入的惰性 reader 结果交给纯函数 `lib/health-snapshot.js`（`buildHealthSnapshot()`：无 I/O、不改入参、永不抛错；读路径**不写注册表**，`COOLING` 过期是纯推导成 `HALF_OPEN`，有效冷却取账号记录与适配器两层 `until` 的较大值）。

面板两张表：**账号池状态**（账号 / 路由 / 状态 / 剩余冷却 / 连续失败 / 尝试次数 / 成功·失败样本，链路派生的隐式账号标「自动派生」）与**各模型路由健康**（路由 / 模型 / 健康 / 计费档 / 可信度 / 样本）。状态只有四种读法：

| 显示 | 什么时候 | 颜色 |
|---|---|---|
| 暂无数据 | 没有任何样本，或字段缺失 / 值畸形（`UNKNOWN`）| 中性灰 |
| 健康 | 最近一次真实请求成功（`ACTIVE` / `HEALTHY`）| 绿 |
| 冷却中 | 正在冷却；剩余时间取两层 `until` 的较大值 | 警告色（**不是红**）|
| 半开待验证 | 冷却到期，等一次真实请求证明自己 | 警告色（**不是红**）|

**诚实约定**：零样本一律显示「暂无数据」，绝不显示「不可用」，也绝不因为"没有坏消息"就涂成绿色；未知值一律退中性灰。健康层被关闭时（`health: false` / `health.enabled: false` / `ranking.health.enabled: false`）面板直接说「健康层当前是关闭的」，不假装正常、不拿空表冒充健康；通道本身不可用时显示诊断行，把失败原因摊开而不是静默留白。刷新方式是**快照时间 + 手动「重新读取」按钮**，刻意不用 `setInterval` 倒计时 —— 定时器在设置页反复挂载/卸载时会泄漏。

### 对话页预估总额 pill（2.4.0，2.4.1 补齐设置入口）

设置页（`costPillEnabled` 等字段）配置的是对话页的累计估算成本显示，默认关闭：只有显式 `"costPillEnabled": true` 才挂载，读的是 `@Remote` 的 `smartProvider.statsSince()` 真账汇总（`cost.jsonl`，按统计起点过滤），显示两位小数美元金额与当前起点；读取失败显示错误行，不拿估算占位冒充真账。2.4.1 起总览首屏直接提供「对话页消耗显示」卡片（开关 / 位置 / 刷新间隔三个控件），保存即生效、无需重启。

| 配置字段 | 默认值 | 取值 / 说明 |
|---|---|---|
| `costPillEnabled` | `false` | 显式 `true` 才显示；volatile，即时生效 |
| `costPillPosition` | `conversation.input.right` | 挂载点三档：`conversation.input.right`（输入框右侧紧凑位）、`conversation.session.header.utilities`（会话标题栏工具区）、`conversation.input.dock`（输入框上方条目）；非法值回落默认档 |
| `costPillRefreshMs` | `60000` | 定时刷新间隔，最小 1000 毫秒；**定时监控默认关**（初装不轮询），手动「立即刷新」按钮常驻；页面不可见时暂停并中止在途请求，回到前台再续 |

**「从现在重新统计」的清理语义**：先二次确认（「只设置新统计起点，不删除成本账本。确定继续？」），确认后 `smartProvider.clearStats()` 只在 `cost.jsonl` 旁的 `stats-state.json` 写入新的 `since` / `clearedAt`，**账本文件逐字节不变**，健康证据也不受影响；pill 与「花费与健康」页的累计数从新起点重新计数，历史行仍在磁盘上。它不删除、不回滚任何账本数据。

**健康命令的数据来源（2.22.4）**：`smart-health` / `smart-status` 与设置页健康面板读同一份权威快照（`healthReader()` → `buildHealthSnapshot`，L2 account-health 优先、legacy cooldown 兜底）；`healthSingleCooldown` 开启时 legacy cooldown Map 不写入，命令不再误报「全健康」。`smart-health` 每行含 `state`（HEALTHY / DEGRADED / COOLING），`smart-status` 的 `cooldowns` 为快照中的 COOLING 行并附 `health:{enabled,accounts,cooling}` 摘要，旧字段保留。

**请求级失败的健康去噪（2.22.5）**：同一请求内同一失败签名覆盖 ≥4 个 provider 时，adapter 从第 4 次起跳过 `#noteAttemptOutcome` / `#setCooldown`（前 3 次无法判定仍写，有界），签名与早停照常；冷启动 `hydrateHealthEvidence` 在 `timeout_truncated` 过滤后复用 `dropRequestLevelFailures`，风暴组不再回放（日志 `request-level-skipped=N`）。实测 6 provider 风暴：cooldowns / L1 / L2 只含前 3 个。

**健康层关闭与实测计费显示（2.22.8）**：`health.enabled:false` 时 Overview / AccountsTab 显示专用文案（`overview.healthDisabled` / `accounts.healthDisabled`），不再误报「账号 0 · 冷却 0」或「尚未配置 API Key」；空态只在 enabled 且 `count===0` 时出现。计费列由 `bestTag` 选择器驱动（free measured 3 / declared 2 / weak 1 / 实测付费 `level:'none'` + 真实 source 记 1 / `source:'none'` 哨兵 0），`freeForAccount` / `freeForRoute` 委托 `accountHealthTag` / `routeHealthTag`，经账号表与路由表两个真实调用点到达 `freeTagText` → 「实测计费（按量）」；`source:'none'` 仍显示「暂无数据」，ledger 免费 / declared / 无 tag 路径不变。

## 七、两层智能路由 routing（P2，默认启用 + 中立等权）

### 配置方式

routing 配置嵌在 `ranking` 对象下（`schema.js` 的 `routing` 字段声明为 volatile，配置页可改、无需重启）。默认启用、中性排序：完全没有用户 `ranking` 配置时由 `index.js` 注入 `DEFAULT_RANKING_CONFIG.routing`（`enabled:true` / `balanced`）；用户显式写了 `ranking.routing` 时以其为准，`null` 或 `enabled !== true` 时该代码路径完全不运行、逐字节回 legacy。字段格式：

```json
{
  "ranking": {
    "enabled": false,
    "strategy": "balanced",
    "routing": {
      "enabled": true,
      "strategy": "balanced",
      "tierPolicy": "auto",
      "weights": { "cost": 0.25, "speed": 0.25, "tier": 0.25, "load": 0.25 },
      "positionOverrides": { "vendor/model": { "tags": ["reasoning", "longctx"] } },
      "tierLimit": 2,
      "longContextTokens": 200000,
      "dynamicAuto": []
    }
  }
}
```

- `enabled` —— 未显式配置时宿主注入默认 `routing`（`enabled:true` / `balanced`）；只有显式 `ranking.routing.enabled !== true`（含 `null`）才逐字节走 legacy。
- `strategy` —— 8 种预设之一：`balanced` / `cost-first` / `speed-first` / `reasoning-first` / `longctx-first` / `vision-first` / `legacy` / `custom`；`balanced` 是中立默认，省钱（cost-first）是显式选择。
- `tierPolicy` —— 层一强制层（`auto` 不强制；`reasoning-first` / `longctx-first` / `vision-first` 会强制优先选对应位置）。
- `weights` —— 层二账号评分权重，自定义时归一化；routing 启用时会覆盖 ranking 的权重。
- `positionOverrides` —— 手动指定某模型的位置标签（键用 `provider/model` 或 `model`）。**两种形态都受支持**：上面示例的对象形态 `{ "vendor/model": { "tags": ["reasoning"] } }`（**主推**，与 `registry/position-overrides.user.yaml` 里的 `overrides` 完全同形，方便同一份东西在文件与 cordis 配置之间搬），以及数组形态 `{ "vendor/model": ["reasoning"] }`。

两种形态都先做小写 / 去空格 / 白名单过滤，再与 catalog 自动推导出的能力标签**保守合并**（合并，不是替换）。**可感知的行为变化**：1.2.0 之前实现只读 `.tags`，于是 README 自己写的数组形态是**静默无效**的 —— 你照文档配了 `positionOverrides`，`selectTiers` 依旧报 `no tier matches ... relaxing`，且没有任何提示；现在数组形态同样生效，两种写法等价。
- `tierLimit` —— 最多选几个候选层（默认 2）。**语义**：非有限值（`NaN`）、`-1`、`0` 一律回落到默认 2（以前 `-1` 会静默少一层、`0` 会匹配上了也一层都不选，直接和「层一永不阻断请求」的契约打架）；小数向下取整（`2.9 → 2`）；`1` / `2` 正常切片。
- `longContextTokens` —— 长上下文判定阈值（默认 200000；tokens 用 chars/4 估算，仅用于选路、不用于计费）。
- `dynamicAuto` —— 动态 auto 链；只在用户没有配置该 outer model 与 `*` 时生效，显式配置始终优先（向后兼容）。

### 位置标签：自动推导 vs 手填

`derivePosition()` 从模型 catalog 元数据自动推导：

- `reasoning === true` → `reasoning`
- `contextWindow >= 200000` → `longctx`
- `input` 含 `image` → `vision`
- `tool !== false` → `tool`（聊天模型默认具备，保守策略避免误杀）
- 所有模型都带 `general`

自动结果总是保守、不会因缺元数据而失败。手填（`positionOverrides`，对象形态 `{tags:[...]}` 与数组形态 `[...]` 都收，见上）走的是**合并**而不是替换：手填标签经小写/去空格/白名单过滤后并入 catalog 自动推导出的能力标签，来源标记为 `auto` / `user` / `mixed`。合并是有意的——早期版本用替换，结果给一个免费模型打上 `thrifty` 就把它的 `vision` 冲掉了，能力过滤静默失效。

`thrifty` 与 `swift` **永远无法自动推导**：它们描述的是「便宜」和「快」，catalog 里没有这两个字段，只能靠 `positionOverrides` 手填（`registry/position-overrides.user.yaml` 就是为此存在的）。手填适合 catalog 元数据缺失或不准确时纠正位置。设置页只**只读展示**定位结果与识别规则，**不提供手填控件**；手填请直接改上述配置 / 文件。

### 设置页「模型定位」只读展示（一期）

原先藏在「路由设置 → 账号池卡 → 详细设置（默认折叠）→ 智能路由（两层）」深处的模型定位说明，现已提到设置页显眼位置，并新增一张逐台真实定位表。两者都**只读，不是可编辑表格**：

- **静态识别规则（三句文案 + 四档）**：这是只读说明、不是可编辑的表格；每台模型的定位由自身能力自动推导（如是否支持推理、图片、长上下文）；个别模型可另外手填（仍走配置文件，见上，无 UI 控件）。「任务怎么识别（只读）」按用户口径分四档：**带图片 → 多模态档；要用工具 → 工具型档；要推理 → 深度思考档；内容超长 → 长文本档**。
- **逐台真实定位表**：通过新增的 `@Remote` 方法 `smartProvider.modelPositions()` 读取 Host 侧的逐台定位快照，每行展示模型、定位 tags 与来源（`auto` / `user` / `mixed`）。**逐个模型的真实能力来自 Host 投影**：`session.modelCatalog()` 的 strict codec 经实测**只投影 `id/name/description/reasoning{efforts}/badge`**，没有 `contextWindow` / `input` / `tool`，推理档用 `reasoning.efforts` 代理（efforts 非空即推理）；wire 上 tags 只有 `reasoning` / `multimodal` / `tool` / `longctx` / `general` 五种（内部 `vision` 投影为 `multimodal`）。**读不到逐台数据时显示「未确认」空态、不展示猜测结果、不伪造行**。数据源是 Host 侧纯投影（`adapter.routes` + `resolveModelInfo` 能力 + `positionOverrides`）后调 `derivePosition()`，不是前端拿 catalog 字段自算 —— 前端自算已证伪（见 §十一）。
- **手填仍走配置**：「个别模型可另外手填」继续写 `ranking.routing.positionOverrides` / `registry/position-overrides.user.yaml`，本期不新增 UI 手填控件。

### relax 诊断 —— 从「一句话」到「照做就行」（1.2.0）

层一没有候选匹配时不阻断请求：所有可用路由原样放行（relax）。这条规则没变，变的是**告警内容**。以前只报任务类型（`smart routing: no tier matches task "reasoning"; relaxing to all available routes`），你自己得去猜为什么、该改哪里；现在首行**字面保持不变**（`grep 'relaxing to all available routes'` 的老做法继续有效，诊断是紧跟其后的续行），续行把整件事说清楚。

本机直接调用 `selectTiers()` 的实测输出（两个假想路由都不带 `reasoning`）：

```
smart routing: no tier matches task "reasoning"; relaxing to all available routes
  task: kind="reasoning" signals=[hard-tokens]
  needed position tag(s): "reasoning" — no candidate route carries "reasoning"
  candidate routes (2) and the position tags they do carry:
    - vendor/cheap-flash: tool, general
    - vendor/big-flash: tool, general, longctx
  why "reasoning" is missing everywhere: auto-derived only when the model catalog reports reasoning:true
  fix — declare the tag for a model you actually have (both shapes below work, copy either one):
    "ranking": {"routing":{"positionOverrides":{"vendor/cheap-flash/<model-id>":["reasoning"]}}}
    registry form: {"overrides":{"vendor/cheap-flash/<model-id>":{"tags":["reasoning"]}}}
    key = "vendor/cheap-flash/<model-id>" (replace <model-id> with a model served by route "vendor/cheap-flash"); a bare model id also works
  note: tierPolicy only reorders which tier is tried first; it cannot invent a tag that no route carries
  relax outcome: all 2 route(s) stay available; the request is NOT blocked
```

诊断固定给出五件事：缺的是哪个位置标签；每个候选路由**实际**带哪些标签（超过 8 个路由会截断并注明「还有 N 个」，不刷屏）；这个标签为什么自动推导不出来（每种标签一条原因，例如 `longctx` 只在 `contextWindow >= longContextTokens` 时自动出现，调大阈值会让更多请求掉进这个坑）；**可复制**的修法（cordis 配置形态与 registry 形态各一份，键用候选里第一个真实路由）；以及 `tierPolicy` 只能改「先试哪层」、**不能凭空造出没有路由携带的标签**这条边界。最后一句明确 `NOT blocked`。空路由列表也留一行可行动告警，不再静默返回 `[]`。

### 向后兼容

P2 的全部逻辑前置于 `if (this.routing)`，未启用时 `classifyTask` / `derivePosition` / `selectTiers` / `resolveRoutingPolicy` 一个都不会运行；`resolveChain` 的 `dynamicAuto` 也只在没有显式链时介入。**未配置 routing 时行为逐字节等于现状**；配置错误只会 WARN 并回退 legacy，不会崩溃。

---

## 八、成本统计设计

DSH 自身没有货币级计量（`dsh-token-meter` 明确说 “not a billing record”），因此本包自行计量：

1. **token 来源** —— 适配器在终止 `finish` 块之前捕获 `{type:'usage'}` 块（携带 `inputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`）。正常、出错、中止的流都会保留 usage，因此 token 计数可靠。
2. **价格来源** —— 定价是用户数据，不随包分发真实单价。默认加载的是 `lib/pricing.json`（产品默认表，只含由 `scripts/gen-custom-routes.mjs` 从本地注册表生成的零价免费档声明，当前 4 行）；真实单价通过 `DSH_SMART_PRICING_FILE` 环境变量或 `registry/pricing.user.json` 导入（解析顺序：环境变量 → `registry/pricing.user.json` → 产品默认表）。两者都缺时，无表可查的模型返回 tier 粗估（`known:false` / `estimated:true`，金额恒为 0），绝不用任何账号的历史价格冒充单价。作者当时的 151 行真实价格导出降级为 `lib/pricing.example.json`，仅作导入格式示例，**不在默认加载路径**。记录的是公开标价/token，**不是账单** —— 未建模订阅与折扣；缺字段按降级表回退。
3. **JSONL 行** —— 每个完成的 hop 追加一行到 `~/.dsh/smart-provider/cost.jsonl`，字段包括：`timestamp`、`outer_model`、`actual_provider`、`actual_model`、`input_tokens`、`output_tokens`、`estimated_cost_usd`、`hop_index`、`failure_code`，以及 `account_id`（服务该尝试的池账号；未配置池时为 `hop:provider/model`）和诊断字段：`cache_read_tokens`、`cache_write_tokens`、`usage_complete`、`price_known`、`request_id`、`seq`。其中 `request_id` 2.21.0 起是**每请求一个 id**：adapter 在 `stream()` 开始时生成一次，同一请求的配置链与兜底轮所有尝试共享；`CostMeter` 缺省 / 空串仍回退 UUID，因此旧调用与旧行仍是「一行一个 id」（历史行行为不变）。
   **延迟度量字段（缺数据时整段不写，不留 0 或 null）**：`started_at` / `first_token_at` / `finished_at`（ISO 时间戳）、`ttft_ms`（首 token 延迟 = first_token_at − started_at，两端点齐备且有序才写）、`duration_ms`（本次尝试总耗时）、`tokens_per_second`（输出 token 数 ÷ 全时长；DSH 的 usage 块只有 token 计数、没有逐 token 时间线，因此刻意用全时长而非 first_token_at 之后的时间窗，不做无依据的细化）。`lib/cost-stats.js` 对含这些键的行原样聚合，对不含的旧行行为不变。
   `usage_complete=false` 表示没有上报 usage 块（不是“零 token”）。
4. **非阻塞写入** —— 入队只是内存 push；后台 flusher 按批（默认 16 条或 2 秒）执行一次 `fs.appendFile`。不等待流。磁盘错误转给 `ctx.logger.warn`，绝不传播进 LLM 流。
5. **「花费与健康」Tab 真账** —— `lib/cost-stats.js` 读真实 `cost.jsonl` 并聚合（总花费 / 免费笔数 / 付费笔数 / 失败笔数 / 按 provider 拆分），经 `lib/remote.js` 的 `@Remote` 服务 `smartProvider.cost()`（概览）与 `smartProvider.costDetail()`（逐笔明细 + 按模型汇总 + 节省估算）提供给设置页，不依赖估算占位。明细列为 时间 / 模型 / tokens / **ttft** / **tok/s** / 花费 / 状态，缺值显示 `—` 而不是 0；明细的 strict codec 覆盖全部 6 个延迟字段（`started_at` / `first_token_at` / `finished_at` / `ttft_ms` / `duration_ms` / `tokens_per_second`），否则它们会在过线时被静默剥掉。降级路径（`costDetail` 抛错时）返回冻结的 `EMPTY_COST_DETAIL`，形状与 strict schema 逐字段一致 —— 面板不会因此永久停在加载态。**成本趋势按本地自然日分桶**（`localDayOf()`，逐时刻取时区偏移，DST 行不错位），不按 UTC 切日；老账本不迁移，读时按当前时区重新分桶。
6. **查询脚本** —— 命令行回答花费 / 占比 / 失败率 / 延迟问题（1.2.0 起报表追加两段，见下）：

```bash
# 按实际模型汇总（含花费占比列）
node scripts/query-cost.mjs

# 单个模型：美元花费及占全部记录花费的比例
node scripts/query-cost.mjs --model kimi-k3

# 按外层模型 / provider / 账号 / 时间过滤
node scripts/query-cost.mjs --outer smart
node scripts/query-cost.mjs --provider opencode-go
node scripts/query-cost.mjs --account acctA
node scripts/query-cost.mjs --by-account          # 按 account_id 汇总花费
node scripts/query-cost.mjs --since 2026-11-23
```

**报表结构（1.2.0 起）**：前两段（花费汇总 + 分组花费表）**逐字节不变**，老用法不受影响；其后追加两段：

- **failure rate（按分组）** —— 该组 `failed / calls`。只有真的写了 `failure_code` 的行算失败；`failure_code` 缺失、`null` 或空串算成功（不会把「没记失败码」误读成失败）。
- **latency（按分组）** —— `ttft ms` 均值、`p50 ms`、`ttft n` 样本数、`tok/s` 均值、`tps n` 样本数。
  - **缺延迟键的老行不计入延迟统计**，绝不当成 0ms —— 一个 0 会把均值静默拉低，报出一个从未观测到的「变快」。`ttft_ms` 真的等于 0 是合法样本，「没有这个键」是另一件事，两者不能混。
  - `p50` 用 **nearest-rank**，不做插值：偶数样本的插值中位数是任何一次请求都没产生过的数字，这份报表只印实测值。
  - 样本 <3 时在 `ttft n` 后打 `*`（一两行的均值不是趋势）；某组某个指标没样本打 `-`；整次选择都没有延迟样本时打一行诚实的空态文案，而不是一片 0。
  - 垃圾值（`"abc"`、`NaN`、`Infinity`、负数 ttft、0 tok/s）进不了统计，报表里永远不会出现 `NaN` / `Infinity`。

本机实测（2026-11-25，真实账本 221 条，`node scripts/query-cost.mjs`，退出码 0）节选：

```
failure rate (per route):
  route                                           calls  failed   fail%
  workbuddy/deepseek-v4-pro                           3       0    0.0%
  workbuddy/deepseek-v4-flash                         2       0    0.0%
  deepseek-account/deepseek-flash                   216       0    0.0%

latency (per route):
  route                                           ttft ms  p50 ms  ttft n    tok/s  tps n
  workbuddy/deepseek-v4-pro                             -       -       0        -      0
  workbuddy/deepseek-v4-flash                           -       -       0        -      0
  deepseek-account/deepseek-flash                     415     318     182    153.8    182
  '-' = no sample for that metric (rows without the key are skipped, not counted as 0)
```

前两条 route 的 `-` 正是「1.1.0 之前写下的老行没有延迟键」：它们照常计入 `calls` / `failed`，但不贡献任何延迟样本。

---

**成本统计缓存（2.22.6）**：`readCostStats` / `readCostDetail` 使用模块级结果缓存（不是行缓存，避免内存翻倍）：键含 `source|mtimeMs|size` 与查询参数（stats 的 `since`、detail 的 `offset`/`limit`）；每次 `statSync` 取 mtime/size，命中且未过 TTL 返回同一对象；TTL 默认 30s（测试可注入 `ttlMs`），最多 8 条、命中刷新、淘汰最旧；写入 / 创建文件自动换键失效，缺文件用 `missing` 键且零统计不变。`smart-cost` 改走同一读取器，输出字段不变。实测 70MB 账本：stats 首次 310.3ms → 命中 0.080ms，detail 首次 379.4ms → 命中 0.091ms；命中返回同一对象，append 后 records 1→2 且自动失效。取舍：detail 翻页到新 offset 仍会整读一次账本（≤200 行/页、8 条上限），相比改动前「每次都整读」无回归。

## 九、配置说明

默认链在 `lib/chains.js`，内置表刻意为空；未配置时由 `discoverAutoChain()` 从实时 DSH 注册表生成中立 `smart` 链（旧 `chains.auto` 迁移为 `chains.smart`）。插件配置的 `chains` / `accounts` / `ranking.routing` 都是 volatile（配置页改完即时生效，无需重启）。

**链路外层键（现行契约）**：`chains` 只编辑/保存 1 个外层键 `smart`；旧 4 键配置（`balanced` / `cost` / `speed` / `smart`）仍向后兼容可读，但不作为当前设置目标。未配置 `chains.smart` 时 Overview 显示「自动发现」，由 `discoverAutoChain()` 产出的中性池按 `ranking.strategy` 偏向排成单链。此前用真实 model id 作外层键会在保存时被宿主静默丢弃。

**兜底轮次上限 `fallbackMaxAttempts`（2.15.0）**：配置链耗尽后，适配器会从实时发现的路由里再试最后一轮，该字段限制这一轮最多尝试多少条已发现路由。默认 `32`，取值 1–500：非有限值、0 或负数回落默认 32（不是关闭兜底），小数向下取整，超过 500 按 500 处理。它是 volatile 配置，改完即时生效、无需重启；2.23.0 起设置页路由 Tab「高级参数」有该字段控件（留空不写默认，clamp 1..500），也可通过插件配置表单 / 配置文件修改。作用边界：**只约束「发现路由兜底轮」**，配置链本身的逐跳尝试与语义完全不变。兜底先按「免费/零价优先 → 账本成功历史（有成功记录优先、失败率仅作同成功次数内的次级比较）→ 发现顺序」排序，再按 provider 层内轮转：免费层全部优先，其后是 outcome 层与发现层；层内每个 provider 的最佳路由先于同层该 provider 的第 2 条路由，避免 32 的预算被单一 provider 的几十个模型吃满（实测轮转后前 32 跳覆盖 13/14 个 provider）。排序主键仍是 cost-first（免费/零价先于付费），轮转只在其上按 provider 交错；无证据时排序比较器与旧版一致，轮转只在同一 provider 有多条路由时产生交错（每 provider 1 条路由时与旧版等价）。轮内同一失败签名（`failureSignature`：失败码 + 脱敏 message，300 字符 + `…[truncated]`；message 为空时等价 code-only；与账本请求级剔除共用）出现在 ≥4 个不同 provider 上会提前结束该轮（请求级失败签名，继续空转无收益，保留最后一个失败作为最终错误），`ABORTED` 与已发出可见内容后的失败不计入早停。真实账本中两次风暴各让一轮兜底走过 300 条路由（已发现 305 条、5 条被过滤），耗时 58.1s / 58.6s（约 194–195ms/跳）；32 的上限把 300 跳收敛到 32 跳（约 6s）。2.17.0 起另有墙钟预算 `fallbackBudgetMs`（默认 60s）约束实际等待时长，见下。

**兜底墙钟预算 `fallbackBudgetMs`（2.17.0 引入，2.18.0 升级为真正墙钟上限）**：配置链耗尽后的兜底轮除了次数上限，还受墙钟预算约束。默认 `60000`（60s），volatile（改配置后即时生效、无需重启）。计时从**第一次兜底尝试**开始；2.17.0 的初版只在下一次 dispatch 前检查预算（最坏等待 = 预算 + 一次完整超时），2.18.0 起每次兜底尝试的超时被截断为 `max(1, min(该次配置超时, 剩余预算))`，所以最坏等待 ≈ 预算（实测 3 路由 ×160ms / 预算 240ms 时，兜底末跳只跑 79–81ms、兜底轮 ≈240ms = 预算），不再是「预算 + 一次完整超时」。仍不 abort 已发出内容的请求，只有已 emit 内容（establishment boundary 后超时解除）或宿主忽略 AbortSignal 时才可能超出预算。作用边界：只约束「发现路由兜底轮」，配置链完全不读预算、超时也不截断（实测配置链 2 跳 ×200ms、预算 50ms 时两跳各 200/201ms 都跑满）；与 `fallbackMaxAttempts`、同类失败签名早停是三个独立限制，取最先触发者。非法值、0、负数回落默认 60s（不是关闭保护），**没有上限**——显式设极大值等于由用户自行关闭保护，属用户选择。截断超时仍按 SERVER 归类（与既有 30s 超时同口径），但**不再写账号冷却、模型健康与排序证据**：截断是「没预算」不是「路由坏」，写冷却/健康会自伤健康路由。账本行新增可选 `timeout_truncated: true`（仅截断时写，旧行/普通行该键不存在）；`observedOutcomes` 与 `observedReliability` 跳过该标记行（可靠性里不进任何分母），截断失败也不计入同类失败早停签名；最终错误仍为 SERVER 并保留 lastFailure，截断轮文案追加 ` (fallback budget)`（普通 per-attempt 超时无后缀）。冷启动健康回放同样跳过标记行（日志 `budget-skipped=N`）。注意口径差异：`cost-stats` / `query-cost` 的失败笔数**仍包含**截断行（成本视角：这次尝试确实没产出），只有健康/排序证据去掉它。

**高级参数（设置页，2.23.0）**：路由 Tab 新增「高级参数」区块（`AdvancedSettingsCard`），提供 5 个 volatile 控件：`timeoutMs`（占位 30000；留空 / 非法不写，有限值 clamp ≥1）、`fallbackMaxAttempts`（占位 32；clamp 1..500）、`fallbackBudgetMs`（占位 60000；clamp ≥1000）、`costDir`（文本，占位默认 `~/.dsh/smart-provider`；trim 空时写 `''` 回退默认目录）、`costEnabled`（开关，默认 true）。写入经白名单 `ADVANCED_VOLATILE_KEYS` + 唯一 `mutate([{op:'set', path:[key], value}], revision)`，只写宿主 schema 的 volatile 键、不产生宿主不认的键；保存即生效、无需重启。2.23.2 起保存进行中的第二次 blur 会记入 pending，当前保存完成后补存最新值（单飞、不并发 mutate）；剩余 P3：数值仅在 blur 时提交。

**速度 SLA `ranking.speedSla`（2.16.0）**：写在 `ranking` 配置对象里（`ranking` 是 volatile 配置，改完即时生效；设置页未单独渲染该字段，按 ranking 配置 / volatile 通道生效）。字段与默认值：`fastMs` 800 / `normalMs` 2500 / `extremeMs` 8000 / `fastTps` 40 / `normalTps` 12。示例：

```json
"ranking": {
  "speedSla": { "fastMs": 4157, "normalMs": 5631, "extremeMs": 8805 }
}
```

缺省字段合并默认值；出现的字段必须有限正数，且合并后满足 `fastMs < normalMs < extremeMs`、`fastTps > normalTps > 0`，否则整个对象无效。优先级：用户显式合法值 > 账本标定 > 默认；`{}` / `null` / 全非法类型 = 未配置（静默），有可用字段但非法 = 激活时 warn 一次并回落「标定或默认」。账本标定口径与边界见 §五。

**证据时间窗 `ranking.evidenceWindowDays`（2.20.0）**：统一账本派生证据的时间窗——`observedOutcomes`（兜底排序）、`observedSpeedSla`（速度 SLA）、`observedReliability`（可靠性）、`observedSpeed`（速度证据）都只使用时间窗内的行，且用「窗内全部行」（`window:0`）而不是 last-200（2.21.0 起再剔除请求级失败行，见下）；`observedTokenMix` 仍用全量聚合配比（口径差异有意为之）。默认 `3` 天，clamp `[1,365]`，非法 / 0 / 负数回落默认。**读取期配置**：账本证据在激活时一次性注入，改完需重启才生效；`normalizeRankingConfig` 不保留该键，`index.js` 从原始 config 读取。解析接受数字或数字字符串（`"7"`→7、`"3.9"`→3，数字 clamp [1,365]）；boolean/array 显式回落默认 3（不做 `Number()` 强转）。缺失/非法 `timestamp` 的行保留；未来超过 `maxFutureMs`（默认 1 小时）的行丢弃；窗口内有效 ttft <200 时 SLA 回落默认 800/2500/8000 并有 info（无账本静默）。真实账本回放（116,243 行）：近 3 天 55,477 行；旧接线（全量 + last-200）reliability/speed 均 null（0 账号），新接线 reliability 6 账号、speed 1 账号；主路由 samples=54,765、failRate=0.000803、slowRate=0.0368、ttft 中位 4,483ms、tps 中位 48.04。

**请求级失败剔除（2.21.0，2.21.1 按签名精确化）**：账本 `request_id` 改为每请求一个 id（同一请求的多跳尝试共享；缺省/空串仍回退 UUID，旧行仍是一行一个 id）。回读证据时 `dropRequestLevelFailures(rows,{minProviders:4})` 按 `request_id` 分组，**对每个失败签名分别**统计 distinct provider：只剔除「该签名（`failure_code` + 完整脱敏 `failure_message`）覆盖 ≥4 个不同 provider」的失败行；同请求其它签名（如单 provider 的 QUOTA）保留，成功行保留；与兜底同类失败早停同一判定口径。只影响 outcome / reliability / speed / SLA 的证据行，`tokenMix` 仍全量；日志含 `request-level dropped=N`。历史行 id 唯一 → 对旧账本 no-op（回放：历史 116,243 行 / 116,243 唯一 id → 剔除 0；近 3 天 55,477 行 → 剔除 0；合成「storm(4 provider)+QUOTA+成功」6 行 → 保留 2 条（QUOTA+成功）、只剔 storm 4 行；端到端 41 行 → evidenceRows 21、dropped=20，QUOTA 证据保留）。限制（保守方向）：同请求内不同签名独立判定、不会互相连坐；账号级冷却 / 健康仍由 adapter 单独写入，不受影响；签名用完整脱敏 message，若同类失败在 4 个 provider 上各带 provider 前缀则不聚合（保守；真实风暴主签名覆盖 10 provider 仍成立）；`cost-stats` / `query-cost` 的失败笔数仍包含这些行（行照写），与证据层剔除是两套口径；`minProviders` 是内部参数、无配置入口，暂不做上下限保护。

**缓存占比折算（2.22.0，D3）**：`observedCacheShare(rows,{minSamples:20})` 按账号聚合成功行的 `share = Σcache_read_tokens / Σ(input_tokens + cache_read_tokens)`（失败行 / 无效 usage / 零 prompt 跳过，样本不足无条目）。`estimateTypicalCost` 在**非显式 tokenMix**且该账号有有效 `cacheShareEvidence` 时，把 prompt 权重（input + cacheRead 之和）按 share 重分配（`input' = prompt*(1-share)`、`cacheRead' = prompt*share`，总量不变、output/cacheWrite 不变），再按价格表 blend；显式 tokenMix 不重分配；cacheRead 价格缺省回退 input 时数学上是 no-op。缓存占比同样使用证据窗口内的 evidenceRows（含请求级失败剔除）。**方向不是普适折扣，而是按账号真实命中率重分配**：命中率低于全局口径的账号会更贵、高于的更便宜。合成价格表 `{input:3e-6, cacheRead:3e-7, output:1.5e-5}` + DEFAULT mix 实测：无证据 `2.735294e-6` → 有证据 `1.645558e-6`（-39.84%，付费路由 79%）；但换成账本观测 mix（约 96% 缓存）时，同一付费路由 79% 低于全局口径，估算反而约 +92.75%（主路由约 -0.2%）。真实账本（116,243 行）：主路由 `hy4-flash-free` share=0.960008（115,272 样本）/ 3 天窗 0.952886（54,721），付费路由 `opencode-go/deepseek-v4.1-flash` share=0.790753（87）。免费路由价格 0，有无证据均为 0，D3 无成本影响。`tokenMixExplicit` 是内部 provenance（默认/派生 false、显式 true、二次归一化保持），不进用户配置 / 序列化 / 表单。

**账本读取上界与退出同步落盘（2.22.1）**：`readLedgerRows(dir,{maxBytes:256MB,smallSyncBytes:4MB})` 用异步流式读取（`createReadStream` + `readline`，逐行 `JSON.parse`，坏行跳过、缺失文件视为冷启动空结果）；`≤4MB` 走同步快路径；超过 256MB 只读尾部并 warn（截断时丢弃可能被切半的首行）。`smallSyncBytes` 是测试注入 seam，上界夹到 4MB 同步预算（`1e9` 也只影响小账本快路径判定）。插件 dispose 调用 `CostMeter.closeSync()`：无在途 flush 时把队列剩余记录（≤16 条 / 2s 一批）用 `appendFileSync` 落盘、清掉 flush timer；若 flush 在飞则置 `closePending`，由 flush 的 finally 在 `flushing=false` 后同步写剩余队列，保证账本行严格按 `seq` 升序、不丢数据；之后 `record` 被忽略、重复调用不抛。实测：真实账本 116,243 行 / 70,099,107 bytes / truncated=false，默认异步读事件循环最大间隔 4.4–6.1ms（旧同步路径 310ms 级）；`smallSyncBytes:1e9` 读 70MB 仍走异步，timer 延迟 0.2ms（修复前 256ms）。

**账本目录与证据口径（2.22.2）**：`costDir` 为空串（默认）时解析为 `~/.dsh/smart-provider`（与 CostMeter 同目录，`initialCost.dir ?? meter.dir`），不再跳过账本证据；真实账本默认路径回放 rows 116,243 / bytes 70,099,107 / truncated=false，reliability 6、speed 1、cacheShare 1、outcomes 309、SLA 4155/5627/8800、主路由 failRate 0.000807。冷启动 L2 回放缺失 / 非法 timestamp → `fallbackNow=0`（与 L1 一致，输给 live 证据）。`observedOutcomes` 键契约：行含 `actual_provider` + `actual_model` → `hop:provider/model`，否则回退 `account_id`（与 adapter 的 `outcomeRank` 查找一致）。ABORTED 不是路由证据：`isRouteEvidenceFailure` 在 reliability（含分母）与 outcomes 中跳过，其它失败码不变。

**审计 P2 清理（2.22.3）**：① `failureSignature` 统一早停与请求级剔除（脱敏、300 字符 + `…[truncated]`、幂等、code 空 → UNKNOWN）；② 兜底轮转改为层内轮转（free → outcome → discovery），付费路由不再越过其它 provider 的免费路由；③ `filterRecentRows` 增加未来上界 `maxFutureMs`（默认 1 小时），未来行丢弃、缺失 / 非法 `timestamp` 仍保留；④ `smart-status` 经 `publicRankingView` 剔除 `effectiveMix` / `tokenMixExplicit` / `*Evidence`，不再序列化内部证据；⑤ cost-meter `tokenCount` 对 NaN / Infinity / 非数字字符串 / 负数归 0（数字字符串会被强转，口径是「非有限数值归 0」），不再写出 null。真实账本回放：rows 116,243 / bytes 70,099,107 / truncated=false；recent 55,231、dropped 0；reliability 6、speed 1、cacheShare 1、outcomes 309；SLA 4154/5626/8797。

**客户端契约清理（2.22.8）**：账号保存的删除列表扩为 9 键（6 核心 + `priceMultiplier` / `weight` / `priceOverrides`），读取 nested 优先、flat 回退并在下次保存迁移；cost pill dock 版式按真实 slot `conversation.input.dock` 判断（兼容旧 `input.dock`）；ru 的 `virtualModel.smart` 与客户端内联标签对齐（`Интеллектуальный`）。

自建路由（如 `x-opencode-free`）只在 `registry/custom-routes.user.yaml` 声明（唯一人工编辑点），改完跑 `node scripts/validate-custom-routes.mjs` 与 `node scripts/gen-custom-routes.mjs --write`；`credentialRef` 只放凭据引用名，绝不放明文 key。

**导入真实价格表**：定价是用户数据，插件不随包分发真实单价。把你的价格表写成一个 JSON 文件（格式参照 `lib/pricing.example.json`），然后二选一：设 `DSH_SMART_PRICING_FILE` 环境变量指向该文件，或放到 `registry/pricing.user.json`（随包一起被读取）。解析顺序：`DSH_SMART_PRICING_FILE` → `registry/pricing.user.json` → 产品默认表 `lib/pricing.json`（仅零价免费档声明）。都没有匹配行时，该模型返回 tier 粗估（`known:false` / `estimated:true`，金额恒 0），不会静默用错价。

要新增同厂商的第二个账号，在 `llm-pi-ai.providers` 里用独立的 `apiKeyEnv` 注册第二条路由（例如 `opencode-go-alt`）。然后要么加一条指向它的 hop（旧的扁平写法），要么——推荐——在 `accounts` 池数组里同时声明两条路由，使账号级冷却生效。两种方式都不需要改 DSH 生产代码。

**切勿**在 `llm-pi-ai.providers` 里添加 `smart:` 块 —— 该路由由 `registerAdapter` 注册，两边都做会触发 `DUPLICATE_ADAPTER`。

### 安装

DSH 的安装单位是「组合包」：profile 的 `dependencies` 里要有这个包，`dsh.profile.bundles` 里要选中它，它的 `cordis.patch.yml` 才会进入 patch 链。官方 `installBundle` 这三件事一起做，不需要手改：

- 图形界面：插件 → 添加插件 → 选择本目录；
- `dsh plugin --profile <profile> add link:<本包绝对目录>`（headless/CLI 环境同样可用，等价于 `plugin-cli.js <profile> add ...`）；
- 插件管理服务 / `plugin_manager` 工具的 `install_bundle`。

本地目录安装保存为 `link:` 依赖，源码改动直接生效、不必重装。装好且激活后，host 日志应出现：

```
dsh-smart-provider: declared smart configurable provider (Smart Gateway)
dsh-smart-provider: registered smart adapter with N chain keys
dsh-smart-provider: discovered N neutral auto hop(s) from live registry
```

按卸载：`dsh plugin --profile <profile> remove dsh-smart-provider`。

### 运行时依赖契约

- **只硬依赖 `llm` 服务。** `sessions` / `commands` / `credentials` 一律通过 `ctx.get()` 按需读取，缺失时对应功能降级（无 hop 记录 / 无只读命令 / 凭据名为空），**不会导致插件加载失败**。
- 用到的 DSH 包（`dsh-llm` / `dsh-session` / `dsh-typert-protocol` / `schemastery`）在 `peerDependencies` 里声明；DSH 兼容门禁对当前运行时（`0.2.2-rc.5`）判定为满足。
- 这些包一律通过 `lib/dsh.js` 的 manifest 锚点解析（profile → Electron resources → 各平台安装根），**不依赖「当前 profile 恰好装了它」**，所以 `link:` 进任意 profile（包括最小 headless）都能加载。

---

## 十、构建时已执行的验证

以下命令均在本包目录执行。DSH 运行时探针使用 `ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE"` —— 必须用 Electron 的 Node，因为 `@deepseek-ai/dsh-llm` 在 `app.asar` 内部，普通 Node 读不了 asar。

### 测试门禁：自动发现 + 发现守卫（1.2.0 的根治项）

**测试 hermetic（2.22.4 / 2.22.5）**：wiring 用例（`p1-wiring` 4 处、`timeout-wiring` 2 处）的 `apply` 一律传空临时 `costDir`，不再读用户真实 `~/.dsh/smart-provider/cost.jsonl`（套件 0.91s → 0.16s）；`pricing` 的 gen fixture 改用临时 `DSH_HOME`，`findYamlPackage` 从 `process.execPath` / `DSH_NODE_EXECUTABLE` 推导 app root（asar / unpacked / 已知安装根），asar 内 yaml 复制到临时 fixture 并 `createRequire` 校验，不可用时 `t.skip('yaml package not available')`——不再依赖 passwd 真实 home 的 profile。本机命中 `/opt/DSH NEXT/resources/app.asar/node_modules/yaml`，真实 / 空 HOME 均 skipped=0；整套门禁在两种 HOME 下均为 36 files / 529 tests / 529 pass / 0 fail / 0 skipped、退出码 0。

`scripts/run-tests.mjs` 不再维护硬编码清单，全量模式**扫 `test/*.test.mjs` 并全部执行**：**新增测试文件不需要注册**，放进 `test/` 且以 `.test.mjs` 结尾就会跑。

光有自动发现还不够：文件名拼错、扩展名写错、把一个 helper 停在 `test/` 里，都会变成「文件在磁盘上、却永远不执行」的假绿（连续三个 task 都踩过同一个坑：新测试躺在盘上而没人把它加进数组，门禁照样全绿）。所以门禁带**发现守卫**：`test/` 下只要有未被执行的 `.mjs` 文件，就非 0 退出并逐个点名，提示改成 `<name>.test.mjs` 或移出 `test/`。守卫在两种模式下都**先跑**（`--unit` 也一样），所以漏跑在最快的门禁上就会暴露；反向也兜住：`test/` 下一个 `*.test.mjs` 都没有时同样非 0 退出（否则「跑了 0 个测试」也会显示成功）。

本机实测（2026-11-25）：临时放一个 `test/_guard_probe.tmp.mjs` 后跑 `npm run test:unit`，**EXIT=1**，stderr 为

```
FAIL: 1 file(s) under test/ are never executed by the full gate:
  test/_guard_probe.tmp.mjs
Rename it to <name>.test.mjs (or move it out of test/) so it actually runs.
```

`--unit` 是一个**白名单子集**（当前 23 个测试文件：`health` / `ranking` / `query-cost` / `cost-stats-cache` / `routing-tier` / `chain-tier` / `tier-ids` / `persistence` / `hydration-billing` / `health-snapshot` / `remote-surface` / `probe` / `health-taxonomy` / `cooldown-consistency` / `note-failure-override` / `free-policy` / `free-ui-chain` / `stats-host` / `speed-sla` / `evidence-recency` / `ledger-read` / `d1d2-wiring` / `fallback-intelligence`）；其中 Electron-only 套件（`d1d2-wiring` / `fallback-intelligence`）的 adapter 用例在纯 Node 下自跳过，其余需要 DSH runtime 的测试文件会被明确打印成「不在 --unit 覆盖内」，不会被静默跳过；白名单里写了但文件不存在的条目会打 WARN —— 否则子集悄悄缩小又是一次假绿。

```bash
# 1) 一条命令跑完整验证门槛（语法检查 + 全部自动发现的测试，自动选运行时）
npm test
# => 发现 37 个测试文件；语法检查逐文件 ok；tests 565 / pass 565 / fail 0 / skipped 0（2026-12-01 实测，退出码 0）

# 2) 只跑白名单子集（23 个测试文件，任何 Node 都行，无需 DSH；会打印未覆盖的文件）
npm run test:unit
# => 23 个测试文件，tests 424 / pass 384 / fail 0 / skipped 40（2026-12-01 实测，退出码 0）

# 3) 不带 npm 时等价写法（全量就是发现出来的那批文件）
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/*.test.mjs

# 4) JSON 完整性（默认表当前 4 行零价声明；示例导出 151 行）
node -e 'const p=require("./lib/pricing.json"); if(p._rows!==p.entries.length)throw Error("mismatch")'
# 退出码：0

# 5) 真实 DSH 运行时冒烟（P0-1/P0-2/P0-3、回退、成本、会话记录）
#    退出码：0 —— 完整冒烟 PASS
```

**两套门禁口径（2026-11-30 实测）**：

```bash
# 纯逻辑子集：任何 Node 都行，不需要 DSH runtime
env -u DSH_NODE_EXECUTABLE node scripts/run-tests.mjs --unit
# => 23 个测试文件 / tests 424 / pass 384 / fail 0 / skipped 40，退出码 0

# 全量：必须用 Electron 的 Node（@deepseek-ai/* 在 app.asar 内部）
DSH_NODE_EXECUTABLE='/opt/DSH NEXT/dsh-desktop-next' node scripts/run-tests.mjs
# => 37 个测试文件 / tests 565 / pass 565 / fail 0 / skipped 0，退出码 0
```

（2.4.0 历史记录）FX3-5 是 `test/free-ui-chain.test.mjs` 的三处版本一致性门禁（package.json / `client.js` 的 `PLUGIN_VERSION` / CHANGELOG 标题），不是功能回归；收口文档落盘前红、落盘后绿，两轮均已实测。相对 2.3.x，本次新增注册了 `free-ui-chain` 与 `stats-host` 两套纯逻辑测试，另有 `free-signal-tuple` / `free-exact-price` 等套件随全量发现执行；准确清单以运行时输出为准。

此前两套门禁并发跑会出现偶发假红：`--unit` 里的探针 TTL 用例用 5ms TTL 卡「刚写完还算新鲜」的边界，与 `appendFile` 的落盘排队竞速（verifier 复现 25 次跑 2 次红）。该用例已改为**注入时钟**推进 —— TTL 判定是纯 `probedAt + ttl > Date.now()` 比较，用例内把 `Date.now` 换成可控值并在 `finally` 还原，过期靠推进时钟而不是睡眠，语义不变、不再依赖真实时序。并发跑也不会再假红；仍建议串行，便于读数对账。

运行时冒烟验证了：`LlmRuntime.prototype.resolveModel` 不存在而 `resolveModelInfo` 存在（task-25 的 bug）；零重试策略；`listModels` 中的虚拟模型（该次冒烟按旧 id 口径记录为 `smart/auto`；现行契约下目录只有一个单段模型 `smart`，强度由 `defaultEffort` 决定）；仅在建立前回退（AUTH 切跳、发出内容后的错误不切、ABORTED 永不切）；带 `usage_complete` 的 JSONL 行写入；真实会话中出现的 `plugin:dsh-smart-provider/hop-selected` 记录；以及该记录在会话恢复时被保留。

加载路径的 4 条断言（`test/loading.test.mjs`，需 Electron runtime）锁住两个真实缺陷：`inject` 只能有 `llm`（否则最小 profile 会卡在 `waiting for service`），以及 `lib/remote.js` 能在「profile 没有该包」时经锚点回退拿到 Typert 基类。

真实端到端（本机实测，2026-11-25，按当时旧 id 口径）：用一个最小 headless profile（`@deepseek-ai/dsh-base` + `dsh-headless` + 本包 + 一条真实 provider 连接器）把默认模型指向 `smart/auto`，执行 `dsh --profile headless --patch <overlay> "<prompt>"`。两次提问都拿到真实回答；`~/.dsh/smart-provider/cost.jsonl` 记下 5 行，`outer_model=auto`，实际路由为 `workbuddy/deepseek-v4-flash` 与 `workbuddy/deepseek-v4-pro`（链在两条真实跳次之间选择），最后一笔 `input=349 / output=11 / price_known=true / usage_complete=true / estimated_cost_usd=0.00096` —— 选路、真实调用、usage 捕获与计价全链路跑通（历史验收；新契约下插件内默认虚拟模型为单段 `smart`、强度 `auto` 由 `defaultEffort` 决定，宿主 profile 默认模型层已落盘为 `provider: smart` / `model: smart`。历史注：早期 profile 曾用免费路由 `x-opencode-free` / `hy4-flash-free`，现已迁到 `smart`）。

复现这个端到端（不需要碰 desktop profile）：

```bash
NODE="$DSH_NODE_EXECUTABLE"                        # Electron 二进制
ASAR="/Applications/DSH NEXT.app/Contents/Resources/app.asar"
# 1) 建最小 headless profile，装本包 + 一条真实 provider 连接器
ELECTRON_RUN_AS_NODE=1 "$NODE" "$ASAR/lib/plugin-cli.js" headless add "link:$PWD"
ELECTRON_RUN_AS_NODE=1 "$NODE" "$ASAR/lib/plugin-cli.js" headless add <provider 连接器包@版本>
# 2) overlay 把默认模型指到 smart/auto（旧 id 口径的历史脚本；新契约下插件内默认单段模型为 smart、强度 auto 由 defaultEffort 决定，宿主 profile 默认模型层已落盘为 provider: smart / model: smart；smart/auto 只是内部组合 id，不是 profile 里填的值）
printf '%s\n' '- id: agent-default-model' '  name: "@deepseek-ai/dsh-agent-default-model"' \
  '  config: { provider: smart, model: auto }' > /tmp/smart-override.yml
# 3) 一次性提问，答案经 smart 的链路由返回
ELECTRON_RUN_AS_NODE=1 "$NODE" "$ASAR/lib/desktop-cli.js" --profile headless \
  --patch /tmp/smart-override.yml "只回复 OK"
```

健康层的 55 条断言全部是纯逻辑回归（`test/health.test.mjs`），覆盖：故障分类的 P0/P2 不连累模型、5xx 与 404 的三次阈值、计费证据等级与重命名清零、账号冷却退避与封顶、冷却到期只变半开、半开只发一个许可、自带池路由不被冷却、拓扑无名字白名单、默认开启与四种 opt-out 写法、探测的 1 token 与 TTL 缓存命中。其中探测用例把缓存重定向到临时目录，不写用户家目录。

1.2.0 新增的三个纯逻辑 suite（条数均为本机实测：`node --test <file>` 逐文件跑出来的）：

- `test/persistence.test.mjs` **19 条** —— 冷启动水合：L1/L2/probe 三层分别重放、按 `(provider,modelId)` 归集、缺失文件与目录、损坏行 / 半行 / 尾部截断、行窗与字节窗上界（含边界对齐、过紧窗口返回 0 行）、默认上界就是 4 MiB / 5000 行、四种 opt-out 形态都不水合且不读文件、重放不覆盖更新的实时证据（时间戳为 0 的行必输）、以及「只读：不创建也不修改任何文件」。
- `test/routing-tier.test.mjs` **14 条** —— 层一选择与 relax 诊断：标签匹配与静默、relax 时点名缺失标签 / 候选实际标签 / 可复制修法、结构化证据 `explainTierMiss()`、候选列表截断、空路由列表仍有可行动告警、**positionOverrides 数组形态生效**、两种形态都接受且与 catalog 标签合并、`tierLimit` 的 `-1/0/NaN`/小数/1/2 语义、诊断是只读的且永不抛错。
- `test/query-cost.test.mjs` **11 条** —— 报表：混合账本里旧行被排除在延迟统计之外（不当 0ms）、全旧账本的空态文案、只有吞吐没有 ttft、空账本、垃圾延迟值不产生 NaN/Infinity、`ttft_ms=0` 是真实样本、`p50` 在 n=1..4 用 nearest-rank、失败率只认真实失败码、老 CLI 表面（花费列 / `--model` 脚注 / `--by-account` / `--since`）未变、缺账本路径是诚实空态、`--help` 记录了两段追加与排除规则。

注意：schemastery 的 schema 是可调用的（`Config({})`），不是 zod 风格（`Config.parse()`）；在加载器之外，volatile 字段返回的是标记对象，`apply()` 会做防御性强制转换。

## 十一、尚未验证 / 注意事项

- **水合上界是常量，不可配（1.2.0 的已知限制）**：`DEFAULT_HYDRATION_BOUNDS`（4 MiB 尾部字节窗 / 5000 行）没有暴露成用户配置。设计判断是「最新几千行足够决定所有判决」（L1 滑窗 200、L2 按连击封顶、计费置信度 20 条饱和），但这仍是一条硬编码假设：账本极端大、或某天真需要回放更老的证据时，改不了，只能等后续版本。
- **relax 诊断每次都完整打印**：诊断本身很有用，但 relax 是每次请求都会走的热路径 —— 如果一段时间里每个请求都 relax，同一份诊断会被反复刷进日志。按配置/按标签集合做 warn-once 去重还没做（已立 backlog 卡 task-11）。
- 成本估算是离线标价，未与 provider 真实账单对账；订阅与折扣未建模。
- 健康层的判定逻辑有完整单元回归，但**尚未与真实多账号故障场景对账**：半开恢复、连击退避、拓扑自动升级的收益数字依赖用户自己的资源和流量，本文档不承诺具体收益。真实效果的观察口径是 `cost.jsonl` 里的 `failure_code` 分布与 `smart-health` 命令输出的账号状态。
- P2 两层路由默认启用、中立等权；8 预设在真实多账号场景下的效果，依赖用户自己的配置与资源，本文档不承诺具体收益数字；可显式 `enabled=false` 关闭。
- 自动测速已落地：`cost.jsonl` 每行带 `started_at` / `first_token_at` / `ttft_ms` / `duration_ms` / `tokens_per_second`（缺数据不写字段），ranking 的速度因子按四段顺序取值（进程内实测 EWMA > 账本派生速度证据 > `speedTier` > 中性 0.5），分档以 measured ttft 主导（详见上方「速度因子的取值顺序」）。仍缺的是真实多账号场景下实测证据对选路效果的量化收益——那依赖用户自己的流量，本文档不承诺数字。
- HMR 的监听列表可能为空（日志 `watching []`）：此时**源码改动不会自动重载**，需要触发一次 profile 重组合（改配置 / 重装）或重启，宿主才会跑新代码。安装新组合包本身会立即触发重组合，不需要重启。
- 最小 profile 里没有 `sessions` 服务，因此没有 `hop-selected` 会话记录；该记录依赖 `sessions`，属可选降级（账本中的 `account_id` 仍然完整）。
- 配置页显示的 provider / model 数量随用户 DSH 实时注册表变化，文档不写死。
- **逐台模型定位表的数据通路（一期已实测）**：`session.modelCatalog()` 的 strict codec 逐字段核对后**只投影 `id/name/description/reasoning{efforts}/badge`**，不含 `contextWindow` / `input` / `inputModalities` / `tool`，且 `reasoning` 是 efforts 对象而非布尔值；旧稿「前端拿 catalog 能力字段自算定位」的设想已证伪。逐台真实定位表改走新增的 `@Remote modelPositions()`，由 Host 纯投影真实能力字段后返回 `{enabled, rows}`，每行 `{id, name, group, tags, source}`；读不到时显示「未确认」空态、不伪造行。该投影只服务只读展示，不改选路逻辑；手填仍走 `ranking.routing.positionOverrides` / `registry/position-overrides.user.yaml`。
- **对话页 pill 默认不显示（2.4.0；2.4.1 起设置页首屏可开关）**：`costPillEnabled` 默认 `false`，定时监控默认关；只有显式开启并配置 `costPillRefreshMs` 才轮询。它显示的是按统计起点过滤的**估算**累计成本（公开标价口径，不是 provider 真实账单），金额两位小数；默认挂载点是 `conversation.input.right`，其它挂载点依赖宿主提供的对话页插槽，插槽不可用时不要假设 pill 一定出现。
- **自动探测复选框与执行口径（2.4.1）**：未配置 `probeEnabled` 时显示勾选且确实执行自动探测，只有显式保存 `false` 才关闭；不再出现「界面显示关、后台却探测」的分叉。
- **「从现在重新统计」不是清账（2.4.0）**：`clearStats()` 只写 `stats-state.json` 的统计起点，`cost.jsonl` 与既有健康证据都不动；历史花费仍在磁盘上，只是不再计入显示金额。不要把它当作隐私清除或账单删除功能。
- **免费标签的「已确认免费」自 2.4.0 起带来源后缀**：价格表声明显示 `已确认免费·价格表`，探测显示 `已确认免费·探测`；v2.28.2 收紧后 Host 不再产出账本 / 账单来源的实测免费标签（`billing` / `ledger` 键在 `client.js` 只为新旧混版兼容保留），账本只保留否决方向。弱信号仍是「可能免费（未实测）」。免费标签按 `(provider, modelId)` 元组取证据，不再让同名模型跨 provider 串标；probe 多为 `unknown` 的根因已定论：探测经 `runtime.stream` 直连宿主未注册的 provider id，宿主未发上游即返回合成 error finish（`reason.failure.code=UNKNOWN`），故 verdict 恒为 unknown；即便透传 usage，其 TokenUsage 无 cost/billingSource，最多只能得到诚实的 unknown（evidence: `cost=0 without billing-source confirmation`），插件侧不在 verdictOf 放宽规则。
- **`yaml` 依赖的探测链（无写死家目录）**：`registry/registry-lib.mjs` 只在 DSH profile 里找 `yaml`，按 `DSH_HOME` → `HOME` → `os.homedir()` 的优先级组候选锚点（三者都指向**当前用户**，重复项去重后逐个尝试）。全部失败时抛错并列出试过的每个锚点，提示用 `DSH_HOME` 指安装根；**不再**回退到任何写死的他人家目录。该文件没有独立测试文件，因此这条改动靠全量门禁的语法检查 + 本机三种环境（普通 `HOME`、`env -u HOME -u DSH_HOME`、显式 `DSH_HOME`）的加载冒烟来守。
- **仓库目录移动后插件不加载（link 指向旧路径）**：profile 里用 `link:` 装本包时记录的是安装当时的绝对路径，仓库被移动 / 改名 / 重新克隆后这条 link 仍指向旧目录 —— 表现为设置页分区消失、插件状态不是 ACTIVE、日志里找不到 `plugin:dsh-smart-provider` 而是加载失败。修法：在 profile 上重新 link 到新路径（`dsh plugin --profile <p> add link:<新路径>`，或编辑 profile 清单里那条 link 指向），然后**重启 App**（或触发一次 profile 重组合）让宿主重新解析。注意 HMR 也救不了这种情况：监听的是旧路径。
- **桌面壳的 locale preference 当前读不到（宿主限制，待验证）**：DSH 桌面壳目前把 locale preference 读数恒定为 `null`，插件无法从该字段判断用户指定语言，因此界面语言跟随系统 / 浏览器设置（由 Host 的 locale 链决定），而不是用户在壳里选的语言。这是当前宿主的实际表现，插件不做 hack 去猜测或强行覆盖；宿主未来是否提供可读取、可指定的语言设置**尚待验证**，届时再按官方通道接入。
- **对话框原生强度控件现在显示（2026-11-28 口径）**：详见 §六「设置页结构」末条与 `SPEC-2026-11-27-smart-provider.md` §7.1；此处只记录结论——原生 Effort 行已出现，不改选路链路、不换首跳。

---

## English summary (secondary)

`smart` is a DSH meta-provider that fails over across your already-configured provider routes with an offline cost meter. It is a **general intelligent router**. The current contract exposes **1 virtual model**: `smart` (provider `smart`); `balanced` / `cost` / `speed` are biases on the intelligent route, not models or catalog entries. Bias is configured through the existing `ranking.strategy`: `cost-first` puts free hops first using real price evidence (not name guessing), `speed-first` sorts by measured TTFT ascending with unmeasured hops last, and other strategies keep the neutral pool order. `chains` edits and saves only the `smart` key (old 4-key configs remain readable); `discoverAutoChain()` / `refreshDiscoveredChains()` produce a neutral pool that is sorted into one chain by that bias. There are **6 thinking efforts** (`auto` + off/low/medium/high/max, default `auto`); effort is configured via `defaultEffort`, `auto` is a task-aware dynamic decision rather than a fixed mapping, and manual efforts fully override it. Model/effort names are localized in 7 languages (`virtualModel.smart` and `virtualEffort.*`; historical `virtualModel.balanced/cost/speed` keys remain for legacy text only); historical `<model>/<effort>` combinations remain for internal parsing and legacy compatibility only. In this project's development environment it is **installed and enabled**; new installers should check their own profile. Inside the plugin the default virtual model is Smart (`smart`) with `auto` effort, while the host-session default has now landed on the Smart virtual model: the profile `agent-default-model` is `provider: smart` / `model: smart` (single-segment catalog id), effort is set by the `defaultEffort` setting (default `auto`), and `smart/auto` is only an internal combined id, not the value filled into the profile. Verified capabilities include: `smart/auto` in real sessions (old-id-era verification), the `x-opencode-free` free first hop (cost=0, 213+ real ledger rows) with 402→paid fallback, a three-tab settings page (overview / routing / cost & health) with real pi-ai resources plus a read-only model-positioning view (the static four-rule task-recognition note promoted out of the collapsed advanced area, and a per-model real positioning table read through the new `@Remote modelPositions()` Host projection that shows each model's tags and source `auto`/`user`/`mixed`, shows an unconfirmed empty state when the per-model data cannot be read, and adds no manual-entry UI — overrides still go through `ranking.routing.positionOverrides` / `registry/position-overrides.user.yaml`), visible save buttons with an unsaved-changes marker, a switch-tab guard, two-step deletes, honest loading/empty/error states, collapsed diagnostics, and an `@Remote` real-ledger cost tab whose detail table carries ttft and tok/s columns and whose degraded payload matches the strict codec field-for-field, P1 resource adaptation (dynamic neutral chains, neutral .25 default, backward-compatible migration), P2 default-on, neutral-equal-weight two-layer routing (explicit `ranking.routing.enabled=false` returns byte-for-byte legacy, 8 presets; tier selection explains every relax with the missing tag, each candidate's real tags, a copy-pasteable positionOverrides snippet in either documented shape, and never blocks the request), and cold-start health hydration that replays cost.jsonl / probe-cache.jsonl into the same L1/L2 registries (read-only, bounded to a 4 MiB / 5000-line tail window, tolerant of missing, corrupt and half-written rows, never overwriting newer live evidence, and now distinguishing declared zero prices from the no-price-table placeholder so an estimated 0 never turns into a free claim), so a reload no longer erases proven health. The test gate auto-discovers every test/*.test.mjs (no registration) and fails when a file under test/ would never run (565 full-suite assertions across 37 suites; 424 whitelist assertions across 23 suites — 384 pass, 40 skipped — measured 2026-12-01, exit 0), and a settings-page "account health / cooldown" panel that renders the live runtime registry over `@Remote` `smartProvider.accountHealth()` (zero samples read "no data yet" in a neutral colour — never "unavailable", never a fabricated green; a disabled health layer says so instead of pretending; cooling and degraded states use the warning colour, never red; refresh is a snapshot timestamp plus a manual button, deliberately not a setInterval). Account-level ranking also defines `costModel` (`metered` / `subscription` / `free`, default `metered`; subscription uses quota cost instead of price) and `quotaCost` (a number in 0–1, shown only when `costModel` is `subscription`). See `docs/DETAIL.md` for the plugin detail page and the design docs under `docs/` for the full design rationale.

---

## 支持本项目

如果这个插件帮你省了心、省了钱，或者单纯觉得它做得还行，欢迎给仓库点个 star ⭐ —— 你的一个星是对我们最大的鼓励，也让更多人能发现它。感谢！

仓库地址：[https://github.com/pengtang1024/dsh-smart-provider](https://github.com/pengtang1024/dsh-smart-provider)
