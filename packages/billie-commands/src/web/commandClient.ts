// Transport for the Billie Command panel (protocol billie-command/1.0). Talks only to the website's own
// same-origin endpoints (/app/command/v1/...), with the session cookie and CSRF token. The interpret call
// streams server-sent events over fetch (live progress); every other call returns {events: [...]}.
// Nothing here decides anything: the events are the server's authoritative record of what happened.

export interface CommandEvent {
  event: string;
  request_id?: string;
  execution_id?: string;
  sequence?: number;
  at?: string;
  status?: string;
  message_key?: string;
  params?: Record<string, unknown>;
  payload?: Record<string, unknown> | null;
}

export interface CommandEndpoints {
  interpret: string;
  undo: string;
  /** Execution URL with "__ID__" in place of the execution id. */
  executionTemplate: string;
  /** POST: forget one conversation on the server (its turns; its pending preview is cancelled). */
  reset?: string;
}

export interface InterpretBody {
  request_id: string;
  schema_version: "1.0";
  input: string;
  locale: string;
  client: "web";
  context: { current_page: string | null; conversation_id?: string };
  client_plan?: unknown;
}

const CONVERSATION_KEY = "billie-command-conversation";
const CONVERSATION_IDLE_MS = 30 * 60 * 1000; // the server keeps a conversation's turns for 30 minutes

/**
 * The conversation this tab is in: follow-ups ("交通呢？", "就按这个数设预算", "不要美元卡") use what earlier turns
 * established. One id per tab, renewed after 30 idle minutes. Only a key: the server scopes it to the signed-in person.
 */
export function conversationId(storage: Pick<Storage, "getItem" | "setItem"> | null = safeSession(), now = Date.now()): string {
  try {
    const saved = JSON.parse(storage?.getItem(CONVERSATION_KEY) ?? "null") as { id?: string; at?: number } | null;
    const id = saved?.id && typeof saved.at === "number" && now - saved.at < CONVERSATION_IDLE_MS ? saved.id : crypto.randomUUID();
    storage?.setItem(CONVERSATION_KEY, JSON.stringify({ id, at: now }));
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** Starts a new conversation in this tab (after the server was asked to forget the old one). */
export function resetConversationId(storage: Pick<Storage, "getItem" | "setItem"> | null = safeSession(), now = Date.now()): string {
  const id = crypto.randomUUID();
  try { storage?.setItem(CONVERSATION_KEY, JSON.stringify({ id, at: now })); } catch { /* storage unavailable: the id still changes */ }
  return id;
}

function safeSession() {
  try { return typeof sessionStorage === "undefined" ? null : sessionStorage; } catch { return null; }
}

/** Events that end one exchange: after them the panel waits for the person (or is finished). */
export const TERMINAL = new Set([
  "command.completed", "command.failed", "command.cancelled", "command.undone", "command.recovered",
  "command.clarification_required", "command.confirmation_required",
]);

export class CommandTransportError extends Error {
  constructor(readonly status: number | null) {
    super(`command request failed${status ? ` (${status})` : ""}`);
    this.name = "CommandTransportError";
  }
}

/** Parses complete SSE blocks out of `buffer`; returns the events and the unparsed remainder. */
export function parseSse(buffer: string): { events: CommandEvent[]; rest: string } {
  const events: CommandEvent[] = [];
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  for (const block of blocks) {
    const data = block.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data) continue;
    try {
      const parsed = JSON.parse(data) as CommandEvent;
      if (parsed && typeof parsed.event === "string") events.push(parsed);
    } catch {
      // A malformed block is skipped; the final state can always be recovered.
    }
  }
  return { events, rest };
}

/**
 * Applies events in order once each: an event whose sequence is not newer than the last one applied
 * (a duplicate or a late, out-of-order delivery) is ignored. Every HTTP exchange starts a new sequence.
 */
export function sequencer(apply: (event: CommandEvent) => void) {
  let last = 0;
  return {
    reset() { last = 0; },
    push(event: CommandEvent) {
      const sequence = typeof event.sequence === "number" ? event.sequence : null;
      if (sequence !== null) {
        if (sequence <= last) return;
        last = sequence;
      }
      apply(event);
    },
  };
}

export function createCommandClient(options: { endpoints: CommandEndpoints; csrfToken: () => string | null; fetch?: typeof fetch }) {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const headers = (accept: string, body: boolean): Record<string, string> => ({
    Accept: accept, ...(body ? { "Content-Type": "application/json", "X-CSRF-Token": options.csrfToken() ?? "" } : {}),
  });
  const executionUrl = (id: string, action?: string) => options.endpoints.executionTemplate.replace("__ID__", encodeURIComponent(id)) + (action ? `/${action}` : "");

  const send = async (url: string, method: "GET" | "POST", body?: unknown): Promise<Response> => {
    try {
      return await doFetch(url, { method, credentials: "same-origin", headers: headers("application/json", body !== undefined), body: body === undefined ? undefined : JSON.stringify(body) });
    } catch {
      throw new CommandTransportError(null);
    }
  };

  const eventsOf = async (response: Response): Promise<CommandEvent[]> => {
    if (!response.ok) throw new CommandTransportError(response.status);
    try {
      const json = (await response.json()) as { events?: CommandEvent[] };
      return Array.isArray(json.events) ? json.events : [];
    } catch {
      throw new CommandTransportError(response.status);
    }
  };

  return {
    executionUrl,

    /** Streams the interpret events to `onEvent`. Resolves when the stream ends (true when a terminal event arrived). */
    async interpret(body: InterpretBody, onEvent: (event: CommandEvent) => void, signal?: AbortSignal): Promise<boolean> {
      let response: Response;
      try {
        response = await doFetch(options.endpoints.interpret, {
          method: "POST", credentials: "same-origin", headers: headers("text/event-stream", true), body: JSON.stringify(body), signal,
        });
      } catch {
        throw new CommandTransportError(null);
      }
      if (!response.ok) throw new CommandTransportError(response.status);
      let terminal = false;
      const deliver = (event: CommandEvent) => {
        if (TERMINAL.has(event.event)) terminal = true;
        onEvent(event);
      };
      const type = response.headers.get("Content-Type") ?? "";
      if (!type.includes("text/event-stream") || !response.body) {
        // Fallback: the JSON form of the same events.
        const text = await response.text();
        if (type.includes("text/event-stream")) {
          parseSse(`${text}\n\n`).events.forEach(deliver);
        } else {
          try {
            ((JSON.parse(text) as { events?: CommandEvent[] }).events ?? []).forEach(deliver);
          } catch {
            throw new CommandTransportError(response.status);
          }
        }
        return terminal;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSse(buffer);
          buffer = parsed.rest;
          parsed.events.forEach(deliver);
        }
      } catch {
        // The connection dropped; the caller recovers the final state when it knows the execution.
        return terminal;
      }
      parseSse(`${buffer}\n\n`).events.forEach(deliver);
      return terminal;
    },

    clarify: async (id: string, answers: Record<string, string>) => eventsOf(await send(executionUrl(id, "clarify"), "POST", { answers })),
    confirm: async (id: string, token: string, acknowledged: boolean, edits?: unknown[]) => eventsOf(await send(executionUrl(id, "confirm"), "POST", edits?.length ? { token, acknowledged, edits } : { token, acknowledged })),
    cancel: async (id: string) => eventsOf(await send(executionUrl(id, "cancel"), "POST", {})),
    undo: async (token: string) => eventsOf(await send(options.endpoints.undo, "POST", { token })),
    /** "New conversation": the server forgets this conversation; the caller starts a new id (resetConversationId). */
    resetConversation: async (conversation: string): Promise<boolean> => {
      if (!options.endpoints.reset) return false;
      const response = await send(options.endpoints.reset, "POST", { conversation_id: conversation });
      return response.ok;
    },
    recover: async (id: string) => eventsOf(await send(executionUrl(id), "GET")),
  };
}

export type CommandClient = ReturnType<typeof createCommandClient>;

/** The page the person is on, as a command-registry page name (the server ignores unknown names). */
export function currentPage(pathname: string): string | null {
  const match = pathname.match(/^\/app(?:\/([a-z_-]+))?/);
  if (!match) return null;
  const page = (match[1] ?? "").replace(/-/g, "_");
  if (page === "" || page === "dashboard") return "overview";
  return page;
}

/** Same-site paths only ("/x", never "//host" or a full URL). */
export const sameSitePath = (value: unknown): string | null => (typeof value === "string" && /^\/(?![/\\])/.test(value) ? value : null);

export function newRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
