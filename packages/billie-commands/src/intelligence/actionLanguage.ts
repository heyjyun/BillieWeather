// Structured Action Language, version 1 ("billie-actions/1").
//
// The typed, machine-readable form of what a natural-language request asks BillieWeather to do. It is
// independent of Rails, ActiveRecord, SQLite and any database: a plan names registered operations
// (operationRegistry.ts) and carries plain JSON values (decimal strings for money, ISO codes for
// currencies, ISO dates). A model or a deterministic parser PROPOSES a plan; the person edits it in a
// preview; the trusted side validates the final, edited plan again and maps each selected operation to
// its registered handler. Nothing in a plan is ever executed as code or SQL.
//
// Everything here is pure: editing, selecting and validating a plan never needs another model call.
// The Rails side reads the same JSON (app/services/billie_command/intelligence/action_language.rb) and
// both are pinned by packages/billie-commands/fixtures/nl-intelligence-cases.json.

export const ACTION_LANGUAGE = "billie-actions/1" as const;

export type IntentKind = "ANSWER" | "ACTION" | "HYBRID" | "CLARIFICATION";

/**
 * Where a value came from. "unknown" is a real state, never a zero: an unknown balance stays unknown
 * through preview, persistence and every total.
 */
export type FieldState = "stated" | "inferred" | "derived" | "unknown" | "edited";

export interface FieldValue {
  value: string | null;
  state: FieldState;
  /** Shown next to the value (e.g. "not the amount owed"), a message code, never free model text. */
  note?: string;
  /** False for derived values: they follow the fields they are derived from. */
  editable: boolean;
}

export type RelationshipType = "draws_on" | "settles_into" | "linked_to";

export interface Relationship { type: RelationshipType; target: string; detail?: Record<string, string> }

export interface Operation {
  /** Plan-local reference ("op1"); relationships and dependencies use it. */
  ref: string;
  /** A registered operation id (operationRegistry.ts), e.g. "account.create". */
  operation: string;
  /** The entity kind it creates or changes. */
  entity: "account" | "credit_facility" | "payment_instrument" | "budget" | "transaction" | "category";
  fields: Record<string, FieldValue>;
  relationships: Relationship[];
  /** Refs that must also be selected for this operation to be valid. */
  dependsOn: string[];
  /** Facts the person did not give. They stay unknown; nothing is invented to fill them. */
  unknown: string[];
  selected: boolean;
  result?: { status: "pending" | "succeeded" | "failed" | "skipped"; id?: string; code?: string };
}

export interface QueryStep {
  ref: string;
  /** A registered read operation, e.g. "spending.query". */
  operation: string;
  parameters: Record<string, string>;
}

export interface Clarification { code: string; options: Array<{ value: string; label: string }> }

export interface ActionPlan {
  language: typeof ACTION_LANGUAGE;
  intent: { kind: IntentKind; operation: string | null; confidence: number; reasons: string[] };
  /** Read steps answered without confirmation (ANSWER / HYBRID). */
  queries: QueryStep[];
  /** Proposed changes (ACTION / HYBRID); each needs the person's confirmation. */
  operations: Operation[];
  confirmation: "none" | "preview" | "explicit";
  clarification: Clarification | null;
  /** Which BAIE system produced it: 0 deterministic rules, 1 decision, 2 generative, 3 reasoning. */
  system: 0 | 1 | 2 | 3;
  /** One key per plan; a retried confirmation with the same key executes at most once. */
  idempotencyKey: string;
}

// ---------------------------------------------------------------- decimal-safe money

const DECIMAL = /^-?\d{1,15}(?:\.\d{1,2})?$/;

/** "1,234.5" → 123450n (minor units); null when it is not a money amount. */
export function toMinor(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const clean = value.replace(/[,，\s]/g, "");
  if (!DECIMAL.test(clean)) return null;
  const negative = clean.startsWith("-");
  const [whole, cents = ""] = clean.replace("-", "").split(".");
  const minor = BigInt(whole) * 100n + BigInt((cents + "00").slice(0, 2));
  return negative ? -minor : minor;
}

/** 123450n → "1234.50". */
export function fromMinor(minor: bigint): string {
  const negative = minor < 0n;
  const abs = negative ? -minor : minor;
  const text = `${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
  return negative ? `-${text}` : text;
}

export const isDecimal = (value: string) => toMinor(value) !== null;

// ---------------------------------------------------------------- builders

export const field = (value: string | null, state: FieldState, extra: Partial<FieldValue> = {}): FieldValue =>
  ({ value: state === "unknown" ? null : value, state, editable: state !== "derived", ...extra });

export const unknownField = (note?: string): FieldValue => ({ value: null, state: "unknown", editable: true, ...(note ? { note } : {}) });

// ---------------------------------------------------------------- derived values

/**
 * Recomputes derived fields after an edit. Utilized credit = credit limit − available credit; it is
 * never the amount owed (instalment plans and pending charges hold credit without being "owed" on a
 * statement), so the outstanding balance is never derived from it.
 */
export function derive(op: Operation): Operation {
  if (op.entity !== "credit_facility") return op;
  const limit = toMinor(op.fields.credit_limit?.value);
  const available = toMinor(op.fields.available_credit?.value);
  const fields = { ...op.fields };
  if (limit !== null && available !== null && available <= limit && available >= 0n) {
    fields.utilized_credit = field(fromMinor(limit - available), "derived", { note: "utilized_not_owed" });
  } else {
    fields.utilized_credit = unknownField("utilized_not_owed");
    fields.utilized_credit.editable = false;
  }
  return { ...op, fields };
}

// ---------------------------------------------------------------- edits (no model call)

function replaceOp(plan: ActionPlan, ref: string, update: (op: Operation) => Operation): ActionPlan {
  return { ...plan, operations: plan.operations.map((op) => (op.ref === ref ? update(op) : op)) };
}

/** Sets one field to what the person typed. An empty value makes it unknown again (never zero). */
export function editField(plan: ActionPlan, ref: string, name: string, value: string): ActionPlan {
  return replaceOp(plan, ref, (op) => {
    const current = op.fields[name];
    if (current && !current.editable) return op;
    const trimmed = value.trim();
    const next: FieldValue = trimmed ? { value: trimmed, state: "edited", editable: true, ...(current?.note ? { note: current.note } : {}) } : unknownField(current?.note);
    const unknown = trimmed ? op.unknown.filter((u) => u !== name) : [...new Set([...op.unknown, name])];
    return derive({ ...op, fields: { ...op.fields, [name]: next }, unknown });
  });
}

/** Refs that depend (directly or not) on `ref`. */
function dependents(plan: ActionPlan, ref: string): Set<string> {
  const out = new Set<string>();
  let frontier = [ref];
  while (frontier.length) {
    const next: string[] = [];
    for (const op of plan.operations) if (!out.has(op.ref) && op.dependsOn.some((d) => frontier.includes(d))) { out.add(op.ref); next.push(op.ref); }
    frontier = next;
  }
  return out;
}

/** Refs `ref` depends on (directly or not). */
function prerequisites(plan: ActionPlan, ref: string): Set<string> {
  const out = new Set<string>();
  const byRef = new Map(plan.operations.map((op) => [op.ref, op]));
  const visit = (r: string) => { for (const d of byRef.get(r)?.dependsOn ?? []) if (!out.has(d)) { out.add(d); visit(d); } };
  visit(ref);
  return out;
}

/**
 * Selects or deselects one operation, keeping the plan valid: deselecting a parent deselects what
 * depends on it (a card cannot draw on a credit line that is not created); selecting a dependent
 * selects what it needs.
 */
export function setSelected(plan: ActionPlan, ref: string, selected: boolean): ActionPlan {
  const affected = selected ? prerequisites(plan, ref) : dependents(plan, ref);
  affected.add(ref);
  return { ...plan, operations: plan.operations.map((op) => (affected.has(op.ref) ? { ...op, selected } : op)) };
}

export const selectedOperations = (plan: ActionPlan) => plan.operations.filter((op) => op.selected);

// ---------------------------------------------------------------- validation

export interface Issue { ref: string; field?: string; code: string }

const CURRENCY = /^[A-Z]{3}$/;
const MONEY_FIELDS = new Set(["balance", "credit_limit", "available_credit", "utilized_credit", "outstanding_balance", "amount"]);

/** Structural and financial checks of the final plan; the trusted side repeats them. */
export function validatePlan(plan: ActionPlan, required: (operation: string) => readonly string[] = () => []): Issue[] {
  const issues: Issue[] = [];
  if (plan.language !== ACTION_LANGUAGE) issues.push({ ref: "plan", code: "language" });
  const refs = new Set(plan.operations.map((op) => op.ref));
  const selected = new Set(selectedOperations(plan).map((op) => op.ref));
  for (const op of plan.operations) {
    for (const target of [...op.dependsOn, ...op.relationships.map((r) => r.target)]) if (!refs.has(target)) issues.push({ ref: op.ref, code: "unknown_reference" });
    if (!op.selected) continue;
    for (const dep of op.dependsOn) if (!selected.has(dep)) issues.push({ ref: op.ref, code: "dependency_not_selected" });
    for (const name of required(op.operation)) if (!op.fields[name]?.value) issues.push({ ref: op.ref, field: name, code: "required" });
    for (const [name, f] of Object.entries(op.fields)) {
      if (f.value === null) continue;
      if (MONEY_FIELDS.has(name) && !isDecimal(f.value)) issues.push({ ref: op.ref, field: name, code: "amount" });
      if (name === "currency" && !CURRENCY.test(f.value)) issues.push({ ref: op.ref, field: name, code: "currency" });
    }
    if (op.entity === "credit_facility") {
      const limit = toMinor(op.fields.credit_limit?.value);
      const available = toMinor(op.fields.available_credit?.value);
      if (limit !== null && limit < 0n) issues.push({ ref: op.ref, field: "credit_limit", code: "negative" });
      if (limit !== null && available !== null && available > limit) issues.push({ ref: op.ref, field: "available_credit", code: "available_exceeds_limit" });
    }
  }
  return issues;
}

/** Canonical JSON (sorted keys) for digests and comparisons, identical on every platform. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
