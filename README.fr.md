# dsh-smart-provider

[![npm](https://img.shields.io/npm/v/%40pengtang1024%2Fdsh-smart-provider?style=flat-square&logo=npm&logoColor=white&color=cb3837)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![downloads](https://img.shields.io/npm/d18m/%40pengtang1024%2Fdsh-smart-provider.svg?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@pengtang1024/dsh-smart-provider) [![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.0--rc.2%20%3C0.4.0-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![node](https://img.shields.io/badge/node-%3E%3D20-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/) [![license](https://img.shields.io/badge/license-MIT-blue?style=flat-square&logo=license)](LICENSE) [![powered by dsh](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness) [![stars](https://img.shields.io/github/stars/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/stargazers) [![forks](https://img.shields.io/github/forks/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/network/members) [![release](https://img.shields.io/github/v/release/pengtang1024/dsh-smart-provider?style=flat-square&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/releases) [![CI](https://img.shields.io/github/actions/workflow/status/pengtang1024/dsh-smart-provider/release.yml?branch=master&style=flat-square&label=ci&logo=github&logoColor=white)](https://github.com/pengtang1024/dsh-smart-provider/actions/workflows/release.yml)

[![简体中文](https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-d95f0e?style=flat-square&logo=google-translate&logoColor=white)](README.md) [![English](https://img.shields.io/badge/English-4d7c0f?style=flat-square&logo=google-translate&logoColor=white)](README.en.md) [![Español](https://img.shields.io/badge/Espa%C3%B1ol-f59e0b?style=flat-square&logo=google-translate&logoColor=white)](README.es.md) [![Français](https://img.shields.io/badge/Fran%C3%A7ais-2563eb?style=flat-square&logo=google-translate&logoColor=white)](README.fr.md) [![Deutsch](https://img.shields.io/badge/Deutsch-7c3aed?style=flat-square&logo=google-translate&logoColor=white)](README.de.md) [![Русский](https://img.shields.io/badge/%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B8%D0%B9-dc2626?style=flat-square&logo=google-translate&logoColor=white)](README.ru.md) [![Português](https://img.shields.io/badge/Portugu%C3%AAs-0d9488?style=flat-square&logo=google-translate&logoColor=white)](README.pt.md)

> Méta-fournisseur DSH : bascule séquentielle par erreur entre les routes de fournisseurs configurées, avec des statistiques de coût hors ligne. C'est un **routage intelligent à usage général**, et non un « script d'économie » destiné à un seul compte.

Le répertoire virtuel n'expose qu'un seul modèle intelligent, `smart`. `balanced` / `cost` / `speed` sont des biais de `ranking.strategy`, et non des modèles distincts.

## Installation

```bash
dsh plugin --profile <profile> add @pengtang1024/dsh-smart-provider
```

## Documentation

- **Utilisateurs** : Page de détail du marketplace d'extensions (7 langues) — [中文](docs/DETAIL.md) · [English](docs/DETAIL.en.md) · [Español](docs/DETAIL.es.md) · [Français](docs/DETAIL.fr.md) · [Deutsch](docs/DETAIL.de.md) · [Русский](docs/DETAIL.ru.md) · [Português](docs/DETAIL.pt.md)
- **Développeurs** : [Index de la documentation](docs/design/README.md) — contrat de routage, couche de gestion de la santé, coût et sélection de modèles, configuration, limites honnêtes, structure du projet, guide de développement
- **Dépôt** : [Guide de contribution](CONTRIBUTING.md) · [Politique de sécurité](SECURITY.md) · [Guide de publication](RELEASE.md) · [SPEC contractuel en vigueur](SPEC-2026-11-27-smart-provider.md)
