# YouTube 初筛：本地运行与交付

本指南面向首次接手 CreatorDesk 的开发者，更新于 2026-12-07。默认入口为“AI 达人发现与筛选”，支持 Brief 主动找人与已有名单导入。没有真实凭据时先运行固定合成样例。1.1–2.3 阶段使用合成供应商与独立测试库验收；后续已完成本地真实服务试跑与硬条件修复，尚未做受控模型质量评估。功能见 [README](../README.md)，评估见 [评估说明](youtube-screening-evaluation.md)。

## 1. 准备环境

需要 Git、Node.js >=22.13.0（当前验证为 26.9.0），以及项目源码。在 creator-desk 根目录运行后续命令。依赖已装好的工作目录可跳过安装；不要并发运行安装器。

```sh
npm run install:ci
npm run build
```

`install:ci` 依照锁文件安装。独立本地运行使用上述 build；由 Sites 管理的交付使用其官方构建 helper。构建会生成 `dist/server/wrangler.json`，本地 D1 命令依赖它。不要改托管清单、数据库绑定或认证来绕过配置问题。

## 2. 仅首次初始化本地数据库

以下全部使用 `--local`，状态保存在忽略提交的 `.wrangler/state`。这不是生产迁移指令。首次空库依次执行；已有本地库只执行尚未应用的迁移，后续启动不要重放建表 SQL。

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_free_leo.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0001_rainy_wildside.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0002_youtube_screening.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0003_colorful_pixie.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0004_identity_and_indexes.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0005_evaluator_cache.sql
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0006_slimy_glorian.sql
```

迁移 `0004_identity_and_indexes.sql` 创建达人身份索引，当前源码的档案写入和筛选核对依赖这张表。已有本地库也需确认已应用 `0004`；不要重新执行 `0000`–`0003`，也不要删除现有数据库。

接着导入仅供本地使用的合成管理员和项目：

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file scripts/seed-local-preview.sql
```

种子不是 migration，不能放入生产迁移序列，也不能对远程库执行。它使用 INSERT OR IGNORE，可重复执行，但不会覆盖已有同 ID 记录。仅包含 `local_seedy` 模拟身份对应的管理员和户外蓝牙音箱合成项目；不创建真实创作者或合作记录。持久化路径传 `.wrangler/state`，不要加 `/v3`。

## 3. 启动并查看合成流程

```sh
npm run dev -- --hostname 127.0.0.1 --port 5173
```

打开 [本地登录与发现入口](http://127.0.0.1:5173/signin-with-chatgpt?return_to=%2Fworkspace.html%23discovery%2Flocal-screening-preview)。portable 开发配置仅对 loopback 请求提供模拟身份 `local_seedy`（`seedy@sites.test`）；模拟登录不包含在生产构建中。托管环境继续使用原有 ChatGPT 登录与成员权限。旧 `#screening/<projectId>` 仍进入手动导入模式。

在发现入口选择种子项目“YouTube 初筛 · 本地验收”，展开“连接状态与处理范围”，点击 **“查看合成流程样例”**。确认标准后逐步查看三个固定合成频道。任务的“查看协作记录”和达人卡片的“查看角色交接”会打开抽屉，显示保存的脚本结果与事件。样例不发 YouTube/模型请求，不能入库；它展示手动导入后的固定角色流程，不模拟实际主动召回。

已经应用 `0004` 的本地库只需追加 `0005_evaluator_cache.sql` 即可打开 **合作测算**。从工作台导航选择该页，再点 **加载模拟样本**。重复加载同一模拟账号会命中 D1 缓存。可以改报价、目标 CPM 或勾选视频检查即时测算。模拟样本只用于预览；真实样本与它使用独立的缓存键。

原部署者的真实测算须在其 YouTube API 项目的衍生分析用例获准后，由初始管理员在服务端设置 `YOUTUBE_EVALUATOR_ANALYTICS_APPROVED=true` 并提供现有 `YOUTUBE_API_KEY`。上线配置需安排过期公开数据的清理，缓存 24 小时后应刷新，30 天到期记录不再读取且在取样时清理。`/api/evaluator` 沿用工作台登录、成员权限和同源校验。测算结果由 `/api/crm` 的现有保存操作写入，关联时强制核对“不再联系”状态。个人 YouTube 连接不继承这一站点开关，本版保持关闭。

后续启动只需 dev 和登录；数据库状态会保留。停止后重新打开任务需手动继续，页面不在时不会持续启动新工作。避免同时启动多个开发服务；端口占用时先检查已有进程。

## 4. 可选的真实配置

本轮个人连接开发只使用本地隔离库、模拟身份和模拟供应商，没有读取或调用真实供应商凭据。

部署者把根目录 `.dev.vars.example` 复制为忽略提交的 `.dev.vars`。设置 `INITIAL_ADMIN_EMAIL` 与独立的 `PROVIDER_CREDENTIALS_KEY`。本地 portable 模拟管理员邮箱为 `seedy@sites.test`，只在本地使用；真实部署填实际初始管理员邮箱。

```sh
cp .dev.vars.example .dev.vars
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

将生成的 32 字节 base64url 值填入主密钥字段，再重启 dev。只生成一次并安全保存，勿提交或发送到聊天。该主密钥与邮件加密密钥独立；更改会使旧个人连接无法解密，本版未提供主密钥轮换工具。保持部署站点身份稳定，AES-GCM AAD 也绑定站点。

已有库先确认迁移状态，只追加尚未应用的 `0006_slimy_glorian.sql`，不要重放前序建表。`0006` 增加个人连接表和成员验证冷却时间戳，不搬运旧环境密钥，不改邮件密文。

普通成员随后在网页“我的 API”连接自己的服务，见[用户步骤](personal-api-connections.md)。可选的 `YOUTUBE_API_KEY`、`DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL`、`NOXINFLUENCER_API_KEY` 仅保留初始管理员的兼容预置，其他成员及其他管理员不可回退；初始管理员明确断开后也不可回退。预置显示“未验证”，不会冒充验证成功。未配置加密主密钥时个人保存关闭，CRM、固定样例仍可使用。

DeepSeek 模型由账号 `/models` 列表选择；目前默认优先 `deepseek-flash`，只有实际列表包含时才选择。读取模型不证明生成参数、额度及工具权限可用。此轮未执行真实生成或聚星付费调用，后续由使用者确认预算后单独验收。

在确认方案时核对“深筛前执行的硬条件”：订阅数上下限、最近 10 条均播下限、允许的频道自设地区。未填值不执行过滤，不会从 target_markets 推断地区门槛。均播过滤要求最近 10 条上传中有 10 个有效播放数；零播放有效，隐藏或缺失的计数不补成零，样本不足不入队。YouTube 预检每步读取一个频道及其上传资料（最多 3 个 HTTP 读取请求），不调用模型、不新增搜索预约；成功快照直接用于深筛，后续扩展至 20 条仅供补充判断。

协作抽屉的任务总览展示通过、排除、缺少数据及未查播放的数量，并可展开各频道的实际值与门槛。显示的 API 引用是字段快照和程序计算，与频道/视频原文分开。

主动找人模式只填 Brief 与深筛人数上限（默认 20，范围 1—50）。先编辑确认标准与搜索方案，确认前 YouTube 搜索为 0；确认后逐步搜索、核验、入队。目标人数不承诺合格人数，任务最多预约 5 次搜索，跨失败、重试和修订累计。

手动模式输入频道链接/@handle，最多 1000 行。两种模式均每批最多开放 20 人；初次公开视频资料最多 10 条，researcher 可扩展至 20 条。正常规划运行一次，失败重试计入已有上限。先按 [评估计划](youtube-screening-evaluation.md) 做少量真实连通检查和独立人工试点；本轮未执行。个人连接的“基础验证通过”仅覆盖连接页说明的检查；站点预置仅表示配置存在。二者均不证明所有业务能力可用。

推荐顺序在全任务范围排序后分页；列表变化时回到第一页并提示，复核内容按达人 ID 保留。卡片内确认加入项目仍需说明、缺口勾选和必要的多档案选择。已存在档案提供导航，不自动转移负责人；“本轮跳过”不会设置团队拒联。

打开协作抽屉后，Tab / Shift+Tab 留在抽屉内，Esc 关闭并返回原入口；自动更新保留滚动位置。关闭抽屉不暂停处理，离开工作台停止新请求。抽屉“刷新记录”只读已保存状态，不执行模型或搜索；任务与候选记录各有最多 100 条窗口，不能把窗口内事件总数当作整个任务成本。

生产密钥应通过 Sites 原生运行时环境密钥机制设置，不从本地 `.dev.vars` 或根目录配置打包。保留原站身份、所有者、DB 绑定和访问权限。

## 5. 中断、未知状态和资料恢复

- 离开或关闭页面后停止启动新步骤；重新打开同一任务后手动继续。不要将它当作后台长任务服务。
- 供应商请求可能已付费但结果未知时，先查看记录，再明确确认重试。重试占预算，不能把缺失用量或费用填成 0。
- 搜索零结果时保留已确认 Rubric，只在剩余预算内改搜索词；配额或未知中断需手动选择重试、跳过、停止搜索再核验，或只采用已核验部分。未知搜索重试必须明确同意并占用新预约。
- 模型最大预留是每候选 12 次、一批 242 次（含 planner 2 次），并非承诺每个频道消耗固定次数。
- 证据 TTL 为 7 天，按页面/候选访问惰性处理；不能承诺后台准时删除或保留过期证据用于新分析。
- 管理员受控对比若报 `COMPARISON_NOT_READY`，需按 [评估说明](youtube-screening-evaluation.md) 用相同参数和 request_id 重试 compare 初始化，再恢复；不能新建不同输入冒充同一对照。
- 出现「表已存在」应检查哪些迁移已执行，停止重放已执行文件。不要为解决启动问题删除现有数据库。
- 若未识别本地成员，检查是否已执行本地种子、是否使用 portable loopback dev、是否经上面的登录地址进入。生产环境不应启用模拟登录。

CRM 连接只允许 live 且需人工说明和确认；匹配歧义需人选定。原记录的负责人、备注、状态、DNC 保留。合成样例无法连接 CRM，也不会发邮件。

## 6. 测试与发布顺序

只验收个人连接界面且不接触外部供应商时，在仓库根目录运行：

```sh
npm run preview:api
```

打开命令输出的 loopback 地址，或访问 `http://127.0.0.1:4187/workspace.html#integrations`。输入 `demo-youtube-key`、`demo-deepseek-key`、`demo-nox-key` 等测试值；此服务拒绝不以 `demo-` 开头的 Key。它使用真实前端和连接处理器，但身份与供应商响应均为模拟，数据库只在内存中，退出即清空，不读取 `.dev.vars` 或现有团队库。独立自动化测试也用同一夹具检查 HTTP 路径和成员隔离。

这里显示的验证结果和余额均为样例，不能作为真实连通记录。要查看完整生产运行结构，使用前文的本地 build、迁移与 dev 步骤；要验证真实付费功能，另行由使用者明确确认后执行。

```sh
node --test tests/screening-release.test.mjs
npm run test:offline
```

当前主动找人与工作台改造的测试、临时副本构建及桌面/360px 验收见 [本阶段进度](superpowers/progress/2026-11-20-discovery.md)。临时副本不复制凭据、业务库或已有运行状态，只复用已安装依赖；主目录 dist 保留。

历史记录：2026-11-05 通过 287 项测试（含清理脚本 5 项）；本地 HTTP+Miniflare D1 的合成流程及本地 live fixture 连接/重放已验证，当时视觉验收尚未完成。这不是当前版本或真实 API 的验证结论。原[交付记录](superpowers/progress/2026-11-04-youtube-screening.md)保留。

发布负责人按以下顺序执行，不得并发写 dist：

1. 使用 Sites 官方 helper 完成构建（独立本地检查可用 `npm run build`）。
2. 在项目根目录执行 `node scripts/prepare-screening-release.mjs`。
3. 清理成功后再归档、交给 Sites 原生发布流程；失败即停止打包。

Cloudflare Vite 插件会将本地配置生成到 `dist/server/.dev.vars`，而打包器会复制整个 dist，所以 Git 忽略文件不足以防止打包带入配置。清理器递归删除 dist 内 `.env*`、`.dev.vars*` 普通文件，只打印相对路径；保留 Worker、静态资产和根目录本地配置。它会先检查整棵树，遇任何符号链接或特殊文件直接失败，不跟随到外部目录。dist 不存在或不是实际目录也失败。完成构建后不得再由其他进程改写 dist，清理后若重新构建需重新清理。

不要归档根目录密钥、`.sites-runtime/`、`.wrangler/`、`.vinext/` 或 node_modules。归档放在源码外或忽略的 `outputs/`。本地种子不得进入生产数据库执行流程；生产 schema 迁移由发布机制单独处理。
