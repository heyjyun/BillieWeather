// Collect entry, trash and restore statements for one atomic repayment. Preparation reads
// the real book. UUIDs come from LedgerStore's validated insert plan before any entry is written.
import type { EntryInput, LedgerStore } from "../services/ledger";
import type { SqlDriver, SqlStatement } from "../services/store";

export class PlanningDriver implements SqlDriver {
  readonly plan: SqlStatement[] = [];
  readonly createdUuids: string[] = [];

  constructor(private readonly real: SqlDriver) {}

  async appendEntry(ledger: LedgerStore, input: EntryInput, actor = "user", origin: "manual" | "recurring" = "manual", recurrence?: { ruleId: number; on: string }) {
    const entry = await ledger.prepareEntry(input, actor, origin, recurrence);
    this.plan.push(...entry.statements);
    this.createdUuids.push(...entry.uuids);
  }

  execute(sql: string, params?: unknown[]) { return this.real.execute(sql, params); }

  select<T>(sql: string, params: unknown[] = []) { return this.real.select<T>(sql, params); }

  async transaction(statements: readonly SqlStatement[]) {
    this.plan.push(...statements);
    return statements.map(() => ({ rowsAffected: 0 }));
  }

  snapshot<T>(queries: readonly SqlStatement[]) { return this.real.snapshot<T>(queries); }
}
