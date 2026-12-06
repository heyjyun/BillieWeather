# Private Beta mail state

Owner decision 2026-12-05: Postmark sending is suspended for the Private Beta (account suspended; see the Postmark note in memory/release docs). The integration, the `billie-prod-postmark-token` and `billie-prod-mail-from` secrets, and all security controls stay in place.

## The switch (Rails only, default off)

`python3 -I ops/cloud-run/activate_prod.py settings OUT.json --mail-delivery suspended` writes `rails.mail_delivery: "suspended"`. `deploy_prod.py` then sets `BILLIE_MAIL_DELIVERY=suspended` on Production Rails. Omitting the flag changes nothing. Identity is untouched (`MAIL_DELIVERY=postmark`; its only mail path, registration, is already refused while public registration is closed).

Under `suspended` (`MailDeliveryState`, `config/environments/production.rb`):

| Path | Behavior |
| --- | --- |
| New-browser sign-in notice, Google-link notice | not attempted |
| Welcome mail | skipped |
| Sign-in page "forgot password" link | hidden |
| `/users/password/new` and `POST /users/password` | redirect to sign-in with "temporarily unavailable" |
| Settings "reset by email" | "failed" alert, nothing sent |
| Account lock (unlock instructions) | account still locks; Devise mail is dropped locally (`perform_deliveries = false`), no 500 |
| Other Devise notices (password changed, email changed) | dropped locally, never sent |
| Demo Studio verification mail | dropped locally; it still reports "sent" until workstream A changes that controller |

## Reactivate

1. Confirm Postmark is active (`ops/cloud-run/postmark_test_send.py`).
2. Regenerate settings with `--mail-delivery postmark` (or without the flag) and deploy through `ops/release.sh`.

`BILLIE_MAIL_DELIVERY` is protected configuration in `env_guard.py`: a deploy cannot silently drop it.
