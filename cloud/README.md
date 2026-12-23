# 青账 · 独立云账本

这个版本使用 Cloudflare Workers 托管网站和同源 API，使用 Supabase Auth 管理邮箱账户，通过 PostgreSQL 函数读写各自的账本。每位新用户从空账本开始。设备刷新页面或网页重新进入前台时重新读取，正在编辑的表单会保留。当前没有实时推送。

本机正式账本仍由原项目的 ledger.py 管理。云端试用数据单独保存，当前没有自动合并、历史迁移、微信或支付宝文件导入、审核与 Obsidian 回写。确认记账后会持久保存，云端暂未提供更正和撤销。正式使用前请先用专门的测试账号验收。

## 使用方式

1. 注册邮箱和密码，打开最新的验证邮件，点击确认。验证后用同一邮箱登录。如邮件没到，可以在登录页重发。
2. 点击「记一笔」，选择类型、用途和实际账户，先预览，再确认。出现重复提醒时，先核对已有流水，确实是另一笔时才重新预览。
3. 退款和报销回款从原支出进入。两者合计不能超过支出金额。转账和还款按一笔记录账户两端，垫付与回款不计个人收支。
4. 在「数据管理」核实当前邮箱，按需导出 JSON。收支明细页可导出筛选后的 CSV。文件含敏感内容，应加密保管。JSON 是便于查看的副本，完整恢复还需要数据库备份。
5. 用完后退出登录。当前会话最长 1 小时，过期后重新登录。忘记密码时，先在邮件页面确认，再于 10 分钟内提交新密码。

## 首次部署

若使用压缩包，解压后保留同级的 cloud 和 sites 两个目录。以下命令在 cloud 目录运行。使用 Node.js 22.19 或更高版本和 npm。通过命令行登录自己的 Cloudflare 账号，避免在聊天、仓库或网页源码中填写密钥。

### 1. 建立独立数据库

- 在 [Supabase 控制台](https://supabase.com/dashboard) 选择一个全新项目。确认所属组织、项目区域和计划费用。不要套用到已有生产项目。
- 在 SQL Editor 只运行一次 [001_ledger.sql](supabase/migrations/001_ledger.sql)。脚本使用事务，创建 qz_private、qz_rpc 和三个可供登录用户调用的函数。不要在云端运行 tests 下的任何脚本。
- 确保 Data API 可使用 public 模式，qz_private 和 qz_rpc 均不加入暴露的模式列表。不要授权 anon 或 authenticated 直接操作账表。每个接口验证邮箱与有效会话，并以 auth.uid() 识别当前用户。不能从浏览器指定用户编号。
- 在 Authentication 启用 Email、允许新账号注册、启用 Confirm email，关闭匿名登录。建议把最低密码长度配置为 10，与页面一致。
- 在项目设置找到项目 URL 和以 sb_publishable_ 开头的 Publishable key。Worker 只接受这类密钥与标准 HTTPS 项目域名。不要使用 service_role、sb_secret_ 或数据库密码。

### 2. 验证和发布网站

```powershell
npm.cmd ci
npm.cmd run check
npx.cmd wrangler login
npx.cmd wrangler whoami
```

首次发布前，检查 [wrangler.jsonc](wrangler.jsonc) 中 name 是否为账号内未使用的新名称，避免覆盖其他站点。检查 AUTH_LIMIT 的 namespace_id 是否与现有 Worker 共用计数。此处默认使用 workers.dev，不必先购买域名。

以下操作会创建或更新公网 Worker。首次部署时，在配置完成之前，登录请求会被拒绝。逐项通过 Wrangler 提示输入值，URL 例如 https://项目代号.supabase.co ，末尾不加斜线。

```powershell
npm.cmd run deploy
npx.cmd wrangler secret put SUPABASE_URL
npx.cmd wrangler secret put SUPABASE_PUBLISHABLE_KEY
```

注册流程需要下一步的站点地址和邮件配置，完成后再向用户分发链接。后续更新网站使用相同名称及原有配置，不重复执行首次数据库迁移。

### 3. 接通验证与重设邮件

- 在 Authentication 的 URL Configuration 将 Site URL 设为发布得到的 HTTPS 根地址，不加结尾斜线。更换域名时也要修改它。
- 默认保留 [wrangler.jsonc](wrangler.jsonc) 中的 `AUTH_EMAIL_MODE=pkce`，直接使用 Supabase 默认邮件模板。请在发起注册或找回密码的同一浏览器打开最新一封邮件，尽快完成验证。短期验证凭据保留 10 分钟。首次回跳会带一次性授权码，避免记录含查询参数的原始网址。[PKCE 流程](https://supabase.com/docs/guides/auth/sessions/pkce-flow)
- [Supabase 默认发信服务](https://supabase.com/docs/guides/auth/auth-smtp)仅可向项目团队邮箱发送。要让普通用户注册，请在 Supabase Auth 配置自有 SMTP 服务并验证发件域名，按提供方要求配置发件记录。不要把 SMTP 密码交给浏览器或 Worker。检查发送速率限制和费用。
- 如果已配置 SMTP，还可切换到自定义邮件。移除 wrangler.jsonc 中的 AUTH_EMAIL_MODE 变量，重新发布，并在 Email Templates 中将 Confirm signup 和 Reset password 分别替换为[注册邮件模板](supabase/templates/confirm-signup.html)和[找回密码模板](supabase/templates/reset-password.html)的 HTML 源码。两封邮件会指向 /confirm，用户按下确认按钮时才提交验证。禁用邮件链接追踪和改写。切换后需重发验证邮件。两种模式不要混用。
- 如果需要本地连接专用 Supabase 测试项目，在本目录创建未跟踪的 .dev.vars 文件，分别填写 SUPABASE_URL 和 SUPABASE_PUBLISHABLE_KEY。使用 npm.cmd run dev 在本地打开。仅用测试项目和模拟账目，邮件链接会发往项目已配置的 Site URL。

### 4. 上线验收

- 先用两个人工测试账号检查注册、验证、重发、登录、同设备切换、退出和找回密码。确认链接不能重复使用，用户 B 看不到用户 A 的数据。
- 让账号 A 在手机添加一笔模拟垫付，电脑用同一账号刷新后登记部分退款和报销。在另一台设备尝试提交旧预览应被拦截。检查净额和待报销余额。
- 在实际手机网络和电脑宽带下分别测试。确认备份计划和恢复演练。删除 Supabase Auth 用户会级联删除该用户的云账目，请先备份。
- 公开运营前明确个人信息收集用途、账务保存期限、删除机制和联系渠道，并评估额外的防滥用措施。站点登录接口有频率限制，数据库权限和 Supabase Auth 的服务端设置也要分别核查。

## 本地测试

```powershell
npm.cmd run check
npm.cmd run test:db
npm.cmd run test:browser
```

第一条命令构建白名单文件、运行接口测试并检查 Worker 发布包，不上传。后两条命令要求本机 PATH 包含 initdb、pg_ctl、psql，浏览器测试还需要 Chrome 或 Edge，可用 QZ_CHROME 指定可执行文件。也可用 npm.cmd run test:all 顺序执行。

测试程序在系统临时目录创建独立 PostgreSQL 集群并自动关停，仅监听回环地址。使用模拟的 Auth 和邮件传递以及真实的数据库函数。浏览器截图写入 test-results，不会进入发布包。

## 运维边界

- 发布目录由 build.mjs 在 dist 下生成。不要将整个项目根目录、数据库、导出文件或配置文件作为静态站点上传。
- 金额以整数分存储。预览票据有效 5 分钟，旧票据在账本变化时失效。已提交票据重复提交只会返回原编号。未提交预览在后续预览或提交时清理，闲置期间可能保留过期内容。
- [Supabase 会话](https://supabase.com/docs/guides/auth/sessions)的令牌通过 HttpOnly、Secure、SameSite=Strict Cookie 传递。Worker 不保留刷新令牌。跨标签页使用独立的会话标识检测换号。明确注销时清理本地会话，并尝试撤销服务器会话。
- 管理员应限制数据库、备份和服务控制台的访问权限。账号隔离不等于端到端加密。避免在日志中打印邮箱、令牌、密码或流水。
