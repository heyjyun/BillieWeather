# OCR 阶段 H8 报告：财务文档与交易匹配

日期：2026-12-08　分支：`ocr-h3-h10`　提交：`e2baf62f`　实现：Sonnet 子代理（规格由 Fable 给出），Fable 复核并提交

## 结论

文档与账本交易的匹配模块已实现，输出只有“建议”。`autoActionAuthorized` 在类型上就是字面量 `false`：本模块不能附加、创建、
合并或删除任何记录。尚无界面、无持久化、无服务器端对应实现。

## 做了什么

代码在 `packages/finance-core/src/docintel/matching/`，入口 `matchDocument(document, assessment, ledger, options)`：

| 场景 | 行为 |
| --- | --- |
| 收据 → 交易 | 直接复用现有的 `matchReceipt`（`receipt/match.ts` 未改动） |
| 发票 → 一笔或多笔付款 | 有界子集搜索（最多 4 笔、12 个候选）；多个子集都成立时报 `ambiguous`；分期组合永不为 `exact` |
| 对账单行 ↔ 账本 | 金额、币种精确且日期在窗口内的一对一指派；已有一笔对应 → `already_recorded`；没有 → `missing_in_ledger`（只是提示，绝不创建）；账本重复 → `possible_duplicate`（绝不合并） |
| 退款/冲正 | 方向相反、金额相同、日期在后，作为建议关联，永不为 `exact` |
| 跨币种 | 只有文档自己印出两种金额，或账本交易带外币金额时才匹配，最高 `probable`；绝不计算或假设汇率 |
| 待入账 | 待入账的账本交易最高 `probable`；若有已入账的孪生记录，匹配已入账的那一笔 |

H2 的判定会限制匹配等级：未被 H2 验证的字段最高 `probable`；金额为 `conflicting_evidence` / `insufficient_evidence`
的行不产生匹配建议（记录原因）。两个候选同样合适时永远是 `ambiguous`，不是 `exact`。

## 测试与测量

- 2 个测试文件、34 个测试全部通过。
- 合成评估（种子 20260101；338 笔账本交易、433 份文档，含对抗场景：相邻两天同店同额、同额不同币种、退款金额等于另一笔消费、
  账本重复、账本缺失、分笔付款、待入账与已入账成对）：

| 指标 | 数值 |
| --- | --- |
| `exact` 建议 | 310，其中错误 0（精确率 1，召回 0.886，可关联文档 350） |
| `probable` 建议 | 16，其中错误 0 |
| `ambiguous` 占比 | 12.5 % |
| `none` 占比 | 12.2 % |
| 退款关联 | 10，全部正确 |

结果文件：`tools/ocr-bench/results/h8-matching.json`。

**这些是合成结果。生成器和匹配器出自同一作者，零错误关联不是零风险的证明。**

## 已知限制

- `LedgerTransaction` 没有银行参考号和卡号后四位，无法用它们区分同额交易。
- 对账单行没有一对多匹配。
- IR 里没有“外币金额与结算金额”字段，目前通过可选参数 `printedConversions` 传入。

## 未完成与边界

- 未从 `index.ts` 导出，没有界面和持久化。
- Rails 端的对账器（`receipt_reconciler.rb` 等）属于其他项目的共享领域，本阶段未改动；边界写在
  `docs/architecture/ocr/DOCUMENT_MATCHING.md`。
- 没有用真实账本验证。
