# 开发指南：安装、验证、本地化

## 1. 安装与运行时契约

DSH 的安装单位是「组合包」：profile 的 `dependencies` 里要有这个包，`dsh.profile.bundles` 里要选中它，它的 `cordis.patch.yml` 才会进入 patch 链。

npm 包名已改为 `@pengtang1024/dsh-smart-provider`（npmjs.com 与 GitHub Packages 双发）；旧包 `dsh-smart-provider` 保留作过渡、不删除。社区市场索引的切换以 [同步 PR #19449](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19449) 合并与收录重跑为准，文档不预写具体版本。已 link 安装的用户按 profile 依赖键解析，不受改名影响，无需迁移。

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
- **切勿**在 `llm-pi-ai.providers` 里添加 `smart:` 块 —— 该路由由 `registerAdapter` 注册，两边都做会触发 `DUPLICATE_ADAPTER`。

## 2. 验证门禁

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

## 3. 本地化

设置页文案随 DSH 当前语言实时切换，不提供语言选择器：

- 七语键集合一致：zh / en / de / es / fr / pt / ru；
- 模型名走 `virtualModel.smart`，强度名走 `virtualEffort.auto|off|low|medium|high|max`（历史 `balanced/cost/speed` 键仅作旧配置文案兼容）；
- 渲染只经 `t()`，数据区不含 CJK；缺译文或未支持的语言（如 ja）回退 en，不显示裸 key；
- 机制：`ctx.locale.register(NS, { zh, en, de, es, fr, pt, ru })` + `ctx.locale.bind(NS)` + slot 的 `useSyncExternalStore`；
- `locale/*.json` 是随包发布的镜像，与 `client.js` 内联字典保持同一键集（由 `test/free-ui-chain.test.mjs` 的 `I18N-3` / `P3-3` 守护）。

## 4. 发布

两套收录机制彼此独立：社区市场（awesome-dsh-plugin 的 YAML 条目，草稿在 `marketplace/`）与官方 format-1 索引（Discover 页 / `plugin_market`，无中央条目仓库、工具只读）。安装来源优先级：npm 包 → GitHub Release 的 `.tgz` → 源码归档。

版本三处必须同号：`package.json` version / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部标题，由 `test/free-ui-chain.test.mjs` 守护。

操作步骤见 [`../../RELEASE.md`](../../RELEASE.md)；收录与上架状态以 PR 页面及 npm registry 为准。

## 5. 文档约定

`SPEC-2026-11-27-smart-provider.md` §0 为唯一现行契约；`docs/` 下的设计稿、调研报告与根因分析是只读历史记录，随包分发但不代表现行口径。数量型断言（版本号、测试数、键数、账本行数）一律写机制，或标注实测日期作为可过期锚点。
