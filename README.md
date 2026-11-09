# CreatorDesk · YouTube 创作者初筛

CreatorDesk 是已有的红人 CRM 网站。本次扩展在项目页增加 YouTube 初筛：
用户提供项目简报和频道链接，由工具整理公开资料、生成有出处的建议，再交给人判断。
目标是帮助筛选人员安排下一步调查顺序，而不是代替合作决策。

## 当前可看什么

项目管理现在有独立工作台：进入项目后，可以查看本项目的达人名单、报价与合作状态、跟进待办、沟通记录，并进入对应项目的 YouTube 初筛。已有档案可以复用；从项目新建达人时，档案和项目关联一起保存。

“移出本项目”保留历史合作与沟通记录，也保留达人在其他项目的记录；可从“已移出”名单恢复。恢复后需要重新安排跟进日期。达人邮箱、账号等基础资料仍由团队共享，项目工作台不提供项目间的访问权限隔离。

操作边界和验收步骤见 [项目管理说明](docs/project-workspace.md)。

截至 2026-11-05，采用 **SAMPLE-FIRST（样例优先）**。
在项目的「YouTube 初筛」页点击 **「查看合成流程样例」**，可查看 3 个固定合成频道的流程。
样例使用脚本化角色，不调用 YouTube 或模型，不能入库；无需 API key。
本地初始化、登录和进入样例的步骤见 [运行指南](docs/youtube-screening-setup.md)。

真实路径已经实现，并用假 YouTube/模型响应做了单元和集成测试。
当前没有 YouTube key；DeepSeek 尚未配置，**未执行真实 API/模型试点**。
模型配置名默认 `deepseek-flash`，这不是实测性能或质量结论。
合成测试不能证明真实筛选准确率、效率、合作效果或收益。

## 从输入到人工判断

1. 从现有项目进入「YouTube 初筛」，简报自动带入；粘贴频道链接或 @handle。
2. 最多接收 1000 行输入。planner 提取筛选标准，用户确认后才开始处理。
3. 每批打开 20 个候选，先获取频道公开元数据和前 10 条上传视频资料。
4. researcher 在当前频道的受限工具范围内补资料，视频列表最多扩展到 20 条。
5. analyst 给出 `priority`、`consider`、`not_fit` 或 `insufficient`，附原文引用和缺口。
6. reviewer 返回 `ready_for_human`、`request_evidence` 或 `revise_assessment`；最多返工两轮。
7. 人工阅读依据、填写说明并确认后，才可连接到已有 CRM。

planner 每个任务运行一次；analyst 和 reviewer 使用独立上下文。
角色之间有实际工具调用与交接记录，由确定性控制器推进，没有使用 LangGraph。
引用校验能检查原文位置，不能保证模型对原文的理解正确。

## 如何读结果

优先看「结论、出处、缺什么、下一步」，再看粉丝数。
例如内容方向合适但受众国家未知，应先核实受众，再决定是否推进。
单条视频高播放可能是异常值，不能直接代表日常表现。
`insufficient` 表示资料不足，不能当作不适合；缺失计数 null 也不等于 0。

工具不会观看视频，也没有私有受众数据。
不能据此推断实际口语、受众国家、Shorts 分类、报价、合作意愿或 ROI。
频道自行声明的国家不等于受众国家。

## 执行与成本边界

流程由当前页面逐步驱动；关闭或离开页面后不再启动新步骤，重新打开需手动继续。
这不是持久后台队列；接受 1000 行、每批 20 个不表示已真实分析 1000 个频道。
候选最多预留 12 次模型请求，一批最多 242 次（含 planner 的 2 次预留）。
重试也占用预算；付费请求结果未知时，必须明确确认才能重试。
供应商未返回用量时保留未知，不记为零。
公开证据有效期 7 天，在访问相关页面或候选时惰性处理过期，不承诺后台定时删除。

## CRM 写入边界

只有 live 模式可由人确认入库；demo 永远不能入库，不发送邮件。
重复匹配依靠精确 canonical 频道或已验证 handle；有歧义时让人选择。
复用现有记录时保留负责人、备注、状态和 DNC 信息。
原站角色及邮件功能仍属原站范围，不作为本次新增能力的效果展示。

## 本地运行

需要 Git、Node.js >=22.13.0；当前验证环境为 Node.js 26.9.0。

```sh
npm run install:ci
npm run build
```

首次运行还须按 [运行指南](docs/youtube-screening-setup.md) 顺序应用三份本地迁移和合成种子。
之后启动开发服务：

```sh
npm run dev -- --hostname 127.0.0.1 --port 5173
```

本地模拟登录只用于 portable 模式的 loopback 开发请求，托管认证保持原站机制。
不要向公开网络暴露此开发预览；生产凭据通过 Sites 原生环境密钥机制配置。

## 验证与发布

2026-11-05：287 项自动化测试通过（Tasks 1–11 的 282 项，加上发布清理脚本 5 项文件系统测试）。
本地 HTTP 与实际 Miniflare D1 已验证合成样例到 3 个待人工处理候选，
以及合成本地 live fixture 的连接和重放；不是实际外部 API 验证。
桌面及 360px 视觉验收尚未完成；浏览器自动化曾超时。
构建与部署结果以[交付记录](docs/superpowers/progress/2026-11-04-youtube-screening.md)为准。

```sh
node --test tests/*.test.mjs
```

构建可能生成 `dist/server/.dev.vars`。打包前必须执行：

```sh
node scripts/prepare-screening-release.mjs
```

该脚本仅删除 dist 内的 `.env*` / `.dev.vars*` 文件；遇符号链接会失败。
构建、清理、归档应顺序执行，不得并发改写 dist。不要上传根目录凭据或本地状态。

## 阅读入口

- [本地配置、恢复与发布检查](docs/youtube-screening-setup.md)
- [评估方法与管理员对照 API](docs/youtube-screening-evaluation.md)
- [项目设计与验证](docs/youtube-screening-design-and-validation.md)
- 核心代码：`lib/screening/`；页面交互：`public/crm-screening.mjs`。
- 数据库变更：`drizzle/0002_youtube_screening.sql`；测试：`tests/screening-*.test.mjs`。
