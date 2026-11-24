# YouTube 筛选评估（样本优先）

更新：2026-11-24。本轮仍采用 **SAMPLE-FIRST / REAL UNTESTED（本轮）**：自动化与浏览器使用合成频道、队列和假供应商响应，尚未开展本轮真实连通或人工质量试点。演示是固定多角色脚本，不能作为真实基线。本文不报告真实准确率、时间节省、ROI 或效果提升。最新界面、恢复、预算和临时构建结果见 [本阶段进度](superpowers/progress/2026-11-20-discovery.md)。

历史：2026-11-05 的 287 项测试及本地 HTTP / Miniflare D1 验证了三个合成候选和本地 live fixture 的连接/重放，当时真实服务未配置、视觉验收未完成。旧[交付记录](superpowers/progress/2026-11-04-youtube-screening.md)保留；不据此断言现在是否有密钥。默认请求配置名 `deepseek-flash` 不代表实测基准。

先按 [运行指南](youtube-screening-setup.md) 初始化并查看「查看合成流程样例」；产品边界见 [README](../README.md)，设计取舍见 [项目设计与验证](youtube-screening-design-and-validation.md)。样例不能入库，也不能用作 single/multi 真实效果对照。

## 本地标注与计算

主动找人需要分开评价召回与深筛。记录 Brief、人工确认后的 Rubric / 搜索方案、每次预约及未知/失败/采用部分结果、去重与排除数量，再评价已入队候选。深筛上限默认 20、范围 1—50，不是合格人数目标；最多 5 次搜索预算不会因改词或恢复重置。搜索返回排名、入队数量和四类建议分布，都不能替代真实合作效果。

人工标注必须保留来源：检索命中只是线索，内容判断需回到原文。任务和候选抽屉各显示最多 100 条事件，较早记录可能缺失；不能把显示窗口逐条相加当成任务总用量。任务用量汇总与未返回调用需单独核对，未知仍保留未知。

先独立阅读相同的产品简报、已确认标准和原始频道快照，再作人工判断，之后才展示 AI 输出，避免被建议影响。人工需标注 `human`（priority / consider / not_fit / insufficient 或 null），另存 `predicted`、理由是否认可（`reason_accepted`）、`unsupported`（是否有无依据主张，boolean 或 null）、未知项 `unknowns`。人工判断也是参考标签，不等同于客观真值。

每行记录 `id`、上述标注、`model`（请求配置与服务实际报告版本）、`snapshot_id`、`variant`，以及实际 `model_calls`、用量 `usage`、额外工具/资料、开始与结束时间。计时应覆盖操作员输入、准备/设置、补充资料、等待和审查时间；建议用 `input_time_ms`、`setup_time_ms`、`supplement_time_ms`、`review_time_ms` 和 `elapsed_time_ms`。未测时间、未返回用量、未知费用均填 null，不能记作 0。保留未知/部分记录，不能只挑完成且顺利的频道。

以下输入完全合成，仅演示计算格式，**不是 benchmark**：

```json
[
  {"id":"synthetic-a","human":"priority","predicted":"priority","unsupported":false},
  {"id":"synthetic-b","human":"not_fit","predicted":"priority","unsupported":true},
  {"id":"synthetic-c","human":null,"predicted":"insufficient","unsupported":null}
]
```

```sh
node scripts/evaluate-screening.mjs ./annotations.json
node scripts/evaluate-screening.mjs --help
```

也可 `import { evaluate } from './scripts/evaluate-screening.mjs'`。输入必须是数组，每行有唯一非空字符串 `id`，`human`、`predicted` 必须为上述枚举或显式 null，`unsupported` 必须为布尔值或显式 null。错别字、字符串布尔值、缺失字段和重复 ID 会报输入错误，CLI 非零退出；错误不输出私有文件内容或路径。

输出保留 total / labelled / unlabelled、agreements / agreementDenominator、reviewed / unreviewed、unsupportedCount、missingPredictions / labelledMissingPredictions 和 disagreements（按输入顺序的 ID）。`agreement` 的分母是全部有人工标签行；有标签却缺失预测仍计入分母，列为分歧，防止缺失预测抬高一致率。`unsupportedRate` 的分母是有布尔审查结果的行，不限是否有人工 verdict。无标签/无审查/空数组时相应比率为 null；真实 0 保留。合成示例为 2 个标签、1 个未标注、1/2 一致、1/2 有无依据主张，分歧为 synthetic-b。

计算器仅汇总上述判断字段，不汇总可选计时、费用、用量，亦不推算定价/节省。可选字段仍应留在原标注文件；使用这些记录作后续分析时须单列已测、未测、部分用量及真实调用数，不能把本工具的 JSON 当成完整成本报告。

## 管理员 API：同一初始快照对比

沿用现有 `/api/crm` 的身份认证及 action/input 请求封装（下方是 action 和 input 对象示例）。没有新增对照实验 GUI 菜单。普通任务默认 multi；只有当前管理员能创建/操作 single 或比较任务，数据库写入、初始化及模型预留会再次核对当前角色。live 需有效服务端配置；本地计算器和 demo 不依赖这些配置。示例不代表已验证真实 API，执行前应确认配置与真实测试安排。

```json
{"action":"screening.create","input":{"project_id":"PROJECT","request_id":"unique-single-request","mode":"live","input_text":"https://youtube.com/channel/UC…","evaluation_variant":"single"}}
```

single 使用普通 collect 的同一资料与 facts，然后 analyst → human；不运行 researcher、工具和 reviewer，也不会自动写 CRM。single 是一个模型角色，**并非保证一次模型请求**：已知 schema/引用失败的重做仍受现有上限约束，实际预留和模型事件照常计数；未知调用结果仍须明确确认。没有 reviewer 的附加 CRM 操作继续要求人工说明及 `acknowledge_gaps: true`。demo 显式 single 会报错。

先在 live 来源任务确认标准并打开至少一个频道，保留未过期的 initialSnapshot，然后：

```json
{"action":"screening.compare","input":{"source_run_id":"SOURCE_RUN","request_id":"unique-comparison-request","evaluation_variant":"single","candidate_ids":["SOURCE_CANDIDATE"]}}
```

`evaluation_variant` 必须为 single 或 multi。可省略 candidate_ids，默认按来源顺序选择已打开、有初始快照的 canonical 频道，最多 20 个；显式选择也最多 20 个，须属于来源已打开范围。去除重复 canonical 频道并保持来源顺序，不接收外部频道资料或 owner 参数。

复制原始 initialSnapshot（最初至多 10 条视频），即便来源当前已扩展到 20 条；保留原 ID、内容、fetchedAt 和 expiresAt，不延长 TTL，不重新抓取。复制简报与标准，不复制 AI 判断、审查、人工作业或 CRM 写入进度。记录 source_run_id、source_candidate_ids、snapshot_ids、来源标准版本、请求模型及 prompt 版本。初始化可重试同一 request_id；来源版本、选择或变体改变会冲突，失败恢复不会额外创建任务。初始化完成之前不可调用模型。若初始化失败后暂停任务，`screening.resume` 会返回 `COMPARISON_NOT_READY` 并保持暂停；请用相同来源、选择、变体和 request_id 重试 `screening.compare` 完成初始化，再恢复任务。

目标初态 needs_confirmation（并发显式暂停则保持 paused）、rubric_confirmed=false。使用返回的同一 rubric 及最新 version 调用 `screening.confirm_brief`；对象键顺序可不同，标准内容必须与继承值相同。修改标准应另建普通任务，不能冒充受控对比。确认后逐步调用 `screening.advance`。collect 使用缓存初始资料，不发 YouTube 请求，且遵守原到期时间。当前请求模型配置须与来源一致，否则 EVALUATION_MODEL_MISMATCH。

multi 后续 researcher 可调用额外工具获取资料；将新增证据、工具调用、额外模型请求和时间分别记录。只能说两者**初始输入相同**，扩展后不能声称整个过程输入相同。safe provider 模型标识和事件时间照常记录；相同请求模型名不保证供应商底层权重一致。public get 不返回凭据、租约 token 或原始模型消息。

discover 来源的对照继续复制固定初始快照，目标任务走 manual，不重新搜索。不能把不同检索批次找到的不同达人直接当作 single/multi 的受控效果对照。协作抽屉会将对照跳过的角色明确标出，不冒充执行了研究或审查。

## 受控效果评估（尚未执行）

2026-11-24 已完成本地真实服务连通与两轮小样本试跑，其中硬条件修复后的任务深筛 10 位，见开发进度记录；没有进行 single/multi 受控效果评估。后续另行确认测试安排，再对 20 个频道做独立人工试点。两种变体使用同一确认简报/标准、初始快照与请求模型配置，随机安排先后顺序，独立人工判断后再看 AI。记录全部成功、失败、重试、未知输出、用量和人工耗时；没有实测时间就保留 null。完成后才能讨论一致率、依据质量、成本或效率，不能将自动化合成测试当成真实试点结果。
