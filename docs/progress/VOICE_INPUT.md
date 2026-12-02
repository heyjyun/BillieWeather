# Universal native voice input — progress tracker

Session: `claude-3e1fec5c`. Started 2026-12-02, executing the owner's deferred master prompt for
universal voice input on the NLP Command Bar and Ask Billie (owner asleep; standing autonomous
authorization for this task per the prompt's own terms). Architecture and platform rationale:
[docs/architecture/voice-input.md](../architecture/voice-input.md).

## Status by platform

| Platform | Native code | Rust/TS integration | Build/typecheck | Tests |
| --- | --- | --- | --- | --- |
| macOS | `plugins/billie-speech/macos/BillieSpeech.swift` | `src/desktop.rs` | `cargo build`/`cargo test` pass; real link against the compiled Swift static lib and Speech/AVFoundation frameworks confirmed with `nm -gU` | `cargo test` 2/2 (`desktop::apple_tests`, capability check only, no microphone) |
| iOS | `plugins/billie-speech/ios/Sources/SpeechPlugin.swift` | `src/mobile.rs` | Type-checked against a hand-written Tauri/SwiftRs API stub on the macOS SDK (no Xcode installed); every remaining error is the expected `AVAudioSession unavailable in macOS` | Not run — no iOS SDK/simulator available |
| Android | `plugins/billie-speech/android/.../SpeechPlugin.kt` | `src/mobile.rs` | Written against `android.speech.SpeechRecognizer`/`app.tauri.*` API references and `billie-ocr`'s plugin as a structural template | Not compiled — no JDK/Android SDK available |
| Windows / Linux | none | `src/desktop.rs` non-macOS branch reports `capability() == false` | n/a | n/a — deliberate no-op, not a stub awaiting an engine choice |
| Any web browser | not used anywhere | n/a | n/a | Web Speech API excluded by design (see architecture doc) |

## Frontend

| Area | Files | Status |
| --- | --- | --- |
| Voice session service | `clients/universal/src/services/voice/voiceInputService.ts` | Done. Generation-counter fix applied for the start/cancel race (see architecture doc); 8 Vitest cases, all passing together in the full `test/voice/` run. |
| Mic button component | `clients/universal/src/components/VoiceInputButton.tsx` | Done. 6 Vitest cases passing. |
| i18n | `clients/universal/src/i18n/voice.ts` | Done: en/es/ja/ko/zh-CN/zh-TW. |
| Styling | `clients/universal/src/styles.css`, `packages/nl-action-react/src/commandBar.css` | Done: idle/listening states, pulse animation, `prefers-reduced-motion` handling, light/dark via existing custom properties. |
| NLP Command Bar integration | `packages/nl-action-react/src/CommandBar.tsx`, `index.ts`; `clients/universal/src/components/CommandCenter.tsx` | Done: `voiceButton` slot prop + `CommandBarHandle` (`forwardRef`/`useImperativeHandle`), keeping `nl-action-react` host-agnostic. |
| Ask Billie integration | `clients/universal/src/components/AskBilliePanel.tsx` | Done: mic between textarea and send; draft stash/restore around a voice session. |

Test run: `./node_modules/.bin/vitest run test/voice/` — 2 files, 14/14 passing.

## Blockers

| Blocker | What's needed | Owner |
| --- | --- | --- |
| `clients/universal/src-tauri/src/lib.rs` claimed by `claude-fc3986bc-a1` | One line: `.plugin(tauri_plugin_billie_speech::init())` added to the `.plugin(...)` chain. The dependency is already in `Cargo.toml`; the plugin cannot be exercised end-to-end in a real build until this line lands. | `claude-fc3986bc-a1`, or the owner, to either add the line or release the claim. |
| `clients/universal/vite.config.ts` claimed by `claude-fc3986bc` | Not needed in the end — the `CommandBar` slot-prop design avoided requiring any new alias here. No action needed from this blocker's owner. | n/a (resolved by design change, not by waiting) |
| No Xcode / Android SDK / JDK in this environment | A real iOS and Android build, and running the mobile Rust targets, need a machine with those installed. | Owner, on a machine with the toolchains. |

## Decisions

| Date | Decision | Reason |
| --- | --- | --- |
| 2026-12-02 | No shared npm-style package between `nl-action-react` and `clients/universal`; a `voiceButton` slot prop + `forwardRef` handle instead | Avoids needing a new Vite alias/tsconfig path in the claimed `vite.config.ts`; keeps `nl-action-react` free of any app-specific import. |
| 2026-12-02 | Android uses `createOnDeviceSpeechRecognizer()` (API 31+) only, never `EXTRA_PREFER_OFFLINE` | The latter is a hint some OEM builds ignore, silently using network recognition; the former is a hard guarantee. |
| 2026-12-02 | Web Speech API not used on the public site or anywhere else | Chromium's implementation is cloud-routed; WebKit/Safari does not implement it at all. Neither meets the "verifiably on-device" bar. |
| 2026-12-02 | `poll` is not a declared frontend-invokable command | It is only ever called from inside the service's own polling loop; keeping it undeclared avoids an unused generated permission entry. |

## Final report

Written in Chinese per the master prompt's requirement, delivered as the completion message for
this task; not duplicated here.
