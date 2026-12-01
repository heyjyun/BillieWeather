# billieweather.com email: Cloudflare inbound forwarding and Postmark outbound

Inbound mail to four addresses is forwarded by Cloudflare Email Routing to the owner's personal mailbox. Outbound
transactional mail stays on Postmark. Neither product is paid for, and the application's email architecture is
unchanged.

| Address | Purpose | Inbound | Outbound |
| --- | --- | --- | --- |
| `admin@billieweather.com` | Postmark registration, third-party administration | forwarded | — |
| `support@billieweather.com` | customer support | forwarded | — |
| `hello@billieweather.com` | business inquiries | forwarded | — |
| `noreply@billieweather.com` | transactional sender (`MAIL_FROM`) | forwarded (bounces and replies) | Postmark |

Catch-all stays **disabled**. Mail to any other address is rejected.

## Current state (migrated 2026-11-30)

- Email Routing is **enabled** (status `ready`). MX `37 route1`, `83 route3`, `91 route2.mx.cloudflare.net`; SPF
  `v=spf1 include:_spf.mx.cloudflare.net ~all`; DKIM `cf2024-1._domainkey`. All are managed by Cloudflare.
- The four literal forward rules are enabled, the destination is verified, and catch-all is disabled.
- The owner confirmed Porkbun had no other forwards or mailboxes to keep.
- Backup of the removed Porkbun records: `~/BillieWeather-Releases/cloudflare/email-dns-backup-2026-11-30.json`.
  Manual rollback: disable Email Routing (it removes its own MX/SPF/DKIM), then re-create MX `10 fwd1.porkbun.com`,
  MX `20 fwd2.porkbun.com` and TXT `v=spf1 include:_spf.porkbun.com ~all` at the apex.
- Postmark DKIM and Return-Path were added on 2026-12-01 (see below). DMARC is published at `p=none` with Cloudflare
  DMARC Management reports. Production delivery was verified end to end on 2026-12-01 (see "Production delivery
  verified" below).

## Postmark DNS records (added 2026-12-01)

Added through the Cloudflare API, both **DNS only** (not proxied), TTL Auto. No other record was changed and no
second SPF record was created.

| Type | Name | Content | Cloudflare record ID |
| --- | --- | --- | --- |
| TXT | `20261201014525pm._domainkey` | `k=rsa;p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCsQScGhUJ6Cw2p8HshW7P87IO8fbSkxXvrMvMCNHkUQvg1TF+Fe1dttvFC6VxCt1hoN/7HMUcKk3IHZdeQP64ZI/izDWg5Z6b09zTZtuhybsE3eMULh1fh2v25n6azvWFY0By3/6ZWMzmL62U0t88dIP0AV/piC2stO6qu50W1LQIDAQAB` | `6f3892f8694cad92d7a4f8badba17e96` |
| CNAME | `pm-bounces` | `pm.mtasv.net` | `63941a01065e09050233e391b396d221` |

- Both records carry a Cloudflare comment `Postmark … (added 2026-12-01)`.
- Before the change, `pm-bounces` matched the proxied wildcard `*.billieweather.com` (the l.ink redirect). The
  explicit CNAME now takes precedence for that name only.
- Verified on 2026-12-01 at `dakota.ns.cloudflare.com`, `1.1.1.1` and `8.8.8.8`.
- Backup of the zone taken just before the change (12 records):
  `~/BillieWeather-Releases/cloudflare/dns-backup-before-postmark-20261201T015858Z.json`.
- Postmark domain `billieweather.com`: DKIM and custom Return-Path `pm-bounces.billieweather.com` are verified
  (confirmed by the 2026-12-01 test below).

## Production delivery verified (2026-12-01)

The owner authorized exactly one real transactional test email. It was sent with
`python3 -I ops/cloud-run/postmark_test_send.py` (needs `SSL_CERT_FILE=/etc/ssl/cert.pem` with python.org Python).
No further real test sends without a new owner authorization; acceptance registrations in the release runbook are
owner-authorized real emails too.

| Check | Result |
| --- | --- |
| Secrets | `billie-prod-postmark-token` v1 and `billie-prod-mail-from` v1 enabled (2026-12-01 02:11Z). MAIL_FROM is the bare address; code adds the display name. |
| Secret access | only `billie-prod-rails` and `billie-prod-identity`; no Dev SA; no SA impersonation grants (see the release runbook IAM section) |
| Postmark API | HTTP 200, ErrorCode 0, MessageID `aaeb6e74-254e-42ba-a0c3-6a26c0e657b4`, tag `release-test` |
| Envelope | From `BillieWeather <noreply@billieweather.com>`, To `admin@billieweather.com`, Subject "Verify your BillieWeather account", stream `outbound` (Default Transactional Stream, type Transactional) |
| Delivery | Delivered 2026-12-01 02:16Z to `route1.mx.cloudflare.net` (162.159.205.13), `250 2.0.0 Ok` |
| Cloudflare Email Routing | forwarded to the owner's Gmail inbox (PASS) |
| Gmail original headers (owner-verified) | SPF **pass** (Return-Path `pm-bounces.billieweather.com`), DKIM **pass** `d=billieweather.com`, DMARC **pass** (aligned on DKIM and SPF), ARC **pass**, Inbox (not spam) |

Application senders (all `BillieWeather <noreply@billieweather.com>`, stream `outbound`, open/link tracking off):
Rails `BilliePostmarkDelivery` (password reset, password changed, email changed, unlock, welcome, security notices)
and the Identity API `PostmarkMailer` (registration verification code, existing-account notice). Design:
`docs/design/TRANSACTIONAL_EMAIL.md`.

### DMARC (published, monitoring)

`_dmarc.billieweather.com` TXT `v=DMARC1; p=none; rua=mailto:<id>@dmarc-reports.cloudflare.net` (Cloudflare DMARC
Management). Our outbound mail aligns on both DKIM (d=billieweather.com, Postmark selector) and SPF (Return-Path
`pm-bounces.billieweather.com`). Cloudflare Email Routing only forwards, so it sends nothing as billieweather.com.

- `p=none` only monitors. Do not use `ruf` (forensic) reports: they can contain message content.
- Tightening plan: after 2–4 weeks in which reports show only Postmark and Cloudflare forwarding as sources, and
  they align, move to `p=quarantine; pct=25`, then `p=quarantine`, then `p=reject`. Add `sp=` only if subdomains
  start sending mail.
- Rollback: delete the `_dmarc` record. Nothing else depends on it.

Rollback of the Postmark records (removes only these two records; mail routing, SPF and Cloudflare DKIM are untouched): Cloudflare dashboard →
DNS → delete the two records above, or with the API
`DELETE /zones/948d4c5c7c8e37ff6706885f9755f847/dns_records/<record ID>` for each ID. After deletion, `pm-bounces`
falls back to the wildcard again and Postmark DKIM/Return-Path verification fails, so Postmark sends with its own
default DKIM and Return-Path domain.

## State found before migration (2026-11-30, public DNS)

- Nameservers are Cloudflare (`dakota`/`nelci.ns.cloudflare.com`).
- **Conflict:** the apex MX records point to Porkbun forwarding: `10 fwd1.porkbun.com` and `20 fwd2.porkbun.com`. The
  only SPF record is `v=spf1 include:_spf.porkbun.com ~all`. Turning on Email Routing replaces both, which ends any
  forwarding still configured at Porkbun. Before approving the replacement, check Porkbun → Domain → Email
  Forwarding for existing forwards you want to keep, and add them as rules here.
- No `_dmarc` record, and no DKIM records yet.

## Run it

1. Create a Cloudflare API token limited to the `billieweather.com` zone and its account. Give it only these
   permissions:
   - Zone → Zone → Read
   - Zone → Zone Settings → Edit (enabling Email Routing)
   - Zone → DNS → Edit (removing the Porkbun records, rollback)
   - Zone → Email Routing Rules → Edit
   - Account → Email Routing Addresses → Edit
2. Read-only report (prompts for the token without echoing it):
   `python3 -I ops/cloudflare/email_routing.py --destination <your Gmail address>`
3. Apply. This adds the destination and Cloudflare sends it a verification email. It also replaces the Porkbun MX
   and SPF records and enables routing. The removed records are saved for rollback:
   `python3 -I ops/cloudflare/email_routing.py --destination <your Gmail address> --apply --replace-porkbun-mail`
4. In Gmail, open the email from Cloudflare asking you to verify the destination address, and select
   **Verify email address**.
5. Run step 3 again. It creates the four forwarding rules (they need a verified destination) and prints the final
   report. The run is idempotent: nothing is duplicated, and a rule that already exists with a different action is
   reported, not changed.
6. Delivery test: from a different mailbox, send one message to each of the four addresses and confirm it arrives
   in Gmail.

Rollback: `python3 -I ops/cloudflare/email_routing.py --rollback ~/BillieWeather-Releases/cloudflare/email-state-<time>.json`
disables Email Routing and restores the saved Porkbun records.

## Postmark compatibility

- **SPF:** keep exactly one apex SPF record, the one Cloudflare manages (`include:_spf.mx.cloudflare.net`).
  Postmark doesn't need to be in it: it passes SPF on its own Return-Path domain. In Postmark → Sender Signatures
  / Domains, set the custom Return-Path `pm-bounces.billieweather.com` as a CNAME to `pm.mtasv.net`. This gives SPF
  alignment for DMARC.
- **DKIM:** Postmark gives a TXT record under its own selector (`<id>pm._domainkey`). Cloudflare's forwarding key
  uses `cf2024-1._domainkey`. They are independent and both can exist. Add Postmark's record in Cloudflare DNS
  (DNS only, not proxied).
- **Verification mail:** Postmark's account and sender-signature confirmations go to `admin@` and `noreply@`. Both
  are forwarded, so finish the Cloudflare steps first.
- **DMARC (recommended, optional):** once Postmark DKIM passes, add `_dmarc` TXT `v=DMARC1; p=none` and tighten it
  later. Forwarded mail keeps passing because Cloudflare adds ARC and DKIM signatures.
