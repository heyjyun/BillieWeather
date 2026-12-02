// Voice input for the NLP Command Bar and Ask Billie (and similar free-text fields): the mic icon
// dictates, and the final transcript is submitted through the field's own existing submit path —
// voice is just another way to produce the text a person could have typed.
//
// Native-first, on-device only, no cloud speech recognition anywhere in this module:
// - macOS: Apple Speech framework (clients/universal/src-tauri/plugins/billie-speech), with
//   `requiresOnDeviceRecognition` enforced — if the OS cannot do it on-device, start() reports
//   "unsupported" rather than silently using a server.
// - iOS / Android (Tauri): the same plugin's mobile bridge (Apple Speech / Android SpeechRecognizer
//   on-device mode); capability() reports false until a build confirms the native side.
// - Windows / Linux (Tauri) and every plain browser (the public website, which runs in whatever
//   browser the visitor has, not inside the app): no on-device speech API we can rely on exists
//   there today — the one browser engine that implements SpeechRecognition (Chromium) sends audio
//   to a cloud service to do it, and the other major engine (WebKit/Safari) does not implement the
//   API at all. Rather than silently depend on a cloud service or show a button nothing answers,
//   capability() reports false and the mic icon does not appear; keyboard and the OS's own system
//   dictation keep working exactly as before.
//
// Only one recognition session exists for the whole app at a time (one microphone, one native
// engine): every VoiceInputButton shares the single session below instead of starting its own.
import { isTauri } from "../platform";

export type VoiceInputState = "idle" | "listening" | "processing" | "denied" | "unsupported" | "error";

export interface VoiceInputHandlers {
  onStateChange?: (state: VoiceInputState) => void;
  /** Replaces the previous interim text; not final until onFinal fires. */
  onInterim?: (text: string) => void;
  /** Non-empty recognized speech, ready to submit. Never fires with empty/whitespace-only text. */
  onFinal?: (text: string) => void;
  /** The session ended abnormally after start() resolved (native/plugin failure, not a normal denial). */
  onError?: (message: string) => void;
}

export interface VoiceCapability {
  available: boolean;
  reason?: "not_tauri" | "unsupported_platform" | "on_device_unavailable";
}

interface PollResult {
  state: string;
  interim?: string;
  final?: string | null;
  error?: string | null;
}

/** This OS/browser build's speech backend. One module-wide instance per backend kind, not per button. */
interface Backend {
  capability(locale: string): Promise<VoiceCapability>;
  start(locale: string, onEvent: (result: PollResult) => void): Promise<void>;
  stop(): void;
  cancel(): void;
}

const TERMINAL_STATES = new Set(["done", "denied", "error", "cancelled"]);
const POLL_INTERVAL_MS = 150;

/** No on-device engine wired up for this platform (Windows/Linux desktop, iOS/Android before their
 *  native plugin ships, or any plain browser). Always reports unavailable; never starts a session. */
const unsupportedBackend: Backend = {
  async capability() { return { available: false, reason: "unsupported_platform" }; },
  async start() { throw new Error("unsupported_platform"); },
  stop() {},
  cancel() {},
};

/** Tauri desktop/mobile: the `billie-speech` plugin, polled on an interval and reported as events
 *  (see clients/universal/src-tauri/plugins/billie-speech). Polling, not native push callbacks, so
 *  the same simple contract (capability/start/poll/stop/cancel) works for the in-process macOS FFI
 *  and the iOS/Android mobile plugin bridge alike. */
function createTauriPluginBackend(): Backend {
  let polling = false;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  // Bumped by stopPolling(): if cancel() runs while start() is still awaiting its own setup (the
  // native "start" call, or even the dynamic import), start() must not resurrect the session by
  // blindly setting `polling = true` once that await finally resolves. Each start() claims the
  // generation current when it is called and checks it is still current before going any further.
  let generation = 0;

  const stopPolling = () => {
    polling = false;
    generation += 1;
    if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
  };

  return {
    async capability(locale) {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const available = await invoke<boolean>("plugin:billie-speech|capability", { locale });
        return available ? { available: true } : { available: false, reason: "on_device_unavailable" };
      } catch {
        return { available: false, reason: "unsupported_platform" };
      }
    },
    async start(locale, onEvent) {
      const myGeneration = ++generation;
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("plugin:billie-speech|start", { locale });
      if (myGeneration !== generation) return; // cancelled while starting; do not resurrect it
      polling = true;
      const tick = async () => {
        if (!polling || myGeneration !== generation) return;
        try {
          const result = await invoke<PollResult>("plugin:billie-speech|poll");
          if (!polling || myGeneration !== generation) return;
          onEvent(result);
          if (TERMINAL_STATES.has(result.state)) { stopPolling(); return; }
        } catch (error) {
          if (!polling || myGeneration !== generation) return;
          onEvent({ state: "error", error: error instanceof Error ? error.message : String(error) });
          stopPolling();
          return;
        }
        if (polling && myGeneration === generation) pollTimer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
      };
      void tick();
    },
    stop() {
      void import("@tauri-apps/api/core").then(({ invoke }) => invoke("plugin:billie-speech|stop")).catch(() => undefined);
    },
    cancel() {
      stopPolling();
      void import("@tauri-apps/api/core").then(({ invoke }) => invoke("plugin:billie-speech|cancel")).catch(() => undefined);
    },
  };
}

/** Windows, Linux, Android and iOS report "unsupported" until their native plugin side is verified
 *  (see docs/architecture/voice-input.md); macOS is the one Tauri target wired to a real backend. */
function currentBackend(): Backend {
  if (!isTauri()) return unsupportedBackend;
  const platform = (typeof navigator === "undefined" ? "" : navigator.userAgent) || "";
  const isMac = /Macintosh|Mac OS X/.test(platform) && !(/iPhone|iPad|iPod/.test(platform));
  // iPadOS reports a Macintosh user agent too; it is distinguished the same way the OCR
  // orchestrator does (src/services/ocr/orchestrator/platform.ts): touch points > 1.
  const isIpad = isMac && (typeof navigator !== "undefined" ? navigator.maxTouchPoints : 0) > 1;
  return isMac && !isIpad ? createTauriPluginBackend() : unsupportedBackend;
}

/** The one recognition session the whole app may have at a time, by reference identity; every
 *  VoiceInputButton checks itself against this instead of keeping its own "am I listening" flag. */
let active: VoiceInputSession | null = null;

class VoiceInputSession {
  constructor(private readonly backend: Backend, private readonly handlers: VoiceInputHandlers) {}

  private setState(next: VoiceInputState) {
    this.handlers.onStateChange?.(next);
  }

  async run(locale: string): Promise<void> {
    this.setState("listening");
    try {
      await this.backend.start(locale, (result) => this.onPoll(result));
    } catch (error) {
      if (active === this) active = null;
      this.setState(error instanceof Error && error.message === "unsupported_platform" ? "unsupported" : "error");
      this.handlers.onError?.(error instanceof Error ? error.message : String(error));
    }
  }

  private onPoll(result: PollResult) {
    if (active !== this) return; // superseded by cancel()
    if (result.interim !== undefined) this.handlers.onInterim?.(result.interim);
    switch (result.state) {
      case "listening":
      case "processing":
        this.setState(result.state);
        return;
      case "done": {
        active = null;
        this.setState("idle");
        const text = (result.final ?? "").trim();
        if (text) this.handlers.onFinal?.(text);
        return;
      }
      case "denied":
        active = null;
        this.setState("denied");
        return;
      case "cancelled":
        active = null;
        this.setState("idle");
        return;
      default:
        active = null;
        this.setState("error");
        if (result.error) this.handlers.onError?.(result.error);
    }
  }

  stop() { this.backend.stop(); }

  cancel() {
    if (active === this) active = null;
    this.backend.cancel();
    this.setState("idle");
  }
}

/** Resolves once, independent of any session: whether the mic icon should appear at all. */
export function voiceInputCapability(locale: string): Promise<VoiceCapability> {
  return currentBackend().capability(locale);
}

/**
 * Starts listening. Returns a controller to stop (submit what was heard) or cancel (discard it).
 * If a session is already active anywhere in the app, this one is refused immediately via onError;
 * the caller's button simply stays idle (there is only one microphone to share).
 */
export function startVoiceInput(locale: string, handlers: VoiceInputHandlers): { stop(): void; cancel(): void } {
  if (active) {
    handlers.onError?.("already_active");
    return { stop() {}, cancel() {} };
  }
  const session = new VoiceInputSession(currentBackend(), handlers);
  active = session;
  void session.run(locale);
  return { stop: () => session.stop(), cancel: () => session.cancel() };
}
