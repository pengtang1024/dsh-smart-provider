# 诚实边界：尚未验证与已知限制

> 归属：开发者参考文档。这一页刻意只写「我们不保证什么」，避免把能力说得比实现更满。

## 选路与健康

- **速度标定是负载级相对分位，不等同于绝对 SLA**：`fast` 恒约 40%（p40），大上下文负载下的「fast」只是相对该负载快。当前证据集中度较高，标定结论属于那部分流量所服务负载的观测，**不是全局 provider 能力声明**，也不承诺对选路效果的量化收益。另注意 `observedSpeed` 的 `samples` 计的是该账号所有成功行，会高于真正带 ttft/tps 指标的行数，别把它当速度样本量。观察口径是账本里的 `failure_code` 分布与 `smart-health` 命令输出。
- **hop 打分的决策级准确性尚未证实**：现有回放的 oracle 退化（每请求恰一个成功 hop，TTFT regret 恒 0），前向校验又受流量集中限制（每小时仅 14–19 个可评决策桶），所以「12 维综合分能否选对」只验证到维度级（延迟/输出速度可信、可靠性排序有效但绝对概率高估、stability/trend/freshness 反预测），不承诺决策收益。详见 [`scoring-accuracy.md`](scoring-accuracy.md)。
- **健康层尚未与真实多账号故障场景对账**：健康层判定有完整单元回归，但半开恢复、连击退避、拓扑自动升级、P2 八预设的收益都依赖用户自己的资源与流量，文档不承诺收益数字。
- **自动探测在多路由上 verdict 多为 `unknown`**：探测经 `runtime.stream` 直连宿主未注册的 provider id 时，宿主不发上游就返回合成 error finish；最多只能得到诚实的 unknown，插件侧不放宽判据。
- **relax 诊断每次都完整打印**：relax 是每次请求都可能走的热路径，同一份诊断会被反复刷进日志；按配置 / 按标签集合的 warn-once 去重尚未实现。

## 成本

- **成本估算是离线标价，未与 provider 真实账单对账**；订阅与折扣未建模。

## 数据结构与界面

- **逐台模型定位表的数据通路**：`session.modelCatalog()` 的 strict codec 只投影 `id/name/description/reasoning{efforts}/badge`，不含 `contextWindow` / `input` / `tool`，「前端拿 catalog 字段自算定位」已证伪；逐台表改走 `@Remote modelPositions()` 的 Host 投影，读不到时显示「未确认」空态、不伪造行。
- **对话页 pill 默认不显示**：`costPillEnabled:false`，定时监控默认关；显示的是估算累计成本（标价口径、非账单），挂载点依赖宿主对话页插槽，插槽不可用时不要假设一定出现。
- **「从现在重新统计」不是清账**：只写 `stats-state.json` 的起点，账本与既有健康证据都不动 —— 不是隐私清除，也不是账单删除。
- **桌面壳的 locale preference 当前读不到**（宿主限制，待验证）：宿主把该读数恒为 `null`，界面语言因此跟随宿主 locale 链，而不是用户在壳里选的语言；插件不做 hack 去猜测。

## 运行时

- **水合上界是常量、不可配**：`DEFAULT_HYDRATION_BOUNDS`（4 MiB / 5000 行）没有暴露成配置。设计判断是「最新几千行足够决定所有判决」，但这仍是一条硬编码假设：真需要回放更老证据时改不了。
- **热重载与 `link:` 路径**：HMR 监听列表可能为空（日志 `watching []`），此时改动不会自动重载，需触发一次 profile 重组合或重启；`link:` 记录安装时的绝对路径，仓库移动/改名后必须重新 link 并重启 App（HMR 监听的是旧路径，救不了）。
- **最小 profile 里没有 `sessions` 服务**，因此没有 `hop-selected` 会话记录；属可选降级（账本 `account_id` 仍然完整）。
- 配置页显示的 provider / model 数量随用户 DSH 实时注册表变化，文档不写死。
- `registry/registry-lib.mjs` 只按 `DSH_HOME` → `HOME` → `os.homedir()` 的顺序在**当前用户**的 profile 里找 `yaml`，没有写死的他人家目录；全部失败时抛错并列出试过的每个锚点。
