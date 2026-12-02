// The mic icon beside the NLP Command Bar and Ask Billie's input (components/CommandCenter.tsx,
// components/AskBilliePanel.tsx): one tap starts on-device dictation, a second tap (or the native
// engine detecting silence) submits the transcript through the caller's own existing pipeline,
// and Escape discards it without submitting anything. See services/voice/voiceInputService.ts for
// the platform backends and why most platforms report "unsupported" today (no mic button then —
// renders nothing rather than a dead control).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { startVoiceInput, voiceInputCapability, type VoiceInputState } from "../services/voice/voiceInputService";
import { useI18n } from "../i18n";
import { useVoiceCopy } from "../i18n/voice";

export interface VoiceInputButtonProps {
  /** Styling hook for the host (e.g. "nlae-voice", "abw-voice"); this component has no styles of its own. */
  className: string;
  disabled?: boolean;
  /** The finished transcript: the caller submits it through its own existing pipeline. Never fires empty. */
  onResult: (text: string) => void;
  /** As the person speaks, before it is final. Optional: a caller may show it live in its input field. */
  onInterim?: (text: string) => void;
  /** For a caller that needs to restore a draft it stashed when listening started (see AskBilliePanel). */
  onStateChange?: (state: VoiceInputState) => void;
}

export function VoiceInputButton({ className, disabled, onResult, onInterim, onStateChange }: VoiceInputButtonProps): ReactElement | null {
  const { locale } = useI18n();
  const t = useVoiceCopy();
  const [capable, setCapable] = useState(false);
  const [state, setState] = useState<VoiceInputState>("idle");
  const controller = useRef<{ stop(): void; cancel(): void } | null>(null);

  useEffect(() => {
    let live = true;
    void voiceInputCapability(locale).then((capability) => { if (live) setCapable(capability.available); });
    return () => { live = false; };
  }, [locale]);

  // Unmount (the panel closes, sign-out swaps the component tree, …) or the tab/window goes to the
  // background: stop listening rather than leaving the microphone open with nothing showing for it.
  useEffect(() => {
    const onVisibility = () => { if (document.hidden) controller.current?.cancel(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { document.removeEventListener("visibilitychange", onVisibility); controller.current?.cancel(); };
  }, []);

  if (!capable) return null;

  const listening = state === "listening" || state === "processing";

  const setAndReport = (next: VoiceInputState) => { setState(next); onStateChange?.(next); };

  const start = () => {
    controller.current = startVoiceInput(locale, {
      onStateChange: setAndReport,
      onInterim,
      onFinal: onResult,
      onError: () => setAndReport("error"),
    });
  };

  const onClick = () => { listening ? controller.current?.stop() : start(); };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && listening) { event.preventDefault(); controller.current?.cancel(); }
  };

  const label = listening ? t.listening : state === "denied" ? t.denied : state === "error" ? t.error : t.start;
  return (
    <button type="button" className={`${className}${listening ? ` ${className}-listening` : ""}`}
      disabled={Boolean(disabled) && !listening} aria-pressed={listening} aria-label={label} title={label}
      onClick={onClick} onKeyDown={onKeyDown}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Z" />
        <path d="M19 11a7 7 0 0 1-14 0" strokeLinecap="round" />
        <path d="M12 18v3" strokeLinecap="round" />
      </svg>
    </button>
  );
}
