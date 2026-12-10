# BillieWeather 工程交接 · 2026-12-10

这是原活动的接手入口。2026-12-10 已从 `a4788ff5` 恢复，十二个工作流继续在本地 `main` 上推进。下文保留首次暂停的历史上下文。接续当前状态时，请使用同一线程和 checkout，先核对 `CODEX-TRANSFER-STATUS.md` 最新验证轮、`CODEX-TASK-REGISTRY.json` 的逐项结论及 `RECOVERY.md` 的最新恢复包。暂停时列出的产品 WIP 已提交；仍留在工作树的历史材料见 `CLAUDE-CHECKPOINT.md` 第 4 节。

## 如何开始

在同一台开发 Mac 的终端启动一个新的 Codex 会话：

```sh
codex -C "$HOME/Documents/Developing/BillieWeather" --sandbox danger-full-access --ask-for-approval never '请读取 AGENTS.md 和 docs/campaigns/fable-deep-architecture/FULL-ACCESS-HANDOFF.zh.md，核实实际权限、Git、认领和测试槽，再按登记表继续全部可行工作。使用中文汇报。'
```

上一个主会话从运行记录核实为 GPT-6.2 Astra，生效策略是 `workspace-write`、`on-request`。用户配置已经是 `danger-full-access`、`never`。三个子代理的运行记录也显示同一受限策略。默认 shell 可以编辑仓库工作文件；对 Git 协调文件和用户目录下测试槽的默认写入受限，获准的独立命令可以成功。新会话以自身运行策略及 [RECOVERY.md](RECOVERY.md) 的非写入探针为准。项目执行规则已在 `47d7c56e` 更新。保留文件认领、串行提交、主分支、隔离测试、安全审查和共享限流。对生产、推送、真实切换和其他机器仍按所有者的专项授权执行。

## 数据与恢复

- 继续使用原始 checkout 的本地 `main`。暂停时只有该工作树；全部产品和活动提交留在本地。先运行 `git status --porcelain=v2 --branch`、`git log -12 --oneline`、`git worktree list --porcelain`，查看 `.git/billie-coordination/claims.tsv` 及共享槽占用。若 checkout 完整，直接使用当前文件。
- 本机最终私有备份位于仓库下 `tmp/campaign-recovery/20261210-full-access-handoff/`。该目录受 Git 忽略。该包另在本机保存一份于 `~/.billieweather-dev/campaigns/codex-full-access-handoff-20261210/`。查看其中的 `HEAD`、`sha256.json` 和完整清单。包含 main 历史 bundle、已跟踪的二进制差异、单独的暂存区差异、完整未跟踪文件归档、认领前后状态、单一工作树信息和本轮可留存的测试证据。短期脚本仅供复核，其中部分使用旧 SHA 或一次性目录。重跑前先审阅。
- Claude 原始备份仍在 `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1435/`，另有更早版本。Codex 中间备份在本仓库 `tmp/campaign-recovery/20261210-151735/`。保护未归属的 `NIGHTLY_REVIEW.md` 与 `app/controllers/finance/transactions_controller.rb.orig`。最终归档也保存这些文件。
- 发现文件遗失，先按校验清单核对，在独立临时目录展开目标提交，再核验差异和未跟踪归档。仅恢复确认缺失、归属明确的路径。运行中的代码、数据库和个人凭据不属于此次源码快照。此前 Claude 留下的测试数据库见 [状态板第 6 节](CODEX-TRANSFER-STATUS.md)，生产 Mac 的 Git 状态仍未知。

## 暂停中的工作树

| 工作项 | 最新已保存证据 | 下次的第一步 |
| --- | --- | --- |
| B02 传输 v2 | 未提交。37 个 Rails 测试、279 个断言，146 个客户端测试、9 个文件及 tsc 通过。包含跨账单共享分摊和网站同步再导出两项修正。 | 核对共享 payout 输入顺序与证据目标、旧请求缺少 settlement_parts 的边界，检查 Data 页拒绝提示。 |
| B08 预测 | 未提交。五个回归在基线失败；最终 179 个测试、1,813 个断言通过。 | 按 WS07 的四个精确路径审查并单独提交。 |
| B09 净值 | 未提交。最终 160 个测试、2,772 个断言通过。历史截止日包括结算发生在截止日之后的情况。 | 验证当日 AccountFacts 对未来结算日期的处理，然后单独提交。 |
| B01 账本 outbox | 未提交。最终聚焦 69 项、4,222 个断言通过。前一版相邻 738 项、12,275 个断言通过。最终相邻复验在暂停时中止，性能对比和最终独立签核待办。 | 从 WS02 最后一轮的覆盖和性能结果继续；先认领 schema.rb 与所列产品路径。 |

## 已提交、验证和剩余覆盖

| 项目 | 本地 main 与证据 | 接手要点 |
| --- | --- | --- |
| PDF 日期回归 VL2-13、客户端移植 | Rails `e1073064`，客户端 `d009abd7`。新 Rails 测试在原实现上出现一项断言失败和一项异常。修复后 149 个测试通过。独立集成验证 23 个 Rails 测试、105 个断言，72 个 Vitest 测试和 TypeScript 检查通过。 | 已修复无充分证据时静默错月、参考日期导致整单拒绝的问题。 |
| Command、AI 与报表 | `56bb4695`、`8cc346a0`，对应已存在的 `c0ebef3c`。39 项定向测试及 627 项相邻测试通过。冻结时钟下的请求断言已改为按 UUID 查找。 | CX-B10 登记为已提交。另行核对 BAIE 测试覆盖和高影响验收，外部服务未实测。 |
| 身份 / 注册 CX-A01 | 隔离导出 `115dd3a5`，身份服务 30 项、Rails 3 项与 25 个断言通过。 | 只完成定向独立验证；登记表保留尚欠的提交、设备及外部流程覆盖。 |
| 客户端复数翻译 CX-B19 | `020a8154`，独立导出，51 个测试和 TypeScript 通过。 | 五个旧断言已复核；其余低优先级字符串见 LOW。 |
| 设备快照删除 CX-B11 | `b83ffc6d`，补注册 native 命令及孤立 WAL、SHM、partial 文件处理。77 个 Rust 单测、4 个集成测试、6 个客户端测试和 TypeScript 通过。 | 只验证了隔离测试路径。未操作用户数据库或安装中的应用。 |

## 安全暂停时的责任分配

| 实际模型 | 最后一项工作 | 恢复依据 |
| --- | --- | --- |
| 主会话 GPT-6.2 Astra | 活动指挥、跨组协调、权限审计、B10/B11/B17/B19、B02 初次整合 | 状态板、验证记录及本文件 |
| GPT-6.2 Astra，journal_resume | B01 账本 outbox，认领前缀 codex-b01-r；本币冲销、集合写入、类别及关联来源标记 | [WS02 检查点](workstreams/WS02.md) |
| GPT-6.2 Sol，pdf_recovery | A10 已提交；随后审查并修正 B02，包括跨账单共享结算和二次导出 | [WS05 检查点](workstreams/WS05.md) |
| GPT-6.2 Sol，client_verify | B17 独立验收、B01 独立审查，随后 B08 预测、B09 净值与历史结算 | [WS07 检查点](workstreams/WS07.md) |

早期代理 architecture、pdf、verification 分别由 Astra、Sol、Sol 执行。在服务器中断与恢复期间已核对并保存其成果。历史 Claude 的九个开发和验证代理已在转移前停止。新会话依次认领要继续的路径，使用新的独立验证者处理高风险改动。当前硬件共享三格重型测试槽；并行代理数量以新运行时实际能力为准。

## 下一步与完整计划

[机器可读登记表](CODEX-TASK-REGISTRY.json) 列出 82 项任务的依赖、提交、验证、验收和所有者决策。每个工作流的最新检查点优先于旧提示词中的历史状态。恢复顺序如下。

1. 优先收束 B01、B02、B08、B09 的现有工作树；先阅读对应工作流中最新暂停记录，比较归档清单。B01 注意 schema、另一台 Mac 的信号表文件，以及性能基线。B02 已应用三份 WS05 diff，勿重复应用。B08/B09 分开验收和提交。同步继续 CX-A01 尚余的独立审查。
2. B02 合入后推进 B03 官方账户传输及 B07 时钟偏差。B03 需要归档格式 3 携带分摊 final/prior_lifecycle；真实官方账户同步仍需专项授权。设备生命周期 B04 同样涉及 store.ts，串行认领。B05 汇率历史回填要验证中间缺口，B06/B20 保留现有 fixture 与验证记录。
3. 其余 WIP 包括 B12/B13 报表与交易 CSV、B14–B16 数据库迁移审查及测试基础设施、A11 后的 B18 金额显示。WS11 性能数据须标注实测条件。完整修复集落地后由 A09 统一验收，避免重复全量测试。
4. 架构依赖包括 B01→D01 历史本位币重估，A04/A15→D04→D02（另需 B01/B07），B08/B09 加另一台 Mac 的 X03→D03 估值实施。D03 的契约设计可先做。D05、D07 分别取决于 FIE V2 和作业基础设施决定。按登记表继续财务生命周期、同步、预算、积分、性能及发布准备。
5. 保留 [Claude 全量移交](CODEX-HANDOFF.md)、[原始任务映射与最后归属](CLAUDE-CHECKPOINT.md)、[当前架构](CURRENT-ARCHITECTURE.md)、[目标架构](TARGET-ARCHITECTURE.md)、[设计队列](REMAINING-FABLE-QUEUE.md)、[独立验证](PRE-FABLE-VERIFICATION.md)、[冲突登记](CONFLICT-REGISTER.md) 和 [所有者决策](OWNER-DECISIONS.md)。WS01–WS12、LOW、OOS 的专属记录均在 workstreams/。每次完成验证后同步状态板和登记表。

## 最终状态

本轮最后的产品提交为 `b83ffc6d`，其后的暂停提交只保存交接文档。82 项登记任务中现有 50 项可接手（含已验证的未提交 WIP）、15 项已提交待验、5 项已独立验证、12 项阻塞、0 项在执行。精确快照提交和文件列表见本机最终备份。所有新会话均可直接从该状态继续。
