import type { ClassificationKind, SharedRow } from "./cloudAccountClassification";
import type { FinanceStore } from "./store";

/** Import one explicitly selected website label, with its parent. Remote IDs are never private IDs. */
export async function copySharedAccountLabel(store: FinanceStore, kind: ClassificationKind, selected: SharedRow, catalog: readonly SharedRow[]) {
  const sameName = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();
  const group = kind === "account_categories" ? "category_list" : kind === "account_tags" ? "label_list" : "account";
  await store.record(group, async scoped => {
    const ledger = scoped.ledger;
    if (kind === "user_institutions") {
      await ledger.createUserInstitution(selected.name);
      return;
    }
    if (kind === "account_tags") {
      if (!(await ledger.dimensions("tag", { includeArchived: true })).some(row => sameName(row.name, selected.name))) {
        await ledger.createDimension("tag", selected.name);
      }
      return;
    }
    async function category(remote: SharedRow, parentId: number | null): Promise<number> {
      const find = async () => (await ledger.accountCategories()).find(row => row.parentId === parentId &&
        (remote.built_in_key ? row.builtInKey === remote.built_in_key : row.name && sameName(row.name, remote.name)));
      const existing = await find();
      if (existing) return existing.id;
      if (remote.built_in_key) await ledger.restoreAccountCategoryDefaults();
      else await ledger.createAccountCategory(remote.name, parentId);
      const created = await find();
      if (!created) throw new Error("Unknown account category");
      if (remote.hidden) await ledger.setAccountCategoryHidden(created.id, true);
      return created.id;
    }
    const parent = selected.parent_id == null ? null : catalog.find(row => row.id === selected.parent_id && row.parent_id == null);
    if (selected.parent_id != null && !parent) throw new Error("Missing parent category");
    await category(selected, parent ? await category(parent, null) : null);
  });
}
