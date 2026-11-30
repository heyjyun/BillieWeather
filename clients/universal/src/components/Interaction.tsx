import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { AnimatedLoading } from "./Loading";
export { AnimatedLoading, StatusIndicator } from "./Loading";
import contract from "../../../../packages/design-tokens/src/interaction.json";
import { useI18n } from "../i18n";

export const useInteractionCopy = () => contract.messages[useI18n().locale];
export function InlineFeedback({ children, tone, id }: {children?: ReactNode; tone: "error" | "success"; id?: string}) {
  return <div id={id} className="bw-inline-feedback" data-tone={tone} role={tone === "error" ? "alert" : "status"}>
    {children && <><span aria-hidden="true" data-feedback-icon={tone === "error" ? "ⓘ" : "✓"} /><span>{children}</span></>}
  </div>;
}
export function AsyncButton({ pending, loadingLabel, outcome, children, disabled, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  pending: boolean; loadingLabel: string; outcome?: "success" | "error";
}) {
  return <button {...props} disabled={disabled || pending} data-pending={pending} data-outcome={pending ? undefined : outcome} aria-busy={pending}>
    <span className="bw-action-faces"><span className="bw-action-idle" aria-hidden={pending}>{children}</span>
      <span className="bw-action-wait" aria-hidden={!pending}><AnimatedLoading />{loadingLabel}</span></span>
  </button>;
}

/** Claim synchronously, including implicit form submissions before React has rendered. */
export function useOperation() {
  const current = useRef<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  function begin(key: string) {
    if (current.current !== null) return false;
    current.current = key;
    setActive(key);
    return true;
  }
  function end() { current.current = null; setActive(null); }
  return { active, begin, end };
}
export function SlowFeedback({ pending, label }: {pending: boolean; label: string}) {
  const copy = useInteractionCopy();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!pending) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), contract.slowMs);
    return () => clearTimeout(timer);
  }, [pending]);
  return <div className="bw-slow-feedback" role="status">{pending && (slow ? copy.slow : <span className="bw-visually-hidden">{label}</span>)}</div>;
}

export function ProgressIndicator({label, value, max}: {label: string; value: number; max: number}) {
  return <label className="bw-operation-status">{label}
    <progress className="bw-operation-progress" aria-label={label} value={value} max={max} />
    <span>{value} / {max}</span>
  </label>;
}
