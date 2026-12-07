# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/%40pengtang1024%2Fdsh-smart-provider?logo=npm&color=cb3837)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)

> DSH 元提供商：在已配置的供应商路由之间按序故障转移，并提供离线成本统计。它是**通用智能路由**，不是某个账号的「省钱脚本」。

虚拟目录只暴露一个智能模型 `smart`。`balanced` / `cost` / `speed` 是 `ranking.strategy` 偏向而非独立模型。

## 安装

```bash
dsh plugin --profile <profile> add @pengtang1024/dsh-smart-provider
```

## 文档

- **使用者**：插件市场详情页（七语）——[中文](docs/DETAIL.md) · [English](docs/DETAIL.en.md) · [Español](docs/DETAIL.es.md) · [Français](docs/DETAIL.fr.md) · [Deutsch](docs/DETAIL.de.md) · [Русский](docs/DETAIL.ru.md) · [Português](docs/DETAIL.pt.md)
- **开发者**：[文档导航](docs/design/README.md) —— 路由契约、健康管理层、成本与择优、配置、诚实边界、项目结构、开发指南
- **仓库**：[贡献指南](CONTRIBUTING.md) · [安全政策](SECURITY.md) · [发布指南](RELEASE.md) · [现行契约 SPEC](SPEC-2026-11-27-smart-provider.md)
