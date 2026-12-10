# WS04 WIP patches

`client_api_finance_controller_reauth.patch` — the ClientApi half of O8 / N-ACCTDEL
(`DELETE /api/client/v1/finance?confirm=delete` requires `current_password` or a fresh `google_assertion`, through
`RecentAuthentication::Check`). Moved out of `app/controllers/client_api/v1/finance_controller.rb` at ~14:40 CST on
2026-12-10 so WS03/WS05 could take that file; the file was restored to HEAD after `git apply --check` passed.
It belongs with the rest of the O8 change set (`app/services/recent_authentication.rb`, `test/integration/client_api_finance_test.rb`,
`clients/universal/src/services/cloudManage.ts`, ...). Re-apply with `git apply` when the file is free, then commit with
that set. Saved copy of the whole WIP file: `~/.billieweather-dev/campaigns/claude-b2962c5e/wip-20261210T1302/`.
