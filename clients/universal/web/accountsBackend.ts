// The website's AccountBackend: the same trusted endpoints the command bar and Ask Billie use.
// - Plans: POST /app/command/preview|execute|undo (Finance::SmartCommand::Executor). The plan id is
//   the idempotency key, so a retried confirmation runs once.
// - Several reviewed accounts at once: POST /app/accounts/capture (Finance::AccountCapture, keyed).
// - Billie AI: POST /app/insights/agent with the "billie-accounts" skill (Ai::Agent + Ai::Tools). It
//   only returns previews; nothing is applied until the person confirms here.
import { PROTOCOL_VERSION, type ActionPlan } from "@nlae/core";
import { BackendError, type AccountBackend, type AiAnswer, type ExecResult, type NewAccount, type PreviewResult } from "../src/accounts/backend";

export interface WebEndpoints {
  preview: string; execute: string; undo: string; capture: string; captureUndo: string; agent?: string; ocr?: string;
}

const TIMEOUT_MS = 30_000;
const AI_TIMEOUT_MS = 90_000;
const csrf = () => document.querySelector<HTMLMetaElement>("meta[name=csrf-token]")?.content ?? "";

async function call<T>(url: string, body: unknown, options: { signal?: AbortSignal; timeout?: number; form?: boolean } = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), options.timeout ?? TIMEOUT_MS);
  const relay = () => controller.abort("aborted");
  options.signal?.addEventListener("abort", relay);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST", credentials: "same-origin", signal: controller.signal,
      headers: options.form ? { "X-CSRF-Token": csrf(), Accept: "text/html" } : { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": csrf() },
      body: options.form ? (body as FormData) : JSON.stringify(body),
    });
  } catch {
    throw new BackendError(options.signal?.aborted ? "aborted" : controller.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", relay);
  }
  if (response.status === 429) throw new BackendError("rate", 429);
  if (response.status === 409) throw new BackendError("duplicate", 409);
  if (response.status === 422) {
    const detail = await response.json().catch(() => null) as { code?: string } | null;
    throw new BackendError(detail?.code === "consent_required" || detail?.code === "unavailable" ? "unavailable" : "invalid", 422);
  }
  if (!response.ok) throw new BackendError("failed", response.status);
  if (options.form) return undefined as T;
  try { return (await response.json()) as T; } catch { throw new BackendError("failed", response.status); }
}

export function webBackend(endpoints: WebEndpoints, ai: { available: boolean; consented: boolean }, refresh: () => Promise<void>): AccountBackend {
  return {
    preview: (plan: ActionPlan, signal) => call<PreviewResult>(endpoints.preview, { protocol: PROTOCOL_VERSION, plan }, { signal }),
    execute: (plan, signal) => call<ExecResult>(endpoints.execute, { protocol: PROTOCOL_VERSION, plan, confirmation: { confirmed: true }, idempotencyKey: plan.planId }, { signal }),
    undo: (token) => call<ExecResult>(endpoints.undo, { protocol: PROTOCOL_VERSION, token }),
    async createAccounts(rows: NewAccount[], source, key) {
      const body = {
        key, source, confirmed: true,
        rows: rows.map((r) => ({
          name: r.name, type: r.type, currency: r.currency, institution: r.institution, last4: r.last4, amount: r.amount, date: r.date,
          ...(source === "manual" ? { classification: {
            global_institution_id: r.globalInstitutionId, institution_name: r.institutionPick,
            account_category_id: r.accountCategoryId, new_category_name: r.newCategoryName,
            tag_ids: r.tagIds, new_tag_name: r.newTagName, crypto_kind: r.cryptoKind,
            holdings: r.cryptoHoldings?.map((holding) => ({ asset: holding.cryptoAssetId, quantity: holding.quantity, cost_basis: holding.costBasis })),
          } } : {}),
          ...(r.creditLimit ? { credit_limit: r.creditLimit } : {}), ...(r.include === false ? { include: "false" } : {}),
          ...(r.availableCredit ? { available_credit: r.availableCredit } : {}), ...(r.sharedCredit ? { shared_credit: "true" } : {}),
          ...(r.installments ? { installments: "true" } : {}), ...(r.cards?.length ? { cards: r.cards } : {}), origins: (r as NewAccount & { origins?: Record<string, string> }).origins ?? {},
        })),
      };
      const result = await call<{ ids: Array<string | number> }>(endpoints.capture, body);
      return { ids: result.ids.map(String) };
    },
    async undoCreate(key) {
      const form = new FormData();
      form.append("key", key);
      form.append("authenticity_token", csrf());
      await call<void>(endpoints.captureUndo, form, { form: true });
      return true;
    },
    ai: endpoints.agent ? {
      ...ai,
      interpret: (text, signal) => call<AiAnswer>(endpoints.agent!, { messages: [{ role: "user", content: text }], consent: "1", skill: "billie-accounts" }, { signal, timeout: AI_TIMEOUT_MS })
        .then((r) => ({ answer: r.answer ?? "", proposals: Array.isArray(r.proposals) ? r.proposals : [] })),
    } : undefined,
    recognize: endpoints.ocr ? async (file) => {
      const form = new FormData();
      form.append("file", file);
      form.append("authenticity_token", csrf());
      const response = await fetch(endpoints.ocr!, { method: "POST", body: form, credentials: "same-origin", headers: { "X-CSRF-Token": csrf(), Accept: "application/json" } });
      if (!response.ok) throw new BackendError(response.status === 503 ? "unavailable" : "failed", response.status);
      const { lines } = (await response.json()) as { lines: Array<string | { text: string }> };
      return lines.map((line) => (typeof line === "string" ? line : line.text)).join("\n");
    } : undefined,
    refresh,
  };
}
