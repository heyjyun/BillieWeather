# Platform parity: Web, macOS, Windows, iOS, Android

**Date:** 2026-12-04
**Scope:** the five Development target platforms, as distinct from
[feature-parity-matrix.md](feature-parity-matrix.md) (which compares Web vs. the local/desktop app against
Suishouji, not the OS targets below). Source/config inspection only; CI-build status is cited where it exists,
but nothing here is a substitute for a real UI walkthrough. Per this repo's own standard, do not claim functional
parity from source inspection alone.

## Architecture

One shared `clients/universal` React/TypeScript codebase, built with Tauri, targets all five platforms. Desktop
(macOS + Windows) is a first-class, CI-verified Tauri build: `universal-client.yml`'s matrix runs macOS and
Windows on every push. The Rails backend and shared business logic (`packages/finance-core`,
`packages/billie-commands`, etc.) are platform-agnostic and serve Web directly plus both desktop targets through
the same client code.

**Mobile (iOS/Android) has never been built as a running app.** `clients/universal/src-tauri/gen/` contains only
`schemas/` (macOS-schema.json, desktop-schema.json) — no `gen/android` or `gen/apple` project exists on disk or in
git history. A mobile CI job exists (`workflow_dispatch`, `inputs.mobile`, default `false`) that runs
`tauri android/ios init --ci` fresh on each manual run, producing a debug APK / simulator-only iOS build; it has
never run as part of normal CI. No Apple signing team is configured (noted directly in the workflow), so no real
device build has ever happened for iOS.

## Parity matrix

| Feature | Web | macOS | Windows | iOS | Android |
|---|---|---|---|---|---|
| Financial Overview / navigation / design system | full | full | full | native-not-built | native-not-built |
| AI Insight 2.0 / BAIE | full (server-side; runtime-verified in Development) | full (Dev.app runtime-verified) | shared source, CI build only — not runtime-verified (see AI Insight section) | native-not-built | native-not-built |
| Transactions, Accounts & Assets, Fixed Assets, Categories | full | full | full | native-not-built | native-not-built |
| Budget 2.0, Recurring & Bills, Reports 2.0, Cash-flow Forecast, Tax Department, Data Management, Settings, Authentication, BillieCommand | full (CI-verified for web/macOS/Windows) | full | full | native-not-built | native-not-built |
| Statements Import | full | full | full | native-not-built | native-not-built |
| Receipts Scan / OCR | ONNX fallback engine (cross-platform JS/WASM) | native: Apple Vision (`src-tauri/src/ocr.rs`) | ONNX fallback (no native Windows vision API wired) | plugin scaffolded (`billie-ocr` → Apple Vision), unverified: app never built | plugin scaffolded (`billie-ocr` → ML Kit, has its own `AndroidManifest.xml`/Kotlin), unverified: app never built |
| Localization | shared i18n resources, used equally by all platforms — no platform-specific gap found | | | | |

## Root causes of inconsistency

1. **Mobile was scaffolded, never initialized.** `tauri ios/android init` has only ever run inside ephemeral,
   manual CI runners. Nothing mobile-shell-specific is committed, but plugin-level native code (`billie-ocr`,
   `billie-speech`) already has real Android Kotlin and an iOS `AppIntents` directory, written ahead of an app
   shell to exercise it. This is pre-built capability without a build target, not a missing feature.
2. **OCR has three native code paths** (Apple Vision for macOS/iOS, ML Kit for Android, ONNX/WASM fallback for
   Windows/Web), but only the macOS path is actually exercised in a running app today. The Android/iOS paths are
   unverified until a mobile app shell exists to run them.
3. **Windows has no native OCR engine** and relies on the slower cross-platform ONNX path. There is no Windows
   equivalent of Apple Vision/ML Kit, so this looks intentional rather than a bug, but it makes Windows OCR a
   second-class path relative to macOS.
4. No feature flags or admin/Development-only gates restrict any business feature (Budget, Tax, Reports, etc.) by
   platform. Every gap in the matrix above traces back to the mobile-build gap, not intentional product scoping.

## AI Insight 2.0: what each platform still needs (2026-12-05)

Recorded here, in this workstream, rather than as separate platform tasks. Shared source is not a platform
implementation; each item below needs a running build on that platform.

- **Windows.** The `universal-client.yml` Windows job builds an unsigned Dev-identifier NSIS/MSI and runs the
  public-build developer-AI scan, but it is skipped whenever the shared `test` job fails. On GitHub (`9c0c8ab3`
  and the two runs before it), `test` failed, so no Windows build of the AI Insight 2.0 commits exists yet. Needs:
  a green `test` job (the remaining Vitest failures belong to other workstreams; see
  `docs/progress/AI_INSIGHT_2_REDESIGN.md`), then a manual walkthrough of AI Insight (For You groups, summary
  tiles, History, Learning, feedback, Ask Billie launch) and the Overview forecast label ("device estimate") on
  a Windows machine. Developer AI (device providers, Ledger Access) is compiled only for macOS
  (`cfg(all(feature = "developer-ai", target_os = "macos"))`) and must stay absent on Windows.
- **iOS / Android.** Blocked on the app-shell items below. When a shell exists: the AI Insight layout
  already collapses for phones (≤640px: summary tiles become a horizontal scroll row; verified only in
  headless Chromium at 390px), the Overview forecast is the device estimate, and Developer AI must not exist
  (no `developer-ai` feature on mobile targets).
- **Every platform.** The Overview forecast's device estimate (`overview/local.ts`) shares its method with
  `Finance::CashFlowForecast`'s linear engine; Prophet/Chronos and the learned correction are server-only by
  design (they need the server ledger and its forecast history).

## Blockers to closing the iOS/Android gap (owner-only)

Building real mobile apps needs, beyond independently-completable engineering work:
- An Apple Developer signing team (none configured; the mobile CI job documents this directly).
- A decision to commit real `gen/android` / `gen/apple` Tauri projects and move the mobile CI job from
  manual/opt-in to a normal part of the build matrix.
- Device/simulator testing infrastructure this environment does not have.

These are consistent with the "missing SDKs / unavailable signing credentials" case in the audit's own scope
rules: recorded here as a blocker, not attempted.

## Prior art

An existing `docs/architecture/feature-parity-matrix.md` (2026-11-15) tracks Web vs. local/desktop feature parity
against Suishouji in much finer per-feature detail. It predates and does not address the Windows/iOS/Android
split covered here; the two documents are complementary, not duplicates.
