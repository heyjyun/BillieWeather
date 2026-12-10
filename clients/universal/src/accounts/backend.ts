// The contract between the Accounts & Assets page and a platform. The website implements it with
// its trusted endpoints (web/accountsBackend.ts: Finance::SmartCommand::Executor, Finance::AccountCapture,
// Ai::Agent); the local client implements it with its SQLite ledger (localBackend.ts). The page and
// the assistant never talk to storage directly.
import type { ActionPlan } from "@nlae/core";
import type { Proposal } from "./assistantModel";

export interface Msg { code: string; message: string; vars?: Record<string, string | number> }
export interface Operation { op: string; target: { kind: string; id: string; label: string }; before?: Record<string, unknown> | unknown; after?: Record<string, unknown> | unknown }

export interface PreviewResult {
  ok: boolean;
  plan: ActionPlan & { operations?: Operation[]; fingerprint?: string | null; risk?: string; confirmation?: string };
  summary?: Msg;
  rejection?: { code: string; summary: Msg };
}

export interface ExecResult {
  status: "succeeded" | "rejected" | "failed";
  code?: string;
  summary: Msg;
  data?: unknown;
  undo?: { token: string; expiresAt: string } | null;
  operations?: Operation[];
}

export interface AiProposal { plan: PreviewResult["plan"]; summary?: Msg; action: string }
export interface AiAnswer { answer: string; proposals: AiProposal[] }

export type CreateSource = "text" | "screenshot" | "ai" | "manual";
export interface NewAccount {
  name: string; type: string; currency: string; institution: string; last4: string; amount: string; date: string;
  creditLimit?: string; include?: boolean;
  /** A credit line described in natural language (account.create_batch): available credit as of `date`/today. */
  availableCredit?: string;
  sharedCredit?: boolean;
  installments?: boolean;
  /** Cards that draw on this credit line. They are details of the one liability, never separate accounts. */
  cards?: Array<{ currency: string; label: string; settles_into?: string; settlement_mode?: string; last4?: string }>;
  /** Facts the schema has no column for yet, as plain text (desktop stores it; the website rebuilds it server-side). */
  note?: string;
  /**
   * Reviewed field provenance per capture field (name, type, institution, currency, amount, date, last4):
   * "text" = stated in the source, "suggested", "edited" by the person, "unknown". Stored with the audit record.
   */
  origins?: Record<string, string>;
  /** Accounts & Assets redesign (local client only; absent fields are simply not sent to the website). */
  globalInstitutionId?: string;
  institutionPick?: string;
  accountCategoryId?: number;
  newCategoryName?: string;
  tagIds?: number[];
  newTagName?: string;
  cryptoKind?: "exchange" | "self_custody" | "other";
  cryptoHoldings?: Array<{ cryptoAssetId: string; quantity: string; costBasis?: string }>;
}

/** A category row for the picker: `name` is null for a built-in row (the UI resolves its label from builtInKey). */
export interface ClassificationCategory { id: number; name: string | null; builtInKey: string | null; parentId: number | null }
export interface ClassificationTag { id: number; name: string }

/** A failure before or outside the trusted side's typed answer. Nothing was changed. */
export class BackendError extends Error {
  constructor(readonly kind: "network" | "timeout" | "rate" | "duplicate" | "invalid" | "unavailable" | "aborted" | "failed", readonly status: number | null = null) {
    super(kind);
    this.name = "BackendError";
  }
}

export interface AccountBackend {
  preview(plan: ActionPlan, signal?: AbortSignal): Promise<PreviewResult>;
  execute(plan: PreviewResult["plan"], signal?: AbortSignal): Promise<ExecResult>;
  undo?(token: string): Promise<ExecResult>;
  /** Creates reviewed accounts all-or-nothing. `key` makes a retry run once. */
  createAccounts(rows: NewAccount[], source: CreateSource, key: string): Promise<{ ids: string[]; /** Names of credit lines whose structured profile did not save (accounts exist; the note fallback may have been used). */ creditProfileFailed?: string[] }>;
  /** Reverses `createAccounts` while nothing uses the new accounts; resolves false when it could not. */
  undoCreate?(key: string, ids: string[]): Promise<boolean>;
  /** Billie AI (server-side, website only). */
  ai?: { available: boolean; consented: boolean; interpret(text: string, signal?: AbortSignal): Promise<AiAnswer> };
  /**
   * Text lines read from an account screenshot (OCR): server OCR on the website, on-device OCR in the
   * apps (screenshotOcr.ts). `signal` cancels a local read and `onProgress` reports it (pages, the
   * automatic switch to the on-device backup method, a reading without a second check); the web
   * backend ignores both.
   */
  recognize?(file: File, signal?: AbortSignal, onProgress?: (event: RecognizeProgress) => void): Promise<string>;
  /**
   * Apps only: the local OCR statistics' correction signal for a confirmed screenshot review: how many
   * values the screenshot filled in and how many the person changed (counts only, never values).
   */
  recordCorrection?(fields: number, changed: number): void;
  /** Reloads accounts and the summary after a change. */
  refresh(): Promise<void>;
  /**
   * Local-only: lists for the institution/category/tag pickers (localBackend.ts). Its absence is how
   * QuickAdd knows to hide the classification UI on the website backend, which does not read these
   * NewAccount fields yet (web/accountsBackend.ts only forwards the fields it already understands).
   */
  classification?: {
    institutionNames(): Promise<string[]>;
    categories(): Promise<ClassificationCategory[]>;
    tags(): Promise<ClassificationTag[]>;
  };
}

/** Progress of a local screenshot read, for the assistant's step list (no document content). */
export type RecognizeProgress = { type: "page"; page: number; total: number } | { type: "fallback" } | { type: "unverified" };

export const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`.padEnd(36, "0"));

/** Proposal → the reviewed row the trusted side validates. */
export const toNewAccount = (p: Proposal): NewAccount => ({ name: p.name.trim(), type: p.type, currency: p.currency, institution: p.institution.trim(), last4: p.last4.trim(), amount: p.amount.replace(/[,，\s]/g, ""), date: p.amount.trim() ? p.date : "" });
