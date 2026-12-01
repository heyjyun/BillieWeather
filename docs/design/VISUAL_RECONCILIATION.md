# Visual reconciliation log (brand system 2026-12-01)

Owner-approved master design system: [BRAND_SYSTEM.md](BRAND_SYSTEM.md). Session `claude-ba53ffd9` is the visual
authority. Functional owners keep their behavior. Only appearance is normalized, and only after their claims are released.

## Workstreams that overlapped at the start (2026-12-01 ~07:30 UTC)

| Session | Workstream | Overlapping visual files | Resolution |
| --- | --- | --- | --- |
| `claude-b9a93405` | public email registration, verification pages, Identity API email | `public/billie-auth.css`, `services/identity-api/identity_api/email_templates.py` | Agreed: the registration CSS uses `primary*`/`link` tokens. The Identity email TOKENS dict and `docs/design/transactional-email-tokens.json` change in one commit after release (the test asserts equality) |
| `claude-askbillie-unify` | Ask Billie functionality across platforms | `public/ask-billie-widget.css`, `clients/universal/src/styles.css`, `AskBillie*.tsx` | The client widget already uses `--bw-color-primary`. The shell normalization (`styles.css`) is applied after release |
| `claude-9c28c228` | Fixed Assets module | `public/billie.css` (appended `.bw-asset-*` rules, tokens only) | WebApp normalization block appended to `billie.css` after release |
| `codex-account-sync` | admin account sync | admin views only | No visual overlap |
| `claude-84bff0f1` | legal policy publication | `site/build.mjs`, `site/check.mjs` | Claims released to them. Table styles for legal pages added to `site/src/site.css` |

## Changes and status

See the commit log for `claude-ba53ffd9`. Remaining items are tracked at the end of this file.

## Pending reconciliation

- `public/billie.css`: append the WebApp brand block (neutral sidebar, yellow actions, module surfaces, chart tokens) once `claude-9c28c228` releases it.
- `clients/universal/src/styles.css`: append the client brand block once `claude-askbillie-unify` releases it.
- `public/ask-billie-widget.css`: verify yellow entry point, neutral panel, lavender insight accents.
- `services/identity-api/identity_api/email_templates.py`: TOKENS and header, together with the JSON, once `claude-b9a93405` releases it.
- `site/build.mjs`: theme-color meta values once `claude-84bff0f1` releases it.
