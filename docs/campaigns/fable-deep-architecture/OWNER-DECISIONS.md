# Owner decisions: Fable deep architecture and pre-Fable campaigns

> **Codex transfer (2026-12-10 ~14:50 CST).** The owner transferred the whole campaign to Codex. All decisions below are
> kept unchanged. **None of them blocks starting Codex**: each waits only for its own operation (push, release,
> Production operation, product choice), and Codex continues independent work meanwhile and collects new questions into this list
> (one batch, no interruptions). D3 is closed. D13 now reads: Codex owns the former Fable design tasks (`CX-D01..D07`); a return to
> Fable follows `REMAINING-FABLE-QUEUE.md` section 3. Facts at the transfer: HEAD `80fee4a0`, 197 commits unpushed
> (so D1 is "197 ahead", not ~100), nothing deployed. D5: the code default is `grace_period` with 0 days (`123d1f14`).
> Task ids that depend on a decision are in `CODEX-TASK-REGISTRY.json` (`owner_decision` field).

One list for the owner. Each entry: the decision, the recommendation, and what waits on it. Engineering choices
are not listed here; they are recorded in the workstream files. Workstream files may hold more detail; this list
is refreshed by the lead.

| # | Decision | Recommendation | What waits on it |
| --- | --- | --- | --- |
| D1 (O2) | Push local `main` to GitHub (`ops/git-sync.sh push main`). It is a fast-forward: 0 behind, ~100 ahead of `origin/main` (27 commits from the Opus nightly review, 24 earlier local commits, and today's campaign commits). The Production Mac's checkout could not be inspected from here; the reconciliation procedure is in `CONFLICT-REGISTER.md` ("Reconciliation status 2026-12-10"). | Push once the verification lead's final full-suite run at HEAD is recorded in `PRE-FABLE-VERIFICATION.md`, and after checking the Production Mac has no unpushed commits (it pushes first if it does). | Every fix exists only in this clone. |
| D2 | Production release of any of this work. Releases are pinned and composed on the Production Mac (`ops/release.sh`, overlay model), and today's commits include additive migrations (Rails, identity-api, SQLite). | Separate decision after D1, through the normal release gate; not before the C11 stability window of the local-production migration has closed. | Nothing in Production changes until then. |
| D3 (O3) | Google Cloud OAuth client changes for the device-bound Google sign-in. **Closed:** WS01 chose a design that needs no console change (`workstreams/WS01.md`, "Owner decisions"); the binding takes effect when the code is deployed. | None. | Nothing. |
| D4 (O1) | Keep platform OAuth disabled; authorize revoking existing `Platform::Application` / `oauth_access_*` rows in Production (a prepared dry-run-first task). | Keep disabled; authorize the revocation. | Tokens issued before the fix stay valid. |
| D5 (O4) | Closed budget periods and late data: grace period before closing, or restatement rows. Both are being implemented behind a setting. | Choose the default; the safe default never rewrites closed history. | Only the default value. |
| D6 (O5) | Superseded by the owner's instruction for this campaign (prefer lossless transfer). Listed so the nightly entry is closed. | None. | Nothing. |
| D7 (O6) | Delete the leftover Bullet Train workflows. Evidence and a ready patch: `patches/ws12/`. | Delete them. | A third-party action from a movable branch with write access stays in CI. |
| D8 (O7) | Keep paranoid sign-in and capture-token revocation on password change. | Keep both. | Nothing. |
| D9 (O8) | `users.password_chosen_at` and reauthentication columns (committed as additive migration `e681a454`); confirm the rule for existing accounts whose credential history is unknown (they must give a stronger proof, not a guessed backfill). | Approve. | Applying the migration in Production. |
| D10 (OD-A2) | OfficialAccountSync: disable the admin action until the transfer fix is released, or note only. | Disable until released. | Running an official-account sync risks posting non-posted rows. |
| D11 (OD-A3..A6) | Pin Node in `mise.toml`; delete dead code `Finance::FeedbackLoops`, `CUSTOM_CATEGORY_MAX`; remove three unused npm dependencies; Spanish number separators. | Yes to all four (see `docs/audits/project-wide-audit/OWNER-DECISIONS.md`). | Small cleanups only. |
| D12 (OD-A8) | Task 01 stale claims (`claude-eeacfe1b`, on the Production Mac). | Resume Task 01 or authorize `admin-release` there. | Shared finance files on the other Mac. |
| D13 | 已决定。所有者将全部十二条工作流及原分配给 Fable 的项目移交本 Codex 会话。 | CX-E06 已落实。 | 本地设计由实际可用模型负责。 |
| D15 | PDF statement auto-import now requires the opening balance plus the rows to equal the ending balance (PWA-105, `24bb221f`), and a statement whose day/month order cannot be proven goes to review instead of importing (PWA-098). Consequence: PDFs without printed balances no longer auto-import; the person reviews them. | Keep: a silently incomplete or misdated statement is worse than one review step. Reversible in code. | Nothing; it is already on `main` (not deployed). |
| D16 | Identity release consequences (WS01/WS04, `75fd0e8d`, `66285ae4`, `b40cd4a7`, `edf50896`, `d20bbdb2`): (a) once the new identity service is released, installed Stable apps hide the Google button until a new Stable build ships (password sign-in unaffected); (b) Production needs identity migrations 0008 and 0009 plus the Rails migration `e681a454`; (c) confirm Production identity `PUBLIC_URL` is `https://id.billieweather.com` before deploying the Rails issuer check; (d) the strict CSP ships report-only, to be enforced one directive at a time; (e) PWA-017 needs a durable job backend choice for security mail. | Release identity and a new Stable build together; enforce CSP after a week of clean reports; pick the job backend with the F8 failover work. | Production identity hardening, the Google device binding and the registration takeover fix. |
| D14 | Schedule the jobs that were implemented but are not scheduled anywhere (journal reconciliation, credit hold reaper and grant expiry, budget maintenance). Prepared steps: `docs/operations/SCHEDULED_JOBS.md`. | Schedule on the Production Mac after release. | Self-healing of missed journal posts and stranded credit holds. |
| D17 | Smaller product and infrastructure choices raised by the workstreams: (a) delete the AI open-access feature or keep it capped at 14 days (PWA-183, `f1e44cc2`); (b) enable the `pg_trgm` extension for the transactions search index (migration prepared in `patches/ws11-wip/`); (c) PWA-155 privacy policy text (`patches/ws10/`); (d) PWA-166 key escrow, PWA-171 retire legacy backup; (e) PWA-013 foreign-key change (`patches/ws07/PWA-013-set-null-column-list.md`); (f) schedule `finance:forecast_snapshots:prune APPLY=1` (KEEP_DAYS 400); (g) the `-ws08` Neon role read-only default (patch 01b) after the write-path enumeration (`CX-A16`). | Decide in one sitting; none is urgent. | Each item waits only for its own change. |

## D18 · 净值估值的过期报价（CX-D03）

正式净值计算遇到超过七个日历日的市场汇率时，是否将该余额计入「缺少估值」，并另列最后报价及日期？估值契约建议采用这一口径。当前实现对 400 天前的市场报价仍给出完整总计；隔离验收样例和 4 天报价的陈旧计数均记录在 `ecd8829b`。实施还需与另一台 Mac 的 Task 01 核对估值路径（CX-X03）。

## 本轮待决定事项

| 影响 | 需要的输入 |
| --- | --- |
| 净值和结账 | D18 确定过期市场报价的展示及计入方式。D5 确定默认宽限期或重述政策。兼容已有账本的正式估值实施还需 X03 提供 Task 01 的准确版本。 |
| 跨机接口和备用站点 | D12/E08 核对其他 Mac 的改动和 FIE V2 接口；迁移负责人提供最终补丁、应用及身份服务的准确版本、配置与角色演练条件。 |
| 安全和身份 | D9 确认既有账户证明方式；D16 确认身份服务、Stable 协同发布时间、CSP 分阶段执行和安全邮件持久队列。D4 单独决定生产 OAuth 撤销。 |
| 发布和维护 | D1 推送、D2 Production 发布、D14 启用维护计划分别授权。D7 决定是否退役遗留工作流；D10 决定发布前官方账户同步是否暂时禁用。 |
| 其余产品选择 | D8、D11、D15、D17 含登录与令牌策略、清理、PDF 导入政策、AI 开放窗口、搜索索引、隐私文本、备份密钥和外键行为。各项影响与候选见上表。 |

D13 已落实。以上选择均未阻止本机工程、隔离测试或本地提交。
