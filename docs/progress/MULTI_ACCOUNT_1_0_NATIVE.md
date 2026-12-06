# Multi-Account 1.0: Mac app (clients/universal + src-tauri)

Session `claude-f37a7472-native`, 2026-12-06. Contract: `docs/architecture/multi-account.md` §1, §3, §4, §5.
Not verified in the real Dev.app (no bundle was built or launched); verification is Vitest (jsdom) and `cargo test`.

## What was done

* Rust (`src-tauri/src/session.rs`, `lib.rs`): keychain entry `accounts` (same service as `session`, so Stable and `.dev`
  never share it) holding `[{"key","token"}]`; commands `session_accounts_load/save/clear`. Input validated in Rust
  (<=10 entries, token 1..4096 bytes, key 1..200 bytes without control characters, no duplicate keys). A damaged entry
  reads as empty. Non-Apple platforms use `accounts(.dev).json` with the existing 0600 atomic write. No capability change
  is needed (app commands are not listed in `capabilities/*.json`).
* `src/services/deviceAccounts.ts`: remembered tokens (keychain, or sessionStorage `billie.tokens` in the browser
  preview) and non-secret display data in `localStorage["billie.accounts.v1"]` (key, email, nickname, lastUsed, status).
* `src/hooks/useAccount.tsx`: `accounts`, `switchAccount`, `beginAddAccount(email?)`/`cancelAddAccount`, `removeAccount`,
  `signOutAll`, `refreshAccounts`, `adding`, `addEmail`, `switching`, `accountsFull`. Signing in no longer revokes a different
  account's token; the same account signing in again revokes its older token. `signOut()` is now "current account only".
  Migration: a verified `session` token is added to the list. A keychain list that cannot be read is never overwritten.
  Every action that changes who is signed in bumps an epoch, so a late response for another account does nothing.
* Owner-checked tokens: `CommandCenter` and `Insights` use `getToken()`; `insightSuggestion` keys its pending request by
  token and only the newest request may fill the cache.
* UI: `components/AccountMenu.tsx` (collapsed selector replaces `bw-nav-user`; menu with `menuitemradio`/`menuitem`,
  keyboard, outside click, fixed positioning that opens upward, closes after a successful switch), `pages/SignedOut.tsx`
  (chooser, add-account page with Back), `pages/Login.tsx` (back link and note), Settings › Account
  `DeviceAccountsSection` (status, sign in again, sign out, remove with confirmation, sign out all, text that removal never
  deletes the account or data). Copy in `src/i18n/accounts.ts` (en, zh-CN, zh-TW, ja, ko, es).

## Limitations

* Compact sidebar shows only the avatar; the phone/narrow bottom tab bar still has no selector (Settings › Account has it).
* Add-account replaces the data tree with the sign-in page (the web does a full navigation); Back remounts it.
* Remembered accounts are revalidated on menu open, chooser and Manage accounts, not on a timer.
* Sign in after the limit: stale "signed out" entries are evicted first; a list of 10 live accounts refuses a new one.
* Not exercised against a real keychain or the Dev.app.

## Tests and commits

* `cargo test session` (src-tauri, with a scratch CARGO_TARGET_DIR): 9 passed.
* `npx vitest run test/multiAccount`: 31 passed (4 files: Switch 17, Menu 8, Chooser 3, Insight 2, plus harness).
* Full `npx vitest run` in clients/universal after the UI: 3578 passed, 13 skipped, 2 failed. Both failures were then
  checked: `register.test.tsx` (fixed by making `SignedOut` tolerate a mocked `useAccount`; 49 pass) and `privacy.test.ts`
  (fails on another session's uncommitted `src/services/webSync.ts` edit, not this work).
* `npx tsc --noEmit -p .`: clean for these files (remaining errors are in other sessions' OCR test files).
* Commits: 4ceb2f73 (Rust), f2ba89ba (storage, useAccount, token callers), 85879f1c (UI, i18n, tests).
