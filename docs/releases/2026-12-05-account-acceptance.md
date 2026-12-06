# Production account acceptance, 2026-12-05 (run 2026-12-06 01:46Z): BLOCKED at email delivery

Session `claude-aca61274-acct`, on the owner's 2026-12-05 instruction ("Complete synthetic-account registration and
email verification testing where safely possible"). Target: Production serving c4034493 (audit `deploy` gate
2026-12-05T15:48:07Z: `billie-prod-rails-00021-qj9` `rails@sha256:557495c2…`, `billie-prod-identity-00013-f62`
`identity@sha256:6beb2bf3…`, both 100 %, re-checked with `gcloud run services describe` before the run).

Legend: PASS · FAIL · NOT RUN.

## Method

One synthetic address, `billie-acceptance-<UTC yyyymmddHHMM>@blackhole.postmarkapp.com` (the script refuses any
address outside `@blackhole.postmarkapp.com`), through the real public sign-up page in headless Chrome
(Playwright, `waitUntil: "load"`). The plan was to read the verification and reset links from Postmark's outbound
messages API, with the `billie-prod-postmark-token` server token read from Secret Manager into process memory
only. The token, links, passwords and app session token were never printed or written to disk. The script stays in
the session scratchpad, outside the repository. The owner allowed exactly one run, which stops at the first
failure and then cleans up.

## Results

| # | Step | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Sign-up page and Identity config | PASS | `GET /users/sign_up` 200; `GET id…/v1/config` 200 (`email_registration_open: true`, `verification: link`, `mail_delivery: postmark`) |
| 1 | Register (Verify email) | **FAIL** | `POST id…/v1/registrations` **503** `mail_unavailable`. Identity log 01:46:47Z: `mail_delivery_failed kind=signup_link status=422 error_code=413` |
| 2–9 | Verification link, Sign up, sign in/out, password reset, client API sync (module preferences, statement upload/download), receipt upload, `/app`, `/app/insights`, AI Insight, app sign-out, account deletion | NOT RUN | The run stopped at step 1 as instructed. No AI request was made. |

**Cause.** Postmark API error 413 means "This account is not approved to send email." Postmark rejects the message
at the account level, so the cause is outside the code. Read-only Postmark check (counts and dates only): server
"BillieWeather Production", delivery type Live, 21 outbound messages in total, and the last message accepted at
2026-12-01 23:29Z. Nothing has been accepted since then. On 2026-12-01 at 14:04Z the error was 412 (account pending
approval: recipients must share the sender's domain).

**Impact (Production, now).** Every public email sign-up fails with "mail unavailable". Rails mail goes through the
same Postmark server, so password-reset and account-security emails cannot be delivered either. Google sign-up and
sign-in do not depend on Postmark. The release `acceptance` gate for c4034493 (01:40Z) passed because its
"verified web sign-up 200" check loads the page and never sends an email.

## Cleanup

- No Rails account was created, and nothing was signed in, uploaded or generated.
- Identity kept one `pending_registrations` row for the synthetic address with `status = 'failed'`. The password
  hash and link digest were cleared by Identity's own failure path (`registration.py` `register`). The 503 response
  carries no registration secret, so the row cannot be cancelled through the API. The hourly
  `billie-prod-identity-retention` job deletes it once it is 7 days past expiry, about 2026-12-14 01:47Z. The
  Production database was not queried or changed directly, and no other user's data was touched.
- Scratch files: the masked results and one network log. No secrets.

## BLOCKED BY OWNER ACTION

1. Restore Postmark sending: get the Postmark account approved (or reinstated) for the BillieWeather Production
   server. Agents may not contact or change third-party accounts.
2. Then re-run this acceptance (one synthetic blackhole account). The scratchpad script covers every step listed
   above, including cleanup.
3. The `ops/cloud-run/activate_prod.py` smoke `PENDING` text still says "verify the emailed code" (Identity now
   sends a one-click link). The file was claimed by `claude-b01a5ca5`, so it was left unchanged.
4. Consider making the release `acceptance` gate prove mail delivery, for example a Postmark send to the blackhole
   address. Loading the page alone is not enough.
