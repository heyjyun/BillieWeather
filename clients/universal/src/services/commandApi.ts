// Billie Command interpretation by the BillieWeather server, for commands this device does not understand on its
// own (POST /api/client/v1/commands/interpret; app/controllers/client_api/v1/commands_controller.rb). Called only
// when the person is signed in and online, after the local parsers have tried; the server answers with a plan and
// never executes anything — the plan is resolved, previewed, confirmed and run on this device.
//
// The server answers each request_id once, so a lost response is safe to retry: after a network failure or a
// 502/503/504 the same body (same request_id) is sent again, up to twice, after 400 ms and 1200 ms. While the server
// still reports the first attempt as pending, the app asks again every 1.5 s, up to four times, then returns code
// "in_progress". Aborting the request stops all waiting and retrying at once.
//
// Sent: the typed command, the interface language, and the NAMES of this book's open accounts (with an opaque ref,
// type and currency) and categories, so the plan can name them. Never transactions, amounts other than what the
// person typed, balances, account numbers or files. The app holds no provider key: the person's own server applies
// their BillieWeather AI permission, and refuses when it is off.
import { API_ORIGIN } from "./account";

const ENDPOINT = `${API_ORIGIN}/api/client/v1/commands/interpret`;

export interface CommandEntityNames {
  accounts: Array<{ ref: string; name: string; type: string; currency: string | null }>;
  categories: string[];
}

export interface ServerStep {
  intent: string;
  parameters: Record<string, string | Array<Record<string, string>>>;
  missing_fields?: string[];
  ambiguities?: string[];
}

export interface ServerPlan {
  schema_version: string;
  kind: "plan" | "clarification" | "unsupported";
  steps: ServerStep[];
  question?: string;
  reason?: string;
}

export interface Interpretation {
  plan: ServerPlan | null;
  route: string | null;
  /** The failure code when there is no plan (ai_not_allowed, ai_unavailable, ai_failed, rate_limited, …). */
  code: string | null;
}

export class CommandApiError extends Error {
  constructor(readonly code: "unauthorized" | "network" | "rate_limited" | "failed") {
    super(code);
    this.name = "CommandApiError";
  }
}

export interface InterpretOptions {
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

const NETWORK_RETRY_DELAYS_MS = [400, 1200];
const PENDING_POLL_DELAY_MS = 1500;
const PENDING_POLL_LIMIT = 4;
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function interpretCommand(
  token: string,
  input: { requestId: string; text: string; locale: string; page: string | null; entities: CommandEntityNames },
  signal?: AbortSignal,
  options?: InterpretOptions,
): Promise<Interpretation> {
  const doFetch = options?.fetch ?? fetch;
  const sleep = options?.sleep ?? ((ms: number) => abortableSleep(ms, signal));
  const init: RequestInit = {
    method: "POST",
    signal,
    headers: { Accept: "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      request_id: input.requestId,
      schema_version: "1.0",
      input: input.text.slice(0, 500),
      locale: input.locale,
      client: "desktop",
      context: { current_page: input.page },
      entities: {
        accounts: input.entities.accounts.slice(0, 100).map((a) => ({ ref: a.ref, name: a.name.slice(0, 60), type: a.type, currency: a.currency })),
        categories: input.entities.categories.slice(0, 200).map((name) => name.slice(0, 60)),
      },
    }),
    credentials: "omit",
    redirect: "error",
  };

  let networkRetries = 0;
  let pendingPolls = 0;
  for (;;) {
    if (signal?.aborted) throw new CommandApiError("network");
    let response: Response | null = null;
    try {
      response = await doFetch(ENDPOINT, init);
    } catch {
      if (signal?.aborted) throw new CommandApiError("network");
    }
    if (response && RETRYABLE_STATUSES.has(response.status)) response = null;
    if (!response) {
      if (networkRetries >= NETWORK_RETRY_DELAYS_MS.length) throw new CommandApiError("network");
      await sleep(NETWORK_RETRY_DELAYS_MS[networkRetries++]);
      continue;
    }
    if (response.status === 401) throw new CommandApiError("unauthorized");
    if (response.status === 429) throw new CommandApiError("rate_limited");
    if (!response.ok) throw new CommandApiError("failed");
    const body = (await response.json().catch(() => null)) as
      | { plan?: ServerPlan | null; route?: string | null; pending?: boolean; events?: Array<{ params?: { code?: string } }> }
      | null;
    if (!body) throw new CommandApiError("failed");
    if (body.pending === true && !body.plan) {
      if (pendingPolls >= PENDING_POLL_LIMIT) return { plan: null, route: body.route ?? null, code: "in_progress" };
      pendingPolls += 1;
      await sleep(PENDING_POLL_DELAY_MS);
      continue;
    }
    const last = body.events?.at(-1);
    return { plan: body.plan ?? null, route: body.route ?? null, code: body.plan ? null : (last?.params?.code ?? "failed") };
  }
}
