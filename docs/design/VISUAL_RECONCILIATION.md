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

| Commit | Scope |
| --- | --- |
| `75318ab` | Legal-page table styles only (safe to publish on the pre-redesign site) |
| `86003f8` | Tokens, brand mark and platform icons, public website and Rails public pages, Financial Overview and Accounts tiles, command bar primary, Rails and Identity transactional email (after `claude-b9a93405` released `identity_api` in `75b0cf2`) |
| `ddef638` | WebApp stylesheet brand layer (after `claude-9c28c228` released `public/billie.css` in `b6d7f2a`), including the Fixed Assets and Feature Management sections |
| this commit | Universal client shell and the Ask Billie widgets (after `claude-askbillie-unify` released them in `361a393`), neutral disabled primary buttons, regenerated `public/billie-command.js` from committed sources |
| `9f71670` | Chart CVD pair (`viz3`/`viz4`), email brand-mark PNG, token-driven icon pipeline, overview tooltip shadow and Register dev notice on tokens |
| `3c44fc9` | Universal client mode switch fits phone width in every language |
| `8f613a7` | WebApp Explore Demo banner wraps as text on phones |

### Consolidated duplicates

- The Ask Billie web widget defined its own yellow (`#FFE36E`/`#FFD94D`/`#E6C654`) and a hand-written plum dark palette (`#211B28`, `#2A2332`, …). It now reads `--bw-color-primary*` and the neutral surface tokens, and dark mode comes from the tokens.
- The universal client's Ask Billie block had hex fallbacks for the same second yellow. They are removed.
- The Financial Overview had private chart tones (`#8968b9` income purple, `#bb6097` expense pink, `#258779` net teal). It now uses `viz-income`, `viz-expense` and `viz-ink`, plus the categorical `viz-*`.
- The public pages carried a separate navy/pink marketing palette (`light-dark()` overrides). It is removed in favor of the shared tokens.
- The email token JSON, the Rails helper and the Identity API template use the same yellow and charcoal values.

### Preserved functional behavior (not changed)

Ask Billie permissions, consent and persistence. Registration, verification and the Identity API logic. Fixed Assets
calculations and Feature Management toggles (`[data-sidebar]`). Sidebar architecture and per-user preferences. Every
financial calculation. The only test change is `test/system/ask_billie_widget_test.rb`, whose dark-panel color assertion
now expects the token surface (`#2D3035`) instead of the retired plum (`#211B28`).

## Pending

None for the brand system. Production runs `05c1475` (includes the redesign, `9f71670` and `3c44fc9`); `8f613a7`
ships with the next Production release. Final acceptance and limitations: [BRAND_ACCEPTANCE_2026-12-01.md](BRAND_ACCEPTANCE_2026-12-01.md).
