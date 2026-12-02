// A Billie Command preview proposed by an AI agent (Ask Billie, contextual assistants; Ai::CommandTools on the server).
// It is confirmed exactly like a preview from the command bar: POST executions/:id/confirm with the one-time token, the
// person's edits and selection, then audit and undo. Agents never receive or use the token; only the person's client.
import { createCommandClient, type CommandEndpoints } from "./commandClient";

export interface CommandProposal {
  kind: "billie_command";
  action: string;
  execution_id: string;
  token: string;
  expires_at?: string;
  summary?: string;
  preview: { risk?: string; confirmation?: string; undo?: string; cards?: Array<Record<string, unknown>> };
}

export function isCommandProposal(value: unknown): value is CommandProposal {
  if (!value || typeof value !== "object") return false;
  const p = value as Record<string, unknown>;
  return p.kind === "billie_command" && typeof p.execution_id === "string" && typeof p.token === "string" && !!p.preview && typeof p.preview === "object";
}

export const COMMAND_BASE = "/app/command/v1";

export function commandEndpoints(base = COMMAND_BASE): CommandEndpoints {
  return { interpret: `${base}/interpret`, undo: `${base}/undo`, executionTemplate: `${base}/executions/__ID__`, reset: `${base}/conversation/reset` };
}

const metaCsrf = (): string | null => (typeof document === "undefined" ? null : document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ?? null);

export function commandProposalClient(options: { base?: string; csrfToken?: () => string | null; fetch?: typeof fetch } = {}) {
  return createCommandClient({ endpoints: commandEndpoints(options.base), csrfToken: options.csrfToken ?? metaCsrf, fetch: options.fetch });
}
