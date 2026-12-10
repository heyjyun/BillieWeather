# Recovery and resume procedure (provider independent)

Applies to Codex, Claude and Fable alike. 本轮已在原主线程设置持续目标。空闲线程续作与额度恢复后唤醒是不同事件；后者尚无实测。 A person (or a lead session) starts a new session with the prompt at the end. Everything an agent needs is in the repo;
no conversation is a source of truth.

## 1. Source of truth, in order

1. **Git** (`main`, `git log 468f69e1..HEAD`, `git status --porcelain`) and `ops/main-commit.sh claims`.
2. `CODEX-TASK-REGISTRY.json` (task states, owners, last test results) and `CODEX-TRANSFER-STATUS.md` (board, resources).
3. `CLAUDE-CHECKPOINT.md` (agents, classification of uncommitted paths) and the "Claude checkpoint" or "Codex checkpoint" section at the top of
   `workstreams/WSnn.md`, `OOS.md`, `LOW.md`.
4. `PRE-FABLE-VERIFICATION.md` (verdicts, defects VL2-n, test recipe in section 8), `OWNER-DECISIONS.md`,
   `REMAINING-FABLE-QUEUE.md`, `CONFLICT-REGISTER.md`, `AGENT-BRIEF.md` (rules), `AGENTS.md` and `CLAUDE.md`.
5. Older records (`FABLE-HANDOFF.md`, `TASK-REGISTRY.json`, `MID-CAMPAIGN-STATUS.zh.md`) are history; where they disagree with
   Git or the registry, Git and the registry win.

## 2. Verify state before acting

```
cd /Users/jyunzhou/Documents/Developing/BillieWeather
git rev-parse --short HEAD; git log --oneline -5; git status --porcelain | wc -l
ops/main-commit.sh claims
```

At the transfer: HEAD `80fee4a0` (docs commits may sit on top), 150 uncommitted entries, no claims. Compare with
`CODEX-TRANSFER-STATUS.md` section 2. Claims under a label whose session is dead are orphaned: inspect the diff per claimed
path, finish or record it; do not discard it. Claims and uncommitted changes under another label are not yours (Task 01 and the
owner included): leave them alone. `git status` paths that match `CLAUDE-CHECKPOINT.md` section 4 belong to the campaign;
UNATTRIBUTED rows do not.

### Effective permissions on resume

Read the active session's sandbox and approval policy. For a quick non-mutating path check, run the following
under the default execution policy. A successful repository write by itself establishes access only to that path.

```sh
for path in . .git/billie-coordination/claims.tsv "$HOME/.billieweather-dev/campaigns/test-slots"; do
  if test -w "$path"; then echo "writable $path"; else echo "restricted $path"; fi
done
```

On this Development Mac the user configuration requested `danger-full-access` and `never` during the December 10
audit. The live director turn recorded `workspace-write` and `on-request`. The checkout was writable while default
writes to Git coordination and the shared limiter were restricted. Approved invocations could use both. The Claude
launcher's `--permission-mode` applies to its own Claude process. Git hooks, claims, external release authorizations,
and the shared limiter apply across providers.

When resuming in a fresh Codex client, finish or checkpoint active writers first. Use the exact director session
UUID from the local session index, e.g. `codex resume -C "$PWD" <director-session-uuid>` from this checkout. Check
the resulting runtime policy and path probes before assigning writes. If the recorded conversation is unavailable,
start Codex in this checkout with the full-takeover prompt and recover from the live registry and workstream
checkpoints. Reconcile active owners and running tests before reusing labels.

## 3. Restore from backup

Backups are outside Git: `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1435/` (and `wip-20261210T1302/`), each with
`HEAD`, `status.txt`, `claims.txt`, `tracked.diff` (`git diff --binary HEAD`), `untracked.tgz`. Only if work is lost: in a
scratch clone at the file `HEAD`, `git apply --binary tracked.diff`, `tar -xzf untracked.tgz`; then copy back only the paths that are
missing or unchanged in the real tree. Never overwrite newer work. Take a new snapshot (same four files) before any risky step.

## 4. Test slot, tags, labels

- Heavy commands: `~/.billieweather-dev/campaigns/claude-b2962c5e/bin/test-slot <cmd...>` (3 slots, `BW_TEST_SLOTS`, state in
  `~/.billieweather-dev/campaigns/test-slots`). If the script is gone, recreate a counting lock with the same behaviour; the
  machine is shared and swaps under load.
- Test isolation: Rails `TEST_ENV_NUMBER=<tag>` (database `untitled_application_test<tag>`); identity-api `bw_identity_<tag>_test`;
  never share a tag between agents. Test an `git archive HEAD | tar -x` export plus an overlay of your paths, never the dirty tree.
  Recipe, Node 24, mise Ruby 4.0.10, `uv run --python 3.13`, isolated Rust toolchain: `PRE-FABLE-VERIFICATION.md` section 8 and
  `WS12.md`.
- Labels: Claude `claude-<session>-<role>`, Codex `codex-<short-id>` (one per agent), Fable as its Claude session label. The label is
  the claim owner and the `ops/main-commit.sh` session label. Release all claims when you stop.
- Task states: CLAUDE_ACTIVE, CHECKPOINTING, READY_FOR_CODEX, CODEX_OWNED, BLOCKED, COMPLETED, VERIFIED. Write a checkpoint section
  (state, paths, test commands and results, next step) at the top of the WS file **before** you stop or hit a limit.
- Leftover databases: `psql -h /tmp -lqt | cut -d'|' -f1 | grep fd`; the reuse and drop list is in `CODEX-TRANSFER-STATUS.md` section 6.

## 5. Hard limits (every provider)

No branches or worktrees, no push, no deploy, no Production or Neon access, no credential changes, no failover, no unclaimed edits, no
`git add -A`. Commit only your paths through `ops/main-commit.sh commit`. Owner operations are prepared as patches and tasks.

## 6. Restart prompts

**Codex** (full takeover): paste `CODEX-MASTER-PROMPT.md`.

**Claude (Opus or Sonnet) or Fable (resume or take a returned item):**

> Resume the BillieWeather deep architecture campaign in /Users/jyunzhou/Documents/Developing/BillieWeather. Do not start over.
> Read AGENTS.md, CLAUDE.md, then docs/campaigns/fable-deep-architecture/RECOVERY.md and follow it, then CODEX-TRANSFER-STATUS.md,
> CODEX-TASK-REGISTRY.json, CLAUDE-CHECKPOINT.md, AGENT-BRIEF.md and the workstream files you will touch. Take only the tasks I
> name (or, for Fable, the items under "Returned to Fable" in REMAINING-FABLE-QUEUE.md). Verify HEAD and `git status` against
> CODEX-TRANSFER-STATUS.md, claim your files with ops/main-commit.sh under your own label, test through test-slot in `git archive`
> exports, commit only your paths, update the registry and WS files, write a checkpoint section before stopping, and release your
> claims. Never push, deploy or touch Production. Use Fable at medium effort for design items; report in Chinese.

**Fable only (original first-pass launch):** `FABLE-MASTER-PROMPT.md` (read its header: it predates the Codex transfer).

## 本轮续作与备份

已验证本机 CLI 支持 `codex resume` 和 `codex exec resume` 指定原线程。主线程 ID 为 `01a261dd-daff-7251-85af-7f878790f1ce`。本轮开启了同线程持续目标；额度重置和守护进程重启后的自动唤醒尚未实测。本次工具集提供自动化查询和更新，未提供创建本机同线程定时任务的操作。恢复时先核对进程、任务登记、认领与槽位，再决定是否续作。原暂停包保持完整，新一轮私有日志及恢复材料见状态板。

第二轮恢复包位于本机私有目录 `~/.billieweather-dev/campaigns/codex-resume-20261210.GZdQzS/wave2.vjWlBR/`，含以 a4788ff5 为前提的 main 增量 bundle、已跟踪改动、暂存差异及未跟踪文件包。bundle verify 与七项 SHA-256 均已通过。该包是一次采样，后续提交以 Git 和登记表为准；原始移交包仍可用于恢复前提提交。

### 从原完整备份恢复本轮提交

`~/.billieweather-dev/campaigns/codex-full-access-handoff-20261210/main.bundle` 含 `a4788ff5` 的完整历史。本轮私有目录 `~/.billieweather-dev/campaigns/codex-resume-20261210.GZdQzS/` 内每个 wave 子目录含该基线之后的 main 增量、HEAD、暂存差异、工作区差异、未跟踪文件及认领快照。恢复到隔离位置时，先导入完整 bundle 的 main，再导入增量；校验 HEAD 及七项 SHA-256，依次核对 staged.diff、tracked.diff 和 untracked.tgz，最后才与当前 checkout 的认领及状态比对。

已用无工作树的临时裸库独立恢复至 `fad8e04d`，复查对象连通性、增量的先决提交及临时索引中的两层差异；wave4.6jfxzJ 的 7 项校验全部通过。恢复验证保留于本机私有目录的 wave4-restore.log。备份与日志仅在本机。CLI 的同线程恢复已核对，守护进程重启、额度重置后的无人值守唤醒均未做真实端到端演练。


本轮最终包位于 `~/.billieweather-dev/campaigns/codex-resume-20261210.GZdQzS/final.3AhNlc/`。最终版本以包内 HEAD 为准，同目录 SHA256SUMS 对应七份数据。暂存差异基于 HEAD，工作区差异基于索引；恢复时依此次序叠加。保留的未跟踪文件不应直接覆盖并行会话的工作。验收日志位于包的上一级 `final-restore.log`。额度中断后已用同一线程、同一组既有代理继续，不需要切换账号或另开 checkout。
