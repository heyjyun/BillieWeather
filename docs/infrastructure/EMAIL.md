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

## State found on 2026-11-30 (public DNS)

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
