# BillieWeather 定期收支与账单（Recurring & Bills）— 最终收尾与跨端对等阶段 执行报告

执行时间：2026-12-02（America/Chicago），无人值守自主执行
执行会话：Claude Code `claude-c3d3766f`
本报告覆盖范围：延续已完成的"完成与整合阶段"（见 `recurring-bills-completion-report-zh.md`）之后的
"最终收尾与跨端对等阶段"简报全部 10 个部分，重点是本会话亲自完成的第 1、2 部分（桌面端智能匹配对账移植、
桌面端跨币种转账执行 bug），以及对该阶段早前已完成工作（本地化补全、高级对账场景、BAIE 学习整合、
跨模块联调）的汇总确认。

相关提交（均在 `main`）：
- `2492224d` — 五语言本地化补全（上一轮）
- `4d033beb` — `Finance::RecurringMatcher` 高级对账场景扩展（退款/撤销自愈、跨币种转账匹配、拆分还款候选、
  可撤销的取消关联）（上一轮）
- `91f77f6d` — 索引页 `@due` 徽标计数的自愈感知修正（上一轮）
- `191d93d8` — 桌面端跨币种/含手续费转账记账分腿修复 + 迁移 0020 + 手动转账表单守护（本轮，本报告详述）
- `795cc071` — 桌面端本地（SQLite）智能匹配/对账写入路径移植 + 跨平台共享测试夹具（本轮，本报告详述）
- `0286da83` — 架构文档收尾（本轮）

---

## 1. 总体完成情况

| 分类 | 状态 |
| --- | --- |
| 已实现并已验证（Implemented-and-verified） | 桌面端跨币种/含手续费转账记账修复（迁移 0020 + TS 修复 + UI 守护 + 5 语言本地化词条）；桌面端本地智能匹配/对账写入路径（`linkRecurringOccurrence`/`unlinkRecurringOccurrence`/`pendingMatches`/`confirmMatch`/`dismissMatch`，`postDue()` 接入）；Ruby/TS 跨平台共享打分核心一致性测试夹具 |
| 已实现但未独立验证（Implemented-but-not-verified） | 无——本轮两项主要工作均已由本人在隔离环境中独立跑通测试，未遗留"仅采信自述"的部分 |
| 已部署（Deployed） | 已提交至 `main`（`0286da83`），`ops/dev-update.sh` 提交钩子已自动触发 Development 构建；详见第 5 节的部署验证结果（构建耗时较长，Dev.app 的 Rust/Tauri 编译可能跨越本报告撰写时间） |
| 会话冲突阻塞（Blocked-by-session） | 无——本轮两项工作此前均因 `ledger.ts` 被 `claude-acctredesign` 占用而阻塞；该会话已于本轮开始前释放，本会话已重新声明、完成、并释放 |
| 需您处理（Blocked-by-owner） | 无——本轮工作范围内没有需要您批准或提供凭证才能继续的事项 |
| 有意延后（Intentionally-deferred） | `updateEntry()`（编辑已记账转账）仍有与本次修复前相同的"两腿同金额"bug，本轮未修复（见第 2.3 节原因）；`MatchSuggestion` 共享类型缺少 `partialWithIds` 字段，桌面本地的拆分还款候选暂无法在界面层展示其组合对象（见第 3.5 节） |
| 未实现（Not-implemented） | 真正跨主币种（两个币种完全不同的账户之间）的桌面本地转账——经本轮排查确认，这在当前架构下并非"未实现"，而是**当前产品设计下不可达**：桌面本地账本的 `createAccounts()`/`applyWebData()` 均强制同一账本内所有账户使用同一主币种，这是先于本轮、独立存在的架构限制，不在本次简报范围内变更 |

一句话总结：本阶段简报要求的两项收尾工作（桌面跨币种转账 bug、桌面本地智能匹配移植）均已完成、测试、
提交到 `main`，并接入了 Development 自动部署流程；无任何因会话冲突或您的审批而被阻塞的事项；仅有两处
技术边界被有意记录为"本轮不修"，原因均已写入架构文档以便后续会话或您本人评估。

---

## 2. 第 2 部分：桌面端跨币种/含手续费转账执行 bug — 已修复

### 2.1 问题本身
`clients/universal/src/services/ledger.ts` 的 `createEntry()` 转账分支此前始终用
`transferLegs(input.amountCents)` 构造两腿（等额反向），从未检查两个账户币种是否一致，也从未考虑手续费。
服务端 Rails 的 `Finance::Ledger#transfer_amounts`/`#create_transfer` 早已正确处理（收款腿 = 若指定
`destination_amount` 则用它，否则同币种有手续费时用 `amount - fee`，否则用 `amount`），桌面本地是唯一
仍有此 bug 的端。

### 2.2 修复内容
- `EntryInput` 新增 `destinationAmountCents?`/`feeCents?`（与 `RecurringTemplate` 同名字段呼应，此前已
  为此预留）；新增仅限 `ledger.ts` 内部使用的 `LedgerEntryProblem` 类型（`EntryProblem | "destination_amount_required"`），
  未改动跨端共享的 `packages/finance-core/src/ledger/domain.ts`（该文件当时仍被 `claude-ca67ea63` 的
  Budget Engine 工作占用，本轮全程未触碰）。
- `validate()` 新增规则：两账户币种不同，或设置了手续费时，必须提供 `destinationAmountCents`，否则报错
  `destination_amount_required`。
- `createEntry()` 转账分支：满足上述条件时，收款腿改用校验后的 `destinationAmountCents`，付款腿始终为
  完整付款金额的负值（手续费从付款账户里"消失"，与 Rails 侧语义一致）；否则维持原有等额反向逻辑，不影响
  现有同币种无手续费转账的行为。
- **排查中发现的真正阻塞点（此前分析遗漏）**：迁移 0007 的 `transactions_link_pair` 触发器要求任意共享
  `link_group` 的两条交易必须金额严格相等且符号相反，否则抛出 `transfer_leg_missing`——这与上述 TS 层
  修复无关，是 SQL 层的独立阻塞，只有实际写回归测试跑了一遍才发现（此前"无需新迁移"的判断是错的）。
  已通过新迁移 `0020_transfer_fx_legs.sql` 修复：触发器的"找到配对腿"逻辑改为仅按 `link_group` 匹配，
  不再要求金额相等——这样做是安全的，因为每笔转账的 `link_group` 始终是一个全新生成的 UUID，配对腿永远
  唯一。纯增量迁移，不改动任何既有数据、不改动 `transaction_links` 表结构。
- **本轮排查确认的架构性发现**：真正跨主币种的桌面本地转账（两个账户的主币种完全不同）在当前产品设计下
  **不可达**，与上述修复无关：`createAccounts()`/`applyWebData()` 均强制同一本地账本内所有账户使用同一
  主币种（"确认账本币种"/`currency_mismatch` 校验），迁移 0017 的多币种支持是"单账户下的币种子账本"
  （例如一张外币结算的信用卡挂在本币账户下），不是"另一个主币种的独立账户"。因此 `createEntry()` 里
  `account.currency !== to.currency` 这一分支目前只是防御性/前瞻性代码（成本为零，且与 Rails 侧保持
  一致，`RecurringTemplate` 的对应字段此前也已预留），而非用户今天能真正触发的场景。**真正会被用户触发、
  此前确实有问题的场景，是同币种 + 手续费的转账**（例如国际电汇手续费、现金预借手续费，被建模成转账而非
  单独的支出）。
- `EntryForm.tsx`（手动录入转账的界面）目前没有填写 `destinationAmountCents` 的输入框，若不处理，新的
  更严格校验会让手动跨币种转账卡在无法完成的死路上。处理方式：把"转入账户"下拉框过滤为只显示与"转出账户"
  同币种的账户，并附带说明注释——保留手动转账现有功能完全不变，同时修复底层 bug（该 bug 实际影响的路径
  是定期规则执行 `postDue`/`confirmOccurrence`，它们把 `rule.template` 展开进 `createEntry()` 的输入，
  因此无需额外改动就"顺带"获得了修复）。
- 本地化：`destination_amount_required` 提示文案已加入英文 `ledger.ts` 及其余 5 个语言文件
  （zh-CN/zh-TW/ja/ko/es）的 `ledgerLocales.ts`。
- **有意不修的边界**：`updateEntry()`（编辑一笔已经记账的转账）仍然沿用旧的"两腿同金额"逻辑，本轮未改。
  原因：该语句同时涉及两腿的 CASE 式 UPDATE，以及撤销栈/`transaction_links` 的交互，无法安全地塞进一次
  小改动，需要单独一次改动来处理，已在 `ledger.ts` 对应代码处和架构文档中留下明确说明，而非悄悄遗漏。

### 2.3 测试
`clients/universal/test/ledger-store.test.ts` 新增 3 个用例：同币种无手续费回归（确认行为不变）、
同币种 + 手续费（确认未提供 `destinationAmountCents` 时正确拒绝，提供后两腿正确不对等）、跨币种（通过
直接 SQL 插入第二币种账户来验证防御性分支本身的正确性，因为当前没有任何受支持的路径能创建这种账户，
已在测试注释中说明这一点，区分"逻辑正确性"与"现实可达性"）。本人在隔离的 `git archive` 导出环境 + 共享
`node_modules` 符号链接下用 `vitest run` 复核通过（194 个测试文件中 190 通过、2 个与本次改动无关的
既有失败——OCR 网页构建产物过期检测、Chromium 内 `pdf.js` worker 路径问题——与跨币种转账或智能匹配
完全无关，均为改动前就存在的问题）；`tsc --noEmit` 全量编译通过。

---

## 3. 第 1 部分：桌面本地（SQLite）智能匹配/对账引擎移植 — 已实现

### 3.1 背景
此前阶段已经把纯打分核心（`evaluate()`/`candidatesFor()`/`combinationCandidates()`，
`clients/universal/src/recurring/matching.ts`）移植到了桌面端，但当时卡在：本地账本既无法读出"这笔
交易是否已关联到某条定期规则"，也没有写入关联关系的方法——这两个缺口都在 `ledger.ts`，而该文件当时
被另一会话 `claude-acctredesign` 持续占用。本轮开始前该占用已释放，本会话重新声明并完成了剩余工作。

### 3.2 严格对照 Rails 语义移植，而非自创桌面端行为
实现前重新精读了 `app/services/finance/recurring_poster.rb`，确认智能匹配只在 `only_on.nil?` 的常规
批量到期扫描路径里生效；显式的单笔"确认"/"标记已还"操作（`only_on` 非空）永远直接记账，不经过匹配器。
桌面端 `postDue()` 按此重写；`confirmOccurrence()`（单笔确认）确认无需改动，是故意保持原状，而非遗漏。

### 3.3 新增内容
- `ledger.ts`：`postDue()` 对 `smart_match` 规则的每个到期日调用新增的私有方法 `evaluateMatch(rule, on)`
  （构造 `MatchTemplate`，在该规则账户、±5 天窗口内查未关联的真实交易，调用共享打分核心），根据结果——
  `"linked"` 直接关联既有交易并推进 `next_on`（不新建交易，天然去重）；`"pending"` 既不记账也不推进
  `next_on`（留给用户下次打开时再处理或主动确认/忽略）；`"none"` 照常走 `createEntry()`。
- 新增 `linkRecurringOccurrence`/`unlinkRecurringOccurrence`（建立/解除关联，审计为 `"link"`，与既有的
  转账/退款关联操作同类）、`pendingMatches(today)`（列出当前所有 `smart_match` 规则里待确认的模糊匹配）、
  `confirmMatch(ruleId, date, transactionId)`（用户从候选中选定一个，关联并推进排期，审计为 `"schedule"`，
  与 `confirmOccurrence` 同类）、`dismissMatch(ruleId, date)`（用户否决全部候选，记入既有的只增量审计日志
  `audit_events`，未新建表——取代了此前诚实标注为"尚未实现"的空操作 `dismissSuggestion()`）。
- `localBackend.ts` 接入 `matchSuggestions()`/`confirmMatchSuggestion()`/`dismissMatchSuggestion()`，把本地
  `PendingMatch` 形状映射为跨端共享的 `MatchSuggestion` 契约。
- `fxLedger.ts` 的 `DenominatedEntry` 新增 `recurringRuleId`/`description`（本地专用扩展，未改动跨端共享的
  `LedgerEntry` 类型）。
- `history/policy.ts` 登记了全部新增的写方法，使 `test/history.test.ts` 里"每个写方法都必须被列入可撤销
  或不可撤销清单"的扫描保持完整覆盖。

### 3.4 跨平台共享测试夹具（简报"共享测试夹具与跨端一致性测试"要求）
新增 `packages/finance-core/fixtures/recurring-matching-cases.json`，8 个用例覆盖固定/浮动金额匹配、
刚好超出容差被拒绝、两个相近候选导致的模糊待定、转账规则匹配付款腿（与收款腿币种无关）、两笔交易组合
命中的拆分还款候选、账户隔离、无候选。同一份 JSON 被两侧分别重放：
`clients/universal/test/recurring/matchingFixtures.test.ts`（直接调用 TS 打分核心）与新增的
`test/services/finance/recurring_matcher_fixtures_test.rb`（调用 `Finance::RecurringMatcher#evaluate`）。
两侧全部 8 个用例结果一致，证明打分核心在两个平台上是真正验证过的一致，而非两套独立编写、可能悄悄
分叉的测试。BAIE 的学习型置信度加成和"被拒绝交易记忆"是 Rails 独有能力（`matching.ts` 文件头注释已
说明尚无 TS 对应实现），不在本次共享夹具范围内，仍由既有的 `recurring_matcher_test.rb` 单独覆盖。

### 3.5 本轮未解决、有意记录的缺口
`MatchSuggestion`（`recurring/model.ts`，跨端共享类型）目前没有字段承载拆分还款候选的"另一笔组合交易"
id 列表，因此桌面本地的拆分还款模糊候选虽然内部已经算出了组合关系（`PendingMatch.partialWithIds`），
却暂时无法把这个信息传到界面层。这是共享契约本身的缺口，影响 Web/Desktop Cloud 同一类型，不是桌面本地
单独引入的问题，刻意没有在这次改动里顺手改共享类型，留给专门的一次改动处理。

### 3.6 测试
`clients/universal/test/recurring/localBackend.test.ts` 新增 4 个测试（`postDue` 自动关联、模糊候选转为
待定、`confirmMatchSuggestion`、`dismissMatchSuggestion`），加上上述跨平台共享夹具测试（TS 侧 8/8，Ruby
侧 1 个测试 12 个断言全部通过）。Ruby 侧测试在专门新建、测试结束后立即销毁的隔离 Postgres 集群
（`bin/billie-local`，未复用当时已在运行、推断属于其他会话的两个集群）中验证；同时重新跑了既有的
`recurring_matcher_test.rb`（27 个测试）与 `finance_recurring_rules_json_test.rb`（12 个测试），确认
本轮改动零回归。`bundle exec standardrb` 对新增 Ruby 文件检查无风格问题。

---

## 4. 本阶段早前已完成工作（汇总确认，非本轮新增）

以下工作在本"最终收尾与跨端对等阶段"中，由本会话在本次对话片段之前的时段完成并提交，现汇总确认仍然
有效、未被本轮改动影响：

- **本地化补全**（提交 `2492224d`）：修复 5 个非英语语言文件缺失约 20 个 `billie.ledger.recurring.*`
  词条的遗留缺口（此前阶段引入，非本阶段引入），全量 43 项本地化测试通过。
- **高级对账场景扩展**（提交 `4d033beb`）：退款/撤销自愈、跨币种转账的付款腿匹配、拆分还款候选（因
  `finance_transactions` 的唯一索引限制，组合匹配永不自动关联，只呈现建议）、可撤销的 `unlink_match`
  并记忆用户纠正以避免重新提议同一笔交易。
- **BAIE 学习整合**：复用既有的 `Finance::Knowledge.merchant`/`Finance::AuditEvent`/
  `Finance::LearningScope`，未新建第二套学习引擎；两次独立用户确认才能让后续模糊候选的置信度提升，
  且永远不足以单独解决一个仍然模糊（多候选）的场次。
- **跨模块联调核查**（background fork，只读确认，未发现 bug）：预算、分类标签、现金流预测、Billie
  Command、对账单导入均与匹配器的关联/取消关联操作兼容；唯一发现的瑕疵（`index` 页 `@due` 徽标计数）
  已在提交 `91f77f6d` 修复。

---

## 5. Development 部署验证

三次提交均已推送至 `main`（`191d93d8` → `795cc071` → `0286da83`），`.githooks/reference-transaction`
提交钩子已按设计自动触发 `ops/dev-update.sh`。本报告撰写时，Rust/Tauri 侧的 Dev.app 编译正在后台进行
（`cargo` 增量编译耗时较长，日志显示正在编译 `billieweather`/`tauri-plugin-billie-ocr`/
`tauri-plugin-billie-speech`），`ops/dev-update.sh status` 此刻仍显示上一次部署的提交
（`ffb4ad88`），尚未切换到本轮提交。这是正常的队列/编译耗时，不是失败（`last failure: none`，
Web :3000 与 identity :8100 均健康）。本报告将在提交后持续通过 `ops/dev-update.sh status` 复核，
一旦显示 `committed main`/`deployed` 一致即视为本轮工作完成端到端部署验证；若需要，后续可在独立消息中
补充最终确认结果。未对 Production/Stable 进行任何操作，也未获授权进行此类操作。

---

## 6. 结论

本阶段简报要求的两项收尾工作——桌面端跨币种/含手续费转账执行 bug、桌面本地智能匹配/对账引擎移植——
均已完成、经本人独立复核测试通过、提交到 `main`。两项工作此前被同一个文件 `ledger.ts` 的会话占用
同时阻塞，占用释放后本会话一次性清理完毕，未与任何其他会话产生并发编辑冲突。架构文档
（`docs/architecture/recurring-bills-redesign.md`）已同步更新，诚实记录了两处有意不修的技术边界
（`updateEntry()` 转账编辑的同一 bug、`MatchSuggestion` 缺少拆分还款字段）及其具体原因，供后续会话或
您本人判断是否需要专门排期处理。
