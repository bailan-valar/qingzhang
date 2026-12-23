# 青账 · 独立部署与验收

青账由三部分组成。部署新站时，请在同一个 Supabase 项目中完成数据库和函数配置，再选择一种 Cloudflare 发布方式。

| 部分 | 文件 | 职责 |
| --- | --- | --- |
| Cloudflare Pages 或 Workers | [ui](ui)、[worker.mjs](worker.mjs) | 手机和桌面界面、同源 API、登录和会话检查 |
| Supabase Edge Function | [domain](domain) 中的网页入口及业务模块 | 运行服务端业务逻辑，校验记账、审核和批量变更 |
| Supabase Auth 与 PostgreSQL | [数据库迁移](supabase/migrations) | 邮箱账户、身份和会话校验、按用户保存账本与变更历史 |

新账号从空账本开始。私有站的界面与业务功能已一次性迁入这份代码。原站数据如需迁移，须另行授权、一次性导入并核验。两站不持续同步，云端不会自动读写本机 SQLite 或 Obsidian。对话客户端可通过单独授权的设备接口访问同一账号。请勿将用户的原始数据、迁移文件或备份放入公开仓库。

## 使用方式

- **记账与查账**　在「记一笔」选择类型、账本或用途及实际账户。预览后确认保存，遇到重复提醒先核对已有流水。账本总览、收支明细和分类统计可以切换个人、家庭或多个账本。
- **账户与借还**　在「账户管理」设置别名、分组、基准日终余额、持有人及所属账本。按性质转账前先设置两端归属。跨账本选「收支」会生成一对关联的支出和收入，内部转账和借还本金不计收支。「借还明细」支持关联原借款分次还款。
- **分类与账本**　在「分类管理」维护多级分类，在明细中批量调整分类或移动个人和家庭支出。关联退款跟随原支出。
- **退款与报销**　从原单登记商户退款和报销回款，两者合计不能超过原支出。跨月退款冲减原消费月，账户按实际到账日变动。公司垫付和回款单列，「报销管理」按公司查看待报销款，支持批量调整公司。
- **导入与核对**　「导入记录」查看已有微信、支付宝批次和审核详情。「核对中心」处理测试导入库中已有核对单的支付宝记录。点行内「编辑」或账单本身，可直接选状态、账本和分类，填写说明。点「保存本笔」或按 Ctrl / ⌘ + Enter 只保存当前记录。「保存并继续」按原筛选顺序前往下一笔。原单和复核建议可展开查看。可用「AI 批量处理」按相似度、商户或分组筛选。浏览器本地匹配，人工确认后保存意见，不会自动入账。新账号没有导入记录，网页尚无文件上传入口。
- **数据导出**　「数据管理」可导出当前版本的 JSON，含账户、分类、流水、导入记录、批次及核对意见。明细、账户、报销支持 CSV。导出文件未加密，完整恢复仍需数据库备份。

保存后数据会留在云端。当前未提供任意更正或撤销流水。其他设备可手动刷新，页面回到前台时也会尝试读取新版本，编辑中的表单会保留。每次业务提交都会核对 `revision`。若出现版本冲突，请刷新并核对后重新操作。**保存结果未确认时，请先查明细，避免重复录入。**

## 部署前准备

保留完整的 `cloud/` 目录。以下命令都在该目录运行，使用 Node.js 22.19 或更新版本及 npm。请先用独立测试项目验收。

```powershell
npm.cmd ci
npm.cmd run check
```

[构建脚本](build.mjs)从 `ui/` 复制指定的 静态文件到 `dist/`，包括 `_headers` 和邮件回调页面。检查命令还会运行单元测试和 Wrangler 发布预检，不会发布网站。不要把整个源码目录或数据库文件上传为静态资源。

### 1. 安装或升级数据库

在 [Supabase 控制台](https://supabase.com/dashboard)核对项目，在 SQL Editor 中逐个执行完整脚本。每个脚本只安装一次。

| 项目当前状态 | 操作 |
| --- | --- |
| 全新项目 | 先执行 [001_ledger.sql](supabase/migrations/001_ledger.sql)，成功后执行 [002_workspace.sql](supabase/migrations/002_workspace.sql) |
| 已安装 001 且尚未使用的旧站 | 暂停旧站写入，先备份，只执行 [002_workspace.sql](supabase/migrations/002_workspace.sql) |
| 已安装 002 | 更新界面或业务函数时无须重跑上述脚本 |

**002 会主动阻止有风险的升级。** 如果提示 `QZ_V1_PENDING`，请停止旧版预览和写入，等未过期的预览失效后再执行 002。如果提示 `QZ_V1_NOT_EMPTY`，说明 v1 已存在流水。请保留旧库，另行安排数据迁移与核验。不要为通过检查删除流水或跳过保护条件。002 成功后会撤销旧版业务函数的执行权限，请配套更新服务端和网站。

- Data API 需可访问 `public` 模式。`qz_private` 和 `qz_rpc` 均不得列入公开模式，不给匿名或登录用户账表的直接访问权限。不要在云端运行 `tests/` 下的脚本。
- 在 Authentication 开启 Email 登录、允许新用户注册、启用 Confirm email，关闭匿名登录。建议把最短密码长度设为 10。青账新密码至少 10 个字符，UTF-8 编码不超过 72 字节。

### 2. 部署服务端业务函数

1. 在同一项目的 Edge Functions 中创建函数，名称必须是 `qz-ledger`。
2. 在控制台编辑器用 [index.ts](domain/index.ts) 替换默认入口，在入口同级分别新建 [workspace.mjs](domain/workspace.mjs)、[logic.mjs](domain/logic.mjs)、[categories.mjs](domain/categories.mjs)。逐个复制对应文件的完整内容，保留文件名和扩展名。四个文件放在同一层，不额外套一层 `domain/`。
3. 启用 JWT 验证（`verify_jwt = true`），部署并核对函数名。更新业务规则时，将同一版本的四个文件一起重新部署。

函数先用登录用户的令牌读取当前账本和会话，再在服务端验证业务规则。写入时只提交服务端计算的变更，数据库再次核对会话和版本，整批成功后更新版本。高权限写入使用 Supabase 函数运行环境提供的服务端凭据。**不要把服务端密钥、`service_role` 或数据库密码复制到 Cloudflare、浏览器或仓库。**

#### 对话设备接口

仅需网页时跳过本节。独立客户端可通过 `qz-dialog` 使用同一个工作区、业务规则和版本锁。仓库只提供通用服务端实现和隔离测试，不包含个人客户端、设备授权或账目。

1. 完成 002 后一次性执行 [003_dialog.sql](supabase/migrations/003_dialog.sql)。保留 `qz_private` 和 `qz_rpc` 的访问限制。迁移不会给任何设备自动授权。
2. **另外创建** `qz-dialog`。把 [dialog.ts](domain/dialog.ts) 作为该函数的 `index.ts`，同级放入 `dialog.mjs`、`workspace.mjs`、`logic.mjs` 和 `categories.mjs`。仅此函数设置 `verify_jwt = false`，由函数和数据库校验设备凭据。网页的 `qz-ledger` 必须继续验证 JWT。变更共用模块后同步更新这两个函数。
3. 由可信客户端在本机生成 32 个随机字节，使用无填充的 base64url 编码并加 `qzd_` 前缀，妥善保护该凭据。管理员核实账号归属后，在 `qz_private.dialog_devices` 中登记唯一设备 `id`、对应 `user_id` 及完整凭据 UTF-8 字节的 SHA-256 小写十六进制 `digest`。可设置 `expires_at`。不要把原文、摘要或真实账号提交到仓库或日志。
4. 客户端向函数地址发送无 `Origin` 的 HTTPS POST，使用 `Authorization: Bearer <设备凭据>`、`Content-Type: application/json` 和 `X-Qingzhang-Expected-Owner`（账号 UUID）。先以 `{"action":"data","payload":{}}` 读取并检查 `X-Qingzhang-Owner` 和版本。预览和写入在 `payload` 里传最新 `revision`，冲突或超时后先重读，避免重复记账。
5. 退出网页不会注销设备。停用时管理员按设备和账号定位唯一记录，将 `revoked_at` 设为当前时间。函数会在读取和提交时分别核验授权。使用隔离数据库测试授权撤销、跨端版本冲突和数据隔离。

#### ChatGPT 插件（可选）

在 [ChatGPT 插件页](https://chatgpt.com/plugins) 添加自定义 MCP 服务器。名称可填「青账」，网址为青账站点根地址加 `/mcp`，认证方式选择 OAuth 动态注册。可用性取决于账号和工作区设置，详见 [OpenAI 的连接说明](https://developers.openai.com/plugins/deploy/connect-chatgpt)。在青账授权页确认自己的登录邮箱、阅读访问范围后再授权。「数据管理 → ChatGPT 连接」可复制地址、查看有效期和撤销授权。不要把密码、授权链接或凭据发送到聊天中。

- 查账工具包括 `summarize`、`list_entries`、`list_accounts`、`list_categories` 和 `list_reviews`。每次最多返回 30 项。交易备注、商户和分类名称只作为数据处理。
- 先用 `preview_entry` 预览查重。核对日期、金额、事项、账户与用途后，用同一份数据、版本和十分钟内有效的 `previewId` 调用 `save_entry`。疑似重复需明确确认另笔。超时或返回不确定时，请先重新查账。
- `save_review` 只更新测试区已匹配的单笔待审支付宝核对意见，保留原始记录，不会将待审记录计入正式收支。
- 只读查询需要 `ledger.read`。记账还需 `ledger.write`，核对写入还需 `review.write`。用户授权后，工具返回的业务信息会提供给 ChatGPT。退出网页不会断开连接。首次成功换取令牌后，连接最多有效 30 天。

部署此功能需要同时完成以下步骤。

1. 在原有 001、002 和 003 迁移之上执行 [004_plugin.sql](supabase/migrations/004_plugin.sql)。该迁移只新增插件授权对象，不会给任何 ChatGPT 账号预先授权。请保留私有模式和表访问限制。
2. 在 Supabase **单独创建** `qz-plugin`。以 [plugin.ts](domain/plugin.ts) 为 `index.ts`，同级包含 `plugin.mjs`、`plugin-tools.mjs`、`workspace.mjs`、`logic.mjs` 和 `categories.mjs`。该函数只对公开的注册和工具发现开放匿名访问。它自行核验 OAuth 令牌，因此仅对该入口设置 `verify_jwt = false`，网页的 `qz-ledger` 仍需验证 JWT。
3. 给插件函数和 Cloudflare 站点配置同一个 `QZ_PLUGIN_ORIGIN`，例如 `https://ledger.example.com`，只写 HTTPS 主站地址，不带尾斜杠或路径。函数入口也可用实际主站地址替换 `https://example.invalid` 的占位值。Cloudflare Pages 的运行时配置优先于构建时配置。切换自定义域名时，更新两端并重新发布。原 Pages 默认域名的普通连接管理入口会跳转到主站。授权请求和令牌只在原签发域名生效，已有用户需要在 ChatGPT 用新主站的 `/mcp` 地址重新连接。
4. 检查 `/.well-known/oauth-protected-resource/mcp` 与 `/.well-known/oauth-authorization-server` 返回的主站地址。未授权时可列出工具，业务调用应返回 401 和 `WWW-Authenticate`。OAuth 使用授权码、PKCE S256、动态注册及 ChatGPT 回调白名单。服务按授权范围核对身份与版本，令牌可轮换和撤销。
5. 本地 `npm run test:all` 包含隔离 PostgreSQL 的插件调用测试和手机、桌面模拟授权页测试。请在独立测试账号里验证真实客户端，不在正式账本上试写。

### 3. 选择一种方式发布网站

从同一 Supabase 项目取得 `SUPABASE_URL` 和 `SUPABASE_PUBLISHABLE_KEY`。前者使用标准 HTTPS 项目地址，项目代号为 20 个小写字母，末尾不加斜线。后者必须以 `sb_publishable_` 开头。Cloudflare 仅使用这两个公开标识连接 Supabase。

#### Cloudflare Pages 直接上传

1. 选择在构建时提供两个公开标识，或在 Pages 生产环境变量中同时配置并重新部署。运行时配置优先，缺少其中一项会拒绝连接。若选择运行时配置，请在没有这两个环境变量的新终端只执行最后一条构建命令。

   ```powershell
   $env:SUPABASE_URL = Read-Host 'Supabase project URL'
   $env:SUPABASE_PUBLISHABLE_KEY = Read-Host 'Supabase publishable key'
   npm.cmd run build:pages
   ```

2. 将 `.wrangler/pages-release/` 内的 全部发布文件压缩到 ZIP 根目录。核对 `index.html`、`_headers` 等 静态文件以及 `_worker.js`、`_routes.json` 都在根目录。不要把外层目录一起压缩，也不要直接上传 `dist/`。
3. 在 Cloudflare 的 Workers 和 Pages 中创建 Pages 项目，选择[直接上传](https://developers.cloudflare.com/pages/get-started/direct-upload/)，上传 ZIP 并发布。更新时进入同一项目，创建新的生产部署。仓库提交不会自动更新直接上传项目。
4. `_routes.json` 让 `/api/*`、`/mcp`、`/oauth/*`、`/.well-known/*`、`/plugin` 和 `/plugin.html` 进入函数。默认认证限流为每个运行实例、每个 IP 每 60 秒最多 12 次，实例重启或切换后计数独立。Supabase Auth 另有限流。请留意 [Pages Functions 用量](https://developers.cloudflare.com/pages/functions/pricing/)。

#### Cloudflare Workers 命令行发布

先确认登录的账号，再核对 [wrangler.jsonc](wrangler.jsonc) 的 `name` 和 `AUTH_LIMIT` 的 `namespace_id`，避免覆盖已有站点或与其他服务共用计数。

```powershell
npx.cmd wrangler login
npx.cmd wrangler whoami
```

首次发布后按 Wrangler 提示逐项输入两个公开标识。配置完成前登录请求会被拒绝。后续更新沿用相同的 Worker 名称和配置，执行发布命令即可。

```powershell
npm.cmd run deploy
npx.cmd wrangler secret put SUPABASE_URL
npx.cmd wrangler secret put SUPABASE_PUBLISHABLE_KEY
```

### 4. 接通注册验证和找回密码

- 在 Supabase Authentication 的 URL Configuration 中，将 Site URL 设为实际发布站点的 HTTPS 根地址，末尾不加斜线。更换域名时同步更新。
- Pages 固定使用 [PKCE](https://supabase.com/docs/guides/auth/sessions/pkce-flow)，Workers 默认配置 `AUTH_EMAIL_MODE=pkce`，两者可使用默认邮件模板。请在发起请求的同一浏览器中打开最新一封邮件，短期验证凭据保留 10 分钟。回跳地址可能含一次性授权码，请禁用链接追踪和改写，避免记录完整回跳地址。
- [默认邮件服务](https://supabase.com/docs/guides/auth/auth-smtp)仅支持项目团队邮箱。团队外用户收取验证或密码重置邮件需要在 Supabase Auth 配置自有 SMTP，验证发件域名并检查发送限制。SMTP 密码只配置在发信服务端。
- 使用 Workers 和自有 SMTP 时，也可选择自定义模板。移除 `wrangler.jsonc` 中的 `AUTH_EMAIL_MODE` 并重新发布，在 Email Templates 分别用[注册模板](supabase/templates/confirm-signup.html)和[重置密码模板](supabase/templates/reset-password.html)替换 Confirm signup 和 Reset password。用户在 `/confirm` 页面点击确认后才会验证。切换模式后重发邮件，避免混用两种模板。

#### 临时免验证注册

只建议短期试用。免验证期间无法证明注册人拥有所填邮箱，邮箱可能被他人抢注。请使用本人邮箱并妥善保存密码。找回密码仍依赖邮件，未配置外部 SMTP 时团队外用户无法收取。

1. 在 Supabase 的 Authentication → Sign In / Providers 中允许注册和 Email 登录，关闭 Confirm email，保持禁用匿名登录。按[认证配置说明](https://supabase.com/docs/guides/auth/general-configuration)，新账号将自动确认。
2. 同时更新站点开关。Pages 可在构建前设置 `$env:QZ_INSTANT_SIGNUP = '1'` 并重新构建上传，或在生产环境变量设置 `QZ_INSTANT_SIGNUP` 为字符串 `1` 后重新部署，运行时设置优先。Workers 在 `wrangler.jsonc` 的 `vars` 中配置同名字符串并发布。
3. 确认注册页出现免验证提示，注册成功后直接进入独立空账本，退出后可用原密码登录。
4. 恢复验证时，在 Supabase 打开 Confirm email，同时将站点开关改为字符串 `0` 并重新发布。恢复验证不会补验试用期已注册账号的邮箱归属。

### 5. 上线验收

| 检查项 | 通过条件 |
| --- | --- |
| 认证 | 用两个测试账号检查注册、登录、找回密码及退出。验证模式还应检查重发、邮件确认和失效链接 |
| 账本隔离 | 同一浏览器开两个标签页，退出并换号。旧页不能显示或提交前一账号的数据，新账号没有上一账号的流水 |
| 服务端写入 | 设置测试账户，新增分类和模拟支出，刷新后可见。调整账本后，关联退款跟随，待报销款独立统计 |
| 版本保护 | 两台设备登录同一测试账号。一端预览后，另一端先保存变更。旧版本提交被拒绝，刷新后能看到新数据 |
| 核对与导出 | 仅在已有模拟核对单的隔离环境测试批量保存，确认未新增流水。核对 JSON、CSV 内容和账号归属 |
| 备份与恢复 | 在隔离环境演练数据库恢复，确认数据、版本与账号对应正确。删除 Auth 用户会级联删除其账本、历史及归档，操作前先备份 |

若能登录却无法读取账本，先检查两项 Cloudflare 参数是否指向同一项目，再核实 002 是否已安装、`qz-ledger` 是否部署完整以及用户 JWT 能否通过验证。请勿通过关闭验证或把高权限密钥放入网站来排错。

## 本地测试与运维

```powershell
npm.cmd run check
npm.cmd run test:db
npm.cmd run test:browser
```

也可运行 `npm.cmd run test:all` 顺序执行。数据库和浏览器测试要求 `PATH` 可找到 `initdb`、`pg_ctl`、`psql`。浏览器测试还需 Chrome 或 Edge，可用 `QZ_CHROME` 指定可执行文件。测试在系统临时目录创建独立 PostgreSQL 集群，使用模拟身份和邮件，覆盖自定义模板、PKCE 和免验证注册。截图输出到 `test-results/`。本地测试无法验证真实发信、线上函数配置或公网访问。

如需连接专用 Supabase 测试项目，在未跟踪的 `.dev.vars` 中填写两项公开标识，运行 `npm.cmd run dev`。仅使用模拟账目，并留意邮件回跳使用项目配置的 Site URL。

会话使用 `HttpOnly`、`Secure`、`SameSite=Strict` Cookie，最长一小时，无刷新令牌续期。重设密码通过邮件验证后需在 10 分钟内完成。共用设备用完请退出。请限制管理账号、数据库、日志和备份的访问权限，不记录密码、令牌、邮箱或私人流水。对外开放前明确数据用途、保存期限、删除方式和联系渠道，并评估防滥用措施。
