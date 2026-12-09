# 金融 NLP V2 第三阶段与 OCR 产品集成战役：综合报告

战役负责人 `claude-852f5f73`（Opus），2026-12-08 15:50 至 23:20（CST）。登记表：`docs/progress/NLP_V2_PHASE3_CAMPAIGN.md`、
`docs/progress/OCR_PRODUCT_INTEGRATION_CAMPAIGN.md`；需求原文（压缩版）：`docs/progress/NLP_OCR_PHASE3_OWNER_BRIEF.md`。
实时执行状态（不依赖对话）：`python3 -I ops/campaign-status.py`。

状态用语：已实现＝代码已提交；已验证＝测试通过；已集成＝真实产品调用方存在；已部署（Development）＝`ops/dev-update.sh status` 显示该提交；
本报告中的所有准确率数字均为**合成数据**，除非另有说明。没有任何真实用户数据结果。

## 1. 执行摘要

- 在 `main` 上完成约 34 个提交，全部通过文件声明（claims）机制，未建分支，未建 worktree，未推送（推送由 Performance 发布会话在所有者授权下完成，见第 13 节）。
- 发布回归（由 Performance 会话对发布候选 `9127f5ea` 运行，包含本战役截至 `feb5d36c` 的全部代码，仅排除 Task 01）**通过**：Rails 3929 测试 0 失败 0 错误 3 跳过；Identity 249 通过 1 跳过；ops 199；Vitest 4496 通过 0 失败 16 跳过；tsc 0 错误；cargo 73 通过。审计文件 `~/BillieWeather-Releases/audit/9127f5eaf036…/regression.json`，负责人已亲自核对。
- Development 已部署最新提交 `12fb8ea1`（build 1700，Dev.app 内嵌该提交，:3000 与 :8100 均返回 200，最近无失败）。
- 新的会计语义、个人分类、L4 等功能全部在默认关闭的开关之后；默认开启并改变行为的只有：词库 2026.12.10/11、学习证据保护、上传限流、收据匹配候选列表（见第 6 节表格）。
- 独立的 Opus 高风险审查发现 3 个重要缺陷，均已修复并补回归测试（第 10 节）。
- 未完成且需要所有者决定的事项集中在第 17 节；其余工作均可继续。

## 2. 已完成的 NLP 能力

| 能力 | 提交 | 状态 |
|---|---|---|
| 商户名与普通词汇碰撞检测（ENABLE 公共领域词表 172,727 词，加约 650 条人工整理的账单词、街道、短语与中日韩常用词），纳入 vitest，新碰撞即失败；带理由的白名单 | c5c40dd1 | 已验证 |
| 新词库字段 `x`（仅整词匹配），60 个别名改为 `x`，15 个普通词品牌改为弱匹配 `w`；词库 2026.12.10 | c5c40dd1 | 已验证、默认生效 |
| 独立区域评测集（10 个区域/类别，开发集 285 条，新封存保留集 296 条，sha256 已记录），由未接触词库的代理编写 | a9450ab8 | 已验证 |
| 依据区域开发集错误修复的通用原因（加油站子品牌、药妆、宽带误判为手机、法律形式 SPA、日韩繁中卡扣款措辞、费用冲回规则等）；词库 2026.12.11 | 0b5a5c40, c4853d26 | 已验证、默认生效 |
| 评测框架：数据来源标签（合成/公开/模拟模型/真实，混合聚合会抛错）、校准（可靠性分箱、ECE/MCE/Brier、高置信错误）、错误原因、报表影响、区域细分、性能 | ce05ab96 | 已实现，仅合成数据验证 |
| 修复：模拟 L4 系统混入真实数据评测报告（59b95049 引入） | 37599680 | 已验证 |

## 3. 已完成的 OCR 能力

| 能力 | 提交 | 集成情况 |
|---|---|---|
| B1 对账单导入优先使用 docintel（H1/H3）：列与借贷识别、余额链证明、多页、日月顺序歧义时询问而不猜测、无法证明时回退旧读取器并记录原因 | 6eceb4be | 已集成（Statements Import 真实调用方），**仅 Development 构建** |
| B4 收据次要字段（小计、税、小费、折扣、单据号、明细），仅当读取置信度 ≥0.8 且算术闭合（按币种最小单位，零小数币种精确）时提示 | 8bf6c6be, 4f5fc660 | 已集成，仅 Development 构建 |
| B6 收据与交易匹配：复用 `matchReceipt`，带理由的排序候选，确认/拒绝/撤销/重新考虑，同用户同账户范围、失败即关闭，歧义不预选 | 550aba55 | 已集成，**所有构建**（在原有重复对话框内，不新增账本写入） |
| E 隐私：保留策略开关、管理员迁移包可不含 `ocr_text`、按账户与按地址限流、本地 SQLite 隔离核查 | 8ce1014b | 见第 9 节 |
| H 原生 ONNX 调研备忘录 | b4475117 | 文档；建议保持 WASM + Apple Vision |
| Vision worker 测试竞态修复 | a3607878 | 已验证 |

## 4. 财务会计架构变更（ADR-009）

设计：`docs/architecture/nlp-v2/ADR-009-accounting-semantics-v3.md`（5ee08ecb，Opus）。关键结论：交易 `kind` 是唯一的总额契约；“无法确定”的资金以默认类别 `transfers.unresolved`（kind 为 transfer，不计入收支，无需迁移，方案 K1）表示；贷款本息拆分复用既有 LoanPayments/RepaymentSplit。

已实现（全部开关默认关闭，生产环境忽略环境变量覆盖，无迁移，无新 kind）：
- SEM-0 开关文件 `packages/finance-core/schema/semantics-v3.json`（11 个开关）与 Ruby/TS 加载器；SEM-1 AccountContext；SEM-2 九种语义复核原因；SEM-4 P2P 入账改为未分类及扫描保护；SEM-5 贷款账户上的还款标签；SEM-8 贷款到账仅观察（446c7154）。
- SEM-3 语义复核页面（关闭时 404）；SEM-6 只读贷款拆分预览（缺少利率时报告不完整，绝不按 0 利息）；SEM-7 报销 `refund_of` 链接建议，确认/拒绝/解除均审计、解除按审计精确还原且行已变化时拒绝（95391cf7，审查修复 2ce0a7d6）。
- 开关关闭时的逐字节等价测试覆盖分类用例、优先级夹具与 1410 个引擎用例（两种语言）。

## 5. 个人分类与学习（ADR-010）

设计：`docs/architecture/nlp-v2/ADR-010-personal-classification.md`。优先级：第 0 层不变量（锁定、确认链接、贷款记录、符号）> 锁定行 > 显式个人规则 > 学习偏好 > 确定性语义 > 全局词库 > 区域术语 > AI 建议（仅提案）。学习偏好只能在下层给出的 kind 类别内改变类别。复用 BAIE 的 `Finance::Knowledge`，不新建第二个存储。

已实现：解析器与 kind 类别保护（影子模式，Ruby/TS 共用 16 个夹具，d4af1d6c）；影子钩子接入重新分类扫描，规则批量应用可整体撤销且排除锁定/确认行，解释字段（583d0908）；修复学习存储会把未确认行当作证据的缺口（cb7bb803，现在只接受用户锁定或仍未分类的行）。
未完成：PCI-6 个人规则表（需迁移，排在 Task 01 之后）及其后续 PCI-7..10；规则编辑界面；导入时的影子检查需在 `statement_importer.rb` 加一行（Task 01 领域，已记录补丁）。

## 6. 实际产品集成状态

| 功能 | 真实调用方 | 默认 | 可见范围 |
|---|---|---|---|
| 词库 2026.12.10/11 | 两种分类器 | 开 | 所有 |
| 学习证据保护 | `Knowledge.review` | 开 | 所有 |
| 上传限流（每账户 30/分钟，每地址 60/分钟） | 收据与对账单上传 | 开 | 所有 |
| 收据匹配候选 | `Receipt.tsx` 重复对话框 | 开 | 所有 |
| 对账单 docintel | `universalImport.ts` | 仅 Development | Dev |
| 收据次要字段 | `Receipt.tsx` | 仅 Development | Dev |
| 语义 V3（SEM-1..8） | 分类器、复核页面 | 关 | - |
| 个人分类影子/撤销 | 扫描、规则批量 | 关 | - |
| L4 | Categories “AI 建议” 预览/应用（c30c0f2a, 84f296ba, 6ccc813e, 1d83c51a） | 关；生产还需第二个批准开关 | - |
| OCR 文本保留/迁移包开关 | `receipt_ingestion.rb`、迁移目录 | 保持现状 | - |

## 7. 改进前后的准确率与性能（全部为合成数据）

- 区域保留集（封存，只在每次词库变更后运行一次，仅数字）：85.5% → 86.8%，错误自动归类 3.4% 不变；英国最弱（66.7%，错误 22.2%）。
- 区域开发集：89.5% → 97.5%（大部分为样本内收益，不应作为泛化证据）。
- 原开发集 99.7% → 99.5%（一例标签不接受新的正确答案 `health.pharmacy`，未改标签）；验证集 96.1% 不变。
- 旧关键词分类器基线：开发集 30.5%，保留集 25.0%。
- OCR（合成夹具，测的是 docintel 而非 OCR 引擎）：完美文本下收据总额 100%、余额链证明 84.6%、错误证明 0；3% 数字损坏下总额 76.2%、余额链 0%。
- 前端包体积（500ae6a3 `sideEffects:false`，88c984c5 重建）：Overview 371,498 → 297,397 字节（不修复将为 707,833）；其余包下降 1-3%。
- 原生 ONNX（H9 复测）：单线程用时为 WASM 的 0.51 倍、三线程 0.24 倍，但峰值内存高 45-51%；Vision 约 255 ms，因此暂不替换。

## 8. 真实与合成评测

没有真实数据、公开真实文档或真实模型调用的结果。L4 的全部验证都是**模拟**提供方。需要的真实数据清单见 `tools/nlp-real-eval/RESULTS.md` 与 `tools/nlp-bench/REAL-DATA.md`（所有者标注交易、经脱敏的对账单与收据图像、真实收据-账本配对、目标设备上的真实 OCR 运行）。

## 9. 安全与隐私

- avo 3.33.4 → 3.35.6，修复 GHSA-h5r8-hvhq-8hxp（高危存储型 XSS，14c2d1c5）；bundler-audit 无漏洞；npm（client）0；cargo-audit 0 漏洞 7 警告（均为传递依赖，glib 0.18.5 仅 Linux）。
- OCR 文本：日志早已过滤（84f9e5aa）；新增 `BILLIE_OCR_TEXT_RETENTION=keep|structured_only`（默认 keep）、`BILLIE_TRANSFER_RECEIPT_OCR_TEXT=0`（默认仍导出，因 Dev/Prod 迁移依赖）；本地 SQLite 无 OCR 文本列，按账户分库，Dev/Stable 数据目录分离，Android `allowBackup=false`。
- 加密与回填仅形成计划（`docs/architecture/ocr/OCR_TEXT_PROTECTION_PLAN.md` 第 4 节），未实施。
- Swift：`BillieVisionOCR.swift` 类型检查通过（2 个弃用警告）；无 Xcode.app，无法完整构建；无 Gradle/Android SDK/Java，Kotlin 未测试。

## 10. 测试结果与未解决的失败

- 发布回归（9127f5ea）：见第 1 节，全部通过，本次运行无偶发失败。
- 上一阶段的 4 个失败：2 个 Rails（GitSyncGuard 需要 git 元数据）为确认的环境原因，已在 45ede4ab 修正跳过条件；2 个 Vitest 在克隆 node_modules 的导出中无法复现，属于“疑似环境原因”（推测为符号链接 node_modules，未证实）。Performance 会话“分页修复”的推测被证伪。
- 本战役引入并已修复的缺陷：8bf6c6be 导致 Development 构建失败（测试文件导入 vitest，4f5fc660 修复）；0b5a5c40 使 categoryHierarchy 测试失败（夹具商户受新弱词影响，属预期行为，feb5d36c 更换夹具，断言未改）。
- 高风险审查（0426acd7）三个重要缺陷：报销链接的过期拒绝覆盖已确认链接、跨币种报销、L4 多批次只撤销第一批——均已修复（2ce0a7d6, 6ccc813e）。
- 偶发：devServerSync 文件监听（Performance 会话 4fb57d0b 修复）；vision_worker 竞态（a3607878 修复）；修复后的 vision_worker 在构建后首次运行仍失败 1 次（未记录是哪个测试），**未解决**，疑为冷启动问题。

## 11. 模型与代理分配

Opus（中等）：负责人；会计语义与个人分类架构（-sem）；独立高风险审查（-review）。Sonnet：协调（-coord）、回归调查（-regress）、B1（-ocrb1）、隐私（-priv）、碰撞检测（-lex）、avo（-avo）、语义实现（-semimpl）、个人分类（-pci）、L4（-l4）、评测（-eval）、B4/B6（-rcpt）、区域评测集（-regional，独立）、词库修复（-lex2）、ONNX 备忘录（-onnx）、包体积（-bundles）、最终门（-gate）、Vision 测试（-vision）。Haiku：依赖审计（-deps）、categories.js 重建（-bundle）。约 17:00 所有代理同时触达 5 小时用量上限，17:30 重置后从中断处恢复，未丢失工作。

## 12. 跨战役冲突与解决

- Task 01：持有 `db/schema.rb` 与迁移；本战役所有需要迁移的事项（PCI-6、收据链接表、B5 学习存储）排在其后。`statement_importer.rb` 未修改。`Ledger#apply_ai_categories` 新增可选的逐行字段（附加式）。
- FIE V2/BAIE：L4 新调用点 13b、`ai/router.rb` 可选参数、`Knowledge.review` 保护均在 `docs/handoff/nlp-v2/COORDINATION.md` 记录。
- Performance 发布：其候选曾因前端包过期而预检失败，根因为本战役的词库进入 Web 包，已修复；其候选切点按本战役要求避开了 0b5a5c40..88c984c5 的失败区间。

## 13. Git 与同步状态

- 本战役未推送。Performance 会话在所有者授权下推送了 f3031b84、发布记录合并 b096d476 和 9cbfbc2c（`origin/main` = 9cbfbc2c）。
- 本地 `main` 比 `origin/main` 多 2 个提交（a3607878、12fb8ea1），加上本报告提交为 3 个，均为本战役的测试/工具/文档。推送需所有者指示。
- 机密扫描：未安装 gitleaks；最近 60 个提交的模式扫描未发现机密。大于 5 MB 的文件仅两份 CJK 字体。

## 14. Development 部署状态

已部署 `12fb8ea1`（build 1700），Dev.app 内嵌该提交，Web :3000 与 identity :8100 返回 200，最近无失败（`ops/dev-update.sh status`，23:16）。本报告提交后会自动再次更新。尚未做桌面 GUI 验收。

## 15. Production 与 Stable 发布就绪性

- Production 候选 `9127f5ea`（Performance 会话所有）包含本战役截至 feb5d36c 的全部代码（不含 a3607878 测试修复），回归、预检、备份、演练均由该会话报告通过；是否已部署**由该会话确认，本报告不声称已上线**。
- Stable：未构建、未安装（无所有者指示）。

## 16. 剩余技术债

UK 词库弱项；京东 等中文别名在街道名中的子串误匹配；4 个 Web 包体积仍大（2.5-8 MB）；CSV/表格导入尚未传递 AccountContext；Ruby 侧收据匹配器缺少范围、理由与撤销；收据匹配决定仅在会话内；`devServerSync` 与 vision_worker 首次运行偶发；Rust 7 个依赖警告；Swift 两处弃用 API；Kotlin 无法在本机测试；客户端 API 分类端点未接 L4；TS 侧解释缺少 `skipped`。

## 17. 需要所有者授权的决定

| ID | 需要批准的内容 | 原因 | 可选方案 | 建议 | 后果 | 其他工作可否继续 |
|---|---|---|---|---|---|---|
| OD-V3-K | “无法确定”资金的表示 | 涉及总额契约 | K1 默认类别 / K2 新 kind（需迁移） | 现在 K1，K2 与 Task 01 一起 | K1 无迁移、可回退 | 可以 |
| OD-S1 | 拆分已确认的导入贷款还款 | 改变历史支出与负债余额 | 不拆 / 仅预览 / 用户逐笔确认后拆分 | 先只读预览，按人确认 | 历史总额变化 | 可以 |
| OD-S2 | 退税处理 | 影响税务报表 | 冲减税费 / 独立 `income.tax_refund` | 有匹配付款时冲减，否则独立类别 | 需税务工作区同意 | 可以 |
| OD-S3 | 报销 | 影响收支 | 冲减原费用 / 收入下独立类别 | 仅人工确认的链接冲减（已实现，开关关） | 开启后改变类别总额 | 可以 |
| OD-S4 | ATM 与现金存款 | 影响支出 | 无现金账户时 ATM 计支出、存款进 unresolved | 同左 | 存款不再计收入 | 可以 |
| OD-S5 | 支票/储蓄账户上的 “payment received” | 改变与 Task 01 共享的 kind 推断 | 维持 / 无证据时 unresolved | 与 Task 01 协商后改 | 共享契约变化 | 可以 |
| OD-S6/S7/S8 | 未验证入账、P2P 双向、贷款到账 | 影响收入 | 进 unresolved / 维持 | S6 进 unresolved；S7 第二阶段待个人对手方规则；S8 视为转账，负债仅在用户关联贷款账户时增加 | 收入减少 | 可以 |
| OD-V3-H | 历史数据重归类 | 改写历史 | 不做 / 每人自愿预览-应用-撤销 | 自愿且可撤销 | - | 可以 |
| OD-C1 / PCI-6 | 个人规则表迁移（Dev 与 Prod） | 新表 | 现在 / Task 01 之后 | Task 01 迁移落地后 | 解锁 PCI-7..10 | 可以 |
| OD-C2 | 对旧商户规则强制 kind 类别保护 | 改变现有规则效果 | 维持 / 一个影子周期后强制 | 影子周期后 | 少数规则不再跨类 | 可以 |
| OD-L4-1 | 在 Development 开启 L4 并接受付费调用 | 付费与数据外发 | 保持关闭 / 小规模试用 | 保持关闭，直到真实数据显示足够多未知商户 | 无 | 可以 |
| D-4 系列 | OCR 文本：Production 改为 `structured_only`、迁移包不含 `ocr_text`、卡号/邮箱脱敏、加密回填、保留期与删列 | 涉及现有用户数据 | 见保护计划第 4 节 | 先 Dev 试用 structured_only，再关闭迁移包导出，旧文本按保留期清理后可免加密 | 不可逆部分需批准 | 可以 |
| B6-mig | 收据-交易链接持久化表 | 新表 | 现在 / Task 01 之后 | Task 01 之后 | 决定可跨会话保留 | 可以 |
| D-8 | 原生 ONNX 的 Dev 原型 | 原生依赖与签名 | 不做 / Dev 原型 | 暂不做；如做，用复用 vision_process 的受监督工作进程 | 体积约 45 MB/架构 | 可以 |
| D-2 / OD-5 | 真实或经同意的数据 | 隐私 | 不提供 / 本地脱敏评测 | 提供少量经同意的本地数据 | 才能得到真实准确率与 L4 价值 | 可以 |
| 扩大 B4/B1 | 将收据次要字段与对账单 docintel 从 Dev 扩大到 Stable/Web | 用户可见行为 | 保持 Dev / 扩大 | GUI 验收后扩大 | - | 可以 |
| 推送 | 推送 a3607878、12fb8ea1 及本报告 | 推送策略 | - | 下次发布时一起推送 | - | 可以 |
| 清理 | 移除 `../BillieWeather-ocr-h1` worktree 与 `ocr-h3-h10`、`ocr-stage-h1/h2` 分支（D-18） | 删除操作 | - | 已全部合并，可删除 | - | 可以 |

## 18. 是否可以安全关闭本对话

可以。本战役没有运行中的代理或进程，没有持有文件声明，临时数据已删除；所有状态在 Git 中的登记表和 `~/.billieweather-dev/campaigns/claude-852f5f73/` 中。`ops/campaign-status.py` 的 launchd 心跳每 300 秒运行一次；如不再需要，可执行 `python3 -I ops/campaign-status.py uninstall-agent`。

## 19. 精确的重启检查点

1. `python3 -I ops/campaign-status.py`（实际执行状态）；`ops/main-commit.sh claims`；`git log --oneline -20`；`ops/dev-update.sh status`。
2. 阅读本报告第 16-17 节与两个登记表末尾的“会话 1 结束状态”。
3. 下一步（无需所有者批准）：PCI 导入时影子检查（需与 Task 01 协调 `statement_importer.rb`）；CSV 路径传递 AccountContext；Ruby 收据匹配器补范围/理由；UK 词库；京东 子串规则；vision_worker 冷启动偶发；TS 解释的 `skipped`。
4. Task 01 迁移落地后：PCI-6 规则表、收据链接表、B5 学习存储（附加式迁移，先声明 `db/schema.rb` 与 SQLite 迁移目录）。
5. 永远不要：读取 `tools/nlp-bench/corpus/heldout.jsonl` 或 `corpus/regional/regional-heldout*`（如果修改引擎或词库）；未经指示推送或部署；写入未测量的真实数据结果。

## 20. 对下一次 Fable 战役的建议

目前不需要。剩余工作以集成、迁移排序和真实数据评测为主，Sonnet 足够；只有在获得真实数据并需要重新设计置信度校准或 L4 升级策略时，才值得考虑。
