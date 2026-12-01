# Accounts & Assets redesign: browser acceptance

These are captures of `/app/accounts` from an isolated Rails preview.

- **Server:** `RAILS_ENV=test`, a scratch Postgres database `accounts_ai_preview_test`, loopback port 18490.
- **Users:** three synthetic users from `seed.rb`: `populated@`, `many@` and `empty@example.invalid`.
- **Browser:** headless Chrome through `playwright-core`, so no windows open and no keyboard or mouse is
  used.

```sh
RAILS_ENV=test DATABASE_URL=postgres:///accounts_ai_preview_test bin/rails runner docs/qa/accounts-ai-redesign/seed.rb
RAILS_ENV=test DATABASE_URL=postgres:///accounts_ai_preview_test bin/rails server -b 127.0.0.1 -p 18490
ACCOUNTS_TEST_PASSWORD=… CAPTURE_SCENES="populated:1440:light:en:preview,…" node docs/qa/accounts-ai-redesign/capture-web.mjs
```

A scene is `user:width:scheme:locale[:step]`. The steps are:

| Step | What it does |
| --- | --- |
| `typed` | Fills in the example sentence. |
| `preview` | Runs the sentence, which shows editable proposals. |
| `query` | Asks a read-only question. |
| `update` | Previews a balance change (previous → new). |
| `updated` | Previews and confirms the change, which shows the done state and Undo. |
| `quickadd`, `quicktyped` | Open the Quick Add card, then fill it in. |
| `detail` | Opens the account drawer. |

Every step also checks that the assistant panel shows no visible listbox, menu, dialog or popover. Its
results are inline.

The `before-*.png` files are the page before the redesign. The `after-*.png` files cover:

- empty and populated accounts;
- light and dark themes;
- en, es, ja, ko, zh-CN and zh-TW;
- widths of 390, 768, 1024 and 1440 px;
- the states typed, proposals, read answer, change preview, completed, Quick Add (empty and filled) and
  drawer.

Balances in the scratch database change as scenes run (the `updated` step changes Rainy day savings).
Re-seed before comparing totals between runs.
