import { randomId } from "./ids";
import { merchantKey } from "@billie/finance-core";
import type { Choice, Rule, RuleBackend, RuleBook, RuleFields } from "../categories/standingRulesModel";
import type { FinanceStore, SqlDriver, SqlStatement } from "./store";

type Candidate = { id: number; original: string; merchant_key: string | null; rule_id: number; tag_id: number };
const origin = "COALESCE(NULLIF(t.original_description,''), t.description)";
const conditions = `(r.category IS NULL OR r.category=t.category)
  AND (r.account_id IS NULL OR r.account_id=t.account_id)
  AND (r.project_id IS NULL OR r.project_id=t.project_id)`;
const candidates = `SELECT t.id, ${origin} AS original, r.merchant_key, r.id AS rule_id, r.tag_id
  FROM transactions t JOIN tag_rules r ON ${conditions}
  WHERE t.deleted_at IS NULL AND r.remote_id IS NULL`;

function matches(row: Candidate) {
  return !row.merchant_key || merchantKey(row.original) === row.merchant_key;
}

/** Preserves explicit removals when category merges collapse duplicate rules. */
export function moveTagRuleCategory(from: string, into: string | null): SqlStatement[] {
  if (!into) return [{ sql: "DELETE FROM tag_rules WHERE category=?", params: [from] }];
  const same =
    "k.tag_id=s.tag_id AND k.merchant_key IS s.merchant_key AND k.account_id IS s.account_id AND k.project_id IS s.project_id";
  return [
    {
      sql: `INSERT OR IGNORE INTO tag_rule_suppressions(rule_id,transaction_id)
       SELECT k.id,x.transaction_id FROM tag_rules s JOIN tag_rules k ON ${same}
       JOIN tag_rule_suppressions x ON x.rule_id=s.id WHERE s.category=? AND k.category=?`,
      params: [from, into],
    },
    {
      sql: `UPDATE tag_rules AS k SET active=1 WHERE k.category=? AND EXISTS (
        SELECT 1 FROM tag_rules s WHERE s.category=? AND s.active=1 AND ${same})`,
      params: [into, from],
    },
    {
      sql: `DELETE FROM tag_rules AS s WHERE s.category=? AND EXISTS (
        SELECT 1 FROM tag_rules k WHERE k.category=? AND ${same})`,
      params: [from, into],
    },
    { sql: "UPDATE tag_rules SET category=? WHERE category=?", params: [into, from] },
  ];
}

/** Captures only explicit tag removals and their matching rules at the time of the edit. */
export async function tagRuleRemovalSuppressions(
  db: SqlDriver,
  ids: readonly number[],
  choice: { keep: readonly number[] } | { remove: readonly number[] },
): Promise<SqlStatement[]> {
  if (!ids.length) return [];
  const rows = await db.select<Candidate>(
    `${candidates} AND t.id IN (SELECT value FROM json_each(?))
    AND EXISTS (SELECT 1 FROM transaction_tags WHERE transaction_id=t.id AND tag_id=r.tag_id)`,
    [JSON.stringify(ids)],
  );
  return rows
    .filter(
      (row) => matches(row) && ("keep" in choice ? !choice.keep.includes(row.tag_id) : choice.remove.includes(row.tag_id)),
    )
    .map((row) => ({
      sql: "INSERT OR IGNORE INTO tag_rule_suppressions(rule_id,transaction_id) VALUES (?,?)",
      params: [row.rule_id, row.id],
    }));
}

/** A device rule is a local edit. Preserve newly tagged server copies on the next download. */
function applyTags(select: string, params: unknown[]): SqlStatement[] {
  return [
    {
      sql: `WITH additions(entry,tag) AS (${select})
        UPDATE transactions SET locally_modified=1 WHERE remote_id IS NOT NULL AND locally_modified=0 AND id IN
          (SELECT entry FROM additions WHERE NOT EXISTS (SELECT 1 FROM transaction_tags WHERE transaction_id=entry AND tag_id=tag))`,
      params,
    },
    { sql: `INSERT OR IGNORE INTO transaction_tags(transaction_id,tag_id) ${select}`, params },
  ];
}

/** One atomic write against the current row and rule. If the entry changed after reading, its queue marker remains for retry. */
export async function drainTagRules(db: SqlDriver): Promise<number> {
  const pending = await db.select<{ id: number; original: string }>(
    `SELECT t.id, ${origin} AS original FROM tag_rule_pending p JOIN transactions t ON t.id=p.transaction_id`,
  );
  if (!pending.length) return 0;
  const statements: SqlStatement[] = [];
  for (let offset = 0; offset < pending.length; offset += 500) {
    const page = JSON.stringify(pending.slice(offset, offset + 500).map((row) => ({ ...row, key: merchantKey(row.original) })));
    const unchanged = `json_extract(j.value,'$.id')=t.id AND json_extract(j.value,'$.original')=${origin}`;
    statements.push(
      ...applyTags(
        `SELECT t.id,r.tag_id FROM json_each(?) j JOIN transactions t ON ${unchanged} JOIN tag_rules r ON ${conditions}
          WHERE t.deleted_at IS NULL AND r.active=1 AND r.remote_id IS NULL
            AND (r.merchant_key IS NULL OR r.merchant_key=json_extract(j.value,'$.key'))
            AND NOT EXISTS (SELECT 1 FROM tag_rule_suppressions s WHERE s.rule_id=r.id AND s.transaction_id=t.id)`,
        [page],
      ),
      {
        sql: `DELETE FROM tag_rule_pending WHERE transaction_id IN (
          SELECT t.id FROM json_each(?) j JOIN transactions t ON ${unchanged})`,
        params: [page],
      },
    );
  }
  const results = await db.transaction(statements);
  return results.reduce((n, result, i) => n + (i % 3 === 1 ? result.rowsAffected : 0), 0);
}

const ruleRevision = (alias: string) =>
  "json_array(" +
  ["tag_id", "merchant_key", "category", "account_id", "project_id", "active"].map((column) => alias + column).join(",") +
  ")";

async function localBook(store: FinanceStore): Promise<RuleBook> {
  const choices = (table: "tags" | "accounts" | "projects") =>
    store.sql.select<Choice>(`SELECT CAST(id AS TEXT) AS id, name FROM ${table} ORDER BY name COLLATE NOCASE`);
  const [tags, accounts, projects, categories, tag_rules] = await Promise.all([
    choices("tags"),
    choices("accounts"),
    choices("projects"),
    store.categoryRows(),
    store.sql.select<
      Omit<Rule, "active"> & { active: number }
    >(`SELECT CAST(r.id AS TEXT) id, CAST(r.tag_id AS TEXT) tag_id,g.name tag_name,
      ${ruleRevision("r.")} revision,r.merchant_key,r.category,CAST(r.account_id AS TEXT) bank_account_id,a.name bank_account_name,
      CAST(r.project_id AS TEXT) project_id,p.name project_name,r.active FROM tag_rules r JOIN tags g ON r.tag_id=g.id
      LEFT JOIN accounts a ON a.id=r.account_id LEFT JOIN projects p ON p.id=r.project_id WHERE r.remote_id IS NULL ORDER BY r.id`),
  ]);
  return {
    tags,
    accounts,
    projects,
    categories: categories.map((c) => c.name).filter((name) => name !== "Uncategorized"),
    tag_rules: tag_rules.map((r) => ({ ...r, active: Boolean(r.active) })),
  };
}

export function localTagRules(store: FinanceStore): RuleBackend {
  return {
    read: () => localBook(store),
    async save(id, fields: RuleFields, revision) {
      const key = fields.merchant_key ? merchantKey(fields.merchant_key) : null;
      if ((fields.merchant_key && !key) || !(key || fields.category || fields.bank_account_id || fields.project_id))
        throw new Error("invalid");
      const original = await store.sql.select<{ id: number; original: string }>(
        `SELECT t.id,${origin} original FROM transactions t
        WHERE t.deleted_at IS NULL AND (? IS NULL OR t.category=?) AND (? IS NULL OR t.account_id=?) AND (? IS NULL OR t.project_id=?)`,
        [
          fields.category,
          fields.category,
          fields.bank_account_id,
          fields.bank_account_id,
          fields.project_id,
          fields.project_id,
        ],
      );
      const params = [fields.tag_id, key, fields.category, fields.bank_account_id, fields.project_id, Number(fields.active)];
      const targets = fields.active ? original.filter((r) => !key || key === merchantKey(r.original)) : [];
      const groupId = randomId();
      const result = await store.record(
        id ? "edit" : "create",
        async (scoped) => {
          const write: SqlStatement = id
            ? {
                sql: `UPDATE tag_rules SET tag_id=?,merchant_key=?,category=?,account_id=?,project_id=?,active=? WHERE id=? AND remote_id IS NULL AND (? IS NULL OR ${ruleRevision("")}=?)`,
                params: [...params, id, revision ?? null, revision ?? null],
              }
            : {
                sql: "INSERT INTO tag_rules(tag_id,merchant_key,category,account_id,project_id,active) VALUES (?,?,?,?,?,?)",
                params,
              };
          const sweep = applyTags(
            `SELECT t.id,r.tag_id FROM transactions t JOIN tag_rules r ON ${conditions}
            JOIN json_each(?) j ON json_extract(j.value,'$.id')=t.id
            WHERE r.tag_id=? AND r.merchant_key IS ? AND r.category IS ? AND r.account_id IS ? AND r.project_id IS ?
              AND r.id=COALESCE(?,r.id) AND r.active=1 AND r.remote_id IS NULL AND t.deleted_at IS NULL
              AND ${origin}=json_extract(j.value,'$.original')
              AND NOT EXISTS (SELECT 1 FROM tag_rule_suppressions s WHERE s.rule_id=r.id AND s.transaction_id=t.id)`,
            [JSON.stringify(targets), ...params.slice(0, 5), id],
          );
          // The edit and sweep roll back together if another window already changed this revision.
          const stale: SqlStatement = { sql: "UPDATE history_state SET conflict=1 WHERE id=1 AND changes()=0" };
          return scoped.sql.transaction([write, stale, ...sweep]);
        },
        groupId,
      );
      if (!result[0].rowsAffected) throw new Error("changed");
      const [group] = await store.sql.select<{ id: number }>(
        "SELECT id FROM history_groups WHERE uuid=? AND undone_at IS NULL",
        [groupId],
      );
      return { applied: result[3].rowsAffected, rule_batch_id: result[3].rowsAffected && group?.id ? String(group.id) : null };
    },
    async remove(id, revision) {
      await store.record("delete", async (scoped) => {
        const result = await scoped.sql.execute(
          `DELETE FROM tag_rules WHERE id=? AND remote_id IS NULL AND (? IS NULL OR ${ruleRevision("")}=?)`,
          [id, revision ?? null, revision ?? null],
        );
        if (!result.rowsAffected) throw new Error("changed");
      });
    },
    async undo(id) {
      if ((await store.history.step("undo", Number(id))) !== "done") throw new Error("changed");
    },
  };
}

/** Website snapshots belong to this database's signed-in owner. They never participate in local rule application. */
export async function cacheTagRuleBook(store: FinanceStore, book: RuleBook): Promise<void> {
  const owner = await store.owner();
  if (!owner) return;
  await store.sql.execute(
    "INSERT INTO settings(key,value) VALUES ('website_tag_rule_book',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [JSON.stringify({ owner, book })],
  );
}

export async function cachedTagRuleBook(store: FinanceStore): Promise<RuleBook | null> {
  const owner = await store.owner();
  if (!owner) return null;
  const [row] = await store.sql.select<{ value: string }>("SELECT value FROM settings WHERE key='website_tag_rule_book'");
  if (!row) return null;
  const entry = JSON.parse(row.value);
  return entry.owner === owner ? entry.book : null;
}
