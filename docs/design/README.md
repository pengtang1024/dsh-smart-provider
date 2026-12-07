# 开发者文档

面向维护者与设计契约。使用者文档见 [七语详情页](../DETAIL.md)；仓库级文件见根目录 [`README.md`](../../README.md)。

| 文档 | 内容 |
|---|---|
| [路由契约](routing-contract.md) | 虚拟模型与思考强度、账号池、P2 两层路由、链路解析与兜底、三处关键修复（历史 P0） |
| [健康管理层](health-layers.md) | L1 故障分类与免费证据等级、L2 半开恢复、L2a 拓扑分类、探测与冷启动水合 |
| [成本与择优](cost-and-ranking.md) | 计量链路、账本字段、`query-cost` 报表、P1 评分与速度 SLA |
| [打分准确性](scoring-accuracy.md) | 12 维 hop 打分的前向校验口径、真实账本基线与已验证/未验证边界 |
| [配置参考](configuration.md) | 配置键默认值与作用边界、自建路由、导入价格表 |
| [诚实边界](caveats.md) | 尚未验证的部分与已知限制 |
| [项目结构](project-structure.md) | 包结构树与各模块职责 |
| [开发指南](development.md) | 安装与运行时契约、验证门禁、本地化、发布与文档约定 |

现行契约以根目录 [`SPEC-2026-11-27-smart-provider.md`](../../SPEC-2026-11-27-smart-provider.md) §0 为准；本目录文档是它在实现层面的展开。`docs/` 下的设计稿、调研报告与根因分析是只读历史记录，不代表现行口径。
