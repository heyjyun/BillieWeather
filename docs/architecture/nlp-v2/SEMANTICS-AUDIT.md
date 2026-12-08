# Financial semantics audit of the NLP V2 accounting-movement rules

Workstream B, session `claude-fccdda19-sem`, 2026-12-08. Independent review of
`packages/finance-core/schema/nlp/semantics.json` and `institutions.json` (follow-up item 2 of
[INTEGRATION-HANDOFF.md](../../handoff/nlp-v2/INTEGRATION-HANDOFF.md)), and of how category, kind and transfer
flags flow into totals. Lexicon before: 2026.12.1, 34 rules (25 general + 9 issuer). After: 2026.12.2,
37 rules (28 general + 9 issuer).

## Method

Every verdict below is based on observed behaviour. About 270 synthetic descriptions (English, Simplified and
Traditional Chinese; each with an amount sign and an account type) went through the real TypeScript engine
(`sharedNlp().classify`). They also went through `Categorizer#explain` with the engine and with `nlp: false`,
and then through `kindForCategorized`, so each line shows what is filed, which kind is stored, and how that
differs from the behaviour before the engine. The scripts were bundled with the client's esbuild and run under
Node 24.15.0. They lived in a scratch directory and are not part of the repository; the regression tests listed
under "Fixes" keep the important cases. No real statement was used.

How movement and money interact (classify.ts, categorizer.ts/.rb, domain.ts/.rb):

- The first rule in file order whose phrase matches (and which no veto blocks) is the rule considered. `dir` and
  `account` then filter it. An unknown account type counts as `asset`.
- A non-soft rule decides before structural recognition and before any merchant. A `soft` rule gives way to a
  recognized merchant or a descriptive term, but only for spending (money out, a liability account, or refund
  wording). For unexplained money in, a soft rule still decides.
- The stored kind comes from the category's tree: the Transfers subtree gives `transfer` (or `card_payment`), the
  Income subtree gives `income` **whatever the sign**, and any other category gives `expense` for money out and
  `refund` for money in. Totals, budgets, recurring detection and forecasts read the stored kind (see
  "Downstream impact"). So **a rule that files into Transfers removes the line from income and spending, and a
  rule that files into Income adds it to income**.

## Verdict per rule

C = correct, D = defect (fixed unless the findings table says otherwise), R = risk or convention the owner should
confirm. Rule ids are those after the audit. Rules marked new were split out of an existing rule.

| Rule | Verdict | Reasoning and observed examples |
| --- | --- | --- |
| `fee.bank` | D → fixed | Bare `overdraft` filed `OVERDRAFT PROTECTION TRANSFER TO CHECKING` (savings, out) as Bank fees. That made an own-account transfer count as spending on one leg while the other leg stayed a transfer (S-02). Generic wording (`late fee`, `service fee`, `annual fee`, `maintenance fee`, `account fee`, 年费) is not specific to banks: `HOA LATE FEE` and `PARKING SERVICE FEE` were Bank fees, where the keyword lists had said Housing and Transport (S-03). Both fixed. Specific fee wording (`overdraft fee`, `overdraft item fee`, `wire transfer fee`, `foreign transaction fee`, `atm fee`, 手续费, 跨行取款费) is correct, and so is `yields_to_entity` (`COMCAST LATE FEE` → Internet & TV). Added 货币转换费 / 货币兑换费 / 外币转换费 (S-16). |
| `fee.account` (new, soft) | C | The generic fee wording from `fee.bank`. A term or merchant decides (`HOA LATE FEE` → Property tax & HOA, `PARKING SERVICE FEE` → Parking & tolls); otherwise Bank fees at 0.9 (`ANNUAL FEE` on a card). |
| `interest.charged` | C | `INTEREST CHARGE ON PURCHASES`, `FINANCE CHARGE`, `LOAN INTEREST` (loan, out) → Interest charges (expense). |
| `dividend` | C (extended) | Dividends, capital-gain distributions, 基金分红 and 理财收益 → Investment income. `余额宝收益` was an Investment transfer (it fell through to `invest.transfer` on 余额宝) and so left income (S-12). Added 余额宝收益 / 零钱通收益 / 基金收益 / 收益到账. Reinvested dividends (money out) get no category: correct, because they are not spending either way. |
| `interest.earned` | C | Money in, asset accounts only: `INTEREST PAYMENT` (savings), 结息 and 利息 → Investment income. On a card or loan, money in with "interest" is not income: correct. |
| `tax.refund` | D → fixed, R | It had no account restriction, so `TAX REFUND` / `SALES TAX REFUND` on a card account became **Income**. Those credits are a tax adjustment of a purchase (S-11). It is now asset-only and vetoes "sales tax". **R:** a real tax refund files to the Income root (`IRS TREAS 310 TAX REF`, 个税退税). Economically it is a return of tax paid, not earnings (owner decision OD-S2). |
| `tax.property` | C | `PROPERTY TAX`, `COUNCIL TAX` and `PROPERTY TAX ESCROW` (loan, out) → Property tax & HOA. A property-tax refund is caught by `tax.refund` first (Income); the same convention as OD-S2. |
| `tax.paid` | C, R | IRS, state revenue departments and 个税 → Taxes. The vetoes for tax preparation and duty-free wording work (`TURBOTAX` → Professional services). **R (low):** bare `irs` and `comptroller` match anywhere (`FIRST STREET IRS PARKING` → Taxes), and `dmv` files vehicle registration as Taxes. All of these stay spending. |
| `income.bonus` | D → fixed | It had no account restriction and no veto, so `CASH BACK BONUS` and `CHASE SAPPHIRE BONUS` on a card account were Bonus income with semantic `payroll`. Card rewards are a rebate on spending (S-10). It is now asset-only and vetoes cash back, rewards, points, 返现 and 积分. **R (low):** a bank sign-up bonus on checking is labelled Bonus; it is income, under a payroll-sounding label. |
| `income.payroll` | D → fixed | `direct dep` / `direct deposit` sat in this rule, which comes before every transfer rule. So `DIRECT DEPOSIT FIDELITY` (a brokerage withdrawal) and `DIRECT DEPOSIT VENMO` were **Salary**, and `DIRECT DEPOSIT SSA TREAS 310` (Social Security) was Salary too (S-09). Those phrases moved to `income.direct_deposit`. Employer wording (payroll, salary, 工资, 代发工资, ADP, Gusto, Paychex) stays here. |
| `income.reimbursement` | C, R | `EXPENSIFY REIMBURSEMENT`, 报销 → Refunds & reimbursements, which sits under **Income**, so it counts as income and does not net the expense it repays (owner decision OD-S3). |
| `income.payout` | C, R | Stripe, Shopify, Airbnb and similar payouts in → Income (the Stripe transfer was a Transfer before the engine). This is right when the platform balance is not tracked. If it is tracked and the sales were recorded there, the payout is a transfer and income is counted twice. Low risk; a person can correct it. |
| `card.payment.received` | C, R | Money in on a liability with payment wording → Credit card payment (a transfer): correct, and better than before for a bare `PAYMENT` (it used to be a refund). **R (low, S-14):** a **loan** account is also a liability, so `LOAN PAYMENT` in on a loan is labelled "Credit card payment". The kind is still transfer, so totals are right. The label needs a loan/card distinction that `account` cannot express. `AMAZON PAYMENT` (in, card) is now a card payment where the keyword lists said a Shopping refund; ambiguous. |
| `card.payment.statement` | R (pre-existing) | `PAYMENT RECEIVED FROM ACME CORP` (checking, in) → Credit card payment, which hides customer income. The structural rule (`financial-schema.json` kind_inference: `payment received` on any non-liability account is a card payment) did the same before the engine: old result Transfers / card_payment. Changing the engine alone would change nothing, so this is reported to the kind-inference owner (S-15, OD-S5). |
| `card.payment.out` | D → fixed | Bare `epayment` / `e payment` filed `EPAYMENT COMCAST` as Credit card payment, a transfer. A utility bill left spending. The keyword lists had it as Utilities/expense (S-01). Those phrases were removed; issuer e-payments are covered by `institutions.json` and by `card epayment`. |
| `loan.mortgage` | C, R | Mortgage payments, escrow shortages and 房贷/公积金贷款 → Mortgage (expense). **R:** the whole payment counts as spending, principal included. Principal reduces a liability and is not consumption (owner decision OD-S1). `MORTGAGE INTEREST` lines are Mortgage too, which is acceptable. |
| `loan.vehicle` | C, R | Auto-finance names → Vehicle payment (expense). The same principal question as OD-S1. |
| `loan.payment` | D → fixed, R | `great lakes` and `upstart` matched restaurants and breweries (`GREAT LAKES CRAB SHACK`, `UPSTART BREWING CO` → Loan payments, S-04). They now need servicer wording (`great lakes ed`, `glelsi`, `upstart network`). The same names, plus `earnest` and `avant`, were in the `loan_servicers` merchant group, which decided for "GREAT LAKES CRAB SHACK" even after the rule fix. That group was narrowed too. **R:** principal as spending (OD-S1). `401K LOAN REPAYMENT` repays a person's own plan; it is labelled a loan payment (low). |
| `cash.atm` | C, R | ATM withdrawals and deposits → Cash withdrawal (a transfer). The `fee` veto works (`ATM WITHDRAWAL FEE` → Bank fees). **R (OD-S4):** a withdrawal is spending only if no cash account is tracked, and a cash **deposit** (tips, cash sales) is income, yet both are now transfers. Before the engine, a withdrawal was Uncategorized/expense and a deposit was Income. The name "Cash withdrawal" also labels deposits. |
| `invest.transfer` | D → fixed, R | `COINBASE FEE`, `BROKERAGE FEE` and `ROBINHOOD GOLD SUBSCRIPTION` were Investment transfers, so fees and subscriptions left spending (S-05). It now vetoes fee/fees/subscription/membership/手续费/robinhood gold. Buying and selling through a broker as a transfer is correct (`VANGUARD SELL` used to be Income). **R (low):** bare `fidelity` also names insurers and banks. Crypto purchases are transfers, which is right only if the holding is tracked. |
| `transfer.wallet` | D → fixed, R | `STARBUCKS ADD MONEY` was an Account transfer, so the coffee spending left the totals (S-07). The rule now yields to a recognized business for spending. **R (OD-S6):** for money in, `cash out`, `cashout` and `instant transfer` decide alone: `UBER INSTANT TRANSFER`, `DRAFTKINGS CASHOUT` and `CASH APP CASH OUT` are transfers. That is right when the wallet is tracked, and hides gig earnings or winnings when it is not. |
| `p2p` | C (by design), R | Zelle, Venmo, Cash App, 微信转账 and 红包 are recognized and deliberately left without a category. Money out stays spending (Uncategorized), and money in goes to the structural step as Income. **R (OD-S7):** `Zelle to John for rent` used to be Rent and is now Uncategorized, so totals stay right but the category is lost. A roommate paying back appears as income. |
| `transfer.own` | C (after split) | Only wording that names one's own account is left here (to/from sav, chk, savings, checking; acct xfer; 本人, 同名转账, 活期转定期). It is hard and correct. |
| `transfer.directed` (new, soft) | D → fixed, R | `xfer to`, `online transfer to`, `wire out`, `outgoing wire` and `wire transfer` were hard own-account rules. So `XFER TO LANDLORD` became a transfer and rent left spending; the keyword lists had it as Rent (S-08). These phrases are now soft, so a stated purpose decides (`XFER TO LANDLORD` → Rent). **R:** `ONLINE TRANSFER TO JOHN SMITH` and `WIRE OUT TITLE COMPANY CLOSING` are still transfers, as before the engine. `INCOMING WIRE` (in) is a transfer where it used to be Income (OD-S6). |
| `income.direct_deposit` (new) | C | `direct dep` / `direct deposit`, placed after the investment, wallet, person-to-person and own-transfer rules, asset accounts only, with a veto for Social Security. `DIRECT DEP BRIGHTWAY LOGISTICS` → Salary, `DIRECT DEPOSIT FIDELITY` → Investment transfer, `DIRECT DEPOSIT SSA TREAS 310` → Income (by the structural step). |
| `transfer.generic` | C, R | A bare transfer / 转账 / 汇款 → Transfers (soft). The `transferwise` veto and the fee veto work. A 汇款 **in** used to be Income and is now a transfer (OD-S6). `OPENING BALANCE` as a transfer is correct, because it is not income. |
| `check` | C | Only a whole-line check ("CHECK 1234"); `CHECKCARD STARBUCKS` and `CHECK ORDER FEE` are not caught. Deliberately no category. |
| `fee.generic` | C, R | Soft "fee". **R (low, S-13):** a soft rule gives way to a merchant that has **no category of its own** (the brokerage group), and the line then ends with no category (`COINBASE FEE` → Uncategorized). It stays spending, so only the label is lost. |
| `inst.*` (9 issuer rules) | C | Asset accounts, money out, issuer-specific wording → Credit card payment. They need the issuer's name together with payment wording, so they cannot catch a utility. They have no fee/refund vetoes; a "CHASE CREDIT CRD AUTOPAY REVERSAL" would still be a card payment (low; very rare). |

## Downstream impact

The trace covered Rails and finance-core/clients. Totals, budgets, recurring detection, forecasts and
tax-review flags read either the stored `kind` or the subtree-aware category tree. So a subcategory filed by
the engine is treated like its root:

- Income, spending and net cash flow: `Finance::Snapshot` / `LedgerReport` / `OverviewData` / `SpendingBreakdown`
  (Rails), and `snapshot.ts` / `spending.ts` / `overview/local.ts` (client). They read the stored kind (`Domain::COUNTED_KINDS`,
  `INCOME_KINDS`, `EXPENSE_KINDS`). Transfer and card_payment rows are excluded. A positive amount in an expense
  category is a `refund` that nets that category.
- Net worth and account balances depend only on balances (`BankAccount.net_worth_for`, `domain.ts balances()`).
  No category or kind enters, so a misfiled transfer never changes net worth. It does change income and spending.
- Budgets: `budget_scopes.rb` and `budget/scopes.ts` count expense and refund kinds through `tree.with_children`.
  Transfers and Income are excluded by kind.
- Recurring detection (`recurring_detector.rb`) groups by stored kind, and recurring rules take `tree.kind_of`.
- The cash-flow forecast (`cash_flow_forecast.rb`, `prophet_projector.rb`) uses `expense_kind`/`income_kind`. Only
  transfer-kind rules into a loan account count as repayments. Mortgage and loan payments filed as expenses are
  therefore forecast as spending (OD-S1).
- Tax review: Rails uses `tree.business?` (subtree). The client's `importer.ts` uses `businessNames()`, and
  `pipeline.ts`/`store.ts` use `tree.isWithin`.

So the economic meaning changes only where a rule picks the wrong subtree, which is what the per-rule verdicts
cover. Consequences that hold for every rule:

1. **Income-kind categories ignore the sign** (`kindForCategorized`, domain.rb:124 / domain.ts:162). A line filed
   in Salary, Bonus, Investment income or "Refunds & reimbursements" is income even when the money goes out. All
   engine rules that file into Income are `dir: "in"` (enforced by the validator), so the engine cannot cause this.
   A person's manual choice can.
2. **"Refunds & reimbursements" is under Income.** An employer reimbursement counts as income instead of netting
   the expense. A merchant refund filed under an expense category nets correctly. The label suggests both, and
   only the second behaves like a refund (OD-S3).
3. **Card payments are never counted twice.** The checking leg (`card.payment.out`, `inst.*`) and the card leg
   (`card.payment.received`) are both transfer-kind. The fixed defect S-01 was the opposite failure: a real
   expense counted as a payment.

### Comparisons of category names with root names (after 0118e215)

| Place | State |
| --- | --- |
| `clients/universal/src/services/importFile.ts:101` (PDF import with a known account type) | **Defect, fixed** (S-17). `row.taxReview = row.category === "Business"` overwrote the correct flag, so "Software & services" or "Office supplies" rows from a reviewed PDF were never flagged for tax review. It now calls the new `isBusinessCategory()` (importer.ts), the same test as `parseStatement`. |
| `packages/finance-core/src/ledger/domain.ts` `legacyKind`, `app/models/finance/domain.rb` `legacy_kind` | **Latent defect, fixed** (S-18). `category === "Transfers"` only. The client reaches it for a stored row with an invalid kind, and for a web copy without a kind (`store.ts:89`, `:1631`). There a "Credit card payment" row became income or expense. It now uses the default names (`defaultKindOfName` / `DefaultCategories::BY_NAME`), like `kindForCategorized`. The Ruby method has no caller; it was fixed to keep the two ports identical. |
| `packages/finance-core/src/ledger/organize.ts:59`, `src/universal/pipeline.ts:695` | Literal comparison only when there is no tree; both production callers always pass one. Not reachable; left alone. |
| `app/services/finance/ai_categorizer.rb:75, :104` | Compares the first segment of a "Root > Leaf" path. Correct for the paths the app sends. A legacy client API caller that sends a bare "Credit card payment" or "Salary", or a renamed root, is not caught. FIE V2/BAIE own this file: documented, not changed (X-1). |
| `packages/finance-core/src/importer.ts` `businessNames()` | Covers Business and its default subcategories. A Business subcategory a person created is not flagged in the client (Rails flags it). Low; documented (S-19). |

## Findings

Severity: high = an amount moves into or out of the wrong total; medium = the wrong total in narrower cases, or
the wrong kind of category; low = the wrong label inside the right total.

| ID | Severity | Rule or file | Failing example (before → after) | Status |
| --- | --- | --- | --- | --- |
| S-01 | high | `card.payment.out` (bare `epayment`) | `EPAYMENT COMCAST` −120 checking: Credit card payment/transfer → Internet & TV/expense | fixed |
| S-02 | high | `fee.bank` (bare `overdraft`) | `OVERDRAFT PROTECTION TRANSFER TO CHECKING` −100 savings: Bank fees/expense → Account transfer | fixed |
| S-08 | high | `transfer.own` (`xfer to`, `wire out` …) | `XFER TO LANDLORD` −1500: Account transfer → Rent | fixed (soft `transfer.directed`) |
| S-09 | high | `income.payroll` (`direct deposit`) | `DIRECT DEPOSIT FIDELITY` +500: Salary/income → Investment transfer | fixed (`income.direct_deposit`) |
| S-05 | medium | `invest.transfer` (no fee veto) | `COINBASE FEE` −1, `ROBINHOOD GOLD SUBSCRIPTION` −5: Investment transfer → spending (Uncategorized) | fixed |
| S-07 | medium | `transfer.wallet` (`add money`) | `STARBUCKS ADD MONEY` −25: Account transfer → Coffee & tea | fixed |
| S-10 | medium | `income.bonus` (any account) | `CASH BACK BONUS` +5 credit card: Bonus/income → Uncategorized/refund | fixed |
| S-11 | medium | `tax.refund` (any account) | `SALES TAX REFUND` +3 credit card: Income → Uncategorized/refund | fixed |
| S-12 | medium | `invest.transfer` / `dividend` | `余额宝收益` +3: Investment transfer → Investment income | fixed |
| S-03 | medium | `fee.bank` (generic fee wording) | `HOA LATE FEE`: Bank fees → Property tax & HOA; `PARKING SERVICE FEE`: Bank fees → Parking & tolls | fixed (soft `fee.account`) |
| S-04 | medium | `loan.payment` and merchant group `loan_servicers` | `UPSTART BREWING CO`: Loan payments → Alcohol; `GREAT LAKES CRAB SHACK`: Loan payments → no category | fixed |
| S-17 | medium | `clients/universal/src/services/importFile.ts:101` | PDF row "Software & services": taxReview false → true | fixed |
| S-18 | medium (latent) | `legacyKind` / `legacy_kind` | row "Credit card payment" +170 without a kind: income → transfer | fixed |
| S-15 | medium | `card.payment.statement` and kind_inference `payment received` | `PAYMENT RECEIVED FROM ACME CORP` +5000 checking → Credit card payment (income hidden); the same before the engine | **not fixed**: structural owner (OD-S5) |
| S-06 | medium | `transfer.wallet`, `transfer.generic`, `transfer.directed`, `cash.atm` for money in | `UBER INSTANT TRANSFER` +25, `DRAFTKINGS CASHOUT` +500, `INCOMING WIRE` +5000, `ATM CASH DEPOSIT` +200, 汇款 +5000: transfer (before: Income) | **not fixed**: owner decision OD-S6 / OD-S4 |
| S-20 | medium | (no rule) loan proceeds | `PERSONAL LOAN DISBURSEMENT` +5000, 贷款发放, `CASH OUT REFI PROCEEDS`: the first two are Income (structural), the third is a transfer | **not fixed**: a new rule needs a decision on how proceeds are recorded (OD-S8) |
| S-14 | low | `card.payment.received` on loan accounts | `LOAN PAYMENT` +300 loan → labelled "Credit card payment" (kind transfer, totals right) | not fixed (needs a loan/card account condition in the engine) |
| S-13 | low | soft rules against a merchant with no category | `COINBASE FEE` → Uncategorized instead of Bank fees | not fixed (engine change; spending is right) |
| S-16 | low | `fee.bank` (CJK FX fee) | 货币转换费 −1 card: Uncategorized → Bank fees | fixed |
| S-19 | low | `importer.ts businessNames()` | a person's own Business subcategory is not flagged in the client | not fixed |
| S-21 | low | `tax.paid` (bare `irs`, `comptroller`, `dmv`) | `FIRST STREET IRS PARKING` → Taxes | not fixed (stays spending) |
| S-22 | low | `invest.transfer` (bare `fidelity`), `loan_servicers` (`sofi`) | an insurer or bank of that name → Investment transfer or Loan payments | not fixed |

## Fixes made (lexicon 2026.12.2)

- `semantics.json`: S-01, S-02, S-03 (new soft `fee.account`), S-04, S-05, S-07, S-08 (new soft
  `transfer.directed`), S-09 (new `income.direct_deposit`), S-10, S-11, S-12, S-16. `merchants.us.json`:
  `loan_servicers` names narrowed (S-04). `manifest.json` version 2026.12.2.
- `importer.ts` exports `isBusinessCategory()`, and `importFile.ts` uses it (S-17). `legacyKind` / `legacy_kind` (S-18).
- Parity fixture regenerated with `UPDATE_NLP_FIXTURES=1`. Of the 1,178 cases, no category, semantic or
  "decided" flag changed. 13 lines changed in score or evidence text (generic fee wording 0.95 → 0.9, directed
  transfers 0.9 → 0.85, direct deposits 0.95 → 0.9). The benchmark's dev and validation accuracy and wrong-category
  rates are unchanged; only calibration bucket counts moved.
- Regression tests: `packages/finance-core/test/nlp/engine.test.ts` ("audit, money out/in"),
  `test/services/finance/nlp/integration_test.rb` (categorizer), `packages/finance-core/test/ledger.test.ts` and
  `test/services/finance/domain_contract_test.rb` (legacyKind).

## Owner decisions

| ID | Question | Current behaviour |
| --- | --- | --- |
| OD-S1 | Should a mortgage, vehicle or loan payment count in full as spending, or should principal be a transfer to the loan account? | Full payment as an expense (Mortgage, Vehicle payment, Loan payments). This is the common personal-finance convention. Principal is not consumption, and the forecast also treats it as spending. |
| OD-S2 | Is a tax refund income, or a reduction of Taxes? | Income root. |
| OD-S3 | Should "Refunds & reimbursements" (under Income) count as income, or move out of Income so it nets the expense? | Income. |
| OD-S4 | ATM cash: should a withdrawal be a transfer (only right when cash is tracked) or spending ("Cash & ATM")? Should a cash deposit be a transfer or income? | Both are transfers. |
| OD-S5 | `payment received` / `payment thank you` as money in on a known checking or savings account: card payment or income? This needs a change to `financial-schema.json` kind_inference, not to the engine. | Card payment (transfer), before and after the engine. |
| OD-S6 | Money in from a wallet cash-out, an instant transfer, an incoming wire or a bare 汇款, when the source account is not tracked: transfer or income? | Transfer (before the engine: Income). |
| OD-S7 | Person-to-person money in counts as Income. Should it stay Uncategorized for review instead? | Income. |
| OD-S8 | How should loan proceeds be recorded (a liability increase, not income)? | Income (structural). |

## For other campaigns

- **X-1 (FIE V2 / BAIE)**: `app/services/finance/ai_categorizer.rb:75,104` recognizes the Transfers and Income
  roots by the literal first segment of a path. That is fine for full paths, but bare subcategory names from the
  legacy client API, or a renamed root, get through.
- **X-2 (Data Consistency / kind inference)**: S-15, `financial-schema.json` `kind_inference` treats `payment received`
  as a card payment on any non-liability account (OD-S5).
- **X-3 (same)**: the income-kind tree wins regardless of sign in `kindForCategorized`/`kind_for_categorized`. That is
  intentional, but a person's choice of Salary for money going out reduces income instead of counting as spending.
