# 发布指南（Release Guide）

本文件说明 `dsh-smart-provider` 的发布渠道与操作步骤。**收录条目已合并（[#19362](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19362)，2026-11-27）；后续 npm-first 同步条目见 [#19449](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/19449)（OPEN，待 CI 与人工审核）**。当前版本以 `package.json` 为准（本文不写死版本号，示例 `<version>` 处一律替换为实际值），本文不修改任何版本号。

## 一、两套机制，不要混淆

| 机制 | 收录入口 | 写入方式 |
|---|---|---|
| 社区市场 | [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 仓库的 `data/plugins/<owner>__<repo>.yml` | 向该仓库提 PR 新增 YAML；站点/市场自动收录（通常一天内）。不要向市场应用仓库提条目。 |
| 官方 format-1 索引 | `@deepseek-ai/dsh-plugin-market` / Web Discover 页 / `plugin_market` 工具 | 无中央条目仓库，默认零索引源，工具只读；本节 PR 不会生成 format-1 条目。Discover 页仅可用作查看入口。 |

索引更新：npm 发布后运行 `npm run market:update`，它从 registry 读取已发布的稳定版本与真实发布时间，按 SemVer 降序重写根目录 `index.json` 的 `versions`（`--dry-run` 只预览、不改文件）。

安装来源优先级：**npm 包 → 作者在 GitHub Release 提供的 `.tgz` 预构建包 → GitHub 源码归档**。本包以公共 scoped npm 包发布（`@pengtang1024/dsh-smart-provider`、`publishConfig.access=public`；GitHub Packages 强制要求 `@owner/name`），市场条目按 npm-first 填写；`tarball` 只在 Release 附件上传成功后填写，且必须与当前版本同号，未上传时保持注释、不写占位 URL。**某一具体版本是否已上架 npm / 是否已挂 Release 附件，以 npm registry 与 Release 页面为准**（核对命令：`npm view @pengtang1024/dsh-smart-provider version`（npmjs.com）、`gh release view v<version>`），文档不预写结论。

## 二、打 GitHub Release 与 `.tgz` 预构建包

1. 在仓库 `https://github.com/pengtang1024/dsh-smart-provider` 上确认代码、测试与版本号三处一致（发布前核对，`package.json` version / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部正式版本号 —— 三处必须同号，`test/free-ui-chain.test.mjs` 有一致性门禁）。tag 用 `v<version>`，例如 `v2.28.3`。
2. 打包根目录必须是**仓库根目录**，`package.json` 的 `files` 字段已列全运行时文件：`index.js`、`client.js`、`schema.js`、`lib`、`registry`、`cordis.patch.yml`、`README.md`、`locale/*.json`、`docs`、`scripts`、`icon.svg`、`assets`；`test/` 与 `RELEASE.md` 不在清单内，不必塞进发布包。包内结构建议：

   ```
   package/
   ├── package.json
   ├── cordis.patch.yml
   ├── index.js
   ├── client.js
   ├── schema.js
   ├── lib/
   ├── registry/
   ├── scripts/
   ├── locale/
   ├── docs/
   ├── README.md
   ├── icon.svg
   └── assets/icon-180.png
   ```

   压缩包本身沿用不带 scope 的短名 `dsh-smart-provider-<version>.tgz`（仅 npm 包名带 scope；注意 `npm pack` 对 scoped 包会产出 `pengtang1024-dsh-smart-provider-<version>.tgz`，上传前重命名为短名，或直接用既有 Release 附件）。生成后先解包核对 `package/package.json` 与上述目录齐全。
3. 用 `gh release create v<version> <tgz> --title "v<version>" ...` 或 GitHub 网页新建 Release，把 `.tgz` 作为附件上传，记下附件直链（形如 `https://github.com/pengtang1024/dsh-smart-provider/releases/download/v<version>/<asset>.tgz`）。
4. 只有附件确实上传成功后，才把该直链填入 awesome-dsh-plugin 条目的 `tarball:`；不要预填占位 URL。没有 Release 包时删掉/注释 `tarball`，让市场回退到 GitHub 源码归档。
5. `icon` 只接受 GitHub 托管的位图（png / jpg / jpeg / webp）。本仓库的 `assets/icon-180.png` 由 `icon.svg` 渲染而来，条目里填它的 `raw.githubusercontent.com` 直链即可（SVG 本身不符合位图约束，不要直接填 `icon.svg`）。

## 三、向 awesome-dsh-plugin 提 PR

1. Fork 或 clone `https://github.com/awesome-dsh-plugin/awesome-dsh-plugin`，新建分支。
2. 新增 `data/plugins/pengtang1024__dsh-smart-provider.yml`，内容以本仓库的草稿 `marketplace/pengtang1024__dsh-smart-provider.yml` 为准；文件名与 `url` 的 owner/repo slug 一致。
3. 字段约束（CI 强制项）：
   - `url` 为本仓库 HTTPS 地址，`name` 为 `pengtang1024/dsh-smart-provider`；
   - `category: model`（合法值之一，表示模型与账号接入）；
   - `description.en` 单行非空、以句号结尾；`description.zh` 一句话、以句号结尾；
   - `icon` / `tarball` 若填写，必须是 GitHub 托管、类型正确（位图 png/jpg/jpeg/webp；`.tgz`）的直链；
   - 仓库 `package.json` 已声明 `dsh.bundle`（`patch` + `client`），满足收录前提；
   - 仓库创建时间须满 1 天；
   - `README.md` 由该仓库 CI 生成，不要手改。
4. 提交 PR 并等待 CI；合并后站点/市场通常一天内自动收录。

## 四、验收 / 复核要点

- 一天内在 `https://awesome-dsh-plugin.com/plugins.json` 中核对新增条目（`name` / `url` / `category` / 描述与草稿一致）。
- 在 DSH Web 的 **Plugins → Discover** 页核对条目出现、分类正确、图标/安装来源显示符合预期；注意此页是官方 format-1 索引的查看入口，与社区收录是两套机制。
- 从 Discover 安装一次（或在隔离 profile 中用本地路径安装验证包结构），确认 `cordis.patch.yml` 生效、设置页可读可写、`node scripts/run-tests.mjs` 绿。
- 复核 `tarball` 直链可下载、解包后 `package/` 目录结构与上节一致；若未填 `tarball`，确认回退到源码归档可安装。
- 站点 `plugins.json` 里的 `npm` / `version` **不由 YAML 条目决定**：对方从注册表自动探测，并缓存在 `data/npm-map.json`（未提交）；手写 `npm:` 字段会被校验拒绝。所以 PR 合并后描述、`tarball`、`icon` 会先更新，`npm` / `version` 要等对方每天 02:23 UTC 的 `build-site` nightly（唯一带 `PROBE_ALL=1` 的运行）刷新；该 cron 常被延迟数小时。需要单条催新时用该 workflow 的 `workflow_dispatch` + `target_repo=pengtang1024/dsh-smart-provider`。这段滞后只影响社区站点的展示与它自己生成的 `https://awesome-dsh-plugin.com/index.json`，我们自托管的根目录 `index.json` 不受影响。
