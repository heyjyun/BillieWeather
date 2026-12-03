# BillieWeather Tax Intelligence 2.0 — 执行报告

执行时间：2026-12-03 05:51（计划）/ 实际约 06:26 起 — 16:1x（America/Chicago），无人值守自主执行，期间多次因账号用量重置而中断并由 launchd 定时任务自动恢复
执行会话：Claude Code（账号 2），提交标签 `claude-3de05676`
相关提交（均在 `main`）：`5380af75`（置信度展示修复）、`221f7172`（税务申报 Tax Filing）、`b69e46b1`（税务顾问 Tax Advisor + 清理遗留“即将推出”代码）、`4957fd59`（本报告所记录工作的进度日志更新）

---

## 1. 总体完成情况

| 分类 | 状态 |
| --- | --- |
| 已实现（IMPLEMENTED） | 修复一处真实的置信度展示缺陷；税务申报（Tax Filing）从“即将推出”占位页改为真实的准备度→导出→结果记录流程；税务顾问（Tax Advisor）从占位页改为诚实的外部目录链接 + 个人顾问联系人列表；清理两处遗留的“即将推出”死代码 |
| 已测试（TESTED） | `test/services/tax/*` 与 `test/integration/finance_tax_department_test.rb` 共 74 项全部通过；`billie_tax` 语言完整性测试（6 种语言）通过；详见第 5 节 |
| 已部署（DEPLOYED） | 已提交到 `main`；Development 的自动构建管线在本次工作结束时正卡在另一会话（`claude-583ee38e`，Financial Data Hub）尚未提交修复的无关 TypeScript 错误上（该会话已重新认领相关文件并在修复中）。**本次工作尚未确认已出现在 Development 的 Web :3000 / Dev.app 上**，见第 7 节 |
| 已线上验证（LIVE VERIFIED） | 无——Development 部署本身被阻塞，未能验证；界面验收留给您手动完成（第 12 节） |
| 需要您处理（BLOCKED BY OWNER ACTION） | 见第 9 节 |

一句话总结：今天的任务是把已有、功能完整的税务部门（2026-12-02 已建成）升级为您新发的 16 节规格书 "Tax Intelligence 2.0"。遵照 CLAUDE.md「保留并改进现有架构，而不是不必要地重建」，没有重建任何已有功能；审计确认规格书描述的 6 个分类错误中只有 1 个是真实存在的（置信度百分比造假精度），已修复；两个仍处于占位阶段的模块（税务顾问、税务申报）按照「诚实优先于炫技」的原则做了有边界的真实实现；规格书中安全敏感度更高的部分（顾问访问授权/撤销、原生 App 对等实现、完整竞品调研文档、侧边栏滚动问题的真人截图验证）本次未做或未完全做，均在第 8 节如实列出，不作为已完成上报。

## 2. 已完成的工作

### 2.1 审计（第 2 节要求）优先于重建

- 读取 `docs/architecture/tax-department.md`、`docs/progress/TAX_DEPARTMENT.md`、`docs/research/tax-competitive-matrix.md`、`docs/research/tax-official-rules.md`，确认税务部门（概览/档案/规划/准备/顾问/申报六个模块）已在 2026-12-02 由另一会话建成：确定性 BAIE System 0-3 引擎、带官方来源的版本化规则包、自然语言优先的档案建档与溯源、专用的带哈希链的工作区数据表、概览/档案/规划/准备四个模块已完整可用并通过测试（492 项 Rails 测试 + 2195 项前端测试）。**没有重建这些功能**。

### 2.2 六个指定分类错误的逐项审计（有文件行号依据，而非凭描述猜测）

| 编号 | 规格书描述的问题 | 审计结论 |
| --- | --- | --- |
| 1 | HOA（业主协会）缴费被误判为州/地方税 | 无此证据——代码中根本不存在 HOA / 业主协会相关分类 |
| 2 | 不同交易反复出现相同的 70% 置信度 | **属实，已修复**：`Tax::TransactionMapping` 中 `CONFIDENCE = {category: 0.7, root: 0.6, kind: 0.4}` 是固定常量，展示为具体百分比，造成虚假精度感。已改为定性档位（已学习 / 已匹配 / 较弱），贯穿后端服务、Rails 视图、客户端 API、TypeScript 类型、原生 React 视图及全部 6 种语言 |
| 3 | 工资代发（payroll deposit）被当作完整的应税工资信息处理 | 无此证据，且相反：`wages_deposit` 分类明确标注仅供「参考/核对」，`Tax::Readiness` 要求必须有独立的工资单（W-2）文件才计入工资收入 |
| 4 | 个人/业务混合支出处理不当 | 已有 `mixed_use` 分类 + 显式 `business_pct`（0–100，无静默默认值），处理方式正确 |
| 5 | 收入/扣除重复识别 | `Tax::Ledger` 按交易 ID 对税款缴纳与手动付款去重；映射以交易 ID 唯一键存储，带指纹失效机制 |
| 6 | 多币种转换问题 | `Tax::Ledger` 刻意**排除**外币交易，不做静默换算，并报告被排除的笔数——这是保守处理，不是缺陷 |

### 2.3 税务申报（Tax Filing）—— 从占位页改为真实流程（提交 `221f7172`）

- 新增 `Tax::Filing`（`record!` / `current` / `step`），复用工作区早已预留但为空的 `filings` 集合，**无需新建数据表迁移**。
- 复用已有、已测试的 `Tax::Readiness`（准备度检查）与 `Tax::Workpaper`（带水印的 JSON/CSV 导出），未重建。
- 真实页面：准备度 → 导出工作底稿 → 记录实际的申报方式/状态/申报日期/确认号/最终税额/实缴金额/退税金额/备注。
- BillieWeather 本身**不**代为申报、缴税或向税务机关提交任何内容——全部为用户自行记录。

### 2.4 税务顾问（Tax Advisor）—— 从占位页改为有边界的真实实现（提交 `b69e46b1`）

- 新增 `Tax::Advisor`，复用工作区早已预留但为空的 `advisors` 集合，**无需新建数据表迁移**。
- 诚实的外部目录链接（均为公开官方页面，逐一核实有效性）：
  - IRS 联邦报税代理人目录（`irs.treasury.gov/rpo/rpo.jsf`）
  - QuickBooks 税务顾问查找（`quickbooks.intuit.com/find-a-tax-advisor/`）
  - 提示用户自行搜索所在州的会计委员会以核实 CPA 执照（不编造具体州的链接）
- 个人「我的顾问」私密联系人列表（姓名、事务所、联系方式、备注），仅本人可见，BillieWeather 不与顾问共享任何记录。
- **刻意未实现**：规格书要求的「邀请 CPA 并授予限定范围、可撤销的访问权限」协作功能。工作区虽已预留 `grants` / `reviews` 集合（2026-12-02 曾原型化后被移除），但这是一项真正的访问控制功能，涉及安全边界，不适合在今天多次中断的会话里仓促实现。这是一个**明确声明的范围决定**，不是被忽略的遗漏。
- 未启用任何付费地理位置/目录 API：研究确认 Google Places 收费、OSM Nominatim 禁止批量/系统性调用，没有可用的免费方案，因此没有造假的「实时搜索」。

### 2.5 顺手发现并修复的两处遗留问题

- 共享的 `coming_soon.html.erb` 视图与 `TaxWorkspaceContext::COMING_SOON` 机制在税务顾问/申报都变为真实功能后已无任何调用方，属于死代码，予以删除（含税务页头部中已不可达的分支）。
- 税务概览页「后续操作」区域的顾问/申报链接上仍硬编码显示「即将推出」徽章——这是上次构建税务申报时遗漏未清理的，本次一并修复。

## 3. 本次未完成、如实披露的事项（不计入“已完成”）

1. **原生 App（macOS / Windows，Tauri）对等实现**：网站端两个新流程均已建成，但 `clients/universal` 中的原生税务页面仍对税务申报/顾问显示旧的“即将推出”占位页。规格书要求 Web/macOS/Windows 三端一致，这是明确的、已披露的缺口。
2. **竞品调研补充文档**：规格书要求补充 FreeTaxUSA、Keeper Tax、H&R Block、QuickBooks ProAdvisor 项目、IRS/各州代理人目录的调研。本次通过网络搜索做了针对性调研（用于决定顾问目录链接、确认无可用免费地理 API），但**没有**像 2026-12-02 的 `docs/research/tax-competitive-matrix.md` 那样写成正式文档。
3. **侧边栏滚动缺陷（规格 4.2 节）**：规格书描述「报税准备/顾问/申报被 Settings 遮挡」。通过阅读 `public/billie.css` 中 `.bw-module-nav` / `.bw-business-nav` / `.bw-system-nav` 的 CSS 规则，发现宽屏下采用 CSS Grid（`grid-template-rows: auto auto minmax(0,1fr) auto auto`），模块列表的滚动区域与固定在下方一行的 Settings 是各自独立的网格行，不应重现规格书描述的问题。**本次没有用真实浏览器截图复验**（此 checkout 中没有现成的 Playwright，且发现问题时共享的 Dev 构建管线正卡在另一会话的无关故障上）。这是一个基于代码阅读的结论，不是经过测试确认的结论。
4. **共享设计系统的其余部分**（12 列网格、间距令牌、常驻自然语言命令框高度等）：本次未逐项核对，建成的两个页面复用了已有的 `finance/tax/_header` 与现有 CSS 类，视觉一致性未做额外验收。

## 4. 测试

| 套件 | 结果 |
| --- | --- |
| `test/services/tax/filing_test.rb`（新增，4 项） | 全部通过 |
| `test/services/tax/advisor_test.rb`（新增，4 项） | 全部通过 |
| `test/services/tax/assistant_test.rb` | 通过（更新了申报/顾问问答的预期内容，因行为确实改变） |
| `test/integration/finance_tax_department_test.rb` | 通过（把原先合并的“顾问+申报均为占位页”测试拆分为一个顾问真实流程测试 + 一个申报真实流程测试） |
| `test/services/tax/` 全量 + 集成测试 | 共 74 项，0 项失败；1 项报错（`feedback_reports` 表不存在）是另一会话未提交迁移导致本地共享测试库状态不一致，与本次改动无关 |
| `test/i18n/locale_completeness_test.rb` | `billie_tax`（6 种语言）通过；另有 3 项与本次无关的既有失败（feedback / modules / receivables 的 zh-CN） |
| `standardrb`（本次新增/修改的全部文件） | 仅在本次未改动的既有代码行上有既有风格告警，本次新增代码本身无告警 |

## 5. 部署状态

- 已提交到 `main`：`5380af75`、`221f7172`、`b69e46b1`、`4957fd59`。
- Development 按提交钩子自动构建，但本次工作结束时，构建管线正卡在另一会话（Financial Data Hub，`claude-583ee38e`）一个无关提交（`a6cf610e`）在 `clients/universal/src/App.tsx` 中引入的 TypeScript 类型错误上（`beforeBuildCommand npm run build` 失败，整条流水线——包括 Web :3000 的部署——随之受阻）。该会话已重新认领 `App.tsx` 等相关文件，看起来正在修复中；本次**没有**代为修改他人未提交/已认领的文件。
- 因此：本次工作**已测试、已提交，但尚未确认已部署并在 Development 上可见**。管线一旦恢复，会自动把已提交的内容构建上线，无需额外操作。
- Production：未触碰，本次未收到明确的生产发布授权。

## 6. 需要您处理或决定的事项

1. **Development 部署确认**：请在构建管线恢复后，自行确认 `main` HEAD（`4957fd59` 之后）已部署到 Development，并按第 7 节清单验收税务申报与税务顾问两个新页面。
2. **税务顾问的协作/授权功能**：本次刻意未实现「邀请 CPA 并授予限定范围、可撤销的访问权限」。如需实现，建议作为独立任务，先做安全设计评审。
3. **原生 App 对等实现**：是否需要为税务申报/顾问实现原生页面（可复用网站端的 `Tax::Filing` / `Tax::Advisor` 服务与数据结构）。
4. **竞品调研补充文档**：是否需要把 FreeTaxUSA / Keeper Tax / H&R Block / QuickBooks ProAdvisor / IRS 代理人目录的调研整理成正式文档。
5. **侧边栏滚动问题**：建议您本人用浏览器实际核验一次（第 3.3 条的结论仅来自代码阅读）。

## 7. 您的验收清单（手动）

构建管线恢复、Development 更新到 `4957fd59` 之后，请登录 Development（`http://localhost:3000` 或 BillieWeather Dev.app）：

1. **置信度展示**：在「报税准备 › 审核与导出」中查看交易建议分类，应显示「已学习 / 已匹配 / 较弱」等定性档位，不应再出现具体百分比数字。
2. **税务申报**：进入「税务申报」页，应显示真实的准备度/步骤提示（不再是“即将推出”），可以导出 JSON/CSV 工作底稿，可以填写并保存一条申报记录（方式、状态、日期、确认号、金额、备注），刷新后记录仍在。
3. **税务顾问**：进入「税务顾问」页，应显示三个外部目录链接（IRS、QuickBooks、州会计委员会提示）及一个可以添加/删除联系人的「我的顾问」列表，不应再出现“即将推出”徽章或任何邀请/授权表单。
4. **税务概览**：「后续操作」区域的顾问/申报按钮不应再带“即将推出”徽章。
5. **多语言**：切换到简体中文/繁体中文/日文/韩文/西班牙文，确认上述三处文案均已翻译，无缺失键报错。
6. **隐私**：用第二个账户确认看不到第一个账户保存的顾问联系人或申报记录。

## 8. 续作说明

- 本会话涉及的文件占用已在每次提交后释放；续作前请重新 `ops/main-commit.sh claim`。
- 进度与决策详情：`docs/progress/TAX_DEPARTMENT.md`「Tax Intelligence 2.0」一节。
- 验证命令：`bin/rails test test/services/tax/ test/integration/finance_tax_department_test.rb test/i18n/locale_completeness_test.rb`。
