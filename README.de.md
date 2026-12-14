# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/%40pengtang1024%2Fdsh-smart-provider?style=flat-square&logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![dl](https://img.shields.io/npm/d18m/%40pengtang1024%2Fdsh-smart-provider.svg?style=flat-square&logo=npm&logoColor=white&label=dl)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![dsh](https://img.shields.io/badge/dsh-%3E%3D0.2-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![node](https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/) [![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square&logo=open-source-initiative&logoColor=white)](LICENSE) [![by dsh](https://img.shields.io/badge/by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![stars](https://img.shields.io/github/stars/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/stargazers) [![forks](https://img.shields.io/github/forks/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/network/members) [![ver](https://img.shields.io/github/v/release/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white&label=ver)](https://github.com/pengtang1024/dsh-smart-provider/releases) [![CI](https://img.shields.io/github/actions/workflow/status/pengtang1024/dsh-smart-provider/release.yml?branch=master&style=flat-square&label=ci&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/actions/workflows/release.yml)

[![zh](https://img.shields.io/badge/lang-zh-red?style=flat-square&logo=google-translate&logoColor=white)](README.md) [![en](https://img.shields.io/badge/lang-en-blue?style=flat-square&logo=google-translate&logoColor=white)](README.en.md) [![es](https://img.shields.io/badge/lang-es-yellow?style=flat-square&logo=google-translate&logoColor=white)](README.es.md) [![fr](https://img.shields.io/badge/lang-fr-blue?style=flat-square&logo=google-translate&logoColor=white)](README.fr.md) [![de](https://img.shields.io/badge/lang-de-green?style=flat-square&logo=google-translate&logoColor=white)](README.de.md) [![ru](https://img.shields.io/badge/lang-ru-purple?style=flat-square&logo=google-translate&logoColor=white)](README.ru.md) [![pt](https://img.shields.io/badge/lang-pt-orange?style=flat-square&logo=google-translate&logoColor=white)](README.pt.md)

> DSH-Meta-Provider: dynamisches Routing zwischen den konfigurierten Modellen und Konten, mit Failover, Konten-Pooling, Kostenstatistiken und dreistufiger Zustandsverwaltung; er stellt nur ein einziges virtuelles Modell `smart` bereit. Es ist ein **allgemeines intelligentes Routing**, kein „Geldsparskript" für ein einzelnes Konto.

Das virtuelle Verzeichnis stellt nur ein einziges intelligentes Modell bereit: `smart`. `balanced` / `cost` / `speed` sind `ranking.strategy`-Präferenzen, keine eigenständigen Modelle.

## Installation

```bash
dsh plugin --profile <profile> add @pengtang1024/dsh-smart-provider
```

## Dokumentation

- **Für Nutzer**: Detailseite im Plugin-Marktplatz (7 Sprachen) — [中文](docs/DETAIL.md) · [English](docs/DETAIL.en.md) · [Español](docs/DETAIL.es.md) · [Français](docs/DETAIL.fr.md) · [Deutsch](docs/DETAIL.de.md) · [Русский](docs/DETAIL.ru.md) · [Português](docs/DETAIL.pt.md)
- **Für Entwickler**: [Dokumentationsübersicht](docs/design/README.md) — Routing-Vertrag, Health-Management-Schicht, Kosten und Modellauswahl, Konfiguration, ehrliche Grenzen, Projektstruktur, Entwicklungsleitfaden
- **Repository**: [Beitragsrichtlinie](CONTRIBUTING.md) · [Sicherheitsrichtlinie](SECURITY.md) · [Release-Anleitung](RELEASE.md) · [Aktuelle SPEC-Vereinbarung](SPEC-2026-11-27-smart-provider.md)
