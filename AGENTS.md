# dsh-smart-provider 项目门禁

> 本文件追加在 `~/.dsh/AGENTS.md` 之上，只补充本项目特有口径，不放宽用户级硬门禁。

## 发布（硬门禁）

- **npm 发布唯一通道是 GitHub OIDC Trusted Publishing**（`.github/workflows/release.yml`，`on: release: [published]`、`id-token: write`、`npm publish --provenance --access public`）。**禁止在本机执行 `npm publish`**：本机凭据走 2FA，必撞 `EOTP`，且这不是本项目的发布路径，报「npm 未发布」属于错误结论。
- 正确发版顺序：
  1. 签名 tag `v<version>`（历史 tag 为 ED25519 签名）；
  2. `git push origin develop v<version>`（一批推完，不 force push、不改旧 tag）；
  3. `gh release create v<version>` 并挂**短名**附件 `dsh-smart-provider-<version>.tgz`（Release 附件须与 `marketplace/*.yml` 的 URL 同号同名）；
  4. Release published 自动触发 `release.yml`，由 GitHub Actions 用 OIDC 发布到 npmjs.com 与 GitHub Packages；
  5. 以 `npm view @pengtang1024/dsh-smart-provider version` 核对发布结果；确认已发布后再 `npm run market:update` 同步 `index.json`，并更新市场草稿 `tarball` 提交推送。
- 判断 npm 是否发布只看 `npm view` 与 workflow run 结果，不看本机 `npm publish` 的退出码。若 workflow 失败，修 workflow / 配置后重跑 workflow，不改用本机 token 发布。

## 校验

- 全量门禁：`node scripts/run-tests.mjs`（本环境 `DSH_NODE_EXECUTABLE` 指向 Electron 运行时，走完整套件；`--unit` 仅作 publish 前的纯逻辑子集）。
- 版本三处一致：`package.json.version` / `client.js` 的 `PLUGIN_VERSION` / `CHANGELOG.md` 顶部版本号，由 `test/free-ui-chain.test.mjs` FX3-5 锁定。
- 七语一致：`client.js` 内联字典与 `locale/*.json` 键集同步，由 I18N 门禁锁定。
