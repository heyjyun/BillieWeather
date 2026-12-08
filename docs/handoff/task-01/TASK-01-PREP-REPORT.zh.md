# Task 01 准备阶段与性能收尾 — 综合报告(2026-12-08)

会话 `claude-1aaecdfc`(主编排先为 Haiku 4.5,后按用户指示切换为 Opus 5.5)。本报告只陈述已验证事实;未验证内容标注"未验证"。

## 1. 已完成的常规工程工作

| 项目 | 结果 | 提交 |
| --- | --- | --- |
| Git 身份 | 仓库级 `user.name/user.email` 设为项目身份 `heyjyun`;此前 24 个未推送提交用 `.mailmap` 归属,未改写历史 | bb2fd343 |
| 测试环境 | Redis(Homebrew)已安装;"Yarn 找不到"的原因是 Homebrew Node 26 不带 corepack,改用 `mise exec node@24.15.0 -- corepack yarn`(Yarn 4.2.2);Ruby 4.0.10 经 mise;每次测试用临时 PostgreSQL/Redis | PERFORMANCE-CLOSURE.md(4a1ed146) |
| 数据删除缺陷修复 | 删除数据时清理的是预测缓存 `finance/prophet/v1`,实际写入的是 `v2`,已删除用户的预测最长缓存 12 小时;改为共享常量并同时清理两版 | 29b6d862 |
| Statements 分页 | 服务端分页 25/50/100,SQL 计数 + LIMIT/OFFSET,`?statement=<id>` 定位到所在页,分配账户后返回原页并保留每页条数,六种语言,无 JS 可用,用户隔离 | 3d43043b、7ea6ec69 |
| Task 01 交接包 | 10 份文档(见第 8 节) | 99600d7f、19782318、9f325e0b、8dfd790f、ad4072ee、8430f29a、7f374566、f4f929cb 及本提交 |

## 2. 性能活动发布就绪度

- 代码:测试全绿(见第 4 节),基准无真实回退(第 4 节)。
- 管线审查:`BillieQueryPipeline` 只用未命名扩展协议语句,整批成功才写缓存,未发现返回错误数据的路径。本地 PgBouncer 1.26.1(transaction 模式)下管线正常、无回退。**这不是 Neon 的 pooler。**
- **发布前必须完成:** 在 Development(Neon `development` 分支,经 pooler)验证管线。本机没有 `.env.local`,无法验证 → **由所有者处理**。
- 小问题(不影响数据正确性,留给性能活动):`prepared_statements: false` 仅靠 URL 中的 `-pooler.` 子串识别(F5);`retention.rb` 在连接池上使用会话级 advisory lock(未复现)。

结论:在 Neon pooler 验证之前,**不建议发布到 Production**。

## 3. Statements 分页状态

已完成并验证:集成测试(分页 11 + HTML 大小 5,相关 96 项)全部通过;无头 Chromium 在 390×844、JS 开/关下验证了页数、深链接、分配账户、键盘顺序。L4:8 次往返、211 ms、HTML 110 KB(此前 17 MB)。
未验证:测试环境关闭 CSRF,令牌处理未在浏览器中覆盖。"设置 › 你的数据库"仍列出全部 statements(不在本页范围)。

## 4. 测试与基准结果

| 套件 | 结果 |
| --- | --- |
| Rails(非系统) | 3738 项,0 个真实失败(2 个失败来自运行时与分页未提交编辑重叠,7ea6ec69 后复测通过),3 跳过 |
| Rails 系统测试 | 64 项,1 个偶发错误(SidebarAppearanceTest,单独运行通过),2 跳过 |
| Universal(tsc + Vitest) | tsc 无错误;3815 通过,22 跳过,0 失败 |
| cargo | 73 通过 |
| Redis 相关测试 | 17 项,0 失败 |
| 一致性场景(新) | L1、L2 各 8 项通过(236 / 411 断言) |

注意:上表 Rails 数字来自 bb2fd343 加上他人未提交修改的工作区。

推送门槛(本会话在 `git archive` 干净导出上运行,新数据库):
- a3f229fd:非系统 3773 项,13 失败、1 错误、3 跳过;系统 64 项,0 失败、1 偶发错误(SidebarCustomizationTest,单独运行通过)、2 跳过。
- 原因 1(真实缺陷,本会话引入):`test/consistency` 的非事务并发场景提交了 61 条全局汇率表(`finance_fx_snapshots`),清理只删用户数据,后续依赖空汇率表的测试按随机种子失败。b9ea8ffa 已修复(只删本测试新增的汇率表,并删除无成员的默认团队);修复后全表行数为 0,受影响文件在 3 个种子下 49 项 0 失败。
- 原因 2(环境):`GitSyncGuardTest` 的 2 项需要 `.git`,导出目录没有;在正常检出中 5 项 0 失败。
- **b9ea8ffa 门槛结果(干净导出,新数据库):非系统 3782 项、241837 断言,2 失败(仅上述 `GitSyncGuardTest` 环境项),0 错误,3 跳过。** 系统测试自 a3f229fd 起只有测试辅助文件变化,未重跑。

基准(本机与其他会话共享 CPU,负载 4–8,单次差异 15% 以内视为噪声;配对交替运行):
- 小账本:Transactions、Account edit、Overview 墙钟持平,往返次数下降(21→10、20→13、13→4);Reports、Reconciliation 在 main 更快。此前报告的 52→88 ms、93→153 ms 未复现。**无真实回退。**
- L4(100 万条):Categories、AI Insight、Tax 每页约 9–10 s,成本在 Ruby(3000–4500 万次分配)而非数据库。
- 计算器 L3:`AccountFacts` 175 ms,`Fx::LedgerValues#grouped` 362 ms;写入:导入 1000 行 CSV 需 69–103 条语句,删除每条 11 条语句、清除 19 条,无批量模式。

## 5. 已解决的环境问题

Redis 缺失、Yarn 不可用、Ruby 版本不对(均已解决)。本机 PgBouncer 已安装用于本地验证。

## 6. 剩余技术阻塞

1. Neon pooler 验证 — 缺少 Development 凭据(所有者)。
2. 本机 Development 未运行:`core.hooksPath` 未设置(提交触发器和 main-only 钩子都未生效),launchd 代理未加载,Dev.app 未安装,:3000/:8100 未启动(所有者)。
3. 本机没有 gcloud,无法部署 Production(由 billieweather-f9 确认)。

## 7. 需要原性能 Fable 代理处理的问题

**没有。** 未发现需要高级推理的性能问题。原来推迟的 `finance_data_versions` 设计并入 Task 01(升级队列 Q1)。剩余三项均为常规工作(见上文第 2 节及 FABLE-ESCALATION-QUEUE.md 末节)。

## 8. Task 01 准备状态

`docs/handoff/task-01/`:TASK-01-HANDOFF.md(入口)、REPOSITORY-AUDIT.md、FINANCIAL-MUTATION-INVENTORY.md、FINANCIAL-CALCULATION-INVENTORY.md、DATABASE-ARCHITECTURE-INVENTORY.md、STATEMENT-DATA-INVENTORY.md、CROSS-CAMPAIGN-DEPENDENCIES.md、BASELINE-BENCHMARKS.md、TEST-INFRASTRUCTURE.md、FABLE-ESCALATION-QUEUE.md,以及 PERFORMANCE-CLOSURE.md 和本报告。

对设计影响最大的已验证事实:
- 没有任何"该用户金额已变化"的可靠信号;29 条写入路径绕过回调和/或 `updated_at`。
- PostgreSQL 中没有触发器,`db/schema.rb` 也无法承载触发器。
- 余额有 7 个读取方、现金余额有 5 种判断、净值有 8 种实现,彼此差异已知,但很少有测试保证它们一致。
- 复合外键的 `ON DELETE SET NULL` 会把非空的 `user_id` 也置空,导致删除失败(已在 PostgreSQL 18 复现)。
- 三位小数货币无法表示。
- Statement 与账本在追溯更正后会出现分歧。
- 原始 statement 文件从不保存;设备端的溯源信息在上传时被丢弃。
- 已有 TypeScript 规范模式 "Financial Data Schema v1",仅设备端使用。

## 9. 跨活动协调状态

已在 CROSS_CAMPAIGN_COORDINATION.md 发布 Task 01 通知及共享文件改动说明(73dccbe1、f4f929cb)。五个分支/工作树全部干净,与 main 无文本冲突,都没有迁移。FIE V2 预测提取器依赖 `BalanceSync.summary`、`Fx::LedgerValues#grouped`、`Fx::Portfolio#value` 的签名和默认结果。OCR H2 不写任何财务行。NLP V2 在清单写完后合入 main(0118e215),修改分类写入路径,已记入交接。会话 billieweather-f9 负责推送和 Production 部署,本会话未推送、未部署。

## 10. Git 与工作树状态

本检出只在 `main` 上工作,没有创建分支或工作树。其他活动有 5 个经所有者授权的工作树。本会话的提交都已在 main,认领已全部释放,本会话没有遗留进程或临时数据库。

## 11. 实际模型使用

| 模型 | 用途 | 说明 |
| --- | --- | --- |
| Haiku 4.5 | 主会话前期;首版变更清单(含 6 个子代理) | 首版清单经 Sonnet 核查:不存在的类 3 个、错误路径 2 个、错误行为断言约 14 条,已全部重写 |
| Opus 5.5 | 主编排、代码审查(分页)、R3 缺陷修复、汇总文档、跨会话协调 | 按用户指示切换 |
| Sonnet 5.5 | 8 个代理:测试环境与管线、分页、计算清单、数据库清单、Statement 清单、测试基础设施、清单核查、基准 | 运行时模型已从记录中核实 |
| Haiku 5.5 | 跨活动依赖清单 | 机械性的仓库发现工作 |
| Fable | 未使用 | 需要用户明确授权 |

升级记录:变更清单 Haiku → Sonnet(有效,纠正大量错误)。基准代理中途碰到 5 小时用量上限,重置后从断点继续完成。

## 12. 需要所有者决定的事项

D1 启用本机 Development(hooksPath、install-agent,必要时 bootstrap);D2 提供 Neon development 凭据;D3 gcloud 认证;D4 用 `structure.sql` 还是触发器安装器;D5 是否支持三位小数货币(OD-1);D6 追溯更正后以 statement 还是账本为准;D7 授权 Fable 开始 Task 01。

## 13. 建议

**Task 01 可以开始。** Q1(数据版本信号)、Q2(规范数值)、Q4(数据库对象的表示方式)现在就能凭现有证据开始设计。Q3、Q5 需要所有者给出产品规则,但不阻塞核心设计。性能工作在 Neon pooler 验证完成后再发布。
