# Native voice input

Voice-to-text for the NLP Command Bar and Ask Billie: a small mic icon beside the existing
send button that dictates, then submits the transcript through the field's own existing submit
path. There is no separate voice panel, waveform, or timer, and no separate AI pipeline for
voice — BAIE/NLP always receives plain text, whether it was typed or spoken.

Code: `clients/universal/src/services/voice/voiceInputService.ts` (the one frontend entry point),
`clients/universal/src/components/VoiceInputButton.tsx` (the mic button, shared by both call
sites), `clients/universal/src-tauri/plugins/billie-speech/` (the native plugin; see its own
README for the per-platform verification status). Integrated into the NLP Command Bar via
`packages/nl-action-react/src/CommandBar.tsx`'s `voiceButton` slot prop and into Ask Billie
directly inside `clients/universal/src/components/AskBilliePanel.tsx`.

## Why native, on-device speech only

The master requirement for this feature is zero cloud speech infrastructure: no commercial STT
API, no Whisper/WhisperKit, no new backend service, and no silent fallback to a cloud engine when
on-device recognition is not available. Each platform below was evaluated against that bar, not
against "does a speech API exist at all."

| Platform | Decision | Why |
| --- | --- | --- |
| macOS | Apple Speech framework, `requiresOnDeviceRecognition = true` | Verifiably on-device; the OS refuses the request outright if it cannot honor that, which is exactly the "never silently fall back to cloud" behavior this feature needs. |
| iOS / iPadOS | Same Apple Speech framework, through the Tauri mobile plugin bridge | Same API and same on-device guarantee as macOS. |
| Android | `SpeechRecognizer.createOnDeviceSpeechRecognizer()`, gated by `isOnDeviceRecognitionAvailable()` (API 31+) | The only Android API that *guarantees* on-device recognition. `RecognizerIntent.EXTRA_PREFER_OFFLINE` was deliberately rejected: it is a hint, not a guarantee, and several OEM builds silently ignore it and use the network recognizer anyway. |
| Windows | whisper.cpp, entirely local (`whisper-rs` + `cpal`) | No verifiably-on-device Windows OS speech API was identified that doesn't risk routing through a cloud service depending on device/OS configuration, so this feature runs its own on-device engine instead of using one — see "Windows / Linux: whisper.cpp" below. |
| Linux | whisper.cpp, entirely local (same engine as Windows) | Same reasoning as Windows: no first-party on-device speech API exists to use instead. |
| Any web browser (the public marketing site, not the app) | No voice input | The only browser engine implementing the `SpeechRecognition` Web Speech API (Chromium) routes audio to a cloud service to do the recognition; the other major engine (WebKit/Safari) does not implement the API at all. Depending on an invisible cloud call, or shipping a button that silently does nothing in half of all browsers, both fail this feature's own bar. The Web Speech API is **not used anywhere** in this feature for exactly this reason. A genuinely local alternative (WASM) was evaluated and deferred — see "Browser WASM speech recognition: evaluated, deferred" below. |

Where a platform has no verified on-device engine, the mic icon does not render at all —
`VoiceInputButton` renders `null` until `voiceInputCapability()` resolves `available: true`. The
keyboard, and whatever system dictation the OS itself offers, keep working exactly as before;
this feature adds a capability, it never removes one.

## Contract between the frontend and the native plugin

One recognition session exists for the whole app at a time — one native engine, one microphone.
`voiceInputService.ts` enforces this with a single module-level `active` reference: a second
`startVoiceInput()` call while one session is already running is refused immediately via
`onError("already_active")`, and the plugin's own `start` command enforces the same rule
server-side (`already_active`) as a second line of defense for direct `invoke()` callers.

The native plugin (`tauri-plugin-billie-speech`) exposes four commands and is polled rather than
pushing events, so the same simple contract works for the in-process macOS FFI and the iOS/Android
mobile plugin bridge alike:

```
capability(locale) -> bool          // no side effects; true only if on-device recognition
                                     // is both supported AND currently available for the locale
start(locale)       -> ()           // begins listening; rejects "already_active" if one is running
poll()               -> PollResult  // { state, interim?, final?, error? }; frontend-internal only
stop()               -> ()          // finalize what was heard so far
cancel()             -> ()          // discard; no result is ever reported after cancel()
```

`poll` is deliberately not a declared Tauri command invokable from arbitrary frontend code — it is
only ever called from inside `voiceInputService.ts`'s own polling loop — so it is excluded from
`build.rs`'s `COMMANDS` list and never gets a generated permission entry.

`PollResult.state` is one of `listening`, `processing`, `done`, `denied`, `cancelled`, or an error
state carrying `PollResult.error`. Only `done` ever carries a non-empty `final`; the service trims
it and refuses to call `onFinal` for an empty or whitespace-only transcript, so silence followed by
a timeout can never submit a blank message. `interim` may accompany any state, including the
terminal `done` poll (callers that mirror interim text into a draft field will see it settle on the
same text `onFinal` reports, which is harmless and intentional rather than a second update to
react to).

### The start/cancel race, and why there is a generation counter

`start()` on the Tauri backend is not synchronous: it awaits a dynamic `import()` of the Tauri API
and then an `invoke("plugin:billie-speech|start", ...)` round-trip before it is allowed to begin
polling. If the caller cancels during that window — tap mic, immediately tap it again, or switch
panels fast enough — `cancel()`'s synchronous part finishes well before `start()`'s awaits resolve.
Without a check, `start()` would ignore the cancellation entirely: it would resolve "successfully"
afterwards, set `polling = true`, and launch the poll loop for a session the user already discarded
— a native recognizer left running, and a `setTimeout` chain quietly outliving the component that
started it.

`createTauriPluginBackend()` closes over a `generation` counter. `stopPolling()` (called by both a
terminal poll result and `cancel()`) increments it. `start()` captures
`const myGeneration = ++generation` as its very first synchronous statement, and every point after
an `await` — both in `start()` itself and inside each `tick()` iteration of the poll loop — checks
`myGeneration === generation` before doing anything that would resurrect or continue the session.
A cancellation that lands mid-setup is never undone by the setup finishing late.

## Windows / Linux: whisper.cpp

Neither platform has a first-party speech API this project can verify as on-device only (see the
platform table above), so this feature runs its own engine instead: whisper.cpp, through the
`whisper-rs` bindings, with `cpal` for microphone capture. Code:
`clients/universal/src-tauri/plugins/billie-speech/src/whisper_engine.rs`. No audio or transcript
is ever sent anywhere, at any point, for any reason — the one network call this engine ever makes
is fetching the model file itself, before any microphone is opened, which is a different category
of network access entirely (see "the model is not bundled" below).

A few deliberate "lightweight v1" trade-offs, different from the Apple Speech path:

- **English only.** `locale_supported()` accepts only `en*` locales; everything else reports
  `capability() == false`, same as a platform with no engine at all. A multilingual model is
  larger and slower; left as a follow-up rather than shipped half-verified.
- **No streaming interim text.** `PollResult.interim` is always empty for this engine. It records
  until it detects the end of speech, then runs exactly one whisper.cpp pass over the whole
  utterance and reports the result as `done`. This is a real capability gap against Apple's
  streaming recognizer (no live "ghost text" while talking), accepted to keep a brand-new engine
  for two platforms with no prior one simple enough to reason about and test.
- **Energy-gated silence detection, not real VAD.** The audio callback computes a per-chunk RMS
  energy and compares it to a fixed threshold (`SILENCE_RMS_GATE`); speech is considered finished
  `SILENCE_HANG` (1.6s) after the last chunk that cleared the gate. A session that never clears the
  gate at all gives up after `NO_SPEECH_TIMEOUT` (6s) and reports an empty result (which the
  frontend already discards, same as any other empty transcript). `MAX_SESSION` (30s) is a hard
  backstop regardless of either timer.
- **Linear-interpolation resampling**, not a high-quality resampler, to get the input device's
  native sample rate down to the 16 kHz whisper.cpp expects. Good enough for speech at this
  engine's "lightweight" bar; a proper sinc resampler is a reasonable follow-up if transcription
  accuracy needs it.
- **One dedicated OS thread per session**, not the plugin's async runtime: `cpal::Stream` is not
  `Send`, so the thread that builds it is the same thread that polls for stop/cancel/silence and
  (after dropping the stream to release the microphone) runs the whisper.cpp pass. The plugin's
  existing `poll()` contract stays a fast, non-blocking snapshot read of shared state — it never
  waits on this thread.

**The model is not bundled in the app.** Bundling the ~75 MB `ggml-tiny.en.bin` file would add that
size to every installer on every platform for a feature only Windows/Linux uses. Instead,
`ensure_model_downloaded` runs once from `desktop::init()` the first time the app starts on
Windows or Linux: if the model is not already on disk, it fetches it over HTTPS from the model's
official Hugging Face home in a background thread, never blocking startup, and never retried twice
in one process. Until it finishes, `capability()` keeps reporting `false` (mic hidden, exactly like
any other platform without a ready engine) — never a silent fallback to a cloud recognizer. A
failed fetch is logged and simply retried on the next app launch. whisper.cpp's own download
script publishes no checksum manifest for these models, so the hash this plugin records alongside
the file (`download_model`) guards against *local* corruption discovered on a later launch, not an
independent cross-check — HTTPS already protects the transfer itself.

**Flagged for explicit owner sign-off, not assumed settled by writing the code:** fetching ~75 MB
automatically on first launch, with no user-visible prompt, is a reasonable reading of "on-demand"
(not bundled, not downloaded until actually needed) but is a UX/privacy choice worth the owner's
explicit confirmation before it reaches real users of a financial app — see
docs/progress/VOICE_INPUT.md.

## Browser WASM speech recognition: evaluated, deferred

The master requirement names five platforms including Web, and the Web Speech API is already
ruled out everywhere (see the platform table above). The alternative — compiling whisper.cpp (or a
comparable engine) to WASM to run entirely client-side in the browser — was evaluated and is
deferred, not implemented, for reasons specific to this project rather than a blanket "too hard":

- **Cross-origin isolation.** Multi-threaded WASM (needed for acceptable latency) requires
  `Cross-Origin-Opener-Policy`/`Cross-Origin-Embedder-Policy` response headers. This exact trade-off
  was already evaluated and rejected by the OCR program for the same reason (`docs/progress/OCR_PROGRAM.md`'s
  2026-12-02 decision log): those headers can break existing embeds and the Rails pages that are not
  under this feature's control. Single-threaded WASM avoids that, at a real cost to latency.
- **Bundle and download cost for every visitor.** The public web build is "whatever browser the
  visitor has," not the installed app; shipping a WASM speech engine and a multi-ten-MB model
  would add that cost to every page load budget for a feature most visitors would never use,
  unless carefully code-split and fetched only on first interaction — solvable, but more surface
  area than this feature's "lightweight" bar asks for.
- **Quality and latency without threads.** Single-threaded whisper.cpp-in-WASM inference on a
  modest laptop or phone is meaningfully slower than the native engines on every other platform,
  risking a voice feature that feels broken (long pauses between speaking and a result) rather
  than merely "a bit slower."

None of these is unsolvable; they are exactly the kind of "disproportionate complexity,
performance overhead, or maintenance cost" the owner's own instructions for this task name as
grounds to defer browser support rather than ship an compromised version. If this is revisited,
the two credible starting points are whisper.cpp's own `whisper.wasm` build and `vosk-browser`
(smaller models, built for this exact use case, lower transcription quality than Whisper).

## UI

The mic icon sits inside the existing input field's own button row, never in a separate panel:

- NLP Command Bar (`packages/nl-action-react/src/CommandBar.tsx`): a `voiceButton?: ReactElement`
  slot prop, rendered between the text input and the `kbd` shortcut hint via `cloneElement` (so the
  bar can disable it the same way it disables everything else while busy, without importing
  anything from the app-specific voice service — `nl-action-react` stays host-agnostic). The host
  (`CommandCenter.tsx`) supplies `<VoiceInputButton onResult={(text) => bar.current?.submit(text)} />`,
  using a `forwardRef`/`useImperativeHandle` handle (`CommandBarHandle`) to call the bar's existing
  submit path exactly as if the text had been typed and Enter pressed.
- Ask Billie (`AskBilliePanel.tsx`): the button sits between the textarea and the send button.
  Starting to listen stashes whatever draft the user had already typed; finishing (a non-empty
  final transcript) replaces it and sends; cancelling restores the stashed draft untouched, so
  voice input can never silently erase typed-but-unsent text.

Visually it is a plain icon button: idle (outline mic), listening (filled, pulsing via a CSS
`@keyframes` animation disabled under `prefers-reduced-motion`), and it is absent entirely rather
than disabled when the platform has no verified on-device engine. Both light and dark mode use the
same existing `--abw-*`/`.nlae-*` CSS custom properties as the rest of each surface, so no new
theme variables were introduced.

Interaction: tap starts listening; tapping again while listening stops (finalizes and submits);
`Escape` while listening cancels (discards, never submits); a terminal `done`/`denied`/error state
returns the button to idle automatically. `VoiceInputButton` also cancels on `visibilitychange`
(tab/app backgrounded) and on unmount, so a session can never keep listening after its UI
disappears.

## Known gaps

1. iOS and the Tauri-side Android plugin bridge (`ios/Sources/SpeechPlugin.swift`, `src/mobile.rs`)
   were verified by type-checking/structural review only, not a real build — no Xcode or Android
   SDK was available in this environment. See the plugin README's "Verification status" section
   for exactly what was and was not checked, including the Android `RECORD_AUDIO` runtime
   permission request (implemented, but against a hand-reconstructed annotation API, unverified
   against the real Tauri Android plugin annotation processor).
2. The Windows/Linux whisper.cpp engine (`whisper_engine.rs`) was compiled and tested for real on
   macOS under a temporarily broadened `cfg`, not under its actual Windows/Linux target — see the
   plugin README's "Verification status" for exactly what that does and does not cover (in
   particular: whisper.cpp's C++ build on the MSVC/Linux toolchains, and `cpal`'s device/permission
   behavior on those OSes, are both unverified here).
3. Whether fetching the whisper.cpp model automatically on first Windows/Linux launch, with no
   user-visible prompt, is the right UX for a financial app is flagged for explicit owner
   confirmation, not assumed settled — see "Windows / Linux: whisper.cpp" above and
   docs/progress/VOICE_INPUT.md.
4. Browser (Web): deliberately not implemented — see "Browser WASM speech recognition: evaluated,
   deferred" above.
5. End-to-end recognition behavior with a real microphone (accuracy, the silence-detection timing
   that decides when a transcript is final, and the permission prompts) is explicitly out of scope
   for automated testing and is the owner's manual acceptance item on each platform.
