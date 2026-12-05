# Admin 与 Demo Data Studio 功能回归审计（2026-12-05）

- 审计人：Claude Code（会话标签 `claude-admin-audit`），主会话负责根因分析；Admin 清单测试交由一个低成本子代理编写（见 §9）。
- 范围：Demo Data Studio 全部功能，以及整个 Admin 界面（`/supportadmin`、Login History、Account Sync、AI 目录、
  Insight Metrics、Billie Credits 管理、Avo、Sidekiq、用户菜单 Admin 入口）。
- 环境：本地 Development（`ops/dev-update.sh` 运行时，commit `ab8046f3`）、Development Cloud Run
  （`billie-dev-rails-00009-88q`）、Production Cloud Run（`billie-prod-rails-00021-qj9`，commit `c4034493`）。
- 约束：未部署；未改动生产环境；未调用付费 API；未读取生产数据库；只在 `main` 上提交本审计声明的文件。

> 标记说明：**【已验证】**＝有命令输出或代码作证；**【推断】**＝合理假设，尚未直接验证。

---

## 1. 结论摘要

**【已验证】Demo Data Studio 的代码没有被删除、覆盖或隐藏。** 生产环境里 Demo Studio 及**所有** Admin 页面消失，
原因是一个**部署配置回归**：

1. Admin 身份只认一个环境变量：`User#developer?`（`app/models/user.rb:15-18`）读取 `BILLIE_ADMIN_OWNER_IDS`，
   与账户的 `finance_owner_uid` 比对。
2. 2026-12-01 的 Demo Studio 发布把这个变量**手工**加到了 `billie-prod-rails-00016-mjk`（`gcloud run services update`）。
   当时 `ops/cloud-run/deploy_prod.py` 根本不支持这个设置。
3. `deploy_prod.py` 每次部署都用 manifest 加 settings 文件**整体重建**容器环境变量，不会保留手工加的变量。
4. 2026-12-04 06:15:58Z，v0.9.1（`74faa68b`）通过 `deploy_prod.py` 部署，生成修订版 `billie-prod-rails-00019-69z`。
   环境变量从 41 个降到 39 个，丢失了 `BILLIE_ADMIN_OWNER_IDS` 和 `BILLIE_AI_OPEN_ACCESS_UNTIL`。
   后续 `00020-5m8`（12-05 09:26Z，`9c0c8ab3`）和 `00021-qj9`（12-05 15:46Z，`c4034493`）沿用了同一缺口。
5. 结果：生产环境中 `developer?` 对所有人返回 false。按设计，所有 Admin 路由对非管理员返回 **404**，就像功能不存在；
   侧边栏入口和工作区切换器也不再渲染。Demo Studio 因此对 admin@billieweather.com“消失”。

**影响时间窗：2026-12-04 06:15Z 至今（约 1.5 天），仅限 Production。** 本地 Development 正常（见 §4）。

**可恢复性：完全可恢复。** 代码完整，只需把该变量恢复到生产 Rails 服务。按代码路径，Demo 工作区数据（D1–D7）
不会因为 404 被删除，但这一点**未直接验证**（未读生产库，见 §10）。

---

## 2. 调查方法与证据来源

| 证据 | 做法 |
| --- | --- |
| Git 历史 | `git log` 检索 Demo Studio 全部 17 个提交（`4a38d2b1` … `52ae1003`）；`git diff d9633814 HEAD` 比对 Demo Studio 全部文件；`git log --diff-filter=D` 检查 11-28 以来 controllers/views/routes/helpers 的删除 |
| 文档 | `docs/architecture/demo-data-studio.md`、`docs/operations/DEMO_DATA_STUDIO_RELEASE.md`、`AUTHORIZED_OPERATIONS.md`、`PRODUCTION_FEATURE_FLAGS.md`、`docs/releases/2026-12-04-release-agent-closeout-handoff.md`、`docs/releases/0.9.1.md` |
| 路由与代码 | `config/routes/demo_studio.rb`、`config/routes.rb`（supportadmin）、`config/routes/{login_history,ai_insight_metrics,billie_credits,avo,sidekiq}.rb`、所有 `developer?` 调用点 |
| 生产与开发部署 | 只读 `gcloud run revisions describe`，逐个读取 `billie-prod-rails` 00001–00021 和 `billie-dev-rails` 00001–00009 的环境变量**名称**（不读密钥值；admin uid 只做相等比较） |
| 本地 Development | `ops/dev-update.sh status`；在运行时目录用 `bin/rails runner` 只读查询 Admin 账户和 Demo 工作区 |
| 截图 | 仓库中没有 Demo Studio 的历史截图（限制，见 §10） |

---

## 3. Demo Data Studio 历史功能清单（从证据重建）

来源：`4a38d2b1`…`52ae1003`、`docs/architecture/demo-data-studio.md`、`config/routes/demo_studio.rb`、测试文件。

| # | 功能 | 入口 / 路由 | 引入提交 |
| --- | --- | --- | --- |
| F1 | 侧边栏入口（烧瓶图标，在 Data Management 之后；没有 Data Management 时在 Settings 之前） | `finance/shared/_module_nav` → `demo_studio/_nav_entry`，`FinanceHelper#demo_studio_sidebar_entry` | `4a38d2b1` |
| F2 | Studio 首页：工作区列表 | `GET /demo-studio` | `4a38d2b1` |
| F3 | 确定性生成四种画像（Stable household / Freelance designer / Small business / Overextended household），可设 1–24 个月、报告与外币币种、seed、as_of；每位操作者最多 12 个工作区 | `POST /demo-studio/workspaces` | `4a38d2b1` |
| F4 | 合成库 D1–D7 导入，完整 60 个月历史 | 首页 Import | `ca72cdf2`、`e07e6746`、`41d07ce3` |
| F5 | 持久、可恢复的导入任务：状态、推进、取消、重试 | `GET import`、`POST work / cancel_import / retry_import` | `38c8a3ba` |
| F6 | 工作区详情：一致性检查与隔离指纹 | `GET /demo-studio/workspaces/:id` | `4a38d2b1` |
| F7 | Reset / Delete | `POST reset`、`DELETE` | `4a38d2b1` |
| F8 | 评估：现金流三引擎 30/60/90 天、应收 Brier、AI Insight（规则）、分类准确率 | `POST evaluate` | `4a38d2b1`、`ca72cdf2` |
| F9 | Ground truth JSON 下载 | `GET ground_truth` | `4a38d2b1` |
| F10 | 在产品中打开（Open in BillieWeather）/ 激活 | `POST open`、`POST activate` | `4a38d2b1`、`d1f92624` |
| F11 | 侧边栏工作区切换器（Personal Workspace + 就绪工作区）、上下文横幅、切回 Personal；admin 始终保持登录，只切换数据所有者 | `POST/DELETE /demo-studio/context`，`demo_studio/_workspace_switcher`、`_context_banner` | `d1f92624`、`d9633814` |
| F12 | 按数据集 as_of 显示（DemoStudio::Clock） | 全局 | `aabaad0e` |
| F13 | Demo 工作区沿用操作者的 AI 同意与 Ask Billie 权限 | 全局 | `92450aea` |
| F14 | 旧版邮件绑定与回到 Studio（保留兼容，不再签发） | `verification*`、`POST return` | `4a38d2b1` |
| F15 | Shell 工具：`demo_studio:library:import`、`demo_studio:imports`、`demo_studio:personal_seed`（plan/apply/verify/remove） | rake | `7c535a61`、`52ae1003` |
| F16 | 访问控制：只有 Admin（`developer?`），其他人一律 404 | `DemoStudio::Access` | `a9b6c343`、`5205f5f5` |

**【已验证】`d9633814`（12-01 生产发布）到 `HEAD` 之间，Demo Studio 的 controller、view、route、initializer、
locale 都没有改动。** 只有新增和小改：`personal_seed.rb`、`demo_studio_personal_seed.rake`（新增 F15 的一部分），
`generator.rb` 改 4 行、`library_importer.rb` 改 3 行、`simulator.rb` 改 13 行，以及 `finance_helper.rb`
新增的图标（与 Demo Studio 无关）。`_module_nav.html.erb` 被 `d75bbab3`、`675c0cd4`（12-02 侧边栏分类）重写过，
但两处 `render "demo_studio/nav_entry"` 都保留了（`_module_nav.html.erb:19,29,35`）。

---

## 4. 三方对比：历史 / Development / Production

| 功能 | 历史（12-01，`d963381`，Prod 00016–00018） | Development 本地（`ab8046f3`，:3000） | Production（`c4034493`，00021-qj9） |
| --- | --- | --- | --- |
| F1 侧边栏入口 | 有 | **有**（4 个 Admin 账户的 `developer?` 和 `Access.authorized?` 都为 true） | **不显示**（helper 返回 nil） |
| F2–F10 Studio 页面与操作 | 有 | 代码有，可访问 | **全部 404** |
| F11 切换器 / 横幅 | 有 | 有（但没有就绪工作区可切） | **不显示**，`/demo-studio/context` 404 |
| F12–F13 | 有 | 有 | 代码有，但选不了工作区，实际不可用 |
| F15 Shell 工具 | 有 | 有 | 代码有（rake 不走 `developer?`，但 `library:import` 要求操作者是 Admin，**【推断】**现在会被拒） |
| Demo 工作区数据 | D1–D7 已导入 admin@（user 9） | **0 个工作区，0 个合成用户**（本地库从未导入，或曾被重置，**【推断】**） | **【推断】**仍在库中（没有任何删除路径被触发） |
| `BILLIE_ADMIN_OWNER_IDS` | 00016、00017、00018 有 | `.env.local` 有，4 条 | **00019、00020、00021 没有** |

另外：**Development Cloud Run**（`billie-dev-rails`）在全部 9 个修订版中都**从未**设置过该变量，所以那里一直没有 Admin。
这**不是回归**，但如果有人用 Dev Cloud Run 的网址登录，会看到同样的“无 Admin”现象。

---

## 5. 缺失功能逐项定性

| 功能 | 定性 | 发生时间 | 责任变更 | 原实现可恢复？ |
| --- | --- | --- | --- | --- |
| F1–F16（Production） | **被禁用（配置）**：不是删除、不是隐藏代码、不是未部署 | 2026-12-04 06:15:58Z（`00019-69z` 创建） | 部署配置：`deploy_prod.py` 用不含该变量的 settings 重建环境（见 §6） | 是，恢复环境变量即可，代码零改动 |
| Development 中没有 D1–D7 工作区 | **数据未导入**，不是代码问题 | 不确定 | 无（D1–D7 当初只导入了 Prod，见 `DEMO_DATA_STUDIO_RELEASE.md`） | 是：`demo_studio:library:import`，或在 Studio 页面点 Import |
| `BILLIE_AI_OPEN_ACCESS_UNTIL` 一起丢失 | 配置丢失，**无影响**（值为 2026-12-02T10:00Z，已过期） | 同上 | 同上 | 不需要恢复 |

**没有发现**：功能开关关闭、权限规则改写、侧边栏代码删除、文件误删、并行开发覆盖、前后端不一致、迁移导致的问题。
逐项排除证据见 §7。

---

## 6. 根因与责任变更（证据链）

**【已验证】** 生产 Rails 各修订版的环境变量（只读名称）：

```
00015-2z9  2026-12-01T21:27Z  NO_ADMIN_IDS  39
00016-mjk  2026-12-01T23:22Z  ADMIN_IDS     40   ← Demo Studio 发布，手工加入（gcloud）
00017-klt  2026-12-02T00:15Z  ADMIN_IDS     41   ← 加 BILLIE_FEATURE_RECEIVABLES（gcloud）
00018-bgx  2026-12-03T05:07Z  ADMIN_IDS     41   （client-name=gcloud）
00019-69z  2026-12-04T06:15Z  NO_ADMIN_IDS  39   ← v0.9.1 / 74faa68b，deploy_prod.py（带 billie-config 标签，无 gcloud client 注解）
00020-5m8  2026-12-05T09:26Z  NO_ADMIN_IDS  39   ← 9c0c8ab3
00021-qj9  2026-12-05T15:46Z  NO_ADMIN_IDS  39   ← c4034493（Categories hotfix，当前 100% 流量）
```

`00018 → 00019` 的名称差异只有两项：`BILLIE_ADMIN_OWNER_IDS`、`BILLIE_AI_OPEN_ACCESS_UNTIL`。
00018 中的值经相等比较，确认就是 `AUTHORIZED_OPERATIONS.md:45` 记录的 admin@ uid（`22aeef3a-…d94a`）。

- **直接触发**：v0.9.1 部署（`74faa68b`，修订版 `00019-69z`）。`docs/releases/2026-12-04-release-agent-closeout-handoff.md:13`
  记录为“deployed by the owner directly”，`0.9.1.md:17` 也记录了该修订版。这次部署按流程执行，部署者并无过错：
  当时的工具**没有办法**带上这个变量。
- **根本缺陷**：`ops/cloud-run/deploy_prod.py::configs()` 支持 `ask_billie_global`、`receivables`、`production_ai_live`、
  `web_google_verified`，但**没有** Admin 设置。12-01 的发布在工具链之外手工加了变量，也没有把它补进工具或 runbook，
  这才埋下隐患（`docs/operations/PRODUCTION_FEATURE_FLAGS.md` 12-02 的开关审计也漏了它，因为它“不是功能开关”）。
- **为什么没人发现**：发布验收（`release_verify`、smoke）只检查 `/up`、401、bundle 字节一致，都不涉及登录后的 Admin 页面；
  而 Admin 页面对未授权者故意返回 404，与“功能不存在”无法区分。

---

## 7. 被排除的其他原因

| 假设 | 结论 | 证据 |
| --- | --- | --- |
| 功能开关 / 环境配置 | Demo Studio 没有功能开关（只认 `Access`）。生产的开关（ASK_BILLIE_GLOBAL、RECEIVABLES、PRODUCTION_AI_LIVE、BAIE_S3）都在 | `config/initializers/demo_studio.rb`、§6 修订版对比 |
| Admin 权限规则被改 | `a9b6c343`（12-01）之后，`User#developer?` 与 `DemoStudio::Access` 都没变过 | `git diff d9633814 HEAD -- app/models/user.rb` 只有新增关联 |
| 侧边栏改动 | 12-02 的三次侧边栏重写都保留了 Demo Studio 入口 | `_module_nav.html.erb:19,29,35` |
| 文件误删 | 11-28 以来被删的只有 Tax placeholder、2FA 视图、AI Connections 等，均为有意删除，没有 Admin 或 Demo Studio 文件 | `git log --diff-filter=D` |
| 并行开发覆盖 | Demo Studio 文件自 12-01 起没有其他会话改动；Admin 文件中只有 `admin/feedback_triage*`（另一会话认领，未提交，未上线） | `git log`、`ops/main-commit.sh claims` |
| 版本不一致 | 生产 `c4034493` 是 `main` 的祖先（落后 28 个提交），包含全部 Demo Studio 提交 | `git merge-base --is-ancestor` |
| 数据库迁移 | Demo Studio 表在 12-01 之后没有迁移；404 发生在查询之前（`Access.authorized?`） | `DemoStudio::BaseController` |

---

## 8. 整个 Admin 界面的回归

**【已验证】** 全部 Admin 入口共用 `developer?`。所以在 Production 中，下面这些从 2026-12-04 06:15Z 起**同样不可用**（404，或服务层拒绝）：

| Admin 功能 | 路径 / 位置 | Production 现状 |
| --- | --- | --- |
| Support Admin 首页 | `/supportadmin` | 404 |
| Account Sync（导出/预览/应用/回滚） | `/supportadmin/account-sync`；`OfficialAccountSync::Workflow` 也会拒绝 | 404 |
| 会员与荣誉徽章、支持访问 | `/supportadmin/community…` | 404 |
| BillieWeather AI 目录（套餐、价格、授权） | `/supportadmin/ai` | 404 |
| 付款方式与二维码 | `/supportadmin/payment-methods` | 404 |
| Login History（搜索、导出） | `/supportadmin/login-history…` | 404 |
| AI Insight 指标 | `/supportadmin/insight-metrics` | 404 |
| Billie Credits 管理（审核、调整、对账） | `/supportadmin/credits…`（还受 `BillieCredits::Feature` 开关控制） | 404（服务层也拒绝） |
| Command Intelligence 管理 | `admin/command_intelligence_controller.rb` | 404 |
| Avo、Sidekiq Web | `config/routes/{avo,sidekiq}.rb`（`authenticate … developer?`） | 不可访问 |
| 用户菜单 Admin 链接 | `account/shared/menu/_user_items.html.erb:21` | 不显示 |
| 社区付款二维码的 Admin 豁免 | `community/payment_qr_codes_controller.rb:25` | 豁免失效 |

除此之外，**没有发现**其他 Admin 代码层面的回归（没有删除的路由或 controller，权限规则也没变）。完整清单见
`docs/operations/ADMIN_FEATURE_INVENTORY.md`（§9、§14 新建）。

---

## 9. 已完成的修复（Development，未部署）

| 改动 | 文件 | 作用 |
| --- | --- | --- |
| 部署设置新增 `admin_owner_ids` | `ops/cloud-run/deploy_prod.py` | 只允许 Rails 使用；必须是互不重复的小写 UUID 列表（拒绝邮箱和数字 id）；写入 `BILLIE_ADMIN_OWNER_IDS` |
| 环境变量丢失告警 | `ops/cloud-run/deploy_prod.py::dropped_env` | 部署前对比线上模板，打印 `WARNING … removes environment variables …`，只列名称（**不阻断**，是否升级为阻断交由 owner 决定，见 §12） |
| `activate_prod.py settings --admin-owner-id UID`（可重复） | `ops/cloud-run/activate_prod.py` | 写入 settings；格式不对时拒绝；没传时报告 `PENDING Administrator access …`，提醒部署会让所有 Admin 页面 404 |
| 测试 | `ops/cloud-run/test_deploy_prod.py`、`test_activate_prod.py` | 新增 3 个测试；`ops/cloud-run` 全部 **91 passed** |
| Runbook | `docs/releases/2026-12-01-release-runbook.md` | settings 命令加入 `--admin-owner-id 22aeef3a-…`、`--enable-receivables --enable-ask-billie-global`，并说明原因 |
| 开关文档 | `docs/operations/PRODUCTION_FEATURE_FLAGS.md` | 新增“Administrator access”一节 |
| Admin 功能清单与回归测试 | `docs/operations/ADMIN_FEATURE_INVENTORY.md`、`test/integration/admin_feature_inventory_test.rb` | 见 §9.1 |

### 9.1 测试证据

```
ops/cloud-run: services/identity-api/.venv/bin/python -m pytest -q .   →  91 passed in 0.68s
RAILS_ENV=test mise exec -- bin/rails test test/integration/admin_feature_inventory_test.rb test/integration/demo_studio_access_test.rb
  →  13 tests, 215 assertions, 0 failures, 0 errors, 0 skips（主会话复跑确认）
mise exec -- bundle exec standardrb test/integration/admin_feature_inventory_test.rb  →  无问题
```

**没有改动任何应用代码**（Demo Studio 和 Admin 的 controller、view、model 都不需要改）。

---

## 10. 证据限制

- **生产数据库未读取**：D1–D7 工作区是否仍在生产库中，属于**【推断】**（代码中没有任何删除路径会因 404 触发；
  `cleanup_orphans!` 只清理操作者账户被删除的情况；Explore Demo 清理用的是另一个域名 `demo.billieweather.invalid`）。
  恢复后在 Studio 首页即可确认。
- **无法以 admin@ 身份登录生产环境做端到端验证**：没有凭据，也不应使用。根因链来自代码加部署配置，证据完整。
- **仓库中没有 Demo Studio 的历史截图。**
- 本地 Development 库中 Demo 工作区序列 `last_value=1`，无法区分“用过 1 次”和“从未使用”。

---

## 11. 恢复方案、工作量与优先级

| # | 项目 | 方案 | 工作量 | 优先级 | 需要谁 |
| --- | --- | --- | --- | --- | --- |
| R1 | 恢复 Production Admin（含 Demo Studio 全部功能） | **方案 A（推荐）**：下一次按 `ops/release.sh` 发布时，用新版 `activate_prod.py settings … --admin-owner-id 22aeef3a-184c-4609-80f8-01917b26d94a` 生成 settings。**方案 B（立即）**：`gcloud run services update billie-prod-rails --region=us-east5 --update-env-vars=BILLIE_ADMIN_OWNER_IDS=22aeef3a-184c-4609-80f8-01917b26d94a`。当前流量为 `latestRevision: true`，新修订版会立即接管 100% 流量；镜像不变，回滚到 `00021-qj9` 即可。方案 B 之后的发布仍必须带 `--admin-owner-id`，否则会再次丢失 | A：随发布；B：约 5 分钟 | **P0** | **owner 授权**（生产变更） |
| R2 | 恢复后验证 | admin@ 登录：侧边栏 Demo Data Studio 入口、`/demo-studio` 列表中有 D1–D7、切换器、`/supportadmin` | 10 分钟 | P0 | owner 或授权会话 |
| R3 | 本地 Development 导入 D1–D7（如需在 Dev 演示） | Studio 页面 Import，或 `bin/rails demo_studio:library:import` | 15 分钟 | P2 | 可自行完成（仅 Dev 合成数据） |
| R4 | Dev Cloud Run 是否需要 Admin | 若需要，部署 Dev 时设置该变量（`deploy_dev.py` 同样缺这个设置） | 30 分钟 | P3 | owner 决定 |

---

## 12. 预防建议

1. **手工设置的环境变量必须进入部署工具**（本次已为 Admin 补上）。今后任何 `gcloud run services update --update-env-vars`
   都应在同一天补进 `deploy_prod.py` settings 和 runbook。
2. **把“丢失环境变量告警”升级为阻断**（需 owner 决定，因为这属于发布门禁）：线上有、新模板没有的变量，
   除非 settings 中明确列在 `drop_env` 里，否则拒绝部署。
3. **发布验收加入已登录的 Admin 冒烟检查**：用 admin 会话请求 `/supportadmin` 和 `/demo-studio`，期望 200。
   目前的验收只覆盖未登录路径（同样属于门禁变更，需 owner 决定）。
4. **Admin 功能清单测试**（已新增）：新增或删除 Admin controller 会使测试失败，迫使清单同步更新。
5. **开关审计纳入“权限类环境变量”**：`PRODUCTION_FEATURE_FLAGS.md` 的审计表今后要包含 `BILLIE_ADMIN_OWNER_IDS`。

---

## 13. 需要 owner 决定的事项

1. **R1 选方案 A 还是 B**，以及是否授权执行方案 B 的那一条 `gcloud` 命令（生产变更，本会话不会自行执行）。
2. 是否把 `dropped_env` 告警升级为发布阻断（§12-2），以及是否在验收中加入已登录 Admin 冒烟检查（§12-3）。
   两者都属于发布门禁，按既有规则不自行修改。
3. Dev Cloud Run 是否需要 Admin（R4）。

## 14. Admin 清单测试的覆盖范围与附带发现

`test/integration/admin_feature_inventory_test.rb`（子代理编写，Sonnet；主会话复跑并审阅）覆盖：

- 清单中的 15 个 Admin 页面：管理员得到 200（Account Sync 允许 422，见下），普通登录用户得到 404，未登录访客被拒绝。
- Avo、Sidekiq：管理员可以访问，其他人被拒绝。
- 管理员能在 `/app` 看到 Demo Data Studio 侧边栏入口（`#demo-studio-nav`），普通用户看不到。
- 清空 `BILLIE_ADMIN_OWNER_IDS` 后，同一账户在 `/supportadmin`、`/demo-studio` 得到 404，侧边栏入口消失。
  这条测试复现了本次生产回归的失效模式。
- 完整性守卫：遍历全部路由，`admin/*` 或 `demo_studio/*` controller 只要没进清单，或清单项丢了路由，测试就失败。

附带发现（都不是回归，记录备查）：

1. `/supportadmin/account-sync` 在没有配置发布数据库目标时返回 422（“Account Sync requires a verified release database.”），
   见 `app/controllers/admin/account_sync_controller.rb:48`，属于预期行为。
2. 用户菜单中的 Admin 链接（`_user_items.html.erb:22`）不在 finance `/app` 布局中渲染，目前没有测试覆盖。
3. Login History、Insight Metrics、Billie Credits、Feedback 分诊在应用内没有链接，只能输入 URL 访问。这是现状，
   不是回归。是否在 Support Admin 侧边栏或首页卡片中补上入口，由 owner 决定。
4. 另一会话未提交的 Feedback 工作已暴露 `/supportadmin/feedback` 路由，但 `feedback_reports` 表还不在 schema 中。
   在测试库中访问该页会报 `PG::UndefinedTable`。测试会跳过它，等该会话提交迁移后自动纳入检查。

## 15. 状态汇总

| 类别 | 内容 |
| --- | --- |
| IMPLEMENTED | 部署工具支持 Admin 设置、环境变量丢失告警、settings 参数、runbook 和文档、Admin 功能清单与回归测试 |
| TESTED | `ops/cloud-run` 91 passed；Rails Admin 清单与 Demo Studio 访问测试 13/215/0 |
| DEPLOYED | 提交到 `main` 后自动进入 Development（不影响运行行为：改动只涉及发布工具、测试和文档） |
| LIVE VERIFIED | 本地 Development：4 个 Admin 账户的 `developer?` 和 `Access.authorized?` 都为 true |
| BLOCKED BY OWNER ACTION | Production 恢复（R1 方案 A 或 B）；§12-2、§12-3 的门禁升级；R4 |
