// The global operation registry: every operation natural language may lead to, across BillieWeather's
// modules, with its input schema, permission, validation, preview component, execution handler and
// confirmation policy. Only operations with a real handler are listed as executable; a module whose
// writes have no handler yet lists none, and nothing outside this list is ever offered as an action.
//
// Server-side counterpart: BillieCommand::Registry (the trusted allowlist that actually runs commands) and
// BillieCommand::Intelligence::OperationRegistry, which is checked against this file in tests.

export type ModuleId = "accounts" | "transactions" | "fixed_assets" | "categories" | "budgets" | "recurring" | "installments" | "receivables" | "forecast" | "reports" | "overview" | "insights";
export type Confirmation = "none" | "preview" | "explicit";

export interface OperationSpec {
  id: string;
  module: ModuleId;
  kind: "read" | "write";
  /** Fields the operation accepts; required ones must be known before it can run. */
  fields: readonly string[];
  required: readonly string[];
  /** Server permission it needs: the signed-in person's own finance records (tenant-scoped). */
  permission: "finance.read" | "finance.write";
  confirmation: Confirmation;
  /** The UI that previews it (writes) or renders its answer (reads). */
  preview: "answer_card" | "account_cards" | "change_diff" | "budget_card" | "navigation";
  /** Where the trusted handler lives on each platform; null = not executable there. */
  handlers: { web: string | null; desktop: string | null };
}

const read = (id: string, module: ModuleId, fields: string[] = [], web = id, desktop: string | null = null): OperationSpec =>
  ({ id, module, kind: "read", fields, required: [], permission: "finance.read", confirmation: "none", preview: "answer_card", handlers: { web: `BillieCommand::Registry#${web}`, desktop } });
const write = (id: string, module: ModuleId, fields: string[], required: string[], preview: OperationSpec["preview"], web: string | null, desktop: string | null, confirmation: Confirmation = "preview"): OperationSpec =>
  ({ id, module, kind: "write", fields, required, permission: "finance.write", confirmation, preview, handlers: { web, desktop } });

export const OPERATIONS: readonly OperationSpec[] = [
  // Accounts & Assets
  read("account.query", "accounts", ["account_type"], "account.query", "accounts.find"),
  read("balance.query", "accounts", ["account"], "balance.query", "finance.balance"),
  read("net_worth.query", "accounts"),
  write("account.create_batch", "accounts", ["operations"], ["operations"], "account_cards", "BillieCommand::Handlers::AccountCreateBatch / Finance::AccountCapture", "localBackend.createAccounts"),
  write("account.create", "accounts", ["name", "institution", "account_type", "currency", "balance", "balance_date", "last4"], ["name", "account_type", "currency"], "account_cards", "Finance::AccountCapture", "localBackend.createAccounts"),
  write("credit_facility.create", "accounts", ["name", "institution", "currency", "credit_limit", "available_credit", "outstanding_balance", "balance_date", "shared", "installments"], ["name", "currency"], "account_cards", "Finance::AccountCapture", "localBackend.createAccounts"),
  write("payment_instrument.create", "accounts", ["label", "currency", "settles_into", "settlement_mode", "last4"], ["currency"], "account_cards", "Finance::AccountCapture", "localBackend.createAccounts"),
  write("account.update_balance", "accounts", ["account", "balance", "date"], ["account", "balance"], "change_diff", "BillieCommand::Handlers::AccountUpdateBalance", "accounts.update_balance"),
  write("account.rename", "accounts", ["account", "name"], ["account", "name"], "change_diff", "BillieCommand::Handlers::AccountRename", "accounts.rename"),
  write("account.archive", "accounts", ["account"], ["account"], "change_diff", "BillieCommand::Handlers::AccountArchive", "accounts.archive", "explicit"),
  // Transactions
  read("transaction.query", "transactions", ["query", "category", "period", "min_amount"]),
  write("transaction.create", "transactions", ["transaction_type", "amount", "currency", "merchant", "category_hint", "date", "account", "note"], ["amount"], "change_diff", "BillieCommand::Handlers::TransactionCreate", null),
  write("transaction.batch_create", "transactions", ["items", "account", "date"], ["items"], "change_diff", "BillieCommand::Handlers::TransactionBatchCreate", null),
  write("transaction.update", "transactions", ["query", "new_amount", "new_date", "new_category", "new_note"], ["query"], "change_diff", "BillieCommand::Handlers::TransactionUpdate", null),
  write("transaction.delete", "transactions", ["query", "date", "amount"], ["query"], "change_diff", "BillieCommand::Handlers::TransactionDelete", null, "explicit"),
  write("transaction.recategorize", "transactions", ["query", "category", "period"], ["query", "category"], "change_diff", "BillieCommand::Handlers::Recategorize", null),
  write("transfer.create", "transactions", ["amount", "currency", "from_account", "to_account", "date"], ["amount", "from_account", "to_account"], "change_diff", "BillieCommand::Handlers::TransferCreate", null),
  // Fixed assets (read only so far)
  read("fixed_asset.query", "fixed_assets"),
  // Categories
  read("category.query", "categories"),
  write("category.create", "categories", ["name"], ["name"], "change_diff", "BillieCommand::Handlers::CategoryCreate", null),
  write("category.rename", "categories", ["from", "to"], ["from", "to"], "change_diff", "BillieCommand::Handlers::CategoryRename", null),
  // Budgets
  read("budget.query", "budgets", ["category"]),
  write("budget.create", "budgets", ["amount", "category", "budget_period"], ["amount"], "budget_card", "BillieCommand::Handlers::BudgetSet", null),
  write("budget.update", "budgets", ["amount", "change_percent", "category", "budget_period"], [], "budget_card", "BillieCommand::Handlers::BudgetSet", null),
  // Recurring & bills (read only so far)
  read("recurring.query", "recurring"),
  // Analysis
  read("spending.query", "overview", ["category", "query", "period", "group_by"]),
  read("income.query", "overview", ["query", "period", "group_by"]),
  read("forecast.run", "forecast", ["days"]),
  { id: "navigation.open", module: "overview", kind: "read", fields: ["page"], required: ["page"], permission: "finance.read", confirmation: "none", preview: "navigation", handlers: { web: "BillieCommand::Handlers::NavigationOpen", desktop: "app.navigate" } },
];

/**
 * Modules whose writes have no registered handler yet. Natural language about them is answered (reads
 * where registered) or explained, never offered as an executable change.
 */
export const NOT_EXECUTABLE: Partial<Record<ModuleId, string>> = {
  installments: "installment_engine_not_available",
  receivables: "receivable_writes_not_registered",
  fixed_assets: "fixed_asset_writes_not_registered",
  recurring: "recurring_writes_not_registered",
  reports: "reports_are_read_only",
  insights: "insights_are_read_only",
};

const BY_ID = new Map(OPERATIONS.map((op) => [op.id, op]));
export const operation = (id: string) => BY_ID.get(id) ?? null;
export const requiredFields = (id: string) => BY_ID.get(id)?.required ?? [];
export const executable = (id: string, platform: "web" | "desktop") => Boolean(BY_ID.get(id)?.handlers[platform]);
