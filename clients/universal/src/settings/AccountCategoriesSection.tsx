import { classificationCopy, SharedAccountClassification } from "./SharedAccountClassification";
// Settings → Transactions & Classification Rules → Account Categories (spec §10/§18). Two levels,
// built-ins carry a built_in_key (display name comes from pageCopy().categoryNames, not the stored row —
// renaming a built-in clears its key, per Finance::AccountCategory#rename!). Mirrors
// app/views/finance/settings/sections/_account_categories.html.erb.
import { useEffect, useState } from "react";
import { pageCopy } from "../accounts/pageMessages";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { interpolate } from "../i18n";
import { LedgerError, type AccountCategoryRow } from "../services/ledger";

export function AccountCategoriesSection() {
  const { activeDatabaseId, ownerKey } = useFinance();
  return <CategorySettings key={JSON.stringify([ownerKey, activeDatabaseId])} />;
}
function CategorySettings() {
  const { m, locale } = useI18n();
  const x = m.settings.classification;
  const categoryNames = pageCopy(locale).categoryNames;
  const { store, refresh } = useFinance();
  const [categories, setCategories] = useState<AccountCategoryRow[]>([]);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [status, setStatus] = useState("");
  const [newName, setNewName] = useState("");
  const [parent, setParent] = useState("");
  const [moveTargets, setMoveTargets] = useState<Record<number, string>>({});
  const labels = classificationCopy[locale];

  async function reload() {
    setCategories(await store.ledger.accountCategories());
  }
  useEffect(() => { if (store.ledger) void reload(); }, [store]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(action: () => Promise<unknown>) {
    try {
      await action();
      await refresh();
      await reload();
      setStatus(m.ledger.common.saved);
    } catch (caught) {
      setStatus(caught instanceof LedgerError ? m.ledger.errors[caught.code] ?? m.ledger.errors.unknown : m.ledger.errors.unknown);
    }
  }

  const displayName = (category: AccountCategoryRow) => category.builtInKey ? categoryNames[category.builtInKey] : category.name ?? "";
  const topLevel = categories.filter((category) => category.parentId === null);

  function renderRow(category: AccountCategoryRow) {
    return renaming?.id === category.id ? (
      <form onSubmit={(e) => { e.preventDefault(); const next = renaming.name; setRenaming(null); void act(() => store.ledger.renameAccountCategory(category.id, next)); }}>
        <label className="bw-sr-only" htmlFor={`category-name-${category.id}`}>{x.rename}</label>
        <input id={`category-name-${category.id}`} value={renaming.name} maxLength={60} autoFocus onChange={(e) => setRenaming({ id: category.id, name: e.target.value })} />
        <button type="submit" className="bw-button bw-button-outline bw-button-small">{x.rename}</button>
      </form>
    ) : (
      <>
        <span>
          <strong>{displayName(category)}</strong>
          {category.builtInKey && <small className="bw-badge-subtle">{x.builtIn}</small>}
          {" · "}{interpolate(x.accountsCount, { count: category.accountCount }, locale)}
        </span>
        <div className="bw-row-actions">
          <button type="button" className="bw-link-button" onClick={() => setRenaming({ id: category.id, name: displayName(category) })}>{x.rename}</button>
          <button type="button" className="bw-link-button" onClick={() => void act(() => store.ledger.setAccountCategoryHidden(category.id, !category.hidden))}>{category.hidden ? labels[8] : labels[7]}</button>
          {!categories.some(child => child.parentId === category.id) && <form onSubmit={e => { e.preventDefault(); void act(() => store.ledger.moveAccountCategory(category.id, Number(moveTargets[category.id]) || null)); }}>
            <label>{labels[5]}<select value={moveTargets[category.id] ?? String(category.parentId ?? "")} onChange={e => setMoveTargets({ ...moveTargets, [category.id]: e.target.value })}>
              <option value="">{labels[6]}</option>{topLevel.filter(option => option.id !== category.id).map(option => <option key={option.id} value={option.id}>{displayName(option)}</option>)}
            </select></label>
            <button type="submit" disabled={moveTargets[category.id] === undefined || Number(moveTargets[category.id]) === (category.parentId ?? 0)}>{m.ledger.common.save}</button>
          </form>}
          <button type="button" className="bw-link-button bw-danger" onClick={() => void act(() => store.ledger.removeAccountCategory(category.id))}>{x.remove}</button>
        </div>
      </>
    );
  }

  return (
    <section className="bw-panel" id="settings-account-categories" aria-labelledby="settings-account-categories-heading">
      <h2 id="settings-account-categories-heading">{x.categoriesTitle}</h2>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      <form onSubmit={event => { event.preventDefault(); void act(async () => { await store.ledger.createAccountCategory(newName, Number(parent) || null); setNewName(""); }); }}>
        <label>{m.ledger.lists.newName}<input maxLength={60} value={newName} onChange={event => setNewName(event.target.value)} /></label>
        <label>{labels[5]}<select value={parent} onChange={event => setParent(event.target.value)}><option value="">{labels[6]}</option>{topLevel.map(option => <option key={option.id} value={option.id}>{displayName(option)}</option>)}</select></label>
        <button type="submit" disabled={!newName.trim()}>{m.ledger.common.add}</button>
      </form>
      {topLevel.length === 0 ? <p className="bw-caption">{x.noCategories}</p> : (
        <ul className="bw-settings-capabilities">
          {topLevel.map((category) => {
            const children = categories.filter((child) => child.parentId === category.id);
            return (
              <li key={category.id}>
                {renderRow(category)}
                {children.length > 0 && (
                  <ul>
                    {children.map((child) => <li key={child.id}>{renderRow(child)}</li>)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className="bw-button bw-button-outline bw-button-small" onClick={() => void act(() => store.ledger.restoreAccountCategoryDefaults())}>{x.restoreDefaults}</button>
      <SharedAccountClassification onCopied={async () => { await refresh(); await reload(); }} kind="account_categories" />
    </section>
  );
}
