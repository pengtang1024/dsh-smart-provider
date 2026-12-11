# 包结构

```
dsh-smart-provider/
├── package.json              bundle 清单（main / exports / dsh.bundle.patch / dsh.client）
├── cordis.patch.yml          一条 Host 插件行 —— 刻意不写 smart: provider 块
├── index.js                  插件入口：registerAdapter(['smart'])、@Remote 服务、只读 host 命令、账本接线
├── schema.js                 配置 schema（schemastery；routing / health / fallback* 等字段 volatile）
├── client.js                 设置页（settings.section 三个 Tab）+ 对话页成本 pill，内联七语字典
├── lib/
│   ├── adapter.js            SmartAdapter：双层故障转移、仅在建连前回退、账号冷却、虚拟模型元数据、P2 选路接入
│   ├── dsh.js                DSH 包加载器（createRequire 锚定真实 manifest，读得进 app.asar）
│   ├── chains.js             内置默认链（刻意空）、discoverAutoChain、evidence 派生链、链校验、resolveChain
│   ├── tier-ids.js           虚拟模型 / 六档强度 id、名称键、旧 id 别名、原生 effort 声明
│   ├── account-pool.js       账号模型、模型→账号池、poolStrategyOrder、双层 plan()
│   ├── ranking.js            多因子账号择优（默认启用、默认 cost-first .7/.05/.1/.15，balanced 可选）+ 账本派生证据 + speedSla
│   ├── routing.js            P2 两层路由四个纯函数：classifyTask / derivePosition / selectTiers / resolveRoutingPolicy
│   ├── availability.js       L1 路由健康注册表：故障分类 P0–P4、状态机、计费置信度
│   ├── account-health.js     L2 账号状态机：冷却 / 退避 / 半开恢复、账本重建
│   ├── provider-topology.js  L2a 拓扑分类：自带池 vs 直连，纯结构化证据（无白名单）
│   ├── health-*.js           taxonomy 失败分类与状态权重权威定义 / setup L7 接线与 opt-out /
│   │                         persistence 冷启动水合 / snapshot 快照纯函数（wire 形状）
│   ├── probe.js              极小真实探测（1 token）+ TTL 缓存，替代按名字猜免费
│   ├── free-policy.js        免费判据单一来源（规则版本 free-signal-v2）
│   ├── hop-*.js              hop 证据与评分：evidence 聚合 / dimensions 维度注册表 / scoring 排序 /
│   │                         recovery 统一时间策略 / quota 免费额度配速（不臆造配额上限）
│   ├── affinity.js           会话内亲和（同一会话优先黏住刚用过的 hop）
│   ├── task-weights.js       task_kind 权重收缩（小样本向全局权重收敛）
│   ├── cost-meter.js         非阻塞批量 JSONL 写入 + 有界流式读取 + dispose 同步落盘
│   ├── decision-log.js       shadow 决策日志：记录每次排序的真实候选集与分数（有界 JSONL，不含文本）
│   ├── ledger-{schema,shard,snapshot,store}.js  账本字段定义 / 分片命名 / 聚合快照 / 增量窗口
│   ├── cost-stats.js         读取真实账本并聚合（供成本 Tab / @Remote / query-cost）
│   ├── stats-state.js        「从现在重新统计」的起点标记
│   ├── remote.js             @Remote 服务（cost / costDetail / accountHealth / modelPositions …）
│   ├── position-snapshot.js  modelPositions() 只读投影的 wire 形状
│   ├── pricing.js            离线价格查询 + 美元估算（零价默认表 + tier 粗估降级）
│   ├── pricing.json          产品默认价格表：仅零价（免费档）声明，不含真实单价
│   └── pricing.example.json  真实价格导出格式示例（不在默认加载路径）
├── registry/
│   ├── custom-routes.user.yaml       自建路由唯一人工编辑点
│   ├── custom-routes.yaml            由 user.yaml 生成的配置
│   ├── position-overrides.user.yaml  位置标签手填（registry 形态）
│   └── registry-lib.mjs              注册表读取工具库
├── scripts/                  query-cost / gen-custom-routes / validate-custom-routes / run-tests / replay-rank / replay-accuracy
├── test/                     *.test.mjs 放进来就会被全量门禁执行（无需注册）
├── locale/{zh,en,de,es,fr,pt,ru}.json  插件显示元数据镜像
├── docs/DETAIL*.md           插件市场详情页正文（七语）
├── docs/design/              开发者设计契约
├── icon.svg                  源图标（SVG）
└── assets/icon-180.png       市场条目用位图图标（由 icon.svg 渲染）
```
