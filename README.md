# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/%40pengtang1024%2Fdsh-smart-provider?style=flat-square&logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![dl](https://img.shields.io/npm/d18m/%40pengtang1024%2Fdsh-smart-provider.svg?style=flat-square&logo=npm&logoColor=white&label=dl)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![dsh](https://img.shields.io/badge/dsh-%3E%3D0.2-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![node](https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/) [![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square&logo=open-source-initiative&logoColor=white)](LICENSE) [![by dsh](https://img.shields.io/badge/by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![stars](https://img.shields.io/github/stars/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/stargazers) [![forks](https://img.shields.io/github/forks/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/network/members) [![ver](https://img.shields.io/github/v/release/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white&label=ver)](https://github.com/pengtang1024/dsh-smart-provider/releases) [![CI](https://img.shields.io/github/actions/workflow/status/pengtang1024/dsh-smart-provider/release.yml?branch=master&style=flat-square&label=ci&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/actions/workflows/release.yml)

[![zh](https://img.shields.io/badge/lang-zh-red?style=flat-square&logo=google-translate&logoColor=white)](README.md) [![en](https://img.shields.io/badge/lang-en-blue?style=flat-square&logo=google-translate&logoColor=white)](README.en.md) [![es](https://img.shields.io/badge/lang-es-yellow?style=flat-square&logo=google-translate&logoColor=white)](README.es.md) [![fr](https://img.shields.io/badge/lang-fr-blue?style=flat-square&logo=google-translate&logoColor=white)](README.fr.md) [![de](https://img.shields.io/badge/lang-de-green?style=flat-square&logo=google-translate&logoColor=white)](README.de.md) [![ru](https://img.shields.io/badge/lang-ru-purple?style=flat-square&logo=google-translate&logoColor=white)](README.ru.md) [![pt](https://img.shields.io/badge/lang-pt-orange?style=flat-square&logo=google-translate&logoColor=white)](README.pt.md)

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
