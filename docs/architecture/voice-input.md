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
| Windows | No voice input yet; `capability()` reports `false` | No verifiably-on-device Windows speech API was identified that doesn't risk routing through a cloud service depending on device/OS configuration. This is a deliberate gap, not an oversight — see "Known gaps" below. |
| Linux | No voice input | Same reasoning as Windows; no on-device engine evaluated yet. |
| Any web browser (the public marketing site, not the app) | No voice input | The only browser engine implementing the `SpeechRecognition` Web Speech API (Chromium) routes audio to a cloud service to do the recognition; the other major engine (WebKit/Safari) does not implement the API at all. Depending on an invisible cloud call, or shipping a button that silently does nothing in half of all browsers, both fail this feature's own bar. The Web Speech API is **not used anywhere** in this feature for exactly this reason. |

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

1. Windows and Linux have no on-device engine wired up at all; this is intentional, not a
   placeholder bug (see the platform table above). Closing it needs a specific on-device API
   evaluated against the same "verifiably on-device, no silent cloud fallback" bar before any code
   is written.
2. Android's native plugin does not yet request `RECORD_AUDIO` at runtime — see the plugin's own
   README for the exact gap and its current (safe, but suboptimal) behavior.
3. `clients/universal/src-tauri/src/lib.rs` still needs the one line registering the plugin
   (`.plugin(tauri_plugin_billie_speech::init())`); see the plugin README and
   `docs/progress/VOICE_INPUT.md` for why that line is not yet in and who owns unblocking it.
4. iOS and Android were verified by type-checking/structural review only, not a real build — no
   Xcode or Android SDK was available in this environment. See the plugin README's "Verification
   status" section for exactly what was and was not checked.
5. End-to-end recognition behavior with a real microphone (accuracy, the silence-detection timing
   that decides when a transcript is final, and the permission prompts) is explicitly out of scope
   for automated testing and is the owner's manual acceptance item on each platform.
