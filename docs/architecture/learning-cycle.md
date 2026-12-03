# Local-first BAIE learning

## Operate the Mac Development app

Sign in to BillieWeather Dev as an operator listed in the Development backend's `BILLIE_ADMIN_OWNER_IDS`. Open **Settings → Features & Sidebar → AI Connections → Open AI Connections → Learning Control Center**. You can leave personal routing off. Choose **My tenant** or **Global reviewed knowledge**. The tenant is derived from the authenticated session. Each scope has its own deadline, evidence cursor, budget checks and knowledge history. Normal clients receive approved rules through their existing authenticated finance sync.

**Start local learning** claims the current evidence and candidate versions. Review the state, evidence count, local summary, and optional observation to nominate. **Submit for validation** asks the server to validate and commit the result. Keep the panel open during review for lease renewal. **Resume local review** takes up an existing local run for the same operator. **Cancel active run** relinquishes a live lease. The history records failure, expiry, cancellation, partial progress, success and rollback. **Save schedule** accepts a cycle from one hour to 90 days and a cloud fallback switch for this scope. **Review rollback** previews the target version. Confirm to append a new revision restoring eligible knowledge through that version. Version zero withdraws published knowledge. The server rejects restoration that would reactivate a merchant against current evidence or resurrect an obsolete public alias. Restoring a monthly observation requires two complete, valued months that still satisfy its original predicate.

**Review synthetic cases with this connection** sends the existing synthetic exercise only after a personal route and explicit consent are present. The server independently recomputes outcomes from its authorized evidence. The manual observation field accepts only the named outflow and spending-growth candidates. No transaction descriptions, balances, receipts, model prose, credentials, or source patches are accepted by the local proposal interface.

### Cloud retry and attended review

Each failed cloud attempt retains its scope and evidence interval. Transient failures use a five-minute delay. After three failures on the same input, the worker holds that interval for local review. `BILLIE_LEARNING_MAX_CLOUD_FAILURES` accepts 1–100 and defaults to three. The hold applies to tenant and global scopes. Other eligible books continue, and new evidence opens a new interval. A local success records the reviewing run on the held failure. No automatic retry modifies the cloud schedule setting.

The Development control center shows the next retry or a pending review. **Review failed cloud run locally** starts a fresh, fenced local run if the latest failed cloud run still matches the evidence cursor, knowledge revision and catalog. The failed run stays in history. Its identifier and the local run identify the review in both directions when it resolves a hold. Older failures without a recorded input knowledge version use ordinary local learning. The server recomputes candidates and validates the local proposal. The CLI accepts `bin/baie-learning --scope tenant --replay-of FAILED_RUN_UUID` with deterministic review by default.

## Use Codex CLI, Claude Code or a local model

From the repository root, run one of these commands in your terminal:

```shell
bin/baie-learning --scope tenant --assistant deterministic
bin/baie-learning --scope tenant --assistant codex
bin/baie-learning --scope tenant --assistant claude
bin/baie-learning --scope global --assistant local
```

The helper signs in interactively to the Development Rails service at `127.0.0.1:3000`. Enter your Development login, password and optional one-time code at the prompts. It keeps the session token in memory, renews the lease every 45 seconds and revokes its session on exit. In deterministic mode it calculates the S0 coverage from the claimed counts and constructs a closed-form proposal.

For assisted review, use a separate terminal in an empty directory and start your chosen tool with `codex`, `claude`, or your local model's usual command. Keep that tool in the empty directory with file and tool access disabled where supported. Review the displayed evidence and authorize sharing before copying the aggregate counts, candidate versions and proposal template into the tool. Ask it to review the statistics and return one JSON object matching the template. Paste the one-line result into the helper and confirm submission. The helper is the only participant authenticated to BillieWeather. Its protocol has no database selector, SQL, tenant ID, arbitrary prompt, free-text rule, filesystem access or source-code execution. An incomplete or abandoned helper session releases its claim or expires after five minutes. An agent can separately propose algorithm or architecture changes through the project's human-reviewed development workflow.

## Scheduling and validation

PostgreSQL stores minimized counters and versioned knowledge continuously. A user's current transaction, correction and specific evidence validation proceed during collection. The first evidence opens a 168-hour default cycle. New evidence increments a scope-locked cursor without postponing the deadline. The run freezes a high-water mark and candidate versions at claim time. A successful validation commits run status, approved rules, processed cursor and the deadline together, using PostgreSQL UTC time. Subsequent evidence remains pending. A success on day five moves an original day-seven deadline to day twelve. Changing the interval recalculates it from the last successful run or first collection. A partial batch leaves its deadline due for continued processing. Failed runs retain the deadline and receive a retry delay.

The cloud job runs `finance:knowledge_maintenance`. Render an hourly UTC check with `python3 ops/cloud-run/learning_schedule.py dev`. For example, `--check-every-hours 2` checks every two hours. The Cloud Run Job can run independently of any Mac. Each invocation admits at most 32 due scopes with cloud fallback enabled, unprocessed evidence, and an available lease. A transaction locks the account and scope, rechecks eligibility, then installs a unique run ID. Fenced writes reject stale and cancelled owners. The next check can reclaim expired work. A check interval, platform delivery delay or backlog can delay takeover past the deadline.

The deterministic worker needs zero API budget. Optional S2 nominations use the existing tenant's model-bound consent, reviewed aggregate fields, monthly slot, managed route, tier limits and gateway reservation. Usage reservations are associated with the learning run before transport. Cancellation cannot recall a request already dispatched. A local personal review has unknown cost unless supported billing data is available. The Control Center shows unknown amounts explicitly. Per-layer provider, coverage and billing observations are in **Development credentials and intelligence layers**. The control-center coverage delta compares classified S0 decisions divided by classified plus abstained decisions in two successful batches. The external-use delta compares classification attempts per S0 decision across those batches. These observed changes do not establish causal savings or classification accuracy.

Global batches consume the finite, repository-reviewed public merchant alias catalog and verify every exact alias against the shared merchant registry and canonical deterministic expense category. Tenant observations never enter that catalog. Successful publication writes an independent global version. Authenticated clients receive visible category keys with the owner's rules and atomically replace the cache under both version checks. A private rule or correction takes precedence. Global rollback also publishes a newer version. Routine local and cloud proposals update structured PostgreSQL knowledge only.

**Classification precedence** (context-aware; identical in `Finance::Categorizer#categorize` and finance-core
`Categorizer#explain`, pinned for both by `packages/finance-core/fixtures/classification-precedence-cases.json`):

1. **Explicit person rules** (`Finance::MerchantRule`, desktop book rules).
2. **Structural recognition**: transfers, income, card payments. Merchant knowledge never re-files an accounting
   movement as spending, so these invariants and the duplicate-entry protections are untouched. Learned knowledge
   applies only to money out with an exact merchant name (`Knowledge.merchant`).
3. **Approved personal learning** (active `KnowledgeRevision`). It overrides built-in merchant rules: genuine
   adaptation, not just gap filling. Example: a person's learned rule survives when System 0 later learns that merchant.
4. **Reviewed public override**: a catalog entry whose governed review decided the public rule is right.
5. **Built-in System 0** merchant knowledge (alias `category_defaults`, then keyword rules).
6. **Public reviewed knowledge** that fills System 0's gaps.
7. **Regional rules** (on import), then Uncategorized. **Model predictions** are only ever proposals the person approves.

A person's own history on a merchant blocks the public rule for it (`Knowledge.public_rules`). The synchronized snapshot
tags each rule `source: personal|public` (`override: true` for reviewed overrides). The desktop ranks rules exactly like
the server. A cached rule without a source ranks as public, so a stale cache never gains precedence.

**Public knowledge governance.** Before publication and on rollback, `Finance::ReviewedKnowledge.assess` classifies each
catalog entry against the current System 0:

- `publishable`: a gap. It is published.
- `superseded`: System 0 already files it under the catalog key. It is not published, which is not an error.
- `conflict`: System 0 files it elsewhere and no review has decided yet. It is not published. It is listed in the run's
  statistics and in `ReviewedKnowledge.review_queue`.
- `override`: the catalog entry carries a reviewed decision
  (`{"decision" => "override", "reviewed" => "YYYY-MM-DD", "reason" => …}`). It is published with `override: true`.

A decision is a repository-reviewed catalog change, so the catalog digest changes. That produces a `reviewed_catalog`
event and a new global cycle: the decision is versioned, synchronized and audited, and `LearningOrchestrator.rollback`
removes it like any publication. Alternatively, the review fixes System 0 itself. Integrity failures still refuse the
publication. Each global run records `{id, status, system0_key}` as provenance.

Since c72f995a, all three current catalog entries are `superseded`. A global run succeeds and publishes no public rules;
before c727b50b it raised. New catalog entries should target real System 0 gaps, or carry a reviewed override decision.

After the schema migration and normal role provisioning, render the supplemental least-privilege SQL with `python3 ops/cloud-run/learning_role_plan.py dev` (or `prod` for an independently authorized Production release). The command prints SQL only. Review the database name and release marker before applying the transaction under the target's deployment identity. It grants the existing Rails worker role access to the three learning tables and two sequences, limits which state fields may change, and preserves evidence and run identity. Financial erasure cascades from the tenant queue.

The release templates are ready to render offline. Deploying the job, Scheduler binding, runtime role grants and provider credentials to cloud environments is a separate operator action. Verify the first real scheduled takeover and signed-in manual submission in the intended environment after deployment.
