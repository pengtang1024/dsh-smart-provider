# 配置参考

> 归属：开发者参考文档。全部键除标注外都是 **volatile**：改完即时生效、无需重启。

## 1. 关键键一览

| 键 | 默认 | 语义 |
|---|---|---|
| `fallbackMaxAttempts` | `32`（clamp 1–500） | 配置链耗尽后，兜底轮最多尝试多少条已发现路由。非有限值 / 0 / 负数回落默认（**不是关闭兜底**），小数向下取整。只约束兜底轮。 |
| `fallbackBudgetMs` | `60000`（无上限） | 兜底轮墙钟预算，从第一次兜底尝试开始计时。每次兜底尝试超时 = `max(1, min(配置超时, 剩余预算))`，所以最坏等待 ≈ 预算。配置链完全不读预算。预算截断的超时行写 `timeout_truncated:true`，**不写冷却 / 健康 / 排序证据**（截断是「没预算」不是「路由坏」）。 |
| `ranking.speedSla` | 见 [`cost-and-ranking.md`](cost-and-ranking.md) | 速度分档阈值；非法对象激活时 warn 一次并回落「标定或默认」。 |
| `ranking.evidenceWindowDays` | `3`（clamp 1–365） | 账本派生证据的统一时间窗；**改完需重启**才生效。 |
| `accounts` | 空（隐式模式） | 账号池，见 [`routing-contract.md`](routing-contract.md)。 |
| `chains.smart` | 空（自动发现） | 显式链路；留空时由发现/证据链接管。 |
| `timeoutMs` | `30000` | 单次尝试超时；可给 `{default, interactive, background}` 分档。 |
| `costDir` / `costEnabled` | `''`（→ `~/.dsh/smart-provider`）/ `true` | 账本目录与开关；空串解析为 meter 目录（`initialCost.dir ?? meter.dir`）。 |
| `health` | 开启 | 三层健康管理总开关，见 [`health-layers.md`](health-layers.md)。 |
| `ranking.routing` | `enabled:true` / `cost-first`（权重 cost .7 / speed .05 / tier .1 / load .15；显式配置仍可覆盖，`balanced` 为用户可选的中性预设） | P2 两层路由，见 [`routing-contract.md`](routing-contract.md)。 |
| `ranking.hopWeights` | 跟随 `ranking.strategy` 的 hop 预设 | hop 打分层的 12 维权重覆盖（逐维；Host 归一化并叠加任务类型乘子）。设置页 Ranking 卡片可直接调，未设置时显示策略预设。 |

## 2. 自建路由

只在 `registry/custom-routes.user.yaml` 声明（唯一人工编辑点；或 `DSH_SMART_ROUTES_FILE`）。插件运行时直接读取该文件，**不需要生成步骤**。可选的校验：

```bash
node scripts/validate-custom-routes.mjs   # 校验生效注册表（user 文件优先）
```

`node scripts/gen-custom-routes.mjs --write` 只从随包的空模板 `registry/custom-routes.yaml` 生成下游产物，**不读取也不写入 user 文件**。

`credentialRef` 只放凭据引用名，**绝不放明文 key**。`lib/pricing.json` 的零价声明由同一生成脚本从本地注册表产出。

## 3. 导入真实价格表

把价格表写成 JSON（格式参照 `lib/pricing.example.json`），然后二选一：

- 设 `DSH_SMART_PRICING_FILE` 指向它；
- 放到 `registry/pricing.user.json`。

解析顺序：环境变量 → `registry/pricing.user.json` → 产品默认表 `lib/pricing.json`。

## 4. 禁忌

**切勿**在 `llm-pi-ai.providers` 里添加 `smart:` 块 —— 该路由由 `registerAdapter` 注册，两边都做会触发 `DUPLICATE_ADAPTER`。
