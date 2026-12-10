// How Google's authorization code comes back to THIS app, on THIS device (nightly review F1,
// docs/architecture/google-sign-in-binding.md). The identity service never finishes a Google flow by itself:
// it forwards the browser, with the code, to the device the browser runs on, and the code is only worth
// something together with the PKCE verifier this app holds (services/registration.ts startGoogle).
//
//   desktop (macOS, Windows, Linux)  "loopback": the native shell listens on 127.0.0.1 (src-tauri/src/google_loopback.rs)
//   phones (iOS, Android)            "app":      the billieweather://google/callback link opens this app
//   a plain browser                  "browser":  the same tab goes to Google and comes back to this page
//
// A code that arrives with a `state` this app did not start is dropped without a word: that is exactly what a
// phishing attempt looks like from here (someone else started the flow and sent this person the Google link).
// Nothing financial is read or sent here (test/privacy.test.ts).
import { isTauri } from "./platform";
import { openExternal } from "./session";

export type GoogleDelivery = "loopback" | "app" | "browser";

/** What startGoogle sends to the identity service about where the code should return. */
export interface PreparedDelivery { delivery: GoogleDelivery; loopbackPort?: number; returnTo?: string }

/** The part of a started flow this module needs (services/registration.ts GoogleFlow has all of it). */
export interface DeliverableFlow {
  id: string; verifier: string; state: string; delivery: GoogleDelivery;
  authorizationUrl?: string; beginUrl?: string; pageUrl?: string; loopbackPort?: number;
}

/** What to do with the code (or with Google's refusal). Supplied by services/registration.ts. */
export interface Carrier { redeem: (state: string, code: string) => Promise<unknown>; cancel: () => Promise<unknown> }

export const GOOGLE_RETURN_FRAGMENT = "google-callback";
export const GOOGLE_APP_CALLBACK = "billieweather://google/callback";
const STORED_FLOW = "billieweather.google.flow";
const REDEEM_TRIES = 3;

export function googleDelivery(): GoogleDelivery {
  if (!isTauri()) return "browser";
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ? "app" : "loopback";
}

const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> =>
  (await import("@tauri-apps/api/core")).invoke<T>(command, args);

/** Before the flow is created: on desktop this starts the loopback listener and reports its port. */
export async function prepareDelivery(): Promise<PreparedDelivery> {
  const delivery = googleDelivery();
  if (delivery === "loopback") return { delivery, loopbackPort: await invoke<number>("google_loopback_start") };
  if (delivery === "browser") return { delivery, returnTo: window.location.origin + window.location.pathname + window.location.search };
  return { delivery };
}

/** The flow could not be created after all: stop listening. */
export async function abandonDelivery(prepared: PreparedDelivery): Promise<void> {
  if (prepared.delivery === "loopback") await invoke("google_loopback_cancel").catch(() => undefined);
}

/** `state=...&code=...` or `state=...&error=...` -> the pair, or null when it is not such a return. */
export function parseReturn(query: string): { state: string; code?: string; error?: string } | null {
  const params = new URLSearchParams(query);
  const [state, code, error] = [params.get("state"), params.get("code"), params.get("error")];
  if (!state || (!code && !error) || (code && error)) return null;
  return code ? { state, code } : { state, error: error ?? undefined };
}

/** Redeems with a few retries: the code stays valid at Google while the network hiccups. */
async function hand(carrier: Carrier, flow: DeliverableFlow, returned: { code?: string; error?: string }): Promise<void> {
  if (!returned.code) { await carrier.cancel().catch(() => undefined); return; }
  for (let attempt = 1; ; attempt += 1) {
    try {
      await carrier.redeem(flow.state, returned.code);
      return;
    } catch (caught) {
      const code = (caught as { code?: string } | null)?.code;
      const transient = code === "offline" || code === "unreachable" || code === "local_server_down";
      if (!transient || attempt >= REDEEM_TRIES) return; // the waiting screen reads the flow's status either way
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    }
  }
}

let appFlow: { state: string; stop: () => void } | null = null;

/** Phones: the next billieweather://google/callback link that carries this flow's state. */
async function carryAppLink(flow: DeliverableFlow, carrier: Carrier): Promise<void> {
  appFlow?.stop();
  let unlisten: (() => void) | null = null;
  let stopped = false;
  const stop = () => { stopped = true; unlisten?.(); if (appFlow?.state === flow.state) appFlow = null; };
  appFlow = { state: flow.state, stop };
  const plugin = await import("@tauri-apps/plugin-deep-link");
  unlisten = await plugin.onOpenUrl((urls) => {
    for (const url of urls) {
      if (stopped || !url.toLowerCase().startsWith(`${GOOGLE_APP_CALLBACK}?`)) continue;
      const returned = parseReturn(url.slice(GOOGLE_APP_CALLBACK.length + 1));
      if (!returned || returned.state !== flow.state) continue; // not this app's flow: drop it
      stop();
      void hand(carrier, flow, returned);
    }
  });
  if (stopped) unlisten();
  setTimeout(stop, 11 * 60 * 1000);
}

/**
 * Waits (in the background) for the code of `flow` to reach this device and gives it to `carrier`.
 * Desktop and phones only; in a browser the page itself leaves for Google (openGoogle) and
 * takeBrowserReturn() picks the code up when it comes back.
 */
export function carryReturn(flow: DeliverableFlow, carrier: Carrier): Promise<void> {
  if (flow.delivery === "loopback" && flow.loopbackPort) {
    const port = flow.loopbackPort;
    return (async () => {
      try {
        const returned = await invoke<{ code: string | null; error: string | null }>("google_loopback_wait", { port, state: flow.state });
        await hand(carrier, flow, { code: returned.code ?? undefined, error: returned.error ?? undefined });
      } catch {
        // cancelled, timed out, or replaced by a newer flow: nothing arrived for this one
      } finally {
        // The browser tab goes on to the identity service's page, which names the account.
        await invoke("google_loopback_finish", { port, location: flow.pageUrl ?? null }).catch(() => undefined);
      }
    })();
  }
  if (flow.delivery === "app") return carryAppLink(flow, carrier).catch(() => undefined);
  return Promise.resolve();
}

/** Stops waiting for a flow the person cancelled. */
export async function stopCarrying(flow: DeliverableFlow): Promise<void> {
  if (flow.delivery === "loopback") await invoke("google_loopback_cancel").catch(() => undefined);
  else if (flow.delivery === "app" && appFlow?.state === flow.state) appFlow.stop();
  else if (flow.delivery === "browser") forgetStoredFlow();
}

function forgetStoredFlow() {
  try { window.sessionStorage.removeItem(STORED_FLOW); } catch { /* storage unavailable */ }
}

/** Opens Google for `flow`. Desktop and phones: the system browser. A browser: this tab, through the identity service. */
export async function openGoogle(flow: DeliverableFlow): Promise<void> {
  if (flow.delivery !== "browser") {
    if (!flow.authorizationUrl) throw new Error("google_unavailable");
    await openExternal(flow.authorizationUrl);
    return;
  }
  if (!flow.beginUrl) throw new Error("google_unavailable");
  // The verifier has to survive the trip to Google and back: this tab's session storage, removed on return.
  window.sessionStorage.setItem(STORED_FLOW, JSON.stringify(flow));
  // A top-level form POST: the identity service sets its HttpOnly cookie in THIS browser and redirects to Google.
  const form = document.createElement("form");
  form.method = "post";
  form.action = flow.beginUrl;
  form.style.display = "none";
  const state = document.createElement("input");
  state.type = "hidden";
  state.name = "state";
  state.value = flow.state;
  form.append(state);
  document.body.append(form);
  form.submit();
}

/**
 * A browser that just came back from Google: the flow this tab started and what was returned for it. The
 * fragment is removed from the address either way; a return for a flow this tab did not start gives null.
 */
export function takeBrowserReturn(): { flow: DeliverableFlow; returned: { code?: string; error?: string } } | null {
  if (typeof window === "undefined") return null;
  const hash = window.location.hash;
  if (!hash.startsWith(`#${GOOGLE_RETURN_FRAGMENT}?`)) return null;
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch {
    window.location.hash = "";
  }
  const returned = parseReturn(hash.slice(GOOGLE_RETURN_FRAGMENT.length + 2));
  let stored: DeliverableFlow | null = null;
  try {
    stored = JSON.parse(window.sessionStorage.getItem(STORED_FLOW) ?? "null") as DeliverableFlow | null;
  } catch {
    stored = null;
  }
  if (!returned || !stored || stored.delivery !== "browser" || typeof stored.state !== "string" || stored.state !== returned.state) return null;
  forgetStoredFlow(); // single use
  return { flow: stored, returned: { code: returned.code, error: returned.error } };
}

/** Gives a browser return (takeBrowserReturn) to the carrier. */
export function carryBrowserReturn(taken: { flow: DeliverableFlow; returned: { code?: string; error?: string } }, carrier: Carrier): Promise<void> {
  return hand(carrier, taken.flow, taken.returned);
}
