# 飞书邮箱接入教程

飞书邮箱（含国际版 Lark 邮箱）的后端接口与前端入口已内置在工作台中。只需在飞书开发者后台完成一次自建应用配置，并将凭证写入环境变量，团队成员即可在工作台内一键授权连接。

> **前提条件**：所在飞书企业已启用**飞书邮箱**，且授权成员的飞书账号已分配企业邮箱地址。本系统仅支持飞书**企业自建应用**（飞书 Mail v1 API 的平台限制）。

---

## 第一步：创建企业自建应用

1. 打开 [飞书开发者后台](https://open.feishu.cn/app)（国际版 Lark 打开 [Lark Developer Console](https://open.larksuite.com/app)）。
2. 点击 **创建企业自建应用**，填写应用名称（例如 `CreatorDesk 邮箱`）和描述并创建。
3. 进入应用详情页，点击左侧 **凭证与基础信息**，记录：
   - **App ID**（形如 `cli_xxxxxxxxxxxx`）
   - **App Secret**

> 应用凭证不是邮箱密码，切勿提交到 Git、写入前端代码或公开分享。

---

## 第二步：配置重定向 URL（回调地址）

1. 在工作台打开 **邮件工作台 → 飞书邮箱 → 接入设置**，点击 **复制地址**。
   - 本地开发示例：`http://127.0.0.1:5173/api/mail/callback`
   - 线上部署示例：`https://<你的域名>/api/mail/callback`
2. 回到飞书开发者后台，进入左侧 **安全设置 → 重定向 URL**。
3. 将复制的地址原样添加并保存（协议、`127.0.0.1` vs `localhost`、端口和路径必须完全一致，末尾不要多加 `/`）。

---

## 第三步：开通邮箱与登录权限（用户身份）

在飞书开发者后台进入左侧 **权限管理**，搜索并勾选以下**用户身份权限**（本系统仅以授权人本人身份访问其自己的邮箱）：

### 必选权限（读取与同步）

| 权限标识（Scope） | 用途 |
| --- | --- |
| `offline_access` | 获取刷新令牌（Refresh Token），实现长期续期 |
| `contact:user.email:readonly` | 读取当前授权人的企业邮箱地址 |
| `mail:user_mailbox.message:readonly` | 读取用户邮件列表与基础信息 |
| `mail:user_mailbox.message.subject:read` | 读取邮件主题 |
| `mail:user_mailbox.message.body:read` | 读取邮件正文与附件下载链接 |
| `mail:user_mailbox.message.address:read` | 读取发件人、收件人、抄送地址 |

### 可选权限（系统内预览发信）

| 权限标识（Scope） | 用途 |
| --- | --- |
| `mail:user_mailbox.message:send` | 在工作台内人工撰写并预览确认后发送邮件 |

---

## 第四步：创建版本并发布上线（必做）

飞书开放平台中，**仅勾选权限不会立即生效**，必须发布版本：

1. 点击左侧 **版本管理与发布 → 创建版本**。
2. 填写版本号（如 `1.0.0`）和更新说明，设置 **可用范围**（包含需要使用工作台邮箱的成员或全员）。
3. 点击 **保存 → 申请线上发布**。
4. 若你是企业管理员，直接在飞书管理后台审核通过；否则请企业管理员批准上线。

---

## 第五步：配置环境变量

### 1. 准备加密密钥 `MAIL_ENCRYPTION_KEY`

邮箱令牌、已同步邮件正文和系统草稿均使用 AES-GCM 加密保存。

- 如果之前配置 Gmail 时**已经设置过** `MAIL_ENCRYPTION_KEY`，**请直接复用同一个值，切勿更换**（更换会导致已有加密邮件无法解密）。
- 如果尚未生成，在终端运行以下命令生成一个 32 字节 Base64URL 随机密钥：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### 2. 写入本地或线上环境

- **本地开发**：将以下变量加入 `creator-desk/.dev.vars`（该文件已被 `.gitignore` 忽略），保存后重启本地开发服务：

```env
FEISHU_APP_ID=cli_你的AppID
FEISHU_APP_SECRET=你的AppSecret
MAIL_ENCRYPTION_KEY=你的32字节base64url密钥
# 国际版 Lark 取消下行注释：
# FEISHU_DOMAIN=lark
```

- **线上部署**：在部署平台（Cloudflare / Sites 后台）的环境变量 / Secrets 中配置相同的变量，重新部署使其生效：
  - `FEISHU_APP_ID`：飞书应用 App ID
  - `FEISHU_APP_SECRET`：飞书应用 App Secret（作为 Secret 保存）
  - `MAIL_ENCRYPTION_KEY`：32 字节 Base64URL 密钥（作为 Secret 保存）
  - `FEISHU_DOMAIN`：可选；默认 `feishu`（中国大陆飞书），国际版填 `lark`
  - `FEISHU_REDIRECT_URI`：可选；默认使用当前站点来源 + `/api/mail/callback`，若显式填写必须与站点来源及路径一致

---

## 第六步：在工作台一键连接并测试

1. 刷新工作台页面，进入左侧 **邮件工作台**（或 **团队与设置 → 邮箱连接**）。
2. 确认 **飞书邮箱** 状态已变为 **可连接**，点击 **连接飞书邮箱**。
3. 跳转到飞书登录授权页后点击 **同意授权**，自动返回工作台并提示「飞书邮箱已连接，可以开始同步往来」。
4. 确认至少一位你负责的达人档案中已填写联系邮箱，点击 **同步邮件**：
   - 系统会扫描近 30 天内 `INBOX`（收件箱）与 `SENT`（已发送）中与该达人邮箱精确匹配的往来。
   - 非达人邮件会自动忽略，不会入库；已同步邮件仅连接邮箱本人可见。
5. 如需在系统内发信：点击 **写邮件 → 预览并发送**，首次发信会引导点击 **开通人工发送** 追加 `mail:user_mailbox.message:send` 授权，再次预览确认后即可发出。

---

## 常见问题排查

| 现象 / 报错 | 原因与解决方法 |
| --- | --- |
| 飞书提示「重定向 URL 不合法 / 不匹配」 | 检查飞书后台 **安全设置 → 重定向 URL** 是否与系统「接入设置」弹窗中的地址完全一致（注意 `http` / `https`、`127.0.0.1` 与 `localhost`、端口号、不要带多余斜杠）。 |
| 提示「飞书未返回有效企业邮箱地址」 | 1) 当前飞书账号未开通/未分配企业邮箱；2) 漏勾或未发布 `contact:user.email:readonly` 权限。 |
| 提示「未获得持续同步授权」 | 漏勾了 `offline_access` 权限，或修改权限后未重新发布应用版本。 |
| 同步报错「飞书应用缺少所需邮箱权限」 | 核对 4 个 `mail:user_mailbox.message.*` 权限是否全部勾选并已发布上线，且当前用户在应用「可用范围」内。 |
| 同步成功但显示 0 封邮件 | 系统仅拉取**近 30 天内**与你负责的**达人档案中所填邮箱**精确匹配的往来；请先确认达人档案已填写对应邮箱且你对该达人/项目有权限。 |
| 发信提示需要先开通人工发送 | 默认首次连接仅申请读取权限；先确保飞书后台已开通并发布 `mail:user_mailbox.message:send`，再在预览弹窗点「开通人工发送」重新授权一次即可。 |
| 断开后想彻底取消飞书侧授权 | 断开会立即删除本系统内的令牌、邮件副本和草稿（不会删除飞书原邮件）；如需同时取消飞书侧授权，可在飞书客户端「设置 → 账号与安全 → 第三方应用授权」中移除该应用。 |

---

## 相关官方资料

- [飞书开放平台 · 获取用户访问凭证（OAuth 2.0）](https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token)
- [飞书开放平台 · 邮件 API 概述（mail/v1）](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/mail-v1/mail-overview)
- [飞书开放平台 · 发送用户邮件](https://open.feishu.cn/document/mail-v1/user_mailbox-message/send)
