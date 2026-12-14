# 隔离 profile：本地联调 smart-provider（不进当前 desktop profile）

用于在不影响当前 `desktop` profile（正在使用的桌面实例）的前提下，把**本仓库源码**以 `link:` 方式挂进一个独立的 DSH_HOME，并起一个可访问的 web 实例做功能验证。

## 隔离环境位置

```
.dsh-test-home/                       # 独立 DSH_HOME（在工作区内，已被 .gitignore 忽略）
└── profiles/web/
    ├── package.json                  # bundles + link 依赖（见下）
    ├── cordis.yml / cordis.patch.yml # profile 根与 patch 层（当前为空 []）
    ├── pnpm-workspace.yaml
    └── node_modules/@pengtang1024/dsh-smart-provider -> 仓库根（symlink）
```

`.dsh-test-home/profiles/web/package.json`：

```json
{
  "name": "dsh-profile-smart-provider-test",
  "private": true,
  "dependencies": {
    "@pengtang1024/dsh-smart-provider": "link:/home/pt/Work/DshProjects/dsh-plugin/dsh-smart-provider"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "@pengtang1024/dsh-smart-provider"
      ]
    }
  }
}
```

`dsh-base` / `dsh-web-app` 从 DSH 安装目录解析，`smart-provider` 从 profile 自己的 `node_modules` symlink 解析（源码目录，改代码即时生效，无需重装）。

## 启动

```bash
cd /home/pt/Work/DshProjects/dsh-plugin/dsh-smart-provider
DSH_HOME=$PWD/.dsh-test-home DSH_PROFILE=web \
  dsh --profile web --port 38252 --no-open
```

- 前台运行会打印带一次性 token 的 URL：`dsh web: http://127.0.0.1:38252/?token=<token>`，首次访问该 URL 会 303 种下 `dsh-auth-*` cookie 并跳到 `/`。
- 用 `--port 0` 可让系统挑随机端口（URL 同样打印在 stderr）。
- 需要持久化在后台时用 `run_in_background`（本会话即以此方式运行）；**不要用 `nohup ... &` 裸后台**——沙箱会在该 bash 调用结束时回收子进程，端口随即消失。

## 停止

```bash
pkill -f 'dsh --profile web --port 38252'
```

或在会话侧对持有它的后台 job 调用 `job_kill`。杀掉后 `ss -ltnp | grep 38252` 应无输出。

## 已验证事实（2026-12-14）

- `DSH_HOME=$PWD/.dsh-test-home dsh --profile web --dump-config` 退出码 0，组合树中出现 `- id: smart-provider / name: '@pengtang1024/dsh-smart-provider'`。
- `dsh --profile web --port 38252 --no-open` 起在 `127.0.0.1:38252`，`ss -ltnp` 可见 LISTEN。
- 带 token 首次访问返回 303 + `dsh-auth-*` cookie；带 cookie 取 `/` 返回 200，页面 50175 字节，标题 `DeepSeek Harness`，HTML 的 client 插件清单中包含 `@pengtang1024/dsh-smart-provider/client.js`，说明服务器端与浏览器端两个插件入口都被装载。
- 未带 token / cookie 访问 `/` 返回 401，`/api/*` 返回 401 或 404，属鉴权与路由面预期行为，不是故障。

## 已知限制

- `dsh plugin --profile web install` 在本沙箱内失败：`ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`（pnpm store 锁在只读路径）。因此依赖用 symlink 手工挂载，未走 pnpm 安装；如需真实安装依赖须在可写 store 的环境执行。
- 隔离 HOME 下没有账号/模型凭据（`.credentials.yaml` 为空壳），能验证插件装载、配置编译、UI 渲染与本地逻辑，**不能**在没有凭据的情况下跑真实模型请求。
