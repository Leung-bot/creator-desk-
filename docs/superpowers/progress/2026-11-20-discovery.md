# Brief 主动找人开发进度

创建日期：2026-11-20；更新日期：2026-11-24。当前状态：1.1—2.3 已完成实施与本地验收；用户已确认至 2.2，本批 2.3 待用户验收。未部署主站，未进行本轮真实供应商试点。

## 授权与基线

- 用户已确认整体计划，以及 targetCount 为深筛上限、搜索最多 5 次跨重试累计、零结果保留 Rubric、页面打开时逐步推进四项语义。
- [批准计划](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-Brief主动找人全仓核对与分批计划-2026-11-20.md)。用户额外要求每批验收后等其确认，不沿用上一轮 A—E 的连续实施授权。
- A—E 存档提交：`11cf631d0df90172ccc56e0a8bb87b893c8de387`，提交信息 Archive verified CreatorDesk review batches A-E。共 31 个文件，本地提交，未推送。
- 提交前已与验收源码 ZIP 对比 212 个文件，一致。提交未包含原有“启动本地预览.command”、密钥、数据库或导出目录。
- 用户在 1.1 汇报后回复“继续”，并在 2026-11-23 回复“继续跑”，授权完成 1.2；没有取消逐批验收、确认后再进入下一批的约定。
- 用户验收通过 1.2 后明确授权本批 1.3，要求定向、全量、类型与临时副本构建完成后汇报；阶段二 2.1 仍需再次确认。
- 用户验收通过 1.3 后授权执行 2.1，要求完成对应验收后汇报，确认后再进入 2.2；没有授权部署。
- 用户验收通过 2.1 后授权执行 2.2，要求定向、全量与类型检查完成后汇报，确认后才进入 2.3；没有授权部署。
- 用户验收通过 2.2 后授权 2.3：协作抽屉、任务召回与角色交接、焦点/键盘、文档及阶段末整体验收；要求定向、全量、类型、临时副本构建与桌面/360px 浏览器检查。仍不包含部署或真实供应商试点。
- 当前 1.1—2.3 代码与本记录尚未提交。不要覆盖这些工作区修改；不要把相对 HEAD 的累计差异误当成单批改动。每批 exports 补丁均基于前一批重建、校验过的基线。

## 1.1 已完成

- contracts：新增 SearchQuery、SearchPlan、DiscoveryPlan。检索词 1—120 字符、说明 1—600 字符、时间窗口整数 30—365 天、默认 180 天；查询 1—5 条，规范化后重复拒绝。
- 语言与地区使用固定赋码集合，空值省略，语言/地区大小写规范化，中文用 zh-Hans/zh-Hant。不从地区推断语言，不改频道/视频 ID 的大小写。
- POLICY 增 maxSearchCalls=5、maxDiscoverCandidates=50 和 YouTube 单批 50 的读取限制。这里只定义上限，持久化累计预约将在 1.2 实现。
- prompts：独立 discovery-planner-v1 提示词与具体 envelope 示例。Planner 仍为原四个角色之一，不新增第五个 Agent；检索词不等于已经执行搜索。
- agents：executeRole 增服务端参数 plannerVariant='discover'；仅 planner 可使用，固定 DiscoveryPlan 输出契约，不允许配置或执行搜索工具。新分支模型事件记录发现提示词版本；旧默认分支保持。
- youtube：增 searchChannels(querySpec)，固定视频首屏 50 条，按频道去重，返回 items 与 returnedVideos，保留匹配视频/标题/日期和规范查询；不翻页、不自动重试。
- youtube：增 getChannelsSummary(channelIds)，每批最多 50 个、去重、按请求顺序返回；缺失频道不造占位，隐藏/缺失订阅数保持 null。沿用超时、配额、固定 Google 域名和禁止跳转边界。
- 没有修改 service/store、数据库、前端、DeepSeek 模型适配器或依赖；现在的网站尚无新找人入口，也不会自动开始召回。

## 1.1 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/screening-discovery-contracts.test.mjs tests/screening-prompts.test.mjs tests/screening-model.test.mjs tests/screening-agents.test.mjs tests/screening-youtube.test.mjs
npm run typecheck -- --incremental false
npm test
```

- 定向 73/73；全量 379/379（基线 361，新增 18），无失败或跳过；类型检查通过。
- 原四个 ROLE_PROMPTS、ROLE_OUTPUT_EXAMPLES 与 screening-v3 已与存档提交做实际值比较，完全相同。
- git diff --check 通过。
- 全程 mock，没有真实 YouTube/DeepSeek 调用、密钥读取、业务库写入、聚星消耗或部署。
- 本批未做构建/浏览器验收：批准的 1.1 命令为定向、类型与全量测试；构建在阶段末，前端浏览器验收在界面批次执行。
- 没有未解决的验收异常。Git 存档采用本机默认提交身份，没有更改 Git 全局设置。

[1.1 验收记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次1.1验收记录-2026-11-20.md)

[1.1 验收日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-1.1-evidence-2026-11-20)

## 1.2 已完成

- store：discover 独立创建零候选任务；targetCount 默认 20、范围 1—50；只允许服务端认可的初始设置，manifest.request 保留原始请求用于幂等比对，不随修订改变。
- store：持久化搜索方案确认、预约、结果检查点与恢复。单任务最多 5 次预约，失败、未知、改词、恢复和下一批模型预算重置均不返还搜索预约；未完成请求不得静默重放。
- store：搜索租约过期或检查点保存失败后保留预约。未知结果重试需要 confirmUnknown 严格等于 true；恢复需要当前 version；缺失租约不能提交结果或预约。
- discovery：多查询按轮次交错合并并按频道去重，保留来源 ID；只保存字段白名单，不落原始标题等自由文本。批量核验后才可入队；未获取的频道摘要不造占位。
- discovery/store：可跳过失败搜索、继续处理已召回资料，或明确采用已核验部分；零结果保留已确认 Rubric，只能在剩余预算内改词。取消但没有新增预约不能无限累积方案版本。
- creator-identity/attach：抽出共享频道与别名匹配；discover 对完整可信匹配集合执行 DNC 检查，规范频道 ID 的冲突档案标记为待核实，不按名称猜身份。manual 原有语义保留。
- creator-identity/store：使用完整、确定排序的 CRM 身份快照作写入守卫；包含新增、变更、删除，超过 512 KiB 明确失败，不静默截断。快照仅在服务端短暂使用，不进入任务、事件或公开返回。
- store：冻结不超过 targetCount/50 人的候选清单，激活前重新核验、只剔除不补位；原子写入连续位置、真实数量与首批最多 20 人。权限、版本、租约或 CRM 快照变化时整批回滚；成功重放不重复写入。
- contracts：新增 discovering 状态、召回错误码及目标人数契约。没有增加候选阶段、修改数据库结构或运行迁移。
- 补充备份、对照评估、过期资料、项目转交及加入项目时新增 DNC 的回归。未修改 service、API、前端、依赖或模型/YouTube 适配器；这些入口仍等待 1.3 与 2.x。

## 1.2 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/screening-discovery-store.test.mjs tests/creator-identity.test.mjs tests/screening-store.test.mjs tests/screening-attach.test.mjs tests/backup.test.mjs tests/screening-evaluation.test.mjs
npm run typecheck -- --incremental false
npm test
git diff --check
```

- 2026-11-23 最终定向 119/119，全量 411/411（较 1.1 新增 32 项），均无失败、取消或跳过；类型检查与 diff 检查通过。
- 本轮首轮回归发现两处测试问题，均已解决：备份比较统一为普通对象后比较全部字段；旧状态列表断言同步增加 discovering。没有为通过测试删减业务保护或回归范围。
- 对照 A—E 存档加 1.1 补丁重建的基线，确认 1.2 仅有 5 个业务模块、6 个测试文件与本进度记录的差异。1.1 的其他文件未再修改。
- 全程 mock 与内存测试库；没有读取密钥、真实调用 YouTube/DeepSeek、写业务库、发送邮件、使用聚星积分或部署。未执行 1.3/2.x，也未把本批当作网站新功能已交付。
- 没有未解决的验收异常。本批按批准范围不新增构建与浏览器验收；服务闭环的构建在 1.3，界面验收在 2.x。

[1.2 验收记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次1.2验收记录-2026-11-23.md)

[1.2 验收日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-1.2-evidence-2026-11-23)

## 1.3 已完成

- service：接通 discover 创建、发现 Planner、编辑后 confirm_discovery、逐步 advance、resolve_discovery 与 pause/resume。确认只保存标准和方案；每个召回 advance 最多一次搜索或频道摘要请求；全部入队后才进入原 collect/research/analyze/review。
- service：创建参数、初始状态和方案由服务端校验，不能提交预算、manifest 或 settings；confirm_brief 不能跳过 discover 的方案确认。发现 Planner 的模型事件使用 discovery-planner-v1，候选分析仍为 screening-v3。
- service/store：未知搜索需要显式确认并占用新的预约；已返回但保存失败时保留预约/租约供保守恢复，不当作新的搜索请求自动重放。普通暂停允许当前有效响应保存检查点；用户明确跳过或采用部分结果会退休旧请求。
- service/store：零结果、摘要配额中断和只采用已核验部分形成可调用的 HTTP 流程。未确认的 Planner 暂停/未知结果可以手动填写并确认方案，不抹掉未知模型用量。召回资料过期时在进一步网络请求前停止，提示新建任务。
- service：publicRun.discovery 显式投影方案、查询状态、搜索次数、统计、下一步与恢复选择；settings 不暴露 discovery 账本或 snapshot_ids。候选仅获得白名单来源与 CRM 状态，不返回 manifest、租约 token、完整身份快照、搜索原始标题或模型 reasoning。
- store/service：get 的 sort=recommendation 在全任务范围排序后分页，position 默认读法及执行队列保留。只有可供人工评估的有效结果进入 priority/consider/insufficient/not_fit；处理中、失败、过期、已加入、hold/reject 及审查仍要求返工的记录单独分组。
- store/service：推荐排序在 SQL 中判定未访问页面的 TTL；sortVersion/dynamicOrder 标明动态列表，传入过期 sort_version 时返回第一页并标记 listUpdated。candidate_id 可以独立取得不在当前页的候选详情与事件，继续执行过期内容清理。
- API route 与 crm 分发无需修改；status 增加安全能力信息；screening-errors 增加召回与 CRM 核验提示。discover 来源比较仍复制固定初始快照为 manual，不重新搜索，发现提示词版本变化不冒充分析协议变化。
- 新增 18 项真实 HTTP handler 驱动的模拟集成测试，更新 service 的完整 status 契约断言，新增 1 项 HTTP POST/GET 与私有缓存边界测试。没有修改工作台入口、控制器、样式、Schema、依赖或原模型/YouTube 适配器。

## 1.3 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/screening-discovery.test.mjs tests/screening-service.test.mjs tests/screening-http.test.mjs tests/screening-workflow.test.mjs tests/screening-evaluation.test.mjs tests/screening-attach.test.mjs
npm test
npm run typecheck -- --incremental false
git diff --check
```

- 2026-11-23 最终定向 129/129，全量 430/430（较 1.2 新增 19 项），均无失败、取消或跳过；类型检查、diff 检查通过。
- 在不含 .dev.vars、.env、业务数据与原运行状态的临时副本运行 npm run build，退出码 0；生成 dist/server/index.js（203,531 字节）与 34 个客户端文件。仅复用既有 node_modules，未安装或升级依赖，主目录预览产物未替换。
- 构建有两项非阻塞工具链提示：Node module.register() 弃用提醒；vinext 不能静态判定部分动态路由。构建已完成，未把该结果称作部署或浏览器验收。
- 验证了 250 条召回只入队 50 人、首批 20 人；搜索预约最多 5 次且第 6 次不发出；1,000 人任务跨页排序、未访问页过期、动态排序重置、详情定位；完整筛选/人工加入、暂停、部分/零结果、未知/保存失败、权限、隐私和对照兼容。
- 全程 mock、内存数据库与本地临时构建，没有读取密钥、真实调用 YouTube/DeepSeek、写业务库、发邮件、使用聚星积分、创建后台队列或部署。
- 没有未解决的验收失败；2.1 及浏览器新流程尚未开始。完整记录与仅含 1.3 的补丁见 exports。

[1.3 验收记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次1.3验收记录-2026-11-23.md)

[1.3 验收日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-1.3-evidence-2026-11-23)

## 2.1 已完成

- crm/workspace：默认导航与无 hash 入口改为 AI 达人发现与筛选；旧工作概览、达人、项目、邮件、待办、设置及 #screening/<projectId> 保留。新路由 #discovery/<projectId>?source=manual 可保留项目与模式，兼容浏览器前进后退。新建项目后回到发现入口原模式。
- discovery-workspace：只负责项目选择、新建与路由上下文，复用同一个 createScreeningUI，不创建第二套执行器；零项目、失效项目与只读状态有独立说明。
- screening：新增主动找人/手动导入双模式。主动找人只需 Brief 和深筛人数上限；manual 保留 Brief + 链接两个 textarea。创建草稿按项目/来源、方案草稿按任务保存于当前页面会话内，不写 localStorage，不承诺刷新后的未提交草稿恢复。
- screening：显示并编辑 Rubric、检索词、时间窗口、可选相关语言/可观看地区与 rationale。增删、去重和剩余额度校验均在前端完成；编辑不请求搜索。零结果只改剩余搜索词，已确认 Rubric 不可改。
- screening：确认前展示最多新增搜索次数、任务已占用/剩余额度及参数含义；confirmation/recovery 使用各自严格字段，不混入旧 offset。缺配置、缺能力或无写权限时同时拦截按钮与程序提交。
- screening：discovering 与 running 共用现有串行 advance 槽；页面离开停止发新步骤、重开需继续、不自动开放下一批。未知搜索需勾选明确确认；预算不足时选择剩余查询；支持继续召回、跳过、停止搜索再核验、只采用已核验部分。过期租约导致错误时只读取最新检查点一次，不自动重放搜索。
- UI：生成/保存期间显示等待状态，避免用户编辑空白方案后被模型结果覆盖；范围摘要随日期、语言和地区编辑同步。沿用 Linear 样式，仅新增局部布局、确认页两列与窄屏单列；同步前端资源版本。
- 本批没有接入推荐排序、四问题结果卡或新协作抽屉；这些仍属 2.2/2.3。没有改后端、Schema、依赖、原模型/YouTube 适配器或主目录 dist。

## 2.1 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/discovery-workspace.test.mjs tests/screening-frontend.test.mjs tests/frontend.test.mjs tests/projects-frontend.test.mjs
npm run typecheck -- --incremental false
npm test
git diff --check
```

- 最终定向 84/84、全量 450/450（较 1.3 新增 20 项），无失败、取消或跳过；类型检查与 diff 检查通过。旧 manual 的 29 项筛选前端测试保留，原两个 textarea 断言未删除。
- 新增 discovery-workspace 18 项测试，另补 2 项全站路由/新建项目返回测试；真实 service + 内存库 + mock 供应商验证了前端确认载荷和零结果闭环。
- 额外使用独立内存合成预览做浏览器检查：模式草稿隔离、编辑确认、自动串行找人及筛选、暂停后检查点、继续处理、新项目返回手动模式。编辑完成但尚未确认时模拟搜索 0 次、模型 1 次；暂停记录保留第 1 条搜索完成，继续后该任务总计 2 次搜索，未重复已完成查询。
- 桌面 1280px 与窄屏 360px 截图已保存；360px 文档宽度和 scrollWidth 均为 360，新模块溢出元素为 0，浏览器 error 日志为空。浏览器后补充的范围摘要同步由回归测试覆盖，不涉及接口或布局变更。
- 合成预览已关闭，浏览器临时尺寸已恢复、测试标签页已清理。只使用固定合成数据和 mock fetcher，未读取真实密钥、调用真实 API、写业务库、发邮件或部署。
- 没有未解决的验收失败。本批按 2.1 验收命令未重复构建；阶段末构建与完整浏览器验收仍在 2.3，原预览产物保留。

[2.1 验收记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次2.1验收记录-2026-11-23.md)

[2.1 截图与日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-2.1-evidence-2026-11-23)

## 2.2 已完成

- screening-results：新增业务结果视图，用“先看谁、为什么值得看、还缺什么、下一步做什么”展示分组、订阅数、有效播放样本、均播/中位播放、理由、可定位原文、资料缺口和跟进入口。真实 0 保留，缺失/无效数值为未知；频道设置地区不推断受众地区。
- screening：默认请求 sort=recommendation，并回传 sort_version；可切换 position，前端不重新排序候选数组。使用 resultCounts 的全任务当前分组，不把 counts.verdicts 的历史模型标签计作可跟进人数；原始顺序无分组汇总时明确按当前页展示。
- screening：listUpdated 后采用服务端返回的第一页并提示；翻页、刷新和切换排序先停后续调度并等待当前步骤结束，过时步骤响应不能覆盖新页面。所有列表/推进/普通变更请求带显示参数，严格 confirm_discovery/resolve_discovery 仍不混入排序字段。
- screening：正在复核的达人独立按 candidate_id 读取；即使不在当前页仍固定展示该 ID 的确认或资料，保留说明与事件历史；资料过期或记录不可用时关闭确认。工程详情与旧协作区域同步遮蔽过期标题、理由和原文。
- screening：卡片可打开紧凑的加入、跳过或恢复确认；打开前停止自动推进并刷新当前版本。人工说明必填、最多 2,000 字；存在资料缺口、保留意见或未完成审查时需勾选；多档案需明确选择；未知步骤恢复需同意可能再次计费。确认只发送已有 IDs、版本与人工决定，不发送伪造事实。
- screening/results：已有档案链接保留项目上下文，召回时匹配不冒充当前拒联核验；部分创建检查点可导航但不显示已加入。关联失败后只刷新版本与检查点，不自动重放。跳过调用原 decide，仅改变当前任务，不设置全局 DNC；已关联条目不再显示直接加入按钮。
- UI：结果卡、指标、原文、来源标签和紧凑确认沿用现有主题变量；桌面分栏、窄屏单列。修复窄屏复选框被长说明压窄的问题，更新资源缓存版本。
- 本批仅修改 5 个前端文件、2 个测试文件及本进度文件；后端、Schema、迁移、依赖、Agent 协作模块和主目录 dist 均未修改。未实施 2.3 的协作抽屉。

## 2.2 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/screening-results.test.mjs tests/screening-frontend.test.mjs tests/screening-attach.test.mjs tests/creator-identity.test.mjs
npm test
npm run typecheck -- --incremental false
git diff --check
```

- 最终定向 112/112，全量 477/477（较 2.1 新增 27 项），无失败、取消或跳过；类型检查与 diff 检查通过。
- 新增 27 项结果与控制器测试，包括四问题、0/未知、来源/引用/URL/XSS、三处过期时间、全任务计数与服务端顺序、动态翻页重置、独立详情、说明保留、运行中排序、紧凑确认、缺口与多档案、DNC 错误、部分检查点、跳过与未知恢复、只读/样例/离开防护。
- 其中 3 项使用真实 CRM/service/store 与内存库，验证 61 位任务的跨页全任务排序、动态重置与指定详情，跳过不改 CRM 拒联标记，以及复用已有档案加入项目。原 attach/identity 回归保持不变并全部通过。
- 首轮发现的过期旧标题/理由可能在旧协作区显示，已在调用方统一遮蔽并由回归覆盖；原前端断言同步新文案但保留未处理不当作不匹配等语义，没有删除测试。无未解决的验收失败。
- 额外完成本地合成浏览器检查：1440px 桌面业务卡、推荐/原始顺序切换、人工说明与缺口阻断、加入已有档案、保留项目上下文的档案导航、本轮跳过，以及 360px 表单。窄屏文档与 scrollWidth 均为 360，结果区域溢出元素为 0，复选框宽 18px，浏览器 error 日志为空。
- 合成预览中的 14 位为预置界面样例，搜索进度与模型结果也为预置快照，不能当作真实召回或模型效果。fetcher 阻断计数为 0，没有触发外部供应商调用；浏览器关联与跳过仅写独立内存库。预览已停止、临时尺寸恢复、测试标签页已清理。
- 本批不要求构建，原 dist 保留；临时副本构建与完整协作验收留给 2.3。没有读取密钥、真实 API 调用、写业务库、发邮件、使用聚星、升级依赖、提交/推送或部署。
- 本批补丁基于已重建并逐字节核对的 2.1 基线，只包含上述 8 个项目文件；重放和逐字节核对结果随 exports 校验清单保存。

[2.2 验收记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次2.2验收记录-2026-11-23.md)

[2.2 截图与日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-2.2-evidence-2026-11-23)

## 2.3 已实现

- agent-collaboration：展示任务级 Planner、YouTube 程序召回、搜索预约与保存、摘要核验、入队、失败和恢复事件；单达人独立展示来源、研究、分析、审查、引用、返工与工具事件。YouTube 程序步骤不算第五个模型角色，不展示内部思考或假效率数据。
- 状态与事实：当前/暂停步骤优先于旧输出；历史错误保留在时间线，恢复后不冒充当前失败。0 与未知分开，模型响应不等于角色完成，已确认标准可能来自人工填写。任务最近 100 条混合事件与候选最近 100 条记录分别说明，不声称完整历史。
- crm-screening/results：任务控制区“查看协作记录”、达人卡片“查看角色交接”打开同一个原生 dialog 抽屉。主结果页不再重复整块角色墙；零候选时也可看任务召回记录。抽屉只读取已有状态，不多跑搜索或模型；页面自动推进时更新，不改变既有单请求执行槽。
- 详情与生命周期：沿用 candidate_id、sort_version 和 generation 守卫；页外达人仍可查看独立事件，迟到读取不能回滚新候选或新任务。离开/换任务关闭抽屉并退休读取，停止后续步骤；同一任务刷新保留抽屉滚动和折叠状态，切换视图从顶部开始。
- 键盘与焦点：dialog 让底层页面不可交互，Tab/Shift+Tab 显式循环并排除关闭 details 内的隐藏控件；Esc 或关闭后按原入口恢复焦点。确认区聚焦说明，缺口/多档案/未知确认失败时定位对应字段，Esc 保留草稿并返回按钮；已有档案选择在重绘后保留。
- 内容保护：过期候选在抽屉中不展示旧标题、引用、理由和历史原因；来源链接与引用复用 2.2 校验。部分结果提示只在召回完成后出现，不能把仍在核验的过程显示为已经采用。
- 文档：README、运行指南、设计与验证、评估说明和项目工作台说明同步双模式、累计预算、全任务推荐、确认、抽屉与窗口边界。保留 2026-11-05 的历史日期与结果，不用旧的未配置记录推断当前是否有密钥，不加入虚构业务指标。
- 范围：未修改后端、Schema、迁移、依赖、模型/YouTube 适配器、linear-theme.css 或原启动脚本；更新新组件和工作台资源缓存版本。未引入后台队列、提交/推送或部署。

## 2.3 验收

```sh
cd '/Users/travisleung/Documents/ChatGPT/红人营销系统/creator-desk'
node --test tests/agent-collaboration.test.mjs tests/screening-frontend.test.mjs tests/discovery-workspace.test.mjs tests/frontend.test.mjs tests/projects-frontend.test.mjs
npm test
npm run typecheck -- --incremental false
# 以下在不含凭据、业务库或原运行状态的临时源码副本执行
npm run build
git diff --check
```

- 2026-11-24 最终定向 113/113，全量 498/498（较 2.2 新增 21 项），无失败、取消或跳过；类型检查通过。原 frontend/projects-frontend、attach/identity 等回归仍全部通过。
- 新增 13 项协作/原生 dialog 生命周期测试、8 项筛选控制器测试；扩展真实 service + 内存库的零结果联调，验证确认前不搜索、任务搜索事件和零结果在抽屉可见，打开抽屉不重复执行。
- 浏览器跨 2026-11-23—24：1440px 桌面跑通 Brief 编辑确认、逐步去重召回、审查退回补查与 recent_uploads、四问题卡片、说明/缺口阻断、加入、跳过、档案/项目/旧手动和邮件路线；360px 跑通手动导入和 Brief 找人、未知搜索与未知模型响应的明确确认/恢复，以及非零部分核验采用。
- 零结果改词保留相同 Rubric 与版本，搜索预约从 1 累计至 2；配额/未知恢复同样不退还旧预约。非零部分案例实际走完 51 个合成频道、50 个摘要后中断，人工采用已核验部分，仅按深筛上限 2 人入队。所有数字均为合成测试计数，不是实际 API 消耗或产品效果。
- 360px 自动更新前后抽屉滚动均为 400，焦点仍在关闭按钮；文档与抽屉 scrollWidth/clientWidth 均 360。最终桌面 14 次、窄屏 20 次双向 Tab 检查均留在抽屉，Esc 分别返回 task/candidate 入口。恢复后最终浏览器 error 日志为空，临时尺寸已重置，标签页与临时服务器已清理。
- 修复浏览器发现的两处问题：键盘可能越过边界（包括关闭 details 的隐藏后代），以及核验中误显示已采用部分结果。增加回归后再次完成实际键盘检查。没有剩余的功能验收失败。
- 11 月 23 日的第二段内存预览随中断结束，部分计数未保存；既有截图保留，11 月 24 日用相同服务和独立内存库重新走完非零部分采用、两种宽度与键盘检查并保存最终 JSON。没有拿预置页面状态冒充执行结果。
- 2026-11-24 在不含凭据、业务库与原运行状态的临时源码副本执行最终 npm run build，退出码 0；Worker 203,583 字节、客户端 36 个文件，7 个关键公开资产与当前源码逐字节相同。原主目录 dist/server/index.js 哈希保持不变。仅复用既有 node_modules，未安装或升级依赖。
- 构建包含两项非阻断工具链提示：Node module.register() 弃用；vinext 无法静态判断部分动态路由。构建仍成功，没有将本地构建称为线上部署。
- git diff --check 通过；本批补丁基于已逐字节核对的 2.2 基线，包含 16 个项目文件；重放与源码校验结果保存于验收目录。导出不包含 .env/.dev.vars、业务库或运行状态；对 223 个版本化及任务源码检查常见密钥格式无命中，未读取忽略目录中的真实凭据。

[2.3 验收与完整修改记录](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-批次2.3验收记录-2026-11-24.md)

[2.3 截图、测试与构建日志](/Users/travisleung/Documents/ChatGPT/红人营销系统/exports/CreatorDesk-batch-2.3-evidence-2026-11-23)

## 后续边界

本轮 1.1—2.3 的开发范围到此为止；真实供应商连通、质量与业务效果需要另行试点，主站尚未部署。不要将合成验收称为真实筛选效果。

原 F/G、依赖清理、DB Schema 变更仍暂缓。原预览启动脚本保留，不计入本批。

## 2026-11-24：真实试跑后的硬条件与 Agent 标准修复

用户授权修复两项真实问题，并按同样条件重新深筛 10 位。范围为当前本地工作台，不包含上线、邮件、CRM 关联或聚星调用；没有修改 DB schema、迁移、密钥或本地启动脚本。

- `contracts.mjs` 增加可选结构化 `hard_filters`，兼容原 Rubric；新模型找人方案必须显式返回该对象，无已知可执行条件时返回空对象。确认页可编辑订阅数上下限、最近 10 条均播下限与允许的频道自设地区，不从目标市场推断地区门槛。
- `criteria.mjs` 统一数值、地区与缺失值判断。召回先过滤订阅数和地区，再逐个频道读取最近上传资料，达到深筛上限即停止预检；缺失必需数据不入队，真实 0 保留。每个播放预检最多 3 个 YouTube HTTP 读取请求，不调用模型或增加搜索预约。入队后复用同一初始快照，不重复读取。
- `discovery.mjs`、`store.mjs`、`service.mjs` 保存预检检查点，支持中断恢复与部分采用；部分采用不能绕过均播核验，冻结后的身份复核仍只删不补，搜索总预算仍为每任务 5 次。
- `facts.mjs` 生成独立标记的 API 字段/程序计算引用，区别于频道和视频原文。`agents.mjs` 为所有角色传同一 execution_contract，`prompts.mjs` 明确有效枚举、硬条件与信息性未知的区别；不能因预算、受众分布等未知而额外淘汰。新增正向判定守卫，已确认硬条件不通过时不能输出 priority/consider。扩展样本不替换初始 10 条均播门槛。新版本 screening-v4 / discovery-planner-v2。
- 前端新增硬条件确认、过滤统计与逐频道依据；协作抽屉展示真实预检记录，API 引用明确标记来源。新样式保持窄屏字段和长频道 ID 可读。
- 同步 README、运行说明和评估文档；原 1.1–2.3 验收记录保留。

### 验证

- 定向测试初轮 188/188；补充恢复、拒联、移除频道和新版策划契约回归后，全量 `npm test` 最终 506/506。
- `npm run typecheck` 通过；`git diff --check` 通过。
- 不含凭据或业务库的临时源码副本 `npm run build` 通过，Worker 203,609 字节、客户端 37 个文件；5 个受影响的公开资产与当前源码逐字节相同。未替换主目录 dist。
- 本地实际浏览器检查了确认表单、预检进度、全任务记录和 Morgan 的独立审查；自然视口 618px，页面和抽屉无横向溢出。未声称本轮重复做了 1440px/360px 整体验收。

### 真实结果

- 任务 `355bd2e2-104c-42b4-aa7f-25f5da6b5a59`，live，最终 complete；保留上次任务，不覆盖其判断。条件仍为频道自设 US、美妆类、100,000–500,000 订阅、最近 10 条有效上传均播至少 10,000，深筛上限 10。
- 在确认页核对并填入四项硬条件，围绕彩妆/护肤细化 5 条英语搜索词；定向条件未变。5 次搜索全部返回，155 个独立频道取得摘要：122 个硬条件不符、8 个缺少必需数据、10 个通过，另 15 个未查播放（达到上限后停止）。不能把未查播放的 15 个计入不合格。
- 10 位全部完成独立审查并进入人工复核：7 priority、3 consider；业务返工 0。实际发生 3 次 MODEL_SCHEMA 格式重试，均按既有一次重试规则恢复；总模型响应 34 次、213,543 tokens，最终未知/未返回调用均为 0。没有隐去重试或手工改写判定。
- 独立复算全部 10 位的有效样本数、均值和中位数，与程序记录一致，10 位均符合已确认的数值与 API 自设地区门槛。
- Morgan 380,000 订阅，初始 10 条均播 24,064.5，中位数 26,791.5；研究、分析、审查均接受 API declaredCountry=US，0 业务返工，未再索要 About 页截图。与上次抓取时间及检索集合不同，不能当作受控前后效果实验。
- 备选的实际业务差异：一位护肤/皮肤科内容偏专业且播放右偏，一位均播仅略过门槛且混有时尚内容，一位频道主要定位为香氛，美妆是否占主要内容仍待人工核实。另有候选单条爆款占样本约 93%，应结合中位数看待均播，不把它解释成稳定的曝光预期。

本地核对结果保存在工作区上级 exports/CreatorDesk-US-beauty-filtered-live-run-2026-11-24.json，包含各候选指标、模型建议、审查意见与角色事件；不包含密钥、cookie、原始描述或引用正文。过滤总览和 Morgan 交接截图同目录，文件名含 filtered-overview / filtered-handoff。未将真实原始资料加入版本库或发布。
