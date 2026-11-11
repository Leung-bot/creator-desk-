# 本地备份与恢复

管理员在「团队与设置」点击「导出完整备份」，或登录原站后打开 `/api/backup`。浏览器下载 `CreatorDesk-full-backup-*.json`。这与旧的「仅导出 CRM」不同：完整入口包含项目、达人、合作、沟通、操作记录，以及筛选任务、候选完整正文和 Agent 事件。

备份直接读取数据库，不经过模型工具的单元格长度裁剪，也不触发证据过期清理。12 张持久表在同一只读 D1 batch 中读取；临时 OAuth 状态不属于可恢复业务记录，未导出。每表超过 10,000 行或 JSON 大于 32 MB 时会明确拒绝，不会悄悄裁剪。

API 密钥、运行时密钥值、Gmail access/refresh token 和临时 OAuth verifier 均不导出。邮箱连接在备份中标记为需要重新授权。网站管理员只能得到自己邮箱的可读邮件和系统草稿，位于 `portable_mail`；其他成员邮件仍保持数据库中的密文，需由本人另行保存。服务商托管的附件二进制不在数据库中，需从 Gmail 保存。

检查 `coverage.complete_persistent_rows`、`coverage.untruncated` 和 `coverage.portable_mail_complete_for_exporter`。邮件无法解密时，`portable_mail.errors` 会列出记录 ID，原密文仍保留；这种情况不能声称已具备全部可读邮件。

建议同时保存：

- 对应 Git 版本的源码归档与依赖锁文件。
- 完整数据 JSON、站点地址、版本及数据库迁移文件。
- 文件 SHA-256 校验清单和本地 SQLite 恢复演练报告。
- 在个人密码管理器中单独保管服务密钥。不要把密钥写进源码或聊天。

恢复时先使用源码中的 `drizzle/*.sql` 在空数据库建表，按外键依赖顺序导入记录。原始业务主键应保留。邮箱连接需重新授权；新环境使用新的邮件加密密钥时，应将 `portable_mail` 中本人的可读内容重新加密后写回对应邮件 / 草稿记录。恢复前清理过期任务租约和邮箱同步锁，不要自动启动模型调用或发送邮件。

更换 ChatGPT 工作空间时，还需核对新的站点身份、数据库绑定、成员邮箱和 `user_id` 映射。源码归档不会自动迁移生产数据库、原站访问权限或运行时密钥。

自动化检查：

```sh
node --test tests/backup.test.mjs
```

检查覆盖权限、长 AI 正文、只读导出、凭据排除、个人邮件归属、解密错误与下载响应头。D1 batch 的事务语义见 [Cloudflare 官方文档](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)。
