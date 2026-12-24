# 青账 · 个人云账本

青账支持手机记账、电脑核对。每位用户从独立的空账本开始，可以分开看个人支出、家庭共同开支和公司垫款，也可以按账户核对资金去向。

**当前为试用版。** 保存的记录会写入云端。正式使用前，请先用测试账号验收注册、账本隔离、跨设备更新和备份恢复。

## 可以做什么

| 场景 | 操作 |
| --- | --- |
| 账本管理 | 新建多本账，按成员码分别授权只读或可记账，切换共享视图，调整权限或撤销访问 |
| 日常记账 | 记录收支、转账和还款，预览查重，按日期、账本、账户和分类查明细 |
| 账户与往来 | 设置账户持有人、所属账本、别名、分组和基准余额，跟踪借还本金及部分还款 |
| 账本与分类 | 汇总个人和家庭账本，管理多级分类，批量调整明细分类和账本，查看分类统计 |
| 标签与明细 | 在「标签管理」管理层级不限的标签，在流水详情为一笔账单添加多个标签，按标签搜索和筛选，父标签包含全部下级 |
| 退款与报销 | 从原支出登记退款和报销回款，按公司汇总垫付和待报销款，批量调整所属公司 |
| 账单核对 | 在网页「导入记录」点「导入账单」选择微信 .xlsx 或支付宝 .csv；也可通过对话端 `ledger.py remote import --file` 导入上述文件及农行活期明细、农行信用卡对账单、招行交易流水、招行信用卡对账单 PDF 到待审核队列。在「待整理」统一筛选正式待审核记录，补全用途、分类和账户，处理重复佐证、排除或确认入账；保留原导入证据与正式流水关联。「测试核对」仅保留旧测试区支付宝核对单。网页「导入规则」可按来源、交易对方和关键词为待审核记录预填或提示建议；来源专属优先、冲突不预填，仍需逐笔确认 |
| 数据导出 | 导出当前版本的 JSON 副本，或按需导出明细、账户和报销 CSV |

保存核对意见和上传账单都不会自动入账：新账单只保存为待审核导入记录，仍需后续审核。当前不支持任意更正流水或撤销。跨设备操作时，刷新页面可读取最新账本。如果其他页面已经保存变更，当前页面需刷新并重新核对。

### ChatGPT 插件

可选的[远程 MCP 接口](cloud/README.md#chatgpt-插件可选)支持在 ChatGPT 里查询、预览记账、确认保存、处理单条核对意见，以及查看、试算和管理导入规则。使用青账账号登录授权，在「数据管理 → ChatGPT 连接」查看权限和撤销连接。

## 独立部署

完整步骤见[部署与验收说明](cloud/README.md)。Cloudflare 负责网站与同源 API，Supabase 负责身份验证、服务端业务处理和 PostgreSQL 存储。

1. 使用 Node.js 22.19 或更新版本，在仓库根目录运行以下命令，构建前端并检查发布包。检查不会发布网站。

   ```sh
   cd cloud
   npm ci
   npm run check
   ```

   对话端导入 PDF 银行账单还需要 Python 依赖：`python -m pip install -r requirements.txt`（包含 `openpyxl` 和 `pypdf`）。

2. 在新的 Supabase 项目中依次执行 [001](cloud/supabase/migrations/001_ledger.sql) 和 [002](cloud/supabase/migrations/002_workspace.sql)。已安装 001 且未使用的旧站只执行 002。旧版有流水或未过期的预览时，002 会拒绝升级，详见[升级条件](cloud/README.md#1-安装或升级数据库)。
3. 依次安装 [003](cloud/supabase/migrations/003_dialog.sql)、[账本共享迁移](cloud/supabase/migrations/20261223111218_book_sharing.sql)、[导入迁移](cloud/supabase/migrations/20261223232000_import.sql)、[账号状态迁移](cloud/supabase/migrations/20261223234500_active_user.sql) 和[账单标签迁移](cloud/supabase/migrations/20261224001500_bill_tags.sql)、[往来模型迁移](cloud/supabase/migrations/20261224093000_claim_model.sql)、[往来补全迁移](cloud/supabase/migrations/20261224100500_bearer_action.sql) 和[导入规则迁移](cloud/supabase/migrations/20261224103000_import_rules.sql) 和[插件规则授权迁移](cloud/supabase/migrations/20261224105000_plugin_rules.sql)。在 `qz-ledger` 上传 `index.ts`、`workspace.mjs`、`sharing.mjs`、`logic.mjs`、`categories.mjs`、`claims.mjs` 和 `tags.mjs`，启用 `verify_jwt` 并部署。设备和插件服务可选。
4. 选择 Cloudflare Pages 直接上传或 Workers 命令行发布。[cloud/ui](cloud/ui) 包含静态文件，Pages 上传包另含 API 入口和路由。请仅发布构建产物。
5. 设置 Supabase Site URL，完成注册、登录和密码重置验收。团队外邮箱收信需要配置自有 SMTP。短期试用可按[免验证注册说明](cloud/README.md#临时免验证注册)同时调整站点和 Supabase，找回密码仍需邮件。

## 数据边界

- 这次从私有站同步的是界面和业务功能。历史数据如需迁移，须单独授权并一次性导入核验。新旧站之间没有持续同步，也不会自动回写本机 SQLite 或 Obsidian。可选的[对话设备接口](cloud/README.md#对话设备接口)允许授权客户端直接使用网页的同一份账本。
- 记账规则和写入校验在服务端执行。Cloudflare 只配置 Supabase 项目地址和可发布密钥，数据库高权限凭据留在 Supabase 服务端。
- 原始账单、迁移文件、数据库、导出副本和任何凭据都不得放入公开仓库或静态发布目录。导出的文件未加密，请妥善保管。提交问题时仅使用虚构示例。
