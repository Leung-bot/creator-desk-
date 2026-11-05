# YouTube 筛选评估（样本优先）

当前选择：**SAMPLE-FIRST**。自动化验证使用合成频道、合成队列和注入的假模型/假 YouTube 响应；**REAL UNTESTED：尚未验证真实 API 连通性、真实筛选质量或效率收益**。演示仍是固定多角色脚本，不能作为真实基线。此文不报告真实准确率、时间节省、ROI 或效果提升。截至 2026-11-05，287 项自动化测试通过（含发布清理脚本 5 项文件系统测试）。构建与部署结果以[交付记录](superpowers/progress/2026-11-04-youtube-screening.md)为准。桌面及 360px 视觉检查尚未完成。

本地 HTTP 与实际 Miniflare D1 已验证合成样例推进到 3 个待人工处理候选，以及本地合成 live fixture 的 CRM 连接与重放；不属于真实 API/模型验证。当前没有 YouTube key，DeepSeek 尚未配置。默认请求配置名 `deepseek-flash` 不代表实测基准。

先按 [运行指南](youtube-screening-setup.md) 初始化并查看「查看合成流程样例」；产品边界见 [README](../README.md)，设计取舍见 [项目设计与验证](youtube-screening-design-and-validation.md)。样例不能入库，也不能用作 single/multi 真实效果对照。

## 本地标注与计算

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

沿用现有 `/api/crm` 的身份认证及 action/input 请求封装（下方是 action 和 input 对象示例）。没有新增 GUI 菜单。普通任务默认 multi；只有当前管理员能创建/操作 single 或比较任务，数据库写入、初始化及模型预留会再次核对当前角色。live 仍需有效 YouTube/模型配置；本地计算器和现有 demo 不依赖这些配置。当前未配置真实 key，不要把示例调用直接用于真实 API。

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

## 真实验证的下一步（尚未执行）

获得配置与明确测试安排后，先用 5 个真实频道检查连通、权限、额度、资料质量与模型结构输出，再对 20 个频道做人工试点。两种变体使用同一确认简报/标准、初始快照与请求模型配置，随机安排先后顺序，独立人工判断后再看 AI。记录全部成功、失败、重试、未知输出、用量和人工耗时；没有实测时间就保留 null。完成后才能讨论一致率、依据质量、成本或效率，不能将自动化合成测试当成真实试点结果。
