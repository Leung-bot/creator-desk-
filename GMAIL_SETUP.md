# Gmail 接入

Gmail 接入代码、页面和数据表已经实现。当前 Google 应用凭证尚未提供，部署成功不代表已经连接真实邮箱。

## Google 配置

1. 在 Google Cloud 创建项目，启用 Gmail API。
2. 配置 Google Auth Platform 的应用信息、受众和数据访问范围。个人试用时可以使用 External / Testing，并把自己的 Gmail 添加为测试用户。
3. 创建 Web application 类型的 OAuth 客户端。
4. 授权重定向 URI 必须与网站“邮件工作台 → 接入设置”显示的地址完全一致。当前发布地址的回调为：

   `https://creator-desk-demo.myworkspace-2848.chatgpt.site/api/mail/callback`

5. 在 Sites 后台配置运行时变量，重新部署使其生效：

   - `GMAIL_CLIENT_ID`：Google OAuth Client ID。
   - `GMAIL_CLIENT_SECRET`：对应的 Client Secret，作为 secret 保存。
   - `MAIL_ENCRYPTION_KEY`：32 字节随机密钥的 base64url 编码，作为 secret 保存。由系统部署时配置，不需要邮箱密码。已经有数据后不要直接轮换此密钥，否则旧数据无法解密。
   - `GMAIL_REDIRECT_URI`：可选；默认使用当前网站来源加 `/api/mail/callback`。若填写，必须与当前来源及回调路径一致。

应用凭证不是邮箱密码。密钥不得写入 Git、前端脚本、浏览器存储或日志。

6. 用自己的工作台账号打开“邮件工作台”，点击“连接 Gmail”，由邮箱所有者在 Google 页面登录授权。
7. 默认申请 `gmail.readonly`。要从系统发送人工撰写的邮件，再点击“开通人工发送”追加 `gmail.send` 授权。

Google 外部应用的 Testing 模式下，涉及 Gmail 的授权及刷新令牌会在 7 天后失效。正式团队使用须评估适用的 OAuth 验证、Workspace 管理策略及数据处理要求；测试模式不能当作长期授权方案。

## 已实现的工作流

- 每名成员连接一个 Gmail 账号，同一邮箱不能由两名成员同时连接。
- 授权码回调、PKCE、短期一次性 state、HttpOnly Cookie 校验、服务端刷新令牌。
- 邮箱令牌、同步邮件正文与系统草稿使用 AES-GCM 加密保存。
- 按成员负责的达人或项目合作记录，查询近 30 天相关邮件。管理员可匹配全部达人；查询结果仍保存在管理员自己的私有邮箱区域。
- 同步已发邮件、收到的回复，按精确邮箱地址关联已有达人；无邮箱、非标准邮箱格式或不匹配的邮件不会建立关联。
- 分页扫描、保存游标、增量检查、同步锁、重复邮件去重、失败后保留已保存记录。
- 手动同步；打开系统时每两分钟推进一批同步，关闭页面后暂停。首次邮件较多时点击“同步邮件”完成完整扫描，超出单次上限可继续同步。没有后台常驻同步或实时推送。
- 邮件详情以纯文本显示，不加载邮件中的图片、脚本或追踪资源。可下载不超过 8MB 的附件；较大附件与复杂排版在 Gmail 查看。
- 人工撰写、保存系统草稿、重新编辑、删除未发草稿、预览并确认发送、保留回复会话信息。
- 收件人固定来自达人档案。发送前重新检查负责人权限、达人邮箱是否变化及“不再联系”标记。
- 同一份草稿的并发发送与重复点击不会再次调用发送接口。超时或发送结果不明时锁定草稿，并引导到 Gmail 核对，不自动重发。
- 可标记回复为已处理；此标记仅属于系统，不改变 Gmail 已读状态。
- 只有明确选择的项目才会在发送成功后从早期状态转为“待回复”；同步收到回复不会自动推断合作意愿，也不会自动修改所有项目。
- 断开时删除本系统保存的连接、邮件、系统草稿，并尝试撤销 Google 授权；撤销未确认时提供 Google 第三方连接入口。不会删除 Gmail 原始邮件。

## 数据与权限

- 原始邮件、附件和系统草稿仅邮箱连接者本人可查看。管理员也不能读取其他成员的邮件原文。
- 手工沟通摘要依旧对团队可见。需要交接业务结论时，由同事主动记录摘要。
- 团队 CSV / JSON 导出不包含 Gmail 原文、令牌或系统草稿。个人邮箱数据当前没有导出功能。
- 只有已加入团队的有效成员可以调用接口；仅查看角色不能连接或操作邮箱。
- 每次同步清理 90 天前的本地邮件副本。页面关闭期间没有定时清理任务；如需严格的到期删除，应另行部署服务器定时任务。
- 接口响应为 private/no-store，写操作校验同源请求。日志和团队操作记录不保存正文或令牌。
- 本系统的联系限制只能约束系统内发送，无法阻止成员直接从 Gmail 或其他邮箱发送。

## 接口

均位于 `/api/mail/`，由工作台现有登录身份鉴权。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `status` | 配置和本人连接状态、待处理数量 |
| POST | `connect` | 建立 Google 授权跳转；`send: true` 请求人工发送权限 |
| GET | `callback` | 处理授权回调，单次 state 校验后返回工作台 |
| POST | `sync` | 推进一批邮件同步 |
| GET | `messages` | 本人相关邮件，可按达人、方向及待处理筛选 |
| GET | `attachment` | 校验本人邮件后下载附件 |
| POST | `handled` | 标记系统内处理状态 |
| GET | `drafts` | 本人的系统草稿及发送状态 |
| POST | `draft-save` | 创建 / 更新人工草稿 |
| POST | `draft-send` | 版本校验和确认后发送一次 |
| POST | `draft-delete` | 删除尚未发送的系统草稿 |
| POST | `disconnect` | 删除本地邮箱数据并尝试撤销授权 |

## 验证

`node --test tests/mail.test.mjs tests/crm.test.mjs tests/nox.test.mjs`

自动测试使用模拟的 Google 响应，不会读取或发送真实邮件。真实授权、真实收发与 Google 审核状态，必须在用户提供应用配置并亲自授权后另行验证。

官方资料：[Gmail 权限](https://developers.google.com/workspace/gmail/api/auth/scopes)、[网页应用 OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)、[测试用户与授权期限](https://support.google.com/cloud/answer/15549945?hl=en)。
