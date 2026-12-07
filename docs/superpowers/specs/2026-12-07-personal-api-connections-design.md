# CreatorDesk 个人 API 接入方案

状态：规划草案，尚未开发。

日期：2026-12-07。源码基线：GitHub `main`，`ec91d915971ab95f51643e2025b5aada0c9913a6`。

目标是让已获准进入工作台的试用者，在网页内连接自己的 YouTube、DeepSeek 和聚星 API。使用者填写 Key、验证连接，再回到原来的任务。使用者无需编辑环境变量。

本轮只交付规划。开发顺序见[实施任务](../plans/2026-12-07-personal-api-connections-implementation.md)。

## 1. 用户完成什么

第一条可用路径是 YouTube 找人与分析，只要求连接 YouTube 和 DeepSeek。聚星独立接入，使用者可以稍后连接。

```mermaid
flowchart LR
    A[登录并加入试用团队] --> B[填写项目 Brief]
    B --> C{自己的连接是否齐全}
    C -->|否| D[打开连接弹窗]
    D --> E[粘贴 Key 并验证]
    E --> F[服务端加密保存]
    F --> B
    C -->|是| G[确认筛选方案]
    G --> H[使用发起人的 API 执行任务]
```

“连接 API”表示接入已有凭据。用户仍须在供应商账户申请 Key、开通相应权限和准备额度。产品不承诺代替供应商开户或审批。

### 我的 API 页面

工作台导航增加“我的 API”，沿用现有 Linear 风格和高对比度文字。页面由三张服务卡片组成，不增加一套独立管理系统。

```text
我的 API
你的任务使用你连接的服务。密钥由服务端加密保存。

YouTube                         未连接
用于读取频道、视频和搜索公开达人
[连接 YouTube]  [获取 Key 指引]

DeepSeek                        未连接
用于理解 Brief、分析证据和复核
[连接 DeepSeek] [获取 Key 指引]

聚星                            可稍后连接
用于跨平台检索、找相似达人和读取受众资料
[连接聚星]      [获取 Key 指引]

[返回当前任务]
```

卡片连接后显示脱敏标识、最近验证时间和检查结果，并提供“重新验证”“替换 Key”“断开连接”。已保存的完整 Key 不回显。

### 连接弹窗

| 服务 | 默认填写 | 验证方式 | 成功后的说明 |
| --- | --- | --- | --- |
| YouTube | API Key | 读取一个固定公开频道，不发起搜索 | 基础读取通过。实际搜索仍受账号配额限制 |
| DeepSeek | API Key | 读取可用模型列表，选择本项目支持的模型 | 身份验证通过。模型推理能力以实际任务或单独测试为准 |
| 聚星 | API Key | 读取账号额度和当前适配器支持的状态信息 | 展示实际返回的额度。各项付费能力仍按账号权限执行 |

DeepSeek 默认收起高级设置。服务端从模型列表中选择项目已验证兼容、且该账号确实可用的模型。没有匹配时显示模型下拉框，不硬编码一个账号无法使用的模型名。

按钮使用“验证并连接”。替换 Key 时，旧连接保持有效，直到新 Key 验证通过并成功保存。验证超时或失败时保留当前输入，给出可执行的下一步。

获取 Key 指引分别说明“到哪里申请”“需要开启什么服务”“复制哪一项”。YouTube 使用 API Key，不要求用户为公开频道读取完成 Gmail OAuth。聚星指引必须核实实际申请入口和账号 API 权限，不能用一个未经验证的网址占位。

### 从任务中补连接

筛选页发现缺少连接时，显示“连接 YouTube”“连接 DeepSeek”等具体入口。点击后在当前页面打开弹窗，保留 Brief、筛选条件和当前项目。

连接完成后刷新当前用户的能力状态，恢复原来的输入。系统不自动创建新任务、不自动扣费，也不替用户点击“开始”。

## 2. 界面状态必须对应真实检查

| 状态 | 含义 | 用户可做什么 |
| --- | --- | --- |
| 未连接 | 没有个人凭据 | 填写 Key |
| 验证中 | 正在执行当前连接版本的检查 | 等待或取消界面操作 |
| 已验证 | 指定的基础检查在显示时间内通过 | 开始对应任务或重新验证 |
| 需要处理 | Key 无效、权限不足、额度不足或供应商不可达 | 按具体原因处理后重试 |
| 已断开 | 系统已移除可用于新请求的凭据 | 重新连接 |

“已填写”不能显示成“已验证”。基础认证通过也不能宣称所有分析和付费功能均已通过。

连接页的状态查询只读取数据库。重新验证由用户主动触发，避免页面刷新反复请求供应商。验证必须直接请求供应商，不能把业务缓存命中当成 Key 有效的证据。

普通验证不启动模型生成、达人搜索、主页解锁或受众购买。YouTube 读取会使用 API 配额，界面应说明。聚星检测的费用需核对其实际规则，不承诺未经证实的零消耗。需要产生费用的分析测试另行明示，并由使用者主动发起。

## 3. 两种后端结构

| 方案 | 结构 | 后果 |
| --- | --- | --- |
| 各入口自行取 Key | CRM、聚星和测算接口分别查用户表、解密并处理默认值 | 同一规则分散在多个文件，容易漏改某个入口或串用部署者 Key |
| 统一解析个人连接 | 每个入口先完成身份验证，执行外部请求前调用同一个连接解析模块 | 凭据归属和默认策略由一处负责，现有供应商适配器继续使用 |

采用统一解析方案。现有 `.mjs` 业务模块与 `.ts` HTTP 边界保持不变，不为该功能重写整个工作台。

```text
登录与 crm_members 验证
  → 按操作确认所需服务
  → 解析当前人的连接或任务绑定
  → 解密所需 Key
  → 调用现有 YouTube / DeepSeek / 聚星适配器
  → 记录不含密钥的结果和用量
```

CRM 查询、CSV 管理和固定合成演示不需要这些 Key。不得在 `/api/crm` 的全部请求入口无条件解密或验证三家连接。

## 4. 谁的 Key 支付谁的调用

个人连接只允许本人管理和使用。后端从已认证的 `actor.id` 确定所有者，拒绝客户端传入其他人的 owner ID。

- 普通成员使用自己的个人连接。缺失、过期、余额不足时返回该服务的错误，不回退到部署者的 Key。
- 原部署者可继续使用原有环境配置。兼容入口限定为服务端 `INITIAL_ADMIN_EMAIL` 对应的已认证身份。普通管理员身份不自动获得这项回退权限。
- 来源在界面明确显示为“我的连接”或“站点预置，仅部署者”。第一版不增加可共享的公共额度池。
- 供应商扣费记录归属当前凭据账户。只展示实际得到的 Token、积分或配额结果，未知费用保持未知。

筛选任务创建时记录发起人、所需连接 ID、凭据版本和模型。任务记录中不保存完整 Key 或密文。

后续步骤沿用这个绑定。管理员可以查看或暂停别人的任务，不能继续执行会使用别人 Key 的外部步骤。接管任务另建新任务，并使用接管者自己的连接。

替换、修改模型或断开连接后，旧任务停止启动新外部请求，并提示使用者处理连接变化。不得默默切换到新 Key、其他成员或环境变量。已经发出的供应商请求仍可能完成和计费，断开操作无法撤回这些请求。

## 5. 密钥存储和权限

新增 `crm_provider_connections`，使用 `(owner_id, provider)` 唯一约束。

| 字段 | 作用 |
| --- | --- |
| `id`, `owner_id`, `provider` | 连接身份、所属成员和服务类型 |
| `credential_cipher`, `cipher_key_id` | 加密凭据与加密密钥版本 |
| `model_id` | DeepSeek 选定模型，其他服务为空 |
| `key_hint` | 脱敏后的辨识信息 |
| `credential_revision` | Key、模型或断开状态变化时递增，供任务绑定 |
| `version` | 乐观锁版本，防止多页面覆盖 |
| `status`, `verified_at`, `verified_for_revision`, `last_error_code` | 基础检查结果及其对应版本 |
| `created_at`, `updated_at` | 维护记录时间 |

断开时移除活跃库中的密文和脱敏标识，保留不含凭据的连接身份与版本。重新连接不会让旧任务的版本检查失效。

新增部署级 Secret `PROVIDER_CREDENTIALS_KEY`，使用独立的随机 32 字节密钥。个人 Key 使用 AES-GCM 加密，认证上下文包含站点、成员、服务、连接 ID 和密钥版本。该 Secret 不与 `MAIL_ENCRYPTION_KEY` 混用。

更换部署级加密密钥时，先完成密文迁移或明确安排用户重新连接。不能直接替换 Secret 后把已有连接留在无法解密的状态。

现有 [`lib/gmail.mjs`](../../../lib/gmail.mjs) 已有 AES-GCM 与上下文绑定。开发时先检查这些原语的可复用部分。若提取为共享模块，保留邮件密文格式、上下文和错误语义，用历史密文夹具验证兼容性，不能顺带改变邮箱行为。

密钥管理接口不提供明文读取。管理员界面也不显示其他人的 Key。服务端为发请求需要解密，因此本方案不宣称能对掌握服务器密钥的运维人员实现端到端保密。

应用不把 Key 写进 localStorage、sessionStorage、URL、任务提示词、审计记录、普通导出或前端构建。用户提交 Key 的 HTTPS 请求体会携带输入，响应只返回脱敏后的连接元数据。

第一版不缓存解密后的 Key。每个外部执行步骤读取所绑定的连接状态。加密配置缺失或解密失败时关闭该调用路径，不能改存明文或换用其他 Key。

## 6. 接口和模块草图

以下是待实现的边界，不是已经存在的接口。

| 接口 | 用途 |
| --- | --- |
| `GET /api/integrations` | 返回当前用户的脱敏连接状态和可用能力，不请求上游 |
| `POST /api/integrations/deepseek/models` | 使用临时输入读取模型列表，不保存或回显输入的 Key |
| `PUT /api/integrations/{provider}` | 验证候选 Key，并以版本检查保存；失败不替换原连接 |
| `POST /api/integrations/{provider}/verify` | 重新检查当前已保存版本 |
| `DELETE /api/integrations/{provider}` | 按版本断开个人连接 |

所有接口要求已登录的有效成员。写入和验证要求 `admin` 或 `member` 角色、同源请求、受限请求体和每成员限速。`provider` 只能取 `youtube`、`deepseek`、`nox`。服务地址由后端固定，不接受自定义 Base URL。

两次首次连接竞争时只允许一个版本成功。替换与断开使用乐观锁。迟到的验证结果只能更新它所检查的凭据版本，不能恢复已断开的连接。

接口设计使用以下类型表达归属和状态，实际实现可由 Zod schema 推导：

```ts
type Provider = "youtube" | "deepseek" | "nox";

type CredentialInput =
	| { provider: "youtube"; apiKey: Secret }
	| { provider: "deepseek"; apiKey: Secret; model: ModelId }
	| { provider: "nox"; apiKey: Secret };

type CredentialBinding =
	| { source: "personal"; ownerId: MemberId; connectionId: ConnectionId; revision: number }
	| { source: "owner-env"; ownerId: MemberId; configurationVersion: string };

type ConnectionState =
	| { state: "missing" }
	| { state: "verified"; credentialRevision: number; checkedAt: string }
	| { state: "needs_attention"; credentialRevision: number; reason: ConnectionErrorCode }
	| { state: "disconnected"; credentialRevision: number };

// Secret 等类型在入参边界验证后构造。PublicConnection 不包含 apiKey 或密文。
resolveForActor({ db, actor, provider, policy }): Promise<ResolvedCredential>;
resolveForRun({ db, actor, run, provider }): Promise<ResolvedCredential>;
verifyCandidate({ actor, candidate, fetcher }): Promise<VerificationResult>;
```

`ConnectionState` 描述服务端持久状态，“验证中”是前端请求状态。部署者预置连接的配置版本由服务端 HMAC 摘要生成，用来识别环境凭据或模型变化，任务中不写入原始环境值。

建议文件边界：

```text
lib/integrations/
  contracts.mjs       请求 schema、连接状态、错误码、能力关系
  store.mjs           本人记录、版本检查、撤销与验证状态
  credentials.mjs     加解密与部署者兼容策略
  providers.mjs       三家基础检查和固定上游地址
  service.mjs         连接管理和按任务解析
app/api/integrations/ HTTP 认证、同源和请求大小限制
public/crm-integrations.mjs  我的 API 页面与连接弹窗
public/integrations.css     连接页样式
```

最终开发时合并只有一个调用者且没有独立职责的包装，避免多层透传。

## 7. 现有系统的改造点

| 位置 | 当前情况 | 计划改动 |
| --- | --- | --- |
| `app/api/crm/route.ts` | 从环境直接组装筛选 runtime | 先认证。只为需要外部服务的操作解析个人连接 |
| `lib/screening/service.mjs`, `store.mjs` | 任务已记录模型与发起人 | 补连接版本绑定、执行人检查和连接失效后的暂停 |
| `app/api/nox/[operation]/route.ts`, `lib/nox-http.mjs` | 聚星与模型 Key 来自全局环境 | 聚星操作取当前执行者的聚星连接，Brief 策划取其 DeepSeek 连接 |
| `app/api/evaluator/route.ts`, `lib/evaluator/service.mjs` | YouTube 与真实测算开关均来自环境 | 个人 Key 不能继承原 API 项目的审批开关 |
| `public/crm.js`, `workspace.html` | 已有统一导航和弹窗 | 注册“我的 API”路由和共用连接弹窗 |
| `public/crm-screening.mjs`, `nox-search.mjs` | 缺配置时提示管理员填写环境变量 | 返回具体缺失服务，直接打开个人配置入口 |
| `db/schema.ts`, `drizzle/` | 已有成员、邮箱与任务表 | 追加迁移，保持所有已应用迁移不变 |
| `lib/error-log.mjs`, `lib/backup.mjs` | 已有日志白名单和备份表白名单 | 增加受控错误码，明确排除个人凭据密文与主密钥 |

新增个人 YouTube 连接默认只开放原有公开资料与筛选流程。真实合作测算的审批与授权按 API 项目另行管理。本期保留个人连接的模拟测算，不能因为连上 Key 就自动设置 `YOUTUBE_EVALUATOR_ANALYTICS_APPROVED=true`。

## 8. 本期边界

本期包含个人连接、验证、替换、断开，前端引导，以及三家已有业务调用的凭据改造。

邮箱继续沿用当前 OAuth 流程。自定义供应商、共享额度池、代充值、套餐收费和任务跨账号接管不进入第一版。

API 凭据隔离与 CRM 数据隔离分别验收。当前项目和达人数据仍按团队共享规则工作。陌生外部试用需要独立演示库或另行完成团队数据隔离，不能仅凭个人 API 连接就宣称多租户隔离已经完成。

## 9. 上线前需要确认的事实

- 原站点的部署位置、访问权限和当前成员。此次 Sites 接口对原项目返回 `NOT_FOUND`，无法核实当前线上配置。
- 聚星官方获取 Key 的实际入口，以及额度查询和能力检查的计费规则。
- 个人 YouTube API 项目在合作测算上的能力边界。
- 旧任务的活跃情况。旧任务没有连接绑定时，仅允许核实身份后的原部署者继续；其他使用者选择自己的连接后新建任务，不自动改写旧任务归属。

## 10. 方案依据

源码事实来自上述 GitHub 基线，入口见 [`app/api/crm/route.ts`](../../../app/api/crm/route.ts)、[`app/api/nox/[operation]/route.ts`](../../../app/api/nox/[operation]/route.ts) 和 [`lib/crm.mjs`](../../../lib/crm.mjs)。

DeepSeek 提供可用模型列表接口，适合用来读取账号可选择的模型。[DeepSeek 官方模型列表文档](https://api-docs.deepseek.com/api/list-models/)

YouTube `channels.list` 支持通过公开频道 ID 或 handle 读取公开资源。本方案用固定公开频道做基础检测，不请求频道所有者的数据。[Google 官方 channels.list 文档](https://developers.google.com/youtube/data/reference/rest/v3/channels/list)
