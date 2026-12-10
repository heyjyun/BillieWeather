import { useEffect, useRef, useState } from "react";
import { supportsGoogleReauthentication } from "../services/account";
import { abandonDelivery, carryReturn, googleDelivery, openGoogle, prepareDelivery, stopCarrying } from "../services/googleFlow";
import {
  cancelGoogle, fetchIdentityConfig, FINANCIAL_DELETION_PURPOSE, googleStatus, redeemGoogle, startGoogle,
  type GoogleFlow,
} from "../services/registration";

type Attempt = { delivery?: Awaited<ReturnType<typeof prepareDelivery>>; flow?: GoogleFlow };

type Phase = "idle" | "starting" | "waiting" | "verified" | "cancelled" | "failed";

async function end(flow: GoogleFlow) {
  await stopCarrying(flow);
  void cancelGoogle(flow);
}

/** Prepares proof for the current cloud confirmation panel. It never sends a delete request. */
export function useCloudGoogleConfirmation(token: string | null, locale: string, email: string) {
  const [capableToken, setCapableToken] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [flow, setFlow] = useState<GoogleFlow | null>(null);
  const attempt = useRef<Attempt | null>(null);
  const launching = useRef(false);
  const available = token !== null && capableToken === token;

  function clear() {
    const prior = attempt.current;
    attempt.current = null;
    if (prior?.flow) void end(prior.flow);
    else if (prior?.delivery) void abandonDelivery(prior.delivery);
  }

  function reset() {
    clear();
    setFlow(null);
    setPhase("idle");
  }

  useEffect(() => {
    setCapableToken(null);
    reset();
    const delivery = googleDelivery();
    if (!token || delivery === "browser") return;
    let active = true;
    void Promise.all([
      supportsGoogleReauthentication(token, FINANCIAL_DELETION_PURPOSE),
      fetchIdentityConfig(delivery),
    ]).then(([rails, identity]) => {
      if (active && rails && identity.financialDeletionGoogle) setCapableToken(token);
    }).catch(() => undefined);
    return () => { active = false; clear(); };
  }, [token]);

  async function begin() {
    if (!available || attempt.current || launching.current) return;
    launching.current = true;
    const current: Attempt = {};
    attempt.current = current;
    setPhase("starting");
    try {
      const delivery = await prepareDelivery();
      if (attempt.current !== current) {
        await abandonDelivery(delivery);
        return;
      }
      current.delivery = delivery;
      current.flow = await startGoogle(locale, delivery, FINANCIAL_DELETION_PURPOSE);
      const next = current.flow;
      if (attempt.current !== current) {
        void cancelGoogle(next);
        return;
      }
      const carrying = carryReturn(next, {
        redeem: (state, code) => redeemGoogle(next, state, code),
        cancel: () => cancelGoogle(next),
      });
      if (next.delivery === "app") await carrying;
      if (attempt.current !== current) return;
      await openGoogle(next);
      if (attempt.current !== current) return;
      setFlow(next);
      setPhase("waiting");
    } catch {
      if (attempt.current !== current) return;
      clear();
      setPhase("failed");
    } finally {
      launching.current = false;
    }
  }

  useEffect(() => {
    if (!flow || phase !== "waiting") return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const expires = Date.now() + 10 * 60_000;
    function stop(result: "failed" | "cancelled") {
      clear();
      setFlow(null);
      setPhase(result);
    }
    async function poll() {
      if (!active || !flow || attempt.current?.flow !== flow) return;
      if (Date.now() >= expires) { stop("failed"); return; }
      try {
        const status = await googleStatus(flow);
        if (!active || attempt.current?.flow !== flow) return;
        if (status.status === "verified" && status.reauth_purpose === FINANCIAL_DELETION_PURPOSE &&
          status.outcome === "already_linked" && status.confirmation_available === true &&
          status.email?.trim().toLowerCase() === email.trim().toLowerCase()) {
          setPhase("verified");
          return;
        }
        if (status.status !== "started") {
          stop(status.status === "cancelled" ? "cancelled" : "failed");
          return;
        }
      } catch {
        // An unavailable identity service can recover while the browser flow remains active.
      }
      if (active) timer = setTimeout(() => void poll(), 2000);
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [email, flow, phase]);

  return { available, phase, begin, reset, verifiedFlow: available && phase === "verified" ? flow : null };
}
