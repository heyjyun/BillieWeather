# Universal native voice input — progress tracker

Session: `claude-3e1fec5c`. Started 2026-12-02, executing the owner's deferred master prompt for
universal voice input on the NLP Command Bar and Ask Billie (owner asleep; standing autonomous
authorization for this task per the prompt's own terms, reaffirmed explicitly later the same day
to also cover Windows/Linux whisper.cpp, Android runtime permissions, and taking over a stale file
claim). Architecture and platform rationale: [docs/architecture/voice-input.md](../architecture/voice-input.md).

## Status by platform

| Platform | Native code | Build/typecheck | Tests | Live in Dev? |
| --- | --- | --- | --- | --- |
| macOS | `plugins/billie-speech/macos/BillieSpeech.swift`, `src/desktop.rs` | `cargo build`/`cargo test` pass; real link against the compiled Swift static lib and Speech/AVFoundation frameworks confirmed with `nm -gU` | `cargo test` 2/2 (`desktop::apple_tests`, capability check only, no microphone) | **Yes** — plugin registered in `src/lib.rs` (362389df), Dev build 633 deployed and healthy |
| iOS | `plugins/billie-speech/ios/Sources/SpeechPlugin.swift`, `src/mobile.rs` | Type-checked against a hand-written Tauri/SwiftRs API stub on the macOS SDK (no Xcode installed); every remaining error is the expected `AVAudioSession unavailable in macOS` | Not run — no iOS SDK/simulator available | No — Tauri iOS target not built here |
| Android | `plugins/billie-speech/android/.../SpeechPlugin.kt`, `src/mobile.rs` | Written against `android.speech.SpeechRecognizer`/`app.tauri.*` API references and `billie-ocr`'s plugin as a structural template; `RECORD_AUDIO` now requested at runtime via `@TauriPlugin(permissions=...)`/`requestPermissionForAlias`/`@PermissionCallback` (modeled on Capacitor's plugin permission flow, unverified against the real annotation processor) | Not compiled — no JDK/Android SDK available | No — Tauri Android target not built here |
| Windows / Linux | `plugins/billie-speech/src/whisper_engine.rs` (whisper.cpp via `whisper-rs` + `cpal`) | Compiled/tested for real on macOS under a temporarily broadened `cfg` (not the real Windows/Linux target — see plugin README); the real narrowed `cfg(any(windows, linux))` gate confirmed to compile cleanly (and be fully excluded) on macOS | 5/5 unit tests (locale gating, resampler, no-model-yet capability) — no real audio device opened | No — Tauri Windows/Linux targets not built here |
| Any web browser | not implemented | n/a | n/a | No — evaluated and deliberately deferred (see architecture doc) |

## Frontend

| Area | Files | Status |
| --- | --- | --- |
| Voice session service | `clients/universal/src/services/voice/voiceInputService.ts` | Done. Generation-counter fix applied for the start/cancel race; 8 Vitest cases, all passing together in the full `test/voice/` run. |
| Mic button component | `clients/universal/src/components/VoiceInputButton.tsx` | Done. 6 Vitest cases passing. |
| i18n | `clients/universal/src/i18n/voice.ts` | Done: en/es/ja/ko/zh-CN/zh-TW. |
| Styling | `clients/universal/src/styles.css`, `packages/nl-action-react/src/commandBar.css` | Done: idle/listening states, pulse animation, `prefers-reduced-motion` handling, light/dark via existing custom properties. |
| NLP Command Bar integration | `packages/nl-action-react/src/CommandBar.tsx`, `index.ts`; `clients/universal/src/components/CommandCenter.tsx` | Done: `voiceButton` slot prop + `CommandBarHandle` (`forwardRef`/`useImperativeHandle`), keeping `nl-action-react` host-agnostic. |
| Ask Billie integration | `clients/universal/src/components/AskBilliePanel.tsx` | Done: mic between textarea and send; draft stash/restore around a voice session. |

Test run: `./node_modules/.bin/vitest run test/voice/` — 2 files, 14/14 passing. Full
`clients/universal` suite also run: 2066 passing, 2 pre-existing failures unrelated to this feature
(other sessions' in-progress work on `sidebarLayout.test.tsx` and the `billie-commands` web build
check — not touched). `npm run typecheck` clean.

## Resolved blockers

- **`clients/universal/src-tauri/src/lib.rs` plugin registration** — RESOLVED (362389df). The
  claiming session (`claude-fc3986bc-a1`, OCR program) had hit its usage limit around 05:11 the
  same morning and showed no activity for 7+ hours, with zero uncommitted changes to the file. The
  owner explicitly approved taking over the stale claim rather than waiting; the one-line
  `.plugin(tauri_plugin_billie_speech::init())` addition was committed, and Dev build 633 deployed
  it cleanly (`ops/dev-update.sh status`: `last failure: none`). A courtesy note was sent to the
  peer session that appeared to be investigating this on the owner's behalf
  (`billieweather-69`/`[283633]`) rather than editing their claimed handoff doc directly.
- **`clients/universal/vite.config.ts` claimed by `claude-fc3986bc`** — never actually needed; the
  `CommandBar` slot-prop design avoided requiring a new Vite alias.

## Open items (not blockers — no further action possible without the owner or missing hardware)

| Item | What's needed |
| --- | --- |
| Real iOS/Android builds | A machine with Xcode and/or the Android SDK/JDK installed. |
| Real Windows/Linux build of `whisper_engine.rs` | A Windows or Linux machine (verify whisper.cpp's C++ build under MSVC/GCC-Clang, and `cpal` device/permission behavior there). |
| Owner sign-off: auto-downloading the whisper.cpp model on first Windows/Linux launch | See "Flagged for explicit owner sign-off" below — this is a UX/privacy call, not an engineering unknown. |
| Real microphone acceptance testing on every platform | By design, never done by automation — see AGENTS.md/CLAUDE.md testing rules and the architecture doc. This is the owner's manual acceptance item. |

## Decisions

| Date | Decision | Reason |
| --- | --- | --- |
| 2026-12-02 | No shared npm-style package between `nl-action-react` and `clients/universal`; a `voiceButton` slot prop + `forwardRef` handle instead | Avoids needing a new Vite alias/tsconfig path in the (at-the-time) claimed `vite.config.ts`; keeps `nl-action-react` free of any app-specific import. |
| 2026-12-02 | Android uses `createOnDeviceSpeechRecognizer()` (API 31+) only, never `EXTRA_PREFER_OFFLINE` | The latter is a hint some OEM builds ignore, silently using network recognition; the former is a hard guarantee. |
| 2026-12-02 | Web Speech API not used on the public site or anywhere else | Chromium's implementation is cloud-routed; WebKit/Safari does not implement it at all. Neither meets the "verifiably on-device" bar. |
| 2026-12-02 | `poll` is not a declared frontend-invokable command | It is only ever called from inside the service's own polling loop; keeping it undeclared avoids an unused generated permission entry. |
| 2026-12-02 | Took over `claude-fc3986bc-a1`'s stale claim on `src/lib.rs` rather than waiting indefinitely | Session had hit its usage limit, 7+ hours inactive, zero uncommitted changes to lose; owner explicitly approved after the auto-mode permission classifier required it. |
| 2026-12-02 | Windows/Linux engine is whisper.cpp (`whisper-rs`), English-only, no streaming interim text, model fetched on demand rather than bundled | Only verifiably-on-device option found for either OS; kept deliberately small ("lightweight") given this is a first engine for two platforms with none before. See architecture doc for the full trade-off list. |
| 2026-12-02 | Browser WASM speech recognition evaluated and deferred, not implemented | Cross-origin-isolation headers would risk breaking existing embeds (same trade-off the OCR program already rejected for the same reason); bundle/download cost for every visitor; single-threaded WASM latency/quality risk. Matches the task's own explicit permission to defer disproportionate browser complexity. |

## Flagged for explicit owner sign-off (not an engineering unknown)

`ensure_model_downloaded` fetches the ~75 MB whisper.cpp model automatically, over HTTPS, the
first time the app starts on Windows or Linux — no user-visible prompt first. This is a reasonable
reading of "on-demand" (not bundled, not fetched until the feature could actually be used) and
involves no audio or financial data, only model weights, but it is a product/privacy UX choice a
financial app's owner should explicitly confirm rather than have assumed settled by the
implementation. If the owner wants a confirmation prompt first (or wants it to wait until the user
actually opens the NLP Command Bar/Ask Billie instead of at every app start), that is a small,
isolated change to make in `desktop::init()`.

## Final report

Written in Chinese per the master prompt's requirement, delivered as the completion message for
this task; not duplicated here.
