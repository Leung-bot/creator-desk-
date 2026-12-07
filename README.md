<div align="center">

<img src="public/favicon.svg" width="56" height="56" alt="CreatorDesk Logo" />

# CreatorDesk

**面向出海红人营销团队的全链路工作台**  
AI 拆词寻源 · 控本排雷 · 合作测算 · 防撞单建联 CRM

[![Tests](https://img.shields.io/badge/tests-639%20passing-2da44e?style=flat-square)](tests/)
[![Runtime](https://img.shields.io/badge/runtime-Cloudflare%20Workers-000000?style=flat-square)](package.json)
[![Database](https://img.shields.io/badge/DB-D1%20%2B%20Drizzle-f38020?style=flat-square)](db/schema.ts)
[![Node](https://img.shields.io/badge/node-%3E%3D22.13-339933?style=flat-square)](package.json)
[![Channels](https://img.shields.io/badge/channels-YT%20%C2%B7%20IG%20%C2%B7%20TT-4f46e5?style=flat-square)](#features)

[核心功能](#features) · [界面预览](#screenshots) · [系统架构](#architecture) · [技术栈与结构](#stack) · [快速启动](#quickstart) · [完整文档](#docs)

<br />

<img src="docs/images/02-nox-plan.jpg" alt="CreatorDesk 寻源与控本工作台" width="100%" />

</div>

> [!TIP]
> **零 API 密钥即可本地体验**：无需提前配置聚星、YouTube 或 DeepSeek 密钥，本地启动后可在「AI 达人发现与筛选 → 查看合成流程样例」和「合作测算 → 加载模拟样本」中完整体验寻源、初筛、CPM 测算与 CRM 防撞单流程。

<a id="features"></a>
## ✨ 核心功能模块

| 模块 | 解决什么业务痛点 | 关键工程与风控机制 |
| :--- | :--- | :--- |
| **🔍 AI 达人发现与筛选** | 告别凭经验凑词和盲搜烧积分；输入 Brief 自动拆解当地语赛道词，跨 YouTube / IG / TikTok 检索及标杆相似扩量 | 0 积分 AI 拆词、`L0` 红线 / `L1` 弹性降级、15 分探底早停、免费标签预筛、打回原因反哺排除词 |
| **🧪 多步证据初筛** | 防止大模型“把频道自设地区臆测成受众国”等幻觉，输出可逐条核对原文的推荐决策卡 | 程序前置硬门槛预检（0 Token）、三角色证据校验流、单候选最多 2 轮返工 / 12 次调用封顶 |
| **🧮 合作测算** | 粘贴 YouTube 主页、Handle、频道 ID 或视频链接，自动拉取近 10 条普通长视频计算均播 / 中位数 / P25，改价即时重算预估 CPM 与报价上限 | 前后端同构纯函数 `evaluate()`、D1 24h 链接别名缓存、手动勾选剔除、直连 CRM 查重与拒联校验 |
| **🗂️ 防撞单共享 CRM** | 根治多张表格并行导致的跨项目撞单、改名漏查与黑名单误发 | 「共享达人底表」与「项目独立合作单」解耦、频道 ID / Handle 归一化索引、全局 DNC 拦截、乐观锁防覆盖 |
| **✉️ 邮件工作台与跟进待办** | 筛完名单无需切工具搬运，工作台内预览发信并按北京时间自动归类今日 / 逾期待办 | 打通飞书邮箱与 Gmail、邮件原文仅本人可见、沟通纪要全团队共享、发信超时锁定草稿防重发 |

<a id="screenshots"></a>
## 📸 界面预览

<table>
  <tr>
    <td width="50%">
      <img src="docs/images/01-overview.jpg" alt="工作概览与今日待办" width="100%" />
      <br />
      <sub><b>工作概览与今日待办</b> · 按北京时间汇总团队跟进进度、待回复与逾期提醒</sub>
    </td>
    <td width="50%">
      <img src="docs/images/03-human-review.jpg" alt="四问决策卡与人工复核" width="100%" />
      <br />
      <sub><b>四问决策卡与人工复核</b> · 聚焦先看谁 / 原文依据 / 资料缺口 / 下一步</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/images/04-creator-detail.jpg" alt="达人共享档案与跨项目沟通时间线" width="100%" />
      <br />
      <sub><b>达人共享档案与跨项目时间线</b> · 历史合作记录、多项目报价、手工纪要与邮箱往来统一视图</sub>
    </td>
  </tr>
</table>

<a id="architecture"></a>
## 🏗️ 系统架构与数据流

```mermaid
flowchart LR
    A["输入项目 Brief / 达人链接"] --> B["控本召回与硬门槛预检<br/>L0/L1 降级 · 均播门槛 · 15分早停"]
    A --> C["合作测算引擎<br/>D1 24h 别名缓存 · 中位数 / P25 / CPM"]
    B --> D["多步证据校验与入库闸门<br/>原文引证 · 唯一身份 · 缺口勾选 · DNC"]
    C --> D
    D --> E["团队共享 CRM 与建联<br/>达人底表 · 项目合作单 · 飞书 / Gmail"]
```

<details>
<summary>📌 已验证的工程指标与核心设计细节（点击展开）</summary>

1. **前置程序预检，把大模型留给真正需要语义判断的样本**
   - 订阅区间、近 10 条有效上传均播、同频道去重全部在规则层完成。在美国美妆真实试跑中，5 次 YouTube 搜索召回 155 个独立频道，程序预检在 **0 模型 Token** 阶段直接过滤了 130 个不达标或缺数据频道。
   - 过线候选再进入「事实与缺口提取 → 原文引证定档 → 独立校验纠偏」多步证据流，专门拦截无原文支撑的推断。

2. **合作测算的同构计算与合规保护**
   - 核心算法收口在零依赖共享模块 [`public/shared/evaluator-math.mjs`](public/shared/evaluator-math.mjs)，Node 服务端与浏览器原生 ESM 直接复用同一份 `evaluate()`，首次拉取样本后改报价、改目标 CPM、勾选剔除视频全部在浏览器即时重算，不重复消耗配额。
   - 公开视频样本按频道 ID 与链接别名（`@handle` / 视频链接）在 D1 中缓存 24 小时、超过 30 天自动清理；真实 YouTube 拉取默认受 `YOUTUBE_EVALUATOR_ANALYTICS_APPROVED` 环境变量门控，默认仅开放模拟样本。

3. **自动化测试与发布安全护栏**
   - 全量测试 **`639 / 639` 通过**，覆盖身份归一化查重、并发版本锁、全局「不再联系」实时拦截、单号测算公式边界与 D1 缓存策略。
   - 所有写入和测算 API 强制同源 `Origin` 校验与角色权限控制（`viewer` 只读拦截）；发布脚本 [`scripts/prepare-screening-release.mjs`](scripts/prepare-screening-release.mjs) 自动清理构建产物中的本地 `.dev.vars`，防止密钥带入发布包。

</details>

<a id="stack"></a>
## 🧰 技术栈与项目结构

| 层次 | 选型 | 说明 |
| :--- | :--- | :--- |
| **应用框架与运行时** | Next.js 16 (Vinext) + Cloudflare Workers | API 路由与静态工作台统一部署 |
| **数据库与迁移** | Cloudflare D1 (SQLite) + Drizzle ORM | `0000`–`0005` 增量 SQL 迁移管理 |
| **前端交互** | 原生浏览器 ESM 模块 + 飞书风浅色 CSS | 零前端打包链路，前后端共享 `public/shared/` 纯函数 |
| **外部服务集成** | YouTube Data API v3 · 聚星 · DeepSeek · 飞书 / Gmail | 密钥全部留存服务端，浏览器零暴露 |
| **测试与类型校验** | Node 内置 `node:test` (639 用例) · Zod · TypeScript | 边界参数严格 Schema 校验 |

```text
creator-desk/
├── app/api/                  # CRM、寻源、合作测算、邮件与备份 API 路由
├── db/ & drizzle/            # Drizzle 表定义与 0000~0005 SQL 迁移脚本
├── lib/
│   ├── crm.mjs               # 共享达人档案、项目关联与防撞单核心逻辑
│   ├── screening/            # YouTube 初筛、多步证据校验与身份索引
│   └── evaluator/            # 合作测算 YouTube 适配、D1 24h 缓存与服务层
├── public/
│   ├── shared/               # 前后端同构纯函数（evaluator-math、nox-tiering 等）
│   ├── workspace.html        # 工作台主入口
│   └── crm-*.mjs             # 寻源、合作测算、项目管理与邮件视图模块
├── scripts/                  # 本地演示种子数据与发布前密钥清理脚本
└── tests/                    # 639 项单元测试与集成测试
```

<a id="quickstart"></a>
## 🚀 本地快速启动

需要 **Node.js >= 22.13.0** 与 Git：

```sh
# 1. 安装依赖并生成本地 Wrangler 配置
npm run install:ci
npm run build

# 2. 初始化本地 D1 数据库（首次空库执行 0000~0005 迁移与本地演示种子）
for f in drizzle/0000_free_leo.sql \
         drizzle/0001_rainy_wildside.sql \
         drizzle/0002_youtube_screening.sql \
         drizzle/0003_colorful_pixie.sql \
         drizzle/0004_identity_and_indexes.sql \
         drizzle/0005_evaluator_cache.sql \
         scripts/seed-local-preview.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js \
    d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file "$f"
done

# 3. 启动本地工作台
npm run dev -- --hostname 127.0.0.1 --port 5173
```

启动后访问本地开发登录入口：
`http://127.0.0.1:5173/signin-with-chatgpt?return_to=%2Fworkspace.html`

> [!NOTE]
> 如需连接真实外部接口，请在根目录创建 `.dev.vars`（已被 `.gitignore` 忽略，切勿提交），按 [本地环境与迁移配置指南](docs/youtube-screening-setup.md) 配置 `YOUTUBE_API_KEY`、`DEEPSEEK_API_KEY`、`NOXINFLUENCER_API_KEY` 等服务端变量。

运行全量测试与类型检查：

```sh
npm test
npm run typecheck -- --incremental false
```

<a id="docs"></a>
## 📚 延伸文档

- [系统完整操作手册](USER_GUIDE.md) — 工作台各模块日常操作说明
- [技术实现细节与校验机制](docs/technical-overview.md) — 架构取舍、身份索引与安全边界详解
- [本地环境、迁移与发布指南](docs/youtube-screening-setup.md) — D1 迁移顺序、环境变量及发布清理步骤
- [飞书邮箱接入配置](FEISHU_MAIL_SETUP.md) / [Gmail 接入配置](GMAIL_SETUP.md)
