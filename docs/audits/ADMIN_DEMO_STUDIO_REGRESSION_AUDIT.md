# Admin 与 Demo Data Studio 功能回归审计（2026-12-05）

- 审计人：Claude Code（会话标签 `claude-admin-audit` / `claude-b01a5ca5`）。第一阶段由主会话负责根因分析，Admin 清单测试交由一个低成本子代理编写（见 §9）；第二阶段（owner 2026-12-05 批准的改进）全部在主会话内完成，没有使用子代理（见 §16）。
- 范围：Demo Data Studio 全部功能，以及整个 Admin 界面（`/supportadmin`、Login History、Account Sync、AI 目录、
  Insight Metrics、Billie Credits 管理、Avo、Sidekiq、用户菜单 Admin 入口）。
- 环境：本地 Development（`ops/dev-update.sh` 运行时，commit `ab8046f3`）、Development Cloud Run
  （`billie-dev-rails-00009-88q`）、Production Cloud Run（`billie-prod-rails-00021-qj9`，commit `c4034493`）。
- 约束：未部署 Production，未改动生产环境；未调用付费 API；只在 `main` 上提交本审计声明的文件。第二阶段经 owner 授权：
  对生产库做了一次只读检查（会话 `default_transaction_read_only=on`），并按批准部署了 Development Cloud Run（见 §16）。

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

**可恢复性：完全可恢复。** 代码完整，只需把该变量恢复到生产 Rails 服务。**【已验证】** 生产库只读检查（§16.5）确认
admin@ 为 user 9，D1–D7 七个工作区全部完好。

**最终处理（owner 2026-12-05 决定，方案 A）**：在下一次正式发布中恢复。部署工具现在会自动写入该变量，并拒绝丢失它的部署；
发布验收会检查 Admin 可用性。交接内容已写入发布 handoff（§16.7）。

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

> 第二阶段把这里的“告警”升级成了“阻断”，并补齐了 Admin 导航和发布验收，见 §16。

---

## 10. 证据限制（最终）

- **生产环境没有以 admin@ 身份做浏览器端到端登录**：需要该账户密码，自动化不应持有它。授权访问的证明由三部分组成：
  ① 线上修订版带有审核过的 Admin 列表（gcloud 只读检查）；② 该 uid 在生产库中对应真实账户（只读查询，已验证）；
  ③ 同一 commit 的进程内已登录测试中，管理员能打开全部 Admin 页面且导航齐全。owner 发布后用浏览器确认一次即可（§16.7）。
- **Development Cloud Run 上的普通用户检查失败，原因与本次无关**：该服务仍运行 12-02 的镜像（没有 Account Sync、Insight Metrics
  路由），数据库角色也缺少 `finance_fixed_assets` 表的权限，演示账户打开 `/app` 返回 500。这是旧镜像与已演进的 Neon
  development schema 之间的既有落差（§16.4）。同一检查在本地 Development（当前 `main`）上全部通过。
- **Feedback 分诊无法验证**：`feedback_reports` 的迁移在任何地方都不存在（已提交和未提交的都没有）。负责该功能的会话
  （`claude-4f5bc6f7`）在 2026-12-04 的发布 handoff 中已被记为不活跃，文件自 12-04 01:13 起没有变化（§16.6）。
- **仓库中没有 Demo Studio 的历史截图。**

---

## 11. 恢复方案与状态（最终）

| # | 项目 | 结果 | 状态 |
| --- | --- | --- | --- |
| R1 | 恢复 Production Admin（含 Demo Studio） | owner 选择**方案 A**：下一次正式发布。`activate_prod.py settings` 已自动写入审核过的列表，部署门禁和验收都会强制检查 | **等待下一次发布**（交接见 §16.7） |
| R2 | 发布后验证 | 验收阶段自动执行 `ops/admin_access.py`，owner 再用浏览器确认一次 | 随发布 |
| R3 | 本地 Development 导入 D1–D7 | 未执行（不在批准范围内；需要时用 Studio 的 Import） | 可选 |
| R4 | Development Cloud Run 的 Admin | 已配置并部署（`billie-dev-rails-00010-v2q`），使用 Development 自己的 4 个官方账户 uid，以后每次部署都会自动写入 | **完成** |

---

## 12. 预防措施（已实施）

| 建议 | 实施 |
| --- | --- |
| 手工设置的环境变量必须进入部署工具 | Admin 列表进入 `ops/cloud-run/admin_identities.json`（按环境区分，须经代码审核） |
| 丢失环境变量从告警升级为阻断 | `env_guard.check_drops`：Prod 和 Dev 部署遇到线上有、新模板没有的变量就拒绝；只能用 `--remove-env` 逐个授权，受保护配置不能这样移除 |
| 必需环境变量清单 | `PRODUCTION_FEATURE_FLAGS.md` › Required environment；`production-features.json` 新增 `administrator_access` |
| 已登录的 Admin 冒烟检查 | `ops/admin_access.py` 接入 `ops/release.sh acceptance`：线上环境变量、只读身份核对、未登录拒绝、普通登录用户 404 |
| Admin 页面必须能从界面进入 | `AdminNavigationHelper` 统一驱动侧边栏和首页卡片；测试要求每个页面都在导航中 |
| `/up` 200 不等于功能可用 | 验收不再只看健康检查（见上两行） |

---

## 13. 仍需 owner 处理的事项

1. **下一次正式发布**（方案 A）：发布负责人用当前的 `activate_prod.py` 重新生成 settings，按 §16.7 交接执行。
2. **Development Cloud Run 刷新（可选）**：该服务停在 12-02 镜像，并缺少新表的数据库权限。是否要用当前 `main` 重建镜像
   并补齐角色权限（需要 Cloud Build），由 owner 决定。本次没有执行。
3. **Feedback 分诊**：等负责的会话恢复，或由 owner 指定人接手，提交 `feedback_reports` 迁移。届时导航和回归测试会自动纳入，
   不需要再改 Admin 代码。

## 14. Admin 清单测试的覆盖范围与附带发现

`test/integration/admin_feature_inventory_test.rb`（第一阶段由子代理编写、主会话复跑审阅；第二阶段由主会话扩展）覆盖：

- 清单中的 15 个 Admin 页面：管理员得到 200（Account Sync 允许 422），普通登录用户得到 404，未登录访客被拒绝。
- Avo、Sidekiq：管理员可以访问，其他人被拒绝。
- Demo Data Studio 侧边栏入口：管理员可见，普通用户不可见。
- 清空 `BILLIE_ADMIN_OWNER_IDS` 后，同一账户得到 404，侧边栏入口消失（复现本次失效模式）。
- 完整性守卫：`admin/*`、`demo_studio/*` controller 必须都在清单中。
- **第二阶段新增**：每个已完成的 Admin 页面都必须出现在每个 Admin 页面的侧边栏中，并有首页卡片；导航中的每一项都必须是清单测试覆盖的页面。

附带发现：Account Sync 在没有发布数据库目标时返回 422，属预期；用户菜单里的 Admin 链接（`_user_items.html.erb:22`）
不在 `/app` 布局中渲染，现在有了 Support Admin 导航，不再是唯一入口。

## 15. 状态汇总（最终）

| 类别 | 内容 |
| --- | --- |
| IMPLEMENTED | 部署阻断与授权移除机制、按环境区分的 Admin 身份、必需环境变量清单、`administrator_access` 功能门禁、`ops/admin_access.py` 发布验收、完整 Admin 导航（6 种语言）、回归测试 |
| TESTED | ops Python 测试 165 passed；Rails（干净导出 + 独立测试库）91 tests / 43,653 assertions / 0 failures / 0 errors；standardrb 无问题 |
| DEPLOYED | Development：提交后由 `ops/dev-update.sh` 自动部署；Development Cloud Run `billie-dev-rails-00010-v2q`。Production：**未部署**（按方案 A 等下一次发布） |
| LIVE VERIFIED | Dev Cloud Run：环境变量等于审核列表，未登录访客被拒绝；本地 Development：未登录访客被拒绝，普通登录用户 `/app` 200 且 5 个 Admin 页面全部 404；Production 只读：admin@ 存在、D1–D7 完好，并且新检查正确报出当前 `00021-qj9` 缺少该变量 |
| BLOCKED BY OWNER ACTION | Production 恢复（下一次正式发布）；Dev Cloud Run 镜像刷新（可选）；Feedback 迁移（另一会话） |

---

## 16. 第二阶段实施记录（2026-12-05，owner 批准后）

### 16.1 部署阻断（`ops/cloud-run/env_guard.py`、`deploy_prod.py`、`deploy_dev.py`、`activate_prod.py`）

- **拒绝静默删除**：部署前对比线上模板和新模板。线上有、新模板没有的变量，除非在 settings 的 `remove_env`
  中逐个授权（`activate_prod.py settings --remove-env rails:NAME="<批准依据>"`，Dev 用 `deploy_dev.py --remove-env NAME=<依据>`），
  否则直接拒绝，部署日志会记录每一项授权移除。
- **受保护配置**（Admin 列表、签名密钥、origin guard、数据库目标、AI 凭据密钥、政策版本、公开主机，以及所有已批准功能的变量）
  不能通过 `remove_env` 移除，只能在经过审核的提交中修改部署工具。
- **Admin 身份按环境区分**：`ops/cloud-run/admin_identities.json`。Prod 只有 admin@（`22aeef3a-…d94a`）；Dev 是 Development
  库中的 4 个官方账户（admin、hello、noreply、support），uid 取自 Development 库本身，和 Prod 没有交集（测试中有断言）。
  公开 Production Rails 的部署必须恰好带上这份 Prod 列表，否则拒绝；`--admin-owner-id` 只作交叉核对。
- **其他遗漏排查**：用发布时的 settings 生成 Production 模板，与线上 `00021-qj9`、identity `00013-f62` 逐项比较。
  **唯一差异是 `BILLIE_ADMIN_OWNER_IDS`**，没有其他只存在于线上的手工变量。

### 16.2 发布验收（`ops/production-features.json`、`ops/admin_access.py`、`ops/release.sh acceptance`）

- `administrator_access` 功能：部署前，settings 必须包含审核列表；验收时，线上修订版的值必须等于审核列表，且匿名访问
  `/supportadmin`、`/supportadmin/login-history`、`/supportadmin/insight-metrics`、`/supportadmin/account-sync`
  要重定向到登录页，访问 `/demo-studio` 要得到 404。
- `ops/admin_access.py check`（接入 acceptance）：① 线上环境变量；② 只读核对每个 uid 都是真实账户；③ 未登录访问被拒绝；
  ④ 通过 `POST /demo` 建立一个普通用户会话，确认 `/app` 200，且每个 Admin 页面都是 404。**它明确不把 `/up` 200 当作证据。**
- 对当前 Production 的只读试运行（不含 ④）得到 `administrator access NOT verified: live env: billie-prod-rails-00021-qj9
  BILLIE_ADMIN_OWNER_IDS missing`，正确识别了本次回归。

### 16.3 Admin 导航（`app/helpers/admin_navigation_helper.rb`、`layouts/billie.html.erb`、`admin/home/index.html.erb`）

- 一份列表同时驱动 Support Admin 侧边栏和首页卡片：概览、会员、账户数据同步、BillieWeather AI、付款方式、**登录历史**、
  **AI Insight 指标**、**Billie Credits**（功能开关开启时）、Command Intelligence、**反馈分诊**（路由、开关、数据表都就绪后自动出现）、
  **Demo Data Studio**。新增 6 种语言文案 `config/locales/billie_admin_nav.*.yml`。
- 导航只负责“能找到”，不授予权限：每个页面仍在服务端检查 `developer?`，普通用户依旧得到 404（测试覆盖）。

### 16.4 Development Cloud Run

- `deploy_dev.py` 现在写入 Development 的 Admin 列表，并使用同样的阻断机制。新增 `--service`，可以只部署单个服务。
- 已部署 `billie-dev-rails-00010-v2q`：镜像未变（`00fe4904` 的 rails 镜像），100% 流量，`BILLIE_ADMIN_OWNER_IDS` 等于审核过的 Dev 列表，
  没有删除任何变量。
- 实测：线上环境变量检查和匿名拒绝都通过；普通用户检查因既有问题失败（`/app` 500：`PG::InsufficientPrivilege` on
  `finance_fixed_assets`；旧镜像也缺少新路由）。这与本次改动无关，见 §13-2。

### 16.5 生产 D1–D7 只读核对（2026-12-05）

只读会话（`transaction_read_only = on`）。admin@ = user 9。

| 工作区 | 状态 | 一致性 | 交易行 | 不完整对账单 | 未来日期行 | 他人数据 | 发票 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | ready | 通过 | 3,057 | 0 | 0 | 0 | 0 |
| D2 | ready | 通过 | 3,272 | 0 | 0 | 0 | 0 |
| D3 | ready | 通过 | 4,143 | 0 | 0 | 0 | 239 |
| D4 | ready | 通过 | 7,048 | 0 | 0 | 0 | 881 |
| D5 | ready | 通过 | 3,353 | 0 | 0 | 0 | 0 |
| D6 | ready | 通过 | 2,531 | 0 | 0 | 0 | 0 |
| D7 | ready | 通过 | 0（空状态设计） | 0 | 0 | 0 | 0 |

所有工作区都是 60 个月历史，导入状态 `succeeded`，合成用户都在 `studio.billieweather.invalid` 域名下，最后更新时间是
2026-12-02，此后没有变化。D4 的 7,048 行 / 881 张发票与资料库文档一致。**没有修改或重新导入任何生产数据。**

### 16.6 Feedback 分诊协调

- 负责的会话标签是 `claude-4f5bc6f7-feedback`。认领时间 2026-12-03；文件最后修改于 2026-12-04 01:13；`feedback_reports`
  迁移不存在。该会话在 `docs/releases/2026-12-04-release-agent-closeout-handoff.md` 中被记为不活跃。
- 按规则，没有改动、复制或替代它的文件，也没有替它写迁移。Admin 导航（`feedback_triage_ready?`）和回归测试（`OPTIONAL_ADMIN_PAGES`）
  会在迁移、路由和开关就绪后**自动**纳入 Feedback 分诊。

### 16.7 Production 发布交接

已写入 `docs/releases/2026-12-04-release-agent-closeout-handoff.md`（“Intake from the Admin / Demo Studio regression audit”）：
发布负责人用当前的 `activate_prod.py` 重新生成 settings（旧 settings 会被拒绝）；预期部署只会**新增** `BILLIE_ADMIN_OWNER_IDS`，
不删除任何变量；验收会额外运行 `ops/admin_access.py`，并通过 `POST /demo` 创建一个合成演示账户（公开流程，一天内清理）；
发布后 owner 以 admin@ 登录确认 Demo Data Studio 入口、D1–D7 和完整 Admin 导航。

### 16.8 第二阶段测试证据

```
ops: services/identity-api/.venv/bin/python -m pytest -q test_*.py cloud-run/   →  165 passed, 41 subtests passed
Rails（git archive HEAD + 本次改动，资源已构建，独立测试库 TEST_ENV_NUMBER=_adminaudit，跑完后已删除）:
  admin_feature_inventory, admin_routes_access, admin_account_sync, admin_login_history, billie_credits,
  community_support, payment_methods_admin, two_factor_enforcement, billie_localization, command_intelligence_admin,
  insight_metrics_admin, demo_studio_access, demo_studio_context, demo_studio_workflow
  →  91 tests, 43,653 assertions, 0 failures, 0 errors, 0 skips
standardrb（新增和修改的 Ruby 文件） →  无问题
```

在共享工作区里直接跑同一组测试会出现 4 个错误，原因是其他会话未提交的代码（`feedback_reports` 表、`book_key` 列），
与本次无关，所以以干净导出的结果为准。

---

## 17. 功能清单复核（2026-12-05，workstream A / `claude-aca61274-admin`，HEAD `c022ecd2`）

范围：把 §3、§8、§16 的清单对照当前 `main` 重新核实，并检查 `d963381`（Prod 00016-mjk）之后有没有代码层面的回归。
没有部署，没有触碰 Production，没有调用付费 API，没有改动任何应用代码。

### 17.1 代码层面对比 `d963381..HEAD`

- `app/controllers/demo_studio`、`app/views/demo_studio`、`config/routes/demo_studio.rb`、`config/initializers/demo_studio.rb`：**零改动**。
- `app/services/demo_studio`：只有 `generator.rb`、`library_importer.rb`（加 `loan_payment: "gross"`）、`simulator.rb`（`currency_for`）的小改，
  以及新增 `personal_seed.rb`。没有影响隔离或访问控制。
- `app/controllers/admin`、`app/views/admin`：只有新增（Account Sync、Billie Credits、Insight Metrics、首页卡片）；没有删除。
- `config/routes`：只有新增；唯一删除是 `devise.rb` 的 4 行（2FA 移除，有意）。
- `User#developer?`：`d963381` 之后没有改动（仅新增关联）。规则：已持久化、非 app agent、`finance_owner_uid` 存在、非 Explore Demo 账户，
  且 uid 在 `BILLIE_ADMIN_OWNER_IDS` 中。
- `5a6832a1`（私测关闭公开注册）只影响注册、Google 注册和 Identity 完成注册；管理员、已有账户、登录、重置密码、
  受邀团队不变。
- 结论：**除了环境变量之外，没有发现无意的代码回归，所以没有需要恢复的代码。**

### 17.2 Demo Data Studio 不依赖邮件验证（Postmark 暂停的影响）

`DemoStudio::Access.authorized?` 与 `eligible?` 是同一条规则：`user.developer?` 且不是合成工作区用户
（`app/services/demo_studio/access.rb`）。`BaseController#require_operator` 只调用 `Access.authorized?`。邮件绑定
（`VerificationsController#create`，`deliver_now`）自 owner 2026-12-01 决定起**不再是访问条件**：`Operator` 行不被任何访问检查读取，
首页对管理员不渲染验证表单。`test/integration/demo_studio_access_test.rb` 明确断言：管理员无需任何绑定即可打开首页和工作区，
首页没有验证表单，`DemoStudio::Operator.exists?` 为 false。因此 Postmark 413 **不阻断** Production 的 Demo Studio；
只恢复 `BILLIE_ADMIN_OWNER_IDS` 即可。遗留的 `POST /demo-studio/verification` 只对 `eligible?` 账户可达，管理员不需要走它，
失败只会得到一个无关紧要的错误页。无需代码修改，也没有放松任何门禁。

### 17.3 清单（HEAD 状态）

| 能力 | HEAD 状态 | 证据 |
| --- | --- | --- |
| Admin 身份判定（`developer?`，`BILLIE_ADMIN_OWNER_IDS`，uid 而非邮箱或数字 id） | 代码完好；Production 因变量缺失而失效 | `app/models/user.rb`；§6 |
| 非管理员 / 未登录 / 受邀或试用普通用户 | 404 或跳转登录；没有任何能力 | `admin_feature_inventory_test`、`admin_routes_access_test` 通过 |
| Support Admin 页面（15 页）和完整导航 | 完好 | `AdminNavigationHelper`；清单测试 |
| Avo / Sidekiq 守卫 | 完好 | `config/routes/{avo,sidekiq}.rb`；清单测试 |
| Demo Studio 入口、首页、详情、评估、ground truth、Reset/Delete | 完好 | 路由与控制器零改动；`demo_studio_workflow_test` 除下述 foreign-schema 错误外通过 |
| 工作区创建 / 切换 / 横幅 / 退回 Personal | 完好 | `demo_studio_context_test`（9 个测试中的 6 个通过，见 17.5） |
| 合成数据 D1–D7、模板、导入运行、取消/重试 | 完好；Prod 数据 12-05 只读核对完好（§16.5） | `demo_studio_library_test`、`demo_studio_import_run_test`；`vendor/demo_studio_library` 在 `build-release.sh:27` 与 `COPY . .` 中 |
| 与真实账本隔离 | 完好：操作者记录不被读写，工作区用户为合成用户，`Access` 排除合成用户 | `demo_studio_context_test`、`demo_studio_workflow_test`（指纹）、`access.rb` |
| 邮件绑定 | 已不是门禁，遗留代码保留 | 17.2 |
| Shell 工具 `demo_studio:*`（含 `personal_seed`） | 完好 | `lib/tasks/demo_studio_*.rake` |
| Web 集成 | 侧边栏入口 + 工作区切换器，仅对管理员 | `_module_nav.html.erb` |
| 桌面端集成 | **无**：`clients/universal` 中没有任何 Admin / Demo Studio 引用，它们只存在于 Web（Rails） | `grep` 结果 |
| 部署侧防护（admin_identities.json、env_guard、`administrator_access`、`ops/admin_access.py`） | 完好 | ops 测试 186 passed |

### 17.4 部署前干跑

`activate_prod.py settings` 需要 Secret Manager 与网络（沙箱内 `URLError`），所以没有写出真实 settings 文件。
改用已有的单元测试覆盖同一代码路径：`test_activate_prod.py::test_settings_always_carry_the_reviewed_administrators`
（settings 总是带审核过的 Prod 列表，错误的 Dev uid 被拒绝，identity 不带该列表）；`test_deploy_prod.py`
断言 Rails 模板含 `BILLIE_ADMIN_OWNER_IDS` 且 identity 不含，去掉该变量会抛 `RuntimeError`，该变量属于不能用 `--remove-env` 移除的受保护配置。
`env_guard.admin_owner_ids("prod")` 返回 1 项（admin@）。

### 17.5 测试命令与结果

```
ops/cloud-run: services/identity-api/.venv/bin/python -m pytest -q ../test_*.py .   →  186 passed, 41 subtests passed
                                          (test_activate_prod.py test_deploy_prod.py test_deploy_dev.py → 25 passed)
RAILS_ENV=test mise exec -- bin/rails test test/integration/{admin_feature_inventory,demo_studio_access,demo_studio_context,
  demo_studio_workflow,admin_routes_access,public_registration_closed}_test.rb  →  38 tests, 702 assertions, 0 failures, 3 errors
```

3 个错误全部来自共享工作区里**他人未提交**的文件，不在 HEAD：`feedback_reports` 表不存在（未提交的 `app/models/feedback/`）
和 `finance_assistant_messages.book_key` 不存在（未提交的迁移 `20261204030000_add_book_key_...`）。与 §16.8 记录的情况相同，
干净导出时通过。**风险提示**：`DemoStudio::Workspaces.destroy_user!`（Reset/Delete）会遍历所有用户表；如果 Feedback 模型在没有迁移的情况下进入
部署镜像，Demo Studio 的 Reset/Delete 会失败。发布前应确认镜像中没有未带迁移的模型。

### 17.6 发布后验收需要检查（Production）

1. 线上 `billie-prod-rails` 修订版有 `BILLIE_ADMIN_OWNER_IDS` 且等于 `admin_identities.json` 的 prod 列表；其他环境变量没有减少。
2. `ops/admin_access.py check` 通过（未登录跳转、`POST /demo` 普通用户 `/app` 200 且所有 Admin 页面 404）。
3. 以 admin@ 登录：侧边栏有 Demo Data Studio；`/demo-studio` 200 且**没有**“发送验证邮件”表单（不依赖 Postmark）；D1–D7 都是 ready，可切换；Support Admin 导航完整。
4. 切换到一个 D 工作区后，写入只落在合成用户，切回 Personal 后个人数据不变（只读核对，不要创建/重置真实数据）。
5. 普通登录用户和试用/受邀用户访问 `/supportadmin`、`/demo-studio` 为 404。
6. 发布镜像不含没有迁移的 Feedback 模型（见 17.5）。
