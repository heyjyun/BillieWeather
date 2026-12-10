import { SharedAccountClassification } from "./SharedAccountClassification";
// Settings → Transactions & Classification Rules → Account Tags (spec §10/§18). Tags are the same
// Finance::Tag-equivalent `tags` rows used on transactions (store.ledger.renameDimension/deleteDimension,
// already shared with src/pages/Lists.tsx) — renaming or removing here affects both, by design: one tag
// list. Mirrors app/views/finance/settings/sections/_account_tags.html.erb.
import { useEffect, useState } from "react";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { interpolate } from "../i18n";
import { LedgerError, type Dimension } from "../services/ledger";

export function AccountTagsSection() {
  const { activeDatabaseId, ownerKey } = useFinance();
  return <PrivateSettings key={JSON.stringify([ownerKey, activeDatabaseId])} />;
}
function PrivateSettings() {
  const { m, locale } = useI18n();
  const x = m.settings.classification;
  const { store, accounts, refresh } = useFinance();
  const [tags, setTags] = useState<Dimension[]>([]);
  const [counts, setCounts] = useState<Record<number, number>>({});
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [status, setStatus] = useState("");
  const [targets, setTargets] = useState<Record<number, string>>({});
  const [newName, setNewName] = useState("");

  async function reload() {
    const rows = await store.ledger.dimensions("tag");
    setTags(rows);
    const byAccount = await Promise.all(accounts.map((account) => store.ledger.accountTagIds(account.id)));
    const next: Record<number, number> = {};
    for (const tagIds of byAccount) for (const id of tagIds) next[id] = (next[id] ?? 0) + 1;
    setCounts(next);
  }
  useEffect(() => { if (store.ledger) void reload(); }, [store, accounts]); // eslint-disable-line react-hooks/exhaustive-deps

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

  return (
    <section className="bw-panel" id="settings-account-tags" aria-labelledby="settings-account-tags-heading">
      <h2 id="settings-account-tags-heading">{x.tagsTitle}</h2>
      <form onSubmit={event => { event.preventDefault(); void act(async () => { await store.ledger.createDimension("tag", newName); setNewName(""); }); }}>
        <label>{m.ledger.lists.newName}<input value={newName} maxLength={60} onChange={event => setNewName(event.target.value)} /></label>
        <button type="submit" disabled={!newName.trim()}>{m.ledger.common.add}</button>
      </form>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      {tags.length === 0 ? <p className="bw-caption">{x.noTags}</p> : (
        <ul className="bw-settings-capabilities">
          {tags.map((tag) => (
            <li key={tag.id}>
              {renaming?.id === tag.id ? (
                <form onSubmit={(e) => { e.preventDefault(); const next = renaming.name; setRenaming(null); void act(() => store.ledger.renameDimension("tag", tag.id, next)); }}>
                  <label className="bw-sr-only" htmlFor={`tag-name-${tag.id}`}>{x.rename}</label>
                  <input id={`tag-name-${tag.id}`} value={renaming.name} maxLength={60} autoFocus onChange={(e) => setRenaming({ id: tag.id, name: e.target.value })} />
                  <button type="submit" className="bw-button bw-button-outline bw-button-small">{x.rename}</button>
                </form>
              ) : (
                <>
                  <span><strong>{tag.name}</strong> · {interpolate(x.accountsCount, { count: counts[tag.id] ?? 0 }, locale)}</span>
                  <div className="bw-row-actions">
                    <button type="button" className="bw-link-button" onClick={() => setRenaming({ id: tag.id, name: tag.name })}>{x.rename}</button>
                    {tags.length > 1 && <form onSubmit={e => { e.preventDefault(); void act(() => store.ledger.mergeDimension("tag", tag.id, Number(targets[tag.id]))); }}>
                      <label>{x.mergeInto}<select value={targets[tag.id] ?? ""} onChange={event => setTargets({ ...targets, [tag.id]: event.target.value })}>
                        <option value="">—</option>{tags.filter(other => other.id !== tag.id).map(other => <option key={other.id} value={other.id}>{other.name}</option>)}
                      </select></label>
                      <button type="submit" disabled={!targets[tag.id]}>{x.mergeInto}</button>
                    </form>}
                    <button type="button" className="bw-link-button bw-danger" onClick={() => void act(() => store.ledger.deleteDimension("tag", tag.id))}>{x.remove}</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <SharedAccountClassification onCopied={async () => { await refresh(); await reload(); }} kind="account_tags" />
    </section>
  );
}
