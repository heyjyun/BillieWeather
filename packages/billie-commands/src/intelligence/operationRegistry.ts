// The global operation registry as every TypeScript surface sees it (the command bar, the Accounts assistant and
// other contextual assistants, web and desktop). It is DERIVED from schema/capabilities.json, which is generated from
// the trusted Rails allowlist (BillieCommand::Registry → `bin/rails billie_command:capabilities`); nothing here is
// hand-maintained, so the platforms cannot drift apart and a future backend (e.g. Python) reads the same file.
// Only operations with a registered handler appear; a module whose writes have no handler offers no change.
import capabilities from "../../schema/capabilities.json";
import platforms from "../../schema/platforms.json";

export type ModuleId = "accounts" | "transactions" | "fixed_assets" | "categories" | "budgets" | "recurring" | "installments" | "financing" | "receivables" | "forecast" | "reports" | "overview" | "insights" | "tax";
export type Confirmation = "none" | "confirm" | "explicit";

export interface OperationSpec {
  id: string;
  module: string | null;
  kind: "read" | "write";
  fields: readonly string[];
  required: readonly string[];
  /** Server permission it needs: the signed-in person's own finance records (tenant-scoped). */
  permission: "finance.read" | "finance.write";
  confirmation: Confirmation;
  /** The UI that previews it (writes) or renders its answer (reads). */
  preview: "answer_card" | "account_cards" | "change_diff" | "budget_card" | "navigation";
  /** Where it runs on each platform; null = not executable there. */
  handlers: { web: string | null; desktop: string | null };
}

/** Operations the desktop runs on its own trusted ledger (command bar + Accounts assistant), from schema/platforms.json —
 * the same file the server merges into capabilities.json; a test checks it against the desktop's real executors. */
const DESKTOP: Record<string, string> = Object.fromEntries(Object.entries(platforms.desktop.operations).map(([id, spec]) => [id, spec.local]));
export const DESKTOP_SURFACES: Record<string, string> = Object.fromEntries(Object.entries(platforms.desktop.operations).map(([id, spec]) => [id, spec.surface]));

const previewFor = (id: string, type: string, kind: string): OperationSpec["preview"] =>
  type === "navigation" ? "navigation" : kind === "read" ? "answer_card" : id === "account.create_batch" ? "account_cards" : id.startsWith("budget.") ? "budget_card" : "change_diff";

const fromCapability = (op: (typeof capabilities.operations)[number]): OperationSpec => ({
  id: op.id, module: op.module, kind: op.kind as "read" | "write", fields: op.params.map((p) => p.name), required: op.params.filter((p) => p.required).map((p) => p.name),
  permission: op.kind === "read" ? "finance.read" : "finance.write", confirmation: op.confirmation as Confirmation, preview: previewFor(op.id, op.type, op.kind),
  handlers: { web: "BillieCommand::Registry", desktop: DESKTOP[op.id] ?? null },
});

const fromEntity = (op: (typeof capabilities.entities)[number]): OperationSpec => ({
  id: op.id, module: "accounts", kind: "write", fields: op.fields, required: op.required, permission: "finance.write", confirmation: "confirm", preview: "account_cards",
  handlers: { web: "Finance::AccountCapture (via account.create_batch)", desktop: DESKTOP[op.id] ?? null },
});

export const OPERATIONS: readonly OperationSpec[] = [...capabilities.operations.map(fromCapability), ...capabilities.entities.map(fromEntity)];

/** Modules with no registered write: natural language about them is answered or explained, never offered as a change. */
export const NOT_EXECUTABLE: Partial<Record<ModuleId, string>> = Object.fromEntries(
  capabilities.modules.filter((m) => m.executable_writes.length === 0).map((m) => [m.id, "no_registered_write_operation"]),
);

export const INTENT_KINDS = capabilities.intent_kinds;
export const CAPABILITIES_PROTOCOL = { protocol: capabilities.protocol, schema_version: capabilities.schema_version, action_language: capabilities.action_language };

const BY_ID = new Map(OPERATIONS.map((op) => [op.id, op]));
export const operation = (id: string) => BY_ID.get(id) ?? null;
export const requiredFields = (id: string) => BY_ID.get(id)?.required ?? [];
export const executable = (id: string, platform: "web" | "desktop") => Boolean(BY_ID.get(id)?.handlers[platform]);
/** The writes a module offers on one platform (empty = answer or explain only, never offer a change there). */
export const moduleWrites = (module: string, platform: "web" | "desktop"): readonly string[] =>
  OPERATIONS.filter((op) => op.module === module && op.kind === "write" && op.handlers[platform]).map((op) => op.id);
