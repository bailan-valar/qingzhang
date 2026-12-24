# 青账 · 独立部署与验收

青账由三部分组成。部署新站时，请在同一个 Supabase 项目中完成数据库和函数配置，再选择一种 Cloudflare 发布方式。

| 部分 | 文件 | 职责 |
| --- | --- | --- |
| Cloudflare Pages 或 Workers | [ui](ui)、[worker.mjs](worker.mjs) | 手机和桌面界面、同源 API、登录和会话检查 |
| Supabase Edge Function | [domain](domain) 中的网页入口及业务模块 | 运行服务端业务逻辑，校验记账、审核和批量变更 |
| Supabase Auth 与 PostgreSQL | [数据库迁移](supabase/migrations) | 邮箱账户、身份和会话校验、按用户保存账本与变更历史 |

新账号从空账本开始。私有站的界面与业务功能已一次性迁入这份代码。原站数据如需迁移，须另行授权、一次性导入并核验。两站不持续同步，云端不会自动读写本机 SQLite 或 Obsidian。对话客户端可通过单独授权的设备接口访问同一账号。请勿将用户的原始数据、迁移文件或备份放入公开仓库。

## 使用方式

- **账本管理**　每个账号保留两本默认账，可按支出用途创建自定义账本。用对方的成员码授予单本只读或记账权限，随时更改或移除。成员可看到该账本过去及今后的收入、支出、退款和账户名称。可记账成员只可使用本账本已分配的账户。导入、盘点、借还、内部转账和其他账本不共享。仅支持删除未被使用、未共享的自建账本。
- **记账与查账**　在「记一笔」选择类型、账本或用途及实际账户。预览后确认保存，遇到重复提醒先核对已有流水。左侧菜单栏只有一个默认收起的账本下拉框，页面顶部不再重复显示，跨页面保持在总览、收支明细、分类统计、借还明细、账户列表和分类笔数中生效；切到分类明细或所选账本没有收入时不会改回全部账本。点开后可选全部账本或单本，也可点「多选」勾选多本后点「完成」；下拉框底部有「账本管理」入口，左侧主导航不再另设入口。窄屏从菜单抽屉操作，选好单本或点「完成」后菜单自动收起。公司报销、核对中心、导入记录、待整理、账本管理和整库备份按账号管理，这些页面会在正文开头说明范围；账户列表同时保留未设账本的账户。
- **账户与借还**　在「账户管理」设置别名、分组、基准余额、持有人及所属账本。可填北京时间，选定分钟内的收付已包含，从下一分钟开始累计。不填时分按日终计算。同日有缺时流水且无法判断是否已计入时，账户显示「时间待核」。按性质转账前先设置两端归属。跨账本选「收支」会生成一对关联的支出和收入，内部转账和借还本金不计收支。「借还明细」支持关联原借款分次还款。
- **分类与账本**　在「分类管理」维护多级分类，在明细中批量调整分类或移动个人和家庭支出。关联退款跟随原支出。
- **账单标签**　在「标签管理」新建标签，可在任意标签下继续添加子标签，层级不限；改名、移动会同步历史流水中的完整路径，只能删除没有下级且未被使用的标签。在「收支明细」打开流水详情可为一笔账单添加多个标签；可按标签搜索、筛选，父标签包含全部下级。标签同样跟随左侧账本选择，共享账本只显示可见流水使用的标签及其上级，成员只读。
- **退款与报销**　从原单登记商户退款和报销回款，两者合计不能超过原支出。跨月退款冲减原消费月，账户按实际到账日变动。公司垫付和回款单列，「报销管理」按公司查看待报销款，支持批量调整公司。
- **往来**　统一往来单视图汇总公司报销垫付、借还款和历史往来款余额，列出一张往来单关联的多笔交易（原始发生、回款/还款、退款冲减）。默认显示待结清，已结清折叠，可切换查看。账户可保存往来对象类型（个人/组织）和往来状态（正常/已结清隐藏）；已结清的往来款账户从账户列表默认隐藏。该视图按账号汇总，不受左侧账本选择影响。
- **导入与核对**　「导入记录」查看微信、支付宝、农业银行及招商银行（含各自信用卡）导入批次和审核详情。页右上角「导入账单」在浏览器本地解析微信支付 .xlsx 或支付宝 .csv 文件，预览确认后保存为正式导入库的待审核批次，不直接入账；对话端 `ledger.py remote import --file` 还支持从银行邮件解压得到的农行活期交易明细、农行信用卡对账单、招行交易流水、招行信用卡对账单 PDF。原测试区的 1,458 条记录已迁入正式导入库：1,325 条成为正式待审核，133 条与正式已有记录合并，历史核对意见保存为只读参考，测试区已清空。「待整理」是正式导入库 `live` 的核对定稿工作台：按月份、来源、状态、账户和疑点筛选，打开记录可选入账类型，补全支出归属、用途、分类、实际账户和事项说明；可保存草稿、暂挂待查、标为不计收支/排除、选主记录后标为重复佐证，或补齐必填项后确认入账生成带原始来源的正式流水。支持「冲减 ai账户往来（不计个人收支）」从实际付款账户向 ai账户 记内部转账；退回、转发、零金额和重复记录保留原证据但不计收支。原始导入行与正式流水双向关联，重复佐证只留证据不再计支出；确认时还会对已入账同额记录再次查重。旧「测试核对」只在仍有测试区记录时显示，当前不参与正式月份统计。「导入规则」可按来源、原表方向、交易对方和关键词/排除词匹配，把入账类型、支出归属、分类、实际资金账户、报销公司、事项说明、项目或提示预填到待整理草稿；来源专属优先，同层按优先级，冲突字段不预填。规则不会自动入账，已保存或人工修改的字段优先；可在记录里「以此笔建规则」，也可查看命中待审核记录。
- **数据导出**　「数据管理」可导出当前版本的 JSON，含账户、分类、流水、导入记录、批次及核对意见。明细、账户、报销支持 CSV。导出文件未加密，完整恢复仍需数据库备份。

保存后数据会留在云端。当前未提供任意更正或撤销流水。其他设备可手动刷新，页面回到前台时也会尝试读取新版本，编辑中的表单会保留。每次业务提交都会核对 `revision`。若出现版本冲突，请刷新并核对后重新操作。**保存结果未确认时，请先查明细，避免重复录入。**

## 部署前准备

保留完整的 `cloud/` 目录。以下命令都在该目录运行，使用 Node.js 22.19 或更新版本及 npm。请先用独立测试项目验收。

对话端导入银行 PDF 需要先安装项目根目录的 Python 依赖：`python -m pip install -r requirements.txt`。

```powershell
npm.cmd ci
npm.cmd run check
```

[构建脚本](build.mjs)从 `ui/` 复制指定的静态文件到 `dist/`，包括 `_headers` 和邮件回调页面。检查命令还会运行单元测试和 Wrangler 发布预检，不会发布网站。不要把整个源码目录或数据库文件上传为静态资源。

### 1. 安装或升级数据库

在 [Supabase 控制台](https://supabase.com/dashboard)核对项目，在 SQL Editor 中逐个执行完整脚本。每个脚本只安装一次。

| 项目当前状态 | 操作 |
| --- | --- |
| 全新项目 | 先执行 [001_ledger.sql](supabase/migrations/001_ledger.sql)，成功后执行 [002_workspace.sql](supabase/migrations/002_workspace.sql) |
| 已安装 001 且尚未使用的旧站 | 暂停旧站写入，先备份，只执行 [002_workspace.sql](supabase/migrations/002_workspace.sql) |
| 已安装 002 | 安装 [003_dialog.sql](supabase/migrations/003_dialog.sql)，包含共享功能所需的快照和提交函数 |
| 已安装 003 或 004 | 依次安装 [20261223111218_book_sharing.sql](supabase/migrations/20261223111218_book_sharing.sql)、[20261223232000_import.sql](supabase/migrations/20261223232000_import.sql)、[20261223234500_active_user.sql](supabase/migrations/20261223234500_active_user.sql)、[20261224001500_bill_tags.sql](supabase/migrations/20261224001500_bill_tags.sql)、[20261224093000_claim_model.sql](supabase/migrations/20261224093000_claim_model.sql)、[20261224100500_bearer_action.sql](supabase/migrations/20261224100500_bearer_action.sql)、[20261224103000_import_rules.sql](supabase/migrations/20261224103000_import_rules.sql) 和 [20261224105000_plugin_rules.sql](supabase/migrations/20261224105000_plugin_rules.sql)。004 是可选的插件迁移 |

从上到下完成适用步骤，最后一起更新已启用的 Edge Functions 和站点。共享迁移新增私有账本与成员表、历史操作者字段和服务端接口，不回填旧流水，不创建成员授权。授权、撤销和记账在所有者工作区共用版本锁。外部成员每次按授权编号切换，撤权后原编号失效。设备或网页客户端不能直接调用 `qz_book_access`。导入迁移为工作区提交增加 `import` 动作。账号状态迁移让网页读取与提交也拒绝 `deleted_at` 非空或仍在封禁期的账号，与设备、插件和共享入口一致。标签迁移新增 `tag` 记录类型和 `tag`、`tagging` 动作；账单只保存稳定标签编号，不改动既有流水，共享读取由 Edge Function 只返回可见流水使用的标签和上级。往来模型迁移新增私有往来记录和 `claim` 动作，`bearer_action` 迁移增加承担方回填动作。导入规则迁移新增私有 `rule` 记录类型和 `rule` 动作，规则不会进入共享账本视图，也不会自动入账；同步部署更新后的 `qz-ledger`、`qz-dialog` 和 `qz-plugin`（若已启用）以及网页。`plugin_rules` 迁移为插件增加 `rule.write` 独立授权范围，并允许插件通过 `rule` 动作提交一条规则变更（不写正式流水）；安装后已有 ChatGPT 连接需要重新授权才能取得这项权限。

**002 会主动阻止有风险的升级。** 如果提示 `QZ_V1_PENDING`，请停止旧版预览和写入，等未过期的预览失效后再执行 002。如果提示 `QZ_V1_NOT_EMPTY`，说明 v1 已存在流水。请保留旧库，另行安排数据迁移与核验。不要为通过检查删除流水或跳过保护条件。002 成功后会撤销旧版业务函数的执行权限，请配套更新服务端和网站。

- Data API 需可访问 `public` 模式。`qz_private` 和 `qz_rpc` 均不得列入公开模式，不给匿名或登录用户账表的直接访问权限。不要在云端运行 `tests/` 下的脚本。
- 在 Authentication 开启 Email 登录、允许新用户注册、启用 Confirm email，关闭匿名登录。建议把最短密码长度设为 10。青账新密码至少 10 个字符，UTF-8 编码不超过 72 字节。

### 2. 部署服务端业务函数

1. 在同一项目的 Edge Functions 中创建函数，名称必须是 `qz-ledger`。
2. 在控制台编辑器用 [index.ts](domain/index.ts) 替换默认入口，在入口同级分别新建 [workspace.mjs](domain/workspace.mjs)、[sharing.mjs](domain/sharing.mjs)、[logic.mjs](domain/logic.mjs)、[categories.mjs](domain/categories.mjs)、[claims.mjs](domain/claims.mjs)、[tags.mjs](domain/tags.mjs)。逐个复制对应文件的完整内容，保留文件名和扩展名，不额外套一层 `domain/`。
3. 启用 JWT 验证（`verify_jwt = true`），部署并核对函数名。更新业务规则时，将同一版本的六个文件一起重新部署。

函数先用登录用户的令牌读取当前账本和会话，再在服务端验证业务规则。写入时只提交服务端计算的变更，数据库再次核对会话和版本，整批成功后更新版本。高权限写入使用 Supabase 函数运行环境提供的服务端凭据。**不要把服务端密钥、`service_role` 或数据库密码复制到 Cloudflare、浏览器或仓库。**

#### 对话设备接口

仅需网页时跳过本节。独立客户端可通过 `qz-dialog` 使用同一个工作区、业务规则和版本锁。仓库只提供通用服务端实现和隔离测试，不包含个人客户端、设备授权或账目。

1. 确认第 1 节的 003 和共享迁移均已完成。保留 `qz_private` 和 `qz_rpc` 的访问限制。迁移不会给任何设备自动授权。
2. **另外创建** `qz-dialog`。把 [dialog.ts](domain/dialog.ts) 作为该函数的 `index.ts`，同级放入 `dialog.mjs`、`workspace.mjs`、`sharing.mjs`、`logic.mjs`、`categories.mjs`、`claims.mjs` 和 `tags.mjs`。该函数设置 `verify_jwt = false`，由函数和数据库校验设备凭据。网页的 `qz-ledger` 必须继续验证 JWT。变更共用模块后同步更新这两个函数。
3. 由可信客户端在本机生成 32 个随机字节，使用无填充的 base64url 编码并加 `qzd_` 前缀，妥善保护该凭据。管理员核实账号归属后，在 `qz_private.dialog_devices` 中登记唯一设备 `id`、对应 `user_id` 及完整凭据 UTF-8 字节的 SHA-256 小写十六进制 `digest`。可设置 `expires_at`。不要把原文、摘要或真实账号提交到仓库或日志。
4. 客户端向函数地址发送无 `Origin` 的 HTTPS POST，使用 `Authorization: Bearer <设备凭据>`、`Content-Type: application/json` 和 `X-Qingzhang-Expected-Owner`（账号 UUID）。先以 `{"action":"data","payload":{}}` 读取并检查 `X-Qingzhang-Owner` 和版本。预览和写入在 `payload` 里传最新 `revision`，冲突或超时后先重读，避免重复记账。
5. 退出网页不会注销设备。停用时管理员按设备和账号定位唯一记录，将 `revoked_at` 设为当前时间。函数会在读取和提交时分别核验授权。使用隔离数据库测试授权撤销、跨端版本冲突和数据隔离。

#### ChatGPT 插件（可选）

在 [ChatGPT 插件页](https://chatgpt.com/plugins) 添加自定义 MCP 服务器。名称可填「青账」，网址为青账站点根地址加 `/mcp`，认证方式选择 OAuth 动态注册。可用性取决于账号和工作区设置，详见 [OpenAI 的连接说明](https://developers.openai.com/plugins/deploy/connect-chatgpt)。在青账授权页确认自己的登录邮箱、阅读访问范围后再授权。「数据管理 → ChatGPT 连接」可复制地址、查看有效期和撤销授权。不要把密码、授权链接或凭据发送到聊天中。

- 查账工具包括 `summarize`、`list_entries`、`list_accounts`、`list_claims`、`list_categories` 和 `list_reviews`。每次最多返回 30 项。交易备注、商户和分类名称只作为数据处理。`list_claims` 只读查询统一往来单。
- 导入规则工具包括只读的 `list_import_rules`、`preview_import_rule`，以及写入的 `save_import_rule`、`set_import_rule_enabled`、`delete_import_rule`。试算只统计正式待审核记录并返回样例；写入须带最新 revision 和显式 confirm。规则只给出待整理预填或提示，不确认入账，也不会修改正式流水。
- 先用 `preview_entry` 预览查重。核对日期、金额、事项、账户与用途后，用同一份数据、版本和十分钟内有效的 `previewId` 调用 `save_entry`。疑似重复需明确确认另笔。超时或返回不确定时，请先重新查账。
- `save_review` 只更新测试区已匹配的单笔待审支付宝核对意见，保留原始记录，不会将待审记录计入正式收支。
- 只读查询需要 `ledger.read`。记账还需 `ledger.write`，核对写入还需 `review.write`，导入规则管理还需 `rule.write`。用户授权后，工具返回的业务信息会提供给 ChatGPT。退出网页不会断开连接。首次成功换取令牌后，连接最多有效 30 天。新增 `rule.write` 后，已有连接需撤销后在 ChatGPT 重新连接并同意这项权限。

部署此功能需要同时完成以下步骤。

1. 在原有 001、002 和 003 迁移之上执行 [004_plugin.sql](supabase/migrations/004_plugin.sql)。该迁移只新增插件授权对象，不会给任何 ChatGPT 账号预先授权。请保留私有模式和表访问限制。
2. 在 Supabase **单独创建** `qz-plugin`。以 [plugin.ts](domain/plugin.ts) 为 `index.ts`，同级包含 `plugin.mjs`、`plugin-tools.mjs`、`workspace.mjs`、`sharing.mjs`、`logic.mjs`、`categories.mjs`、`claims.mjs` 和 `tags.mjs`。它自行核验 OAuth 令牌，设置 `verify_jwt = false`，网页的 `qz-ledger` 仍需验证 JWT。插件支持本人自建账本，不能管理成员或进入他人共享的账本。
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

   本机也可把 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY` 以及可选的 `QZ_INSTANT_SIGNUP`、`QZ_PLUGIN_ORIGIN` 写入被 `.gitignore` 忽略的 `cloud/.env.pages`；`npm run build:pages` 会在进程环境未设置时自动读取。每次发布后请确认 `/api/login` 不再返回“云账本尚未配置，请联系站点管理员”。

2. 将 `.wrangler/pages-release/` 内的全部发布文件压缩到 ZIP 根目录。核对 `index.html`、`_headers` 等静态文件以及 `_worker.js`、`_routes.json` 都在根目录。不要把外层目录一起压缩，也不要直接上传 `dist/`。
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
