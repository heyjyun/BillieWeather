# OCR 持续工程战役：报告

状态：已按仓库实际状态填写。任务登记见 `docs/progress/OCR_CONTINUOUS_ENGINEERING_CAMPAIGN.md`，英文细节以登记表为准。
本报告写于 2026-12-08。起点 f2ddf009（当时领先 origin/main 79 个提交）；本会话至今新增 33 个提交，目前 `main` 领先 `origin/main` 112 个提交。

重要边界（全文适用）：
- 没有任何内容已部署，没有任何内容已推送，没有任何内容进入 Production。
- 这台 Mac 没有 Development 运行时：缺少 `.env.local` 和 `services/identity-api/.env`，`ops/dev-update.sh status` 显示代理未加载、:3000 与 :8100 未启动。因此不能说 Dev.app 或 :3000 已更新，也没有做过任何 GUI 验收。
- 所有测试均在本机可抛弃环境中完成，使用合成或公开数据；没有使用真实文档。

## 1. 执行摘要

本战役是 OCR H1-H10 之后的持续工程。本会话完成的事项（均为已提交到本地 `main`，未推送）：

- 集成审计（A1/B1）：查清 H1-H10 中只有一个 docintel 符号（`shadowFinancialSafety`）被产品调用，其余能力或只经它间接可达，或尚未接入。
- 修复审计发现的缺口 1：影子安全面板的开关原先只看 `import.meta.env.DEV`，现在同时看 Development 变体开关（684f508f）。
- 缺口 6：收据复核表单在 总额、日期、币种、商家 下面，以“Suggested: 值 - Use”的形式提供经安全层验证的 H6 建议值，位于 Development 开关之后，从不自动采用（1b44bf34）。未在真实浏览器中验证。
- 不变量测试 F1：源码扫描确认没有任何路径把 `ledgerWriteAuthorized` 或 `autoActionAuthorized` 置为 true。
- 隐私与安全（I2/I3/I4）：收据请求日志与 SQL 日志不含收据文本的测试（e79f0907）；收据账户隔离测试 9 项；移动插件对空或超过 40 MB 的 base64 图片拒绝处理（b004ee22）；依赖漏洞修复 websocket-driver 0.9.2（b1a99cfe）和 serde_json 1.0.157（01bbf17e）。
- J4：`Invalid workerSrc type` 一次性浏览器测试失败，多种方式均不能复现，未改代码（6f8c1d00）。
- 记录修正（A2）和登记表更新（3578e554、2344907d 等）。

未完成的主要事项：把 H3/H4 理解结果接入对账单导入预览（B2）、收据保留文字框（B3）、H8 匹配界面（B4）、审阅界面设计与实现（C）、原生 ONNX（D）、真实文档评测（H，需所有者授权）、`ocr_text` 加密（I1，需所有者决定 D-4）。

## 2. 继承的 H1-H10 状态

- `ocr-h3-h10`（d916cf68）完全包含在 `main` 中（合并于 cbb8d101）；`ocr-stage-h1`、`ocr-stage-h2` 也是 `main` 的祖先。工作树 `../BillieWeather-ocr-h1` 干净，不属于本会话，未触碰；删除它是所有者决定 D-18。
- 各阶段报告齐全（F、H1-H10 的中文报告、主战役记录、最终报告 `OCR_H3_H10_FINAL_REPORT_zh.md` 共 430 行）。
- H9 只是独立 Node 基准，没有改动产品运行时，应用中没有原生 ONNX。
- 审计确认的接入现状：只有 `shadowFinancialSafety` 被客户端使用（`shadowSafety.ts`）；多引擎融合（H5）、自适应学习（H7，仅内存）、匹配（H8）、对账单桥接（H1 的 `statementToSourceTable`）均未接入产品；收据审阅表单仍使用旧的 `parseReceiptText`，Rails 仍使用 `ReceiptParser`。
- 已修正记录：主战役记录里“领先 45 个提交”和“H9 未开始”两处过期说法（A2）。

## 3. 已完成任务

按登记表状态：

| 任务 | 内容 | 提交 |
| --- | --- | --- |
| A2 | 校对各阶段报告与主战役记录，修正过期说法 | 3578e554 |
| F1 | 失败即关闭不变量测试（源码扫描，3 项） | 684f508f |
| G1 | 记录无 Development 运行时（无 GUI 检查） | 登记表 |
| I2 | 本机 Rails 测试库可用，日志与租户隔离测试可运行 | e79f0907 |
| I3 | bundler-audit 与 cargo-audit 运行并修复可修漏洞 | b1a99cfe、01bbf17e |
| I4 | 账户隔离审查（Rails 侧）：9 项新测试，未发现隔离漏洞 | e79f0907、b004ee22 |
| J4 | workerSrc 失败未复现，未改代码 | 6f8c1d00 |

部分完成：B1（缺口 1 与缺口 6 已完成，其余缺口仍开放）。

## 4. 新增所有者要求

所有者请求日志目前只有一行：2026-12-08，工作流 A-J，其中 A 项包含 Render Auto-Deploy 阻塞。没有收到其他增量要求。

## 5. 进行中的工作

本报告写作时没有在途的代理。B1 为“进行中”，原因是集成缺口清单尚未全部处理；其余 Ready 任务（C1、D1、E1、F2、H1、J1）尚未开始。

## 6. 产品集成

- 当前只有只读的影子路径：对账单导入预览与收据页上的安全面板，不改变复核表单和提交门槛，修复建议只显示、不应用。
- 缺口 1（已修复）：面板此前只在 Vite 开发服务器（`import.meta.env.DEV`）出现，Dev.app 是 `vite build` 构建的，面板不会显示。现在改为同时受 Development 变体开关控制（684f508f，测试 4 项）。此结论来自 Vite 语义推断，没有检查实际构建产物。
- 缺口 6（已完成）：收据建议值，测试 13 项（10 + 3），另在 shadow 测试中增补 1 项。规则：只建议经安全层验证的值；不猜币种；商家只填空白字段；从不自动应用。
- 仍未接入：H3/H4 对对账单导入预览的只读候选（B2）；收据路径丢弃文字框（B3，`receiptLinesFromPages`）；H8 匹配建议（B4）；H7 学习持久化（B5，需 SQLite 迁移与所有者决定 D-5）；行项目分类（B6，与 NLP 的 F6 相关）。

## 7. OCR 运行时

审计得到的运行路径：全部在设备上运行，客户端路径没有云 OCR。macOS 使用 Apple Vision（优先级 5），PP-OCRv6 small 通过 onnxruntime-web（WASM、单线程、Web Worker，优先级 2）作为对账单、扫描 PDF 的首选，Tesseract.js 作最后手段且不用于日文、韩文。iOS 用 Apple Vision 插件，Android 的 ML Kit 需明确启用。构建期开关：`VITE_BILLIE_OCR_ENABLED` 等；Production 构建不设置，OCR 关闭；Dev.app 由 `ops/dev-ocr.env` 打开 `apple-vision,onnx`。本会话没有改动运行时本身。

## 8. 原生 ONNX

仅有 H9 的基准证据（合成数据，M6 一台机器）：原生 1 线程耗时约为 WASM 的 0.51 倍，3 线程约 0.24 倍，30 张图文本完全一致；峰值内存增加 45-51%；Core ML MLProgram 比 CPU 慢 1.9 倍；onnxruntime-node 1.31.1 忽略 `RunOptions.terminate`，没有可用的在途取消（协作取消约 60 ms）；识别批大小会改变文本；`Worker.terminate` 中途终止曾使 4/6 次崩溃。

接入需要：选择 crate 与 ORT 版本、对约 44 MB 动态库签名与公证、受监督的子进程（取消即终止进程）、新 Tauri 命令、把约 620 行流水线移植或由 JS 提供像素、在 121 份文档基准上验证文本一致、内存预算、其他平台与真实文档均未测试。`Cargo.toml` 目前没有 ort/onnx 依赖。

建议：目前继续以 WASM 加 Apple Vision 作为产品路径，推迟原生 ONNX。该项需要所有者决定 D-8，D1/D2/D3 未开始。

## 9. 引擎配置

E1（PP-OCRv6 small 与 tiny 对比）、E2（Apple Vision 与 PP-OCR 对比）、E3（选择性二次识别）均未开始。本会话没有改变任何引擎默认值。

## 10. 财务正确性

- 失败即关闭：`ledgerWriteAuthorized` 与 `autoActionAuthorized` 保持 false，F1 不变量测试扫描源码确认没有代码路径把它们设为 true，行为层检查已在 `safety/shadow.test.ts`。
- 没有任何路径在用户复核前写入账本；H6 建议值只显示，用户点击“Use”后才进入表单，随后仍走既有复核流程。
- F2（提交 `src/docintel` 前运行 H3 探针 `WRONG=0`）尚未执行，因为本会话没有修改 `src/docintel`。
- 已知残余风险：D-13（保留日期顺序的误读）仍在，界面措辞（F3）未做。

## 11. GUI 验收

没有做过。这台 Mac 没有 Dev.app，更新触发关闭，:3000 与 :8100 未启动；浏览器 Vite 预览能否显示面板为未验证。G2（验收脚本）被 D-22 阻塞。因此缺口 1 与缺口 6 的界面行为只由单元与组件测试覆盖，没有在真实浏览器或真实引擎里看过。

## 12. 真实文档评测

没有。真实文档评测（H3）需要所有者授权 D-2；所有已知集（dev、heldout、blind-1、blind-2）都已是已知数据，任何“未见文档”的声称必须有未读实现的作者写的 blind-3，在冻结提交上只跑一次（H2，排队中）。H1 公开文档语料未开始。因此没有任何真实文档准确率可报告。

## 13. 性能与内存

本会话没有新的 OCR 性能测量。唯一的数据是上面 H9 的基准（合成，单机）。

## 14. 隐私与安全

- 新测试（e79f0907）：收据请求日志和 SQL 日志不包含收据文本或行（网站与客户端 API，首次真实运行；之前 H10 的扩展测试因没有测试库没跑过）。
- 账户隔离：`test/integration/receipt_isolation_test.rb` 9 项，覆盖网页、`/api/client/v1`、捕获令牌、第二个登录账户、税务文档槽、文件读取、链接、决定；不存在收据 DELETE 路由。
- 移动插件：对空或超过 40 MB 的 base64 图片拒绝（b004ee22）；原生 Swift/Kotlin 代码在本机没有编译。
- 依赖：websocket-driver 0.9.1 有 2 个高危公告，升级到 0.9.2；serde_json 1.0.154 有 3 个公告，升级到 1.0.157；cargo-audit 仍有 7 个警告（chrono、proc-macro-error、zbus_names、zvariant 等不再维护，glib 等），没有补丁。
- 未解决：`finance_receipts.ocr_text` 在数据库中是明文列（I1，所有者决定 D-4，不可逆步骤需授权，未做任何存储或结构修改）。管理员账户迁移目录包含 `ocr_text`，但只限开发者且仅四个官方邮箱，不算泄漏；所有者可选择从目录中移除。其他低级别项：收据接口速率限制只按 IP；审计 SQL 日志里出现收据第一行（商家）；ONNX worker 运行时不重新校验模型哈希。
- 没有路径把 OCR 文本或文件发给外部 AI。

## 15. 账户隔离

Rails 侧已审查并有测试（见第 14 节）。本地 SQLite 的按用户隔离没有审查，这是已知缺口。

## 16. 回归与构建

起点 f2ddf009 的干净导出基线：`tsc` 无错误；客户端 vitest 4273 通过、1 失败、16 跳过，失败是 pdf.js `workerSrc` 浏览器测试，重跑不能复现（J4）。Rails 共 3773 个测试，20 个失败和 3 个错误：其中 21 个来自 FX 测试数据泄漏（Task 01 在 b9ea8ffa 修复），2 个是 `git_sync_guard` 测试需要 `.git`。此前“Redis 失败”在设置 `REDIS_URL` 并通过 corepack 启用 yarn 后不再出现；libvips 已用 brew 安装（在 Brewfile 中）。

6f277cea 是修复 L4 基准类型的 `tsc` 问题（属 NLP 一侧，与 OCR 的基线共用同一次 `tsc`）。

最终全量回归（HEAD 干净导出，2640ab1c，Node 24.15.0）：tsc 无错误；客户端与 finance-core vitest 4345 通过 / 2 失败 / 16 跳过；Rails 3805 个测试 2 失败 0 错误 3 跳过（覆盖率 92.3%）；finance:nlp:validate 词库 2026.12.9 一致。4 个失败均为导出目录环境所致，不是代码缺陷：2 个 GitSyncGuard 测试需要 .git；webBuild.test.ts 在导出目录中 esbuild 多出一行 "use strict"（在工作副本中一致）；browser.real.test.ts 扫描版 PDF 在导出目录中失败、在工作副本中 13/13 通过（J4，原因未完全确定）。封存的留出集在词库 2026.12.9 上只运行一次：随产品发布的分类器准确率 94.0%、精确率 96.9%、召回率 94.2%、错误率 2.7%、商户识别 84.6%（此前 94.0/96.9/94.0/2.7/84.6）；合成数据，不代表真实账单准确率。之后提交的 6745027f（文档）和 87400ceb（其他会话的测试基础设施修复）未重新跑全量门禁。

## 17. 模型分配

实际使用：Opus（中等强度）做语义审计与 L4 架构及核心（NLP 一侧）；Sonnet 做协调、OCR 集成审计、开发开关修复、H6 建议、OCR 隐私、pdf 调查及本报告；Haiku 做环境与测试基线、OCR 记录修复和最终门禁。没有使用 Fable。主导者（Opus 5.5）负责评审、规划与一处小修复。所有代理在约 08:56 触发过一次 5 小时用量上限，工作已保留，重置后恢复。

## 18. Git 与同步

- 全部在本地 `main`，没有分支、没有工作树、没有推送；`main` 领先 `origin/main` 112 个提交。
- 推送被阻塞（A3）：策略要求推送前在 Render 面板确认 Auto-Deploy 为 Off；这台 Mac 没有 render CLI，也没有记录确认日期，`ops/git-sync.sh` 本身不做此检查。需要所有者明确的推送指示。注意：Production 实为 Cloud Run，Render 只是备用，推送本身不触发部署，但文档仍要求检查。
- 提交均通过 `ops/main-commit.sh` 串行完成，不带自动 Co-Authored-By 署名。

## 19. 协调

- 在 `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` 追加了 NLP 条目和主导者公告。
- 与 Task 01 的重叠：`categorizer`、`index.ts`、收据文件；Task 01 的 b9ea8ffa 修复了 FX 测试泄漏，我们只读取其结果。
- 与 FIE V2 的关系：L4 适配器的公告已发出，OCR 本身没有改它们的文件。
- 登记表和协调记录均已更新；无冲突提交。

## 20. 缺陷与限制

- 安全面板与收据建议值没有在真实浏览器中验证。
- 融合（H5）、学习（H7）、匹配（H8）、对账单桥接均未接入产品，只在测试与基准中存在。
- 日期顺序保持型误读（D-13）仍可能漏过。
- `ocr_text` 明文存储（D-4）。
- 没有真实文档数据，blind-3 未写。
- 没有 Development 运行时，无法做任何 GUI 或端到端验证。
- 本地 SQLite 账户隔离没有审查。

## 21. 待决的所有者决定

承接最终报告 D-1 至 D-22。当前直接阻塞进展的：D-1 推送（含 Render 确认）、D-2 真实文档、D-4 `ocr_text` 加密、D-5 学习存储迁移、D-8 原生 ONNX 原型、D-18 工作树与分支处置、D-22 Development 运行时；另有“是否把 `ocr_text` 从管理员传输目录移除”。NLP 与 OCR 共有项的合并表见 `docs/progress/NLP_V2_PHASE2_REPORT_zh.md` 第 12 节。

## 22. 未来 Fable 研究

本会话没有使用 Fable。如果以后需要，值得单独研究的方向（建议，不是承诺）：H4 之后覆盖率为 0 的版式家族（日期在末列、双栏横向、日期分组小计、跨页结转、新到旧排序、泰语）；选择性二次识别（D-21）；原生 ONNX 的受监督子进程方案。任何此类研究都应使用合成或公开数据，除非所有者授权真实文档。

## 23. Production 就绪度

不具备，也没有声称具备。没有任何 OCR 改动被部署；Production 构建默认 OCR 关闭；没有端到端验证；没有真实文档证据；没有推送。进入 Production 之前至少需要：所有者的推送与发布指示、Development 运行时上的 GUI 验收、`ocr_text` 保护决定、真实文档或 blind-3 评测。

## 24. 本对话是否可以关闭

可以关闭，前提是所有者理解：没有任何内容已部署或上线；工作都在本地 `main`；重启点见登记表“Restart checkpoint”。最终全量回归结果尚未回填（见第 16 节占位行）；在该结果回填之前，不应声称门禁通过。
