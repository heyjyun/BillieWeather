# BillieWeather 独立税务部门（Tax Department）执行报告

执行时间：2026-12-02 09:52–约 13:30（America/Chicago），无人值守自主执行
执行会话：Claude Code `billieweather-46`，提交标签 `claude-ebdfd0-tax`
相关提交（均在 `main`）：`5ea0162`（基础层）、`d1975da`（六个页面 + 目录 v7）、`72f29f5`（应用端测试）、`58cc602`（TypeScript 计算引擎）、本报告提交

---

## 1. 总体完成情况

| 分类 | 状态 |
| --- | --- |
| 已实现（IMPLEMENTED） | 网站端完整的独立 Tax 分类与六个功能页面、可解释的确定性计算引擎、自然语言建档、税务记账映射、顾问与申报的基础框架、六种语言 |
| 已测试（TESTED） | Ruby 税务测试全部通过；相关回归套件通过；应用端 Vitest 2066+ 项通过（仅剩 1 项他人未提交工作导致的失败，见第 7 节） |
| 已部署（DEPLOYED） | Development：`d1975da` 已由提交钩子自动部署到 Web :3000 与 Dev.app（`ops/dev-update.sh status` 已确认）；后续提交由钩子继续部署 |
| 已线上验证（LIVE VERIFIED） | 仅 Development 路由冒烟检查（未登录时 302 跳转登录页，`/app/tax/preparation` 301 → `/app/tax`，CSS 200）。登录后的界面验收留给您手动完成 |
| 需要您处理（BLOCKED BY OWNER ACTION） | 见第 9 节：生产发布、原生 App 页面、正式数据表迁移、外部顾问邀请、电子申报资格 |

一句话总结：网站端的税务部门已可用。六个页面都能工作，所有数字都能追溯到官方来源；外部动作（申报、邀请、付款）一律未模拟、明确关闭。原生 App 本次只完成了共享计算引擎，界面仍跳转到网站。

## 2. 已完成的工作

### 2.1 导航与功能库（Feature Library）
- 模块目录升级到 version 7。`tax` 是独立分类，包含六个模块：税务概览 `tax_overview`、税务档案 `tax_profile`、税务规划 `tax_planning`、报税准备 `tax_preparation`、税务顾问 `tax_advisor`、税务申报 `tax_filing`。
- AI Insight 仍属于「总览与智能分析」，不含任何税务工作区。
- 六个模块默认都不显示在侧边栏（新用户默认仍只有 Financial Overview 和 AI Insight），可在功能库中逐个开关。不按国家或地区隐藏任何功能。
- 图标分别为 landmark / user_round / calculator / file_check / users_round / file_up，网站和应用的图标库都已注册。
- 六种语言（英、简中、繁中、日、韩、西）的模块名和说明都已补齐。

### 2.2 从 AI Insight 拆出税务
- 审计结论：之前已有独立的 `/app/tax`（`Finance::TaxPreparationController`），AI Insight 页面上已没有税务标签页。
- 保留原有功能：AI 报税清单（kind `tax`）、原有记录清单（含 IRS 链接）、FX 证据下载和税务背景表单，全部移到「报税准备 › 审核与导出」。原网址 `/app/tax` 不变，新增 `/app/tax/preparation` 301 跳转到原网址。
- 已测试：隐藏 AI Insight 后 Tax 仍可用；AI Insight 页面中没有 Tax 工作区。

### 2.3 六个页面（各页内均为横向标签页）
1. **税务概览**（概览 / 义务 / 付款）
   - 常驻自然语言输入框。
   - 年度与纳税主体切换。
   - 预估全年税额、已缴、待缴、每月预留额（未知值显示「未知」，不会显示为 0）。
   - 准备度清单与评分、档案摘要、后续操作入口。
   - 1040-ES 分期日期与建议金额（按安全港规则）、自定义义务、付款记录（关联交易时不会重复计算）。
2. **税务档案**（档案 / 收入来源 / 业务与资产 / 历史）
   - 共 29 个事实，涵盖居住地、家庭、收入来源、业务结构、资产、历史和人生事件。
   - 每个事实带状态（已确认 / 推断 / 文件核实 / 专业审核 / 未知 / 矛盾）和来源。支持「我不知道」。
   - 支持多个纳税主体（个人 / 家庭 / 企业），并可多重分类（员工 + 自由职业 + 房东 ……）。
   - 每次保存产生新版本，历史页可查看变化。
3. **税务规划**（预测 / 机会 / 情景）
   - 计算步骤逐步展示，每步附官方来源链接，同时列出输入及其来源、假设、未计算的项目。
   - 机会列表：均标注「已计入估算 / 仅说明 / 需操作」，不承诺节税。
   - 6 类情景：增加自雇收入、业务支出（如购置设备）、加薪、税前退休供款、收入延后、出售资产。每个情景显示现金影响、税额变化和税后影响。
4. **报税准备**（收入与支出 / 扣除与抵免 / 文件 / 审核与导出）
   - 逐笔交易的税务分类，独立于财务类别。可批量确认、设置业务占比、按状态筛选。
   - 交易被修改后自动变为「已变化，需复核」，复核前不计入计算。
   - 按画像生成应备文件清单，可关联已扫描票据。
   - 准备度检查；可导出 JSON / CSV 工作底稿，标注「非官方工作底稿」，并保存当时的计算快照。
5. **税务顾问**（我的顾问 / 审核请求 / 共享记录 / 权限）
   - 添加已有顾问，一律标注「未核实」。
   - 授权需要逐次明确同意，可限定范围与年度，有效期 1–365 天，可撤销。授权过期、被撤销或不覆盖所选年度/主体时，拒绝下载。
   - 审核请求与反馈记录（标注「顾问反馈由您代为记录」），以及审计记录。
   - 邮件邀请和顾问市场显示为「暂不可用」。
6. **税务申报**（申报准备度 / 申报预览 / 申报方式 / 申报历史）
   - 预览带「非官方工作底稿 · 非申报表 · 未申报」水印。
   - 申报方式中「从 BillieWeather 直接电子申报」已列出但禁用，并说明原因。
   - 申报历史由您自行记录，标注「由您报告」，确认号只保留后 4 位。

### 2.4 竞品调研（Phase 0）
- 竞品能力矩阵：`docs/research/tax-competitive-matrix.md`，共 39 行（QuickBooks 14、TurboTax 13、Xero 12）。每行附官方 URL，并标注 VERIFIED 或 ASSUMPTION。另有 IRS 电子申报资格要求一节。
- 已落实的结论：
  - 每个数字都可追溯到来源（借鉴 Xero 的匹配原因与报表下钻）。
  - 工作底稿可随时重新导出（QuickBooks 只能一次性导入 TurboTax）。
  - 审计日志长期保留。
  - 原生电子申报保持关闭（需 EFIN / ETIN / 每年 ATS 测试）。
  - 不提供任何「保证」。
- 官方规则数据：`docs/research/tax-official-rules.md`。数字均来自 IRS 与 SSA 官方文件（Rev. Proc. 2024-40、Rev. Proc. 2025-32、Schedule SE、Form 1040-ES、Form 8959 说明、SSA 联邦公报通知），每项附 URL 与获取日期。

## 3. 技术决策与假设（请审阅）

| 编号 | 决策 | 原因与影响 |
| --- | --- | --- |
| D1 | 税务数据存为每个账户一份带版本的 JSON 文档（`Tax::Workspace`），只追加修订记录，存放在现有表 `finance_insights` 中（kind `tax_workspace`） | 执行期间 `db/schema.rb` 被 `codex-account-sync` 会话占用（其中有它未提交的工作）。不能占用该文件就无法新建数据表，硬加迁移又会破坏所有会话的测试。已确认现有 `finance_insights` 查询都按 kind 过滤；删除账户时会级联删除；每个账户最多保留 200 个版本。存储层是适配器，以后改用专用数据表只需替换 `Tax::WorkspaceRevision` / `Tax::WorkspaceStore`。本次**没有任何数据库迁移**。 |
| D2 | 路由放在 `config/routes/tax.rb`，由 initializer 追加 | `config/routes.rb` 同样被其他会话占用。做法与 Demo Studio 一致。 |
| D3 | 保留 `tax_preparation` 模块 ID 和 `/app/tax` | 用户已保存的侧边栏选择与旧链接继续有效。 |
| D4 | 六个模块在原生 App 中标为 `unsupported`（与 Cash Flow Forecast 相同，点击后打开网站） | 本次时间优先保证网站端完整可用。共享契约（JSON）和 TypeScript 计算引擎已就绪，可直接用于后续原生开发。 |
| D5 | 只有每项数字都在官方页面核实过的规则包，才标为 `verified_official_source`；所有规则包的审核状态都是 `not_professionally_reviewed` | 不冒充专业审核。其他国家只提供知识（官方税务机关链接），状态显示为「未计算」，不会给出数字。 |
| D6 | 外部动作全部关闭 | 不发邀请、不申报、不付款，也不模拟成功。 |
| D7 | 申报身份为「符合条件的丧偶者」时不计算 | 该身份的税率表未在官方页面核实，因此不套用夫妻合并申报的税率。 |
| D8 | 银行入账的工资（`wages_deposit`）不计入计算 | 应以 W-2 或工资单为准（沿用原有 AI 指令中的原则）。 |
| D9 | 新档案与原 `finance_profiles.tax_country / tax_profile` 暂未同步 | 原 AI 报税清单仍读取旧字段；旧表单保留在「审核与导出」中。 |

## 4. 架构

- 文档：`docs/architecture/tax-department.md`（含分层、覆盖范围、BAIE 对应关系、安全说明）。
- 知识层（`packages/tax-knowledge`，与语言无关的 JSON）：事实目录、管辖区目录、带版本的规则包，以及独立参考计算器和测试数据。
- Ruby 服务（`app/services/tax`）：`Knowledge`、`Profile`、`Questions`、`Proposals`、`Language::Interpreter`、`Language::AiExtractor`、`TransactionMapping`、`Ledger`、`Calculator`、`Assessment`、`Planning`、`Readiness`、`Workpaper`、`Advisors`。
- BAIE 各层对应：
  - System 0：规则包与确定性计算、校验、安全港。
  - System 1：交易税务分类建议（含从您的确认中学到的个人规则和置信度）、多标签分类、意图识别。
  - System 2：可选的 AI 事实抽取，通过现有 `Ai::Gateway` 的 `command` 任务调用。每次都需要您同意，只发送您写的那句话，先经过 `ProviderPrivacy` 检查；输出受 schema 约束并重新校验，最后只生成待确认的提议。
  - System 3：本次未新增调用。
  - 模型永远不产生最终金额。
- 计算：BigDecimal（Ruby）和 BigInt 定点数（TypeScript），四舍五入到分。每次评估都包含：输入及来源、规则包版本、来源、假设、缺失项、未计算项、需专业复核的原因、计算步骤和付款状况。
- 学习：确认、拒绝和更正都会记录为个人学习事件；某类别连续两次确认为同一分类后，会成为个人规则。法规永远不会因用户反馈而改变。

## 5. 测试与验证

| 套件 | 结果 |
| --- | --- |
| `test/services/tax/*`（35 项） | 全部通过 |
| `test/integration/finance_tax_department_test.rb`（12 项，覆盖 6 页面 × 全部标签 × 6 种语言） | 全部通过 |
| 模块目录、侧边栏、功能库、工作流、模块偏好同步、FX、地区、Ask Billie、智能命令等回归套件 | 通过（已按目录 v7 更新预期） |
| 语言完整性测试 | billie_tax 通过；billie_ledger 缺 zh-CN 键（他人既有问题，非本次引入） |
| 应用端 Vitest（全量） | 2066 通过；按目录 v7 更新 sidebarLayout 后，相关测试全部通过；剩余 1 项 `billie-commands webBuild` 失败来自其他会话未提交的生成文件 |
| TypeScript 计算引擎（17 项） | 全部通过，与 Ruby 使用同一套参考用例 |
| AI / 语言评估（24 个标注用例，确定性层） | 精确率 0.976、召回率 0.976、意图准确率 1.0；禁止事实（文本中没说却被抽取）0 次。下限已写入测试，后续不得降低。 |
| 计算覆盖 | 14 个参考用例来自独立实现的 Python 参考计算器（与 Ruby、TS 代码完全分开），三方一致。另手工核对：2025 年单身、工资 60,000 美元，税额为 5,071.50 美元。 |
| 安全 | 已测试：租户隔离（他人交易与授权返回 404）、未同意不能授权、授权范围限制、撤销和过期后拒绝、乐观并发冲突、CSV 公式中和、原生申报被拒绝、确认号脱敏。所有 AI 调用都使用 mock，未调用付费 API。 |

计算覆盖范围：美国联邦个人所得税 2025、2026 年，包括：
- 4 种申报身份的税率表；
- 标准扣除额（含 65 岁以上 / 失明附加额）；
- 自雇税（工资基数、92.35% 系数、400 美元门槛）及其一半的扣除；
- 2025 年自雇收入部分的额外医疗保险税（Additional Medicare Tax）；
- 预缴税日期、1,000 美元门槛与安全港规则。

仅说明、不计算：QBI 扣除、逐项扣除、抵免、资本利得、AMT、NIIT。不支持：州税和地方税。

## 6. 变更的文件与 Git 状态
- 新增：`packages/tax-knowledge/**`、`app/services/tax/**`、`app/models/tax/**`、`app/controllers/finance/tax_*_controller.rb`、`app/controllers/concerns/finance/tax_workspace_context.rb`、`app/views/finance/tax*/**`、`app/helpers/tax_helper.rb`、`config/routes/tax.rb`、`config/initializers/tax_department.rb`、`config/locales/billie_tax.*.yml`（6 种语言）、`public/tax-department.css`、测试文件、文档。
- 修改：
  - 模块目录 JSON 与测试数据、`modules.ts`、`module_catalog.rb`；顺带按 Fixed Assets 会话的请求，加入 `financing` → `fixed_assets` 映射。
  - 图标：`finance_helper.rb`、`design-tokens`。
  - 模块名称（6 种语言）、应用 i18n。
  - 原 `tax_preparation` 控制器与视图（改为标签页结构）。
  - 4 个既有集成测试和 2 个应用测试的预期值。
- 未修改：`db/schema.rb`、`config/routes.rb`、布局文件、其他会话占用的文件。未 push（推送需要您授权）。

## 7. 部署状态
- Development：`d1975da` 已部署（Web :3000 与 Dev.app）；后续提交由提交钩子自动部署。没有数据库迁移。
- Production：**未部署**（没有您的明确指令）。Stable App：未改动。
- 应用端遗留失败：`packages/billie-commands/test/webBuild.test.ts` 失败是因为 `public/billie-command.*` 与 `claude-e7c99098` 会话尚未提交的源码不一致，与税务工作无关。

## 8. 已知限制与风险
1. 原生 App（macOS / Windows / iOS / Android）的税务页面尚未实现，目前点击后打开网站。共享计算引擎已就绪。
2. 只有美国联邦 2025、2026 年可以计算。其他国家、州税和地方税只提供知识和组织功能。
3. 所有规则都未经专业人士审核；估算基于公式而非 IRS 税表，可能与正式申报相差几美元。
4. 存储使用 `finance_insights` 表（D1）。数据量很大时（例如几千笔交易映射），单个 JSON 文档会变大，建议日后迁移到专用表。
5. 自然语言确定性层主要覆盖英文和中文；其他语言依赖可选的 AI 抽取。
6. 顾问无法登录系统；共享方式是您自己下载授权范围内的数据包再发送。
7. 每个税年最多处理 5,000 笔交易（超出时页面会提示）。
8. 新档案尚未同步到旧的 `tax_country / tax_profile` 字段（D9）。
9. 本次没有进行图形界面验收（遵照无需 GUI 测试的要求），布局和视觉需要您目视确认。

## 9. 需要您决定或处理的事项
1. **生产发布**：如需上线，请明确指示发布对应提交。无迁移，属于应用类发布。
2. **`db/schema.rb` 被占用**：`codex-account-sync` 自 12-01 起持有该文件，且有未提交的工作。如希望改用专用数据表，请先处理该占用。
3. **原生 App 税务页面**：是否下一阶段实施（建议基于 `packages/tax-knowledge`）。
4. **顾问邀请 / 顾问账户**：涉及外部邮件、权限模型与法律文本，需要您的产品与法律决定。
5. **电子申报**：需要申请 IRS e-file 资格（EFIN / ETIN / ATS）或接入经授权的第三方，属于法规与商务决定。
6. **规则专业审核**：如需「专业审核」标记，需要合格人员审核规则包。

## 10. 资源与用量
- 未调用付费 AI API（测试全部使用 mock 或确定性层），未新增云服务，未改动 Neon 数据，未进行生产操作。
- 使用了 3 个后台子代理（官方规则核实、竞品调研、5 种语言翻译），均已结束。
- Development 自动构建由提交钩子触发，本次共 4 次提交。

## 11. 建议的下一步
1. 您按第 12 节完成验收。
2. 决定是否发布到 Production。
3. 释放 `db/schema.rb` 后迁移到专用数据表。
4. 实现原生税务页面（复用 TS 引擎）。
5. 同步新档案到旧 AI 报税清单（D9）。
6. 扩展规则包：州税（例如加州）、QBI 计算，以及其他国家（加拿大、英国等）。每次扩展都必须先核实官方来源并编写独立参考用例。

## 12. 您的验收清单（手动）

请登录 Development（`http://localhost:3000` 或 BillieWeather Dev.app），使用合成账户：
1. **侧边栏与功能库**：设置 › 功能库中「税务」分类有 6 项，默认关闭；逐个开启后，侧边栏出现独立的「税务」分组（分组 / 平铺两种显示都检查）。AI Insight 仍在「总览与智能分析」中。
2. **与 AI Insight 相互独立**：在功能库中隐藏 AI Insight，税务页面仍可用；AI Insight 页面中没有税务工作区。
3. **自然语言建档**：在税务概览输入 "I live in the US, salary $85,000, and my freelance side gig made $20k net. Married filing jointly, 2 kids."，应出现「确认这些事实」卡片；勾选后添加。再试一句中文，例如「我在美国上班，年薪30万，另外有自由职业收入」。
4. **税务档案**：检查状态与来源标签；把某项设为「我不知道」；切换年度；在「业务与资产」中新增一个企业主体；在「历史」中查看版本记录。
5. **税务概览**：缺少申报身份时显示「不完整 / 未知」；补全后显示估算值、已缴、待缴、每月预留额；「义务」页显示 4 个预缴日期。
6. **税务规划**：查看计算步骤与官方来源链接；在「情景」中加入「业务购置（设备）5000」，查看税额变化与现金影响。
7. **报税准备**：导入示例 CSV 后，在「收入与支出」中确认几笔分类，再修改其中一笔交易，确认它变为「已变化」；在「文件」中标记已收到；在「审核与导出」中下载 JSON 和 CSV。
8. **税务顾问**：添加顾问（显示「未核实」）；不勾选同意时无法授权；授权后下载数据包，确认只包含所选范围；撤销后无法再下载。
9. **税务申报**：「直接电子申报」为禁用状态；预览带水印；记录一次申报，确认号只显示后 4 位。
10. **数据保存**：刷新页面并重新登录后，数据仍在；两个标签页同时编辑时，较旧的那个提交会被拒绝。
11. **跨平台**：Dev.app 功能库中，6 个税务模块显示「尚未在应用中提供 / 在网站打开」。
12. **隐私与权限**：用第二个账户确认看不到第一个账户的税务数据。

## 13. 恢复与续作说明
- 进度与决策：`docs/progress/TAX_DEPARTMENT.md`；架构：`docs/architecture/tax-department.md`。
- 验证命令：
  - `bin/rails test test/services/tax test/integration/finance_tax_department_test.rb`
  - `cd clients/universal && npx vitest run ../../packages/tax-knowledge`
- 本会话的文件占用已在结束时释放；续作前请重新 `ops/main-commit.sh claim`。
