import { SharedAccountClassification } from "./SharedAccountClassification";
// Settings → Transactions & Classification Rules → Financial Institutions (spec §10/§18). Personal
// institutions are user_institutions rows attached to accounts (store.ledger.userInstitutions/
// renameUserInstitution/mergeUserInstitution/removeUserInstitution). Mirrors
// app/views/finance/settings/sections/_financial_institutions.html.erb.
import { useEffect, useState } from "react";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { interpolate } from "../i18n";
import { LedgerError, type UserInstitutionRow } from "../services/ledger";

export function FinancialInstitutionsSection() {
  const { activeDatabaseId, ownerKey } = useFinance();
  return <PrivateSettings key={JSON.stringify([ownerKey, activeDatabaseId])} />;
}
function PrivateSettings() {
  const { m, locale } = useI18n();
  const x = m.settings.classification;
  const { store, refresh } = useFinance();
  const [institutions, setInstitutions] = useState<UserInstitutionRow[]>([]);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [mergeTarget, setMergeTarget] = useState<Record<number, number | "">>({});
  const [status, setStatus] = useState("");
  const [newName, setNewName] = useState("");

  async function reload() {
    setInstitutions(await store.ledger.userInstitutions());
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

  return (
    <section className="bw-panel" id="settings-financial-institutions" aria-labelledby="settings-financial-institutions-heading">
      <h2 id="settings-financial-institutions-heading">{x.institutionsTitle}</h2>
      <form onSubmit={event => { event.preventDefault(); void act(async () => { await store.ledger.createUserInstitution(newName); setNewName(""); }); }}>
        <label>{m.ledger.lists.newName}<input value={newName} maxLength={100} onChange={event => setNewName(event.target.value)} /></label>
        <button type="submit" disabled={!newName.trim()}>{m.ledger.common.add}</button>
      </form>
      <p className="bw-sr-status" role="status" aria-live="polite">{status}</p>
      {institutions.length === 0 ? <p className="bw-caption">{x.noPersonalInstitutions}</p> : (
        <ul className="bw-settings-capabilities">
          {institutions.map((institution) => {
            const targets = institutions.filter((other) => other.id !== institution.id);
            return (
              <li key={institution.id}>
                {renaming?.id === institution.id ? (
                  <form onSubmit={(e) => { e.preventDefault(); const next = renaming.name; setRenaming(null); void act(() => store.ledger.renameUserInstitution(institution.id, next)); }}>
                    <label className="bw-sr-only" htmlFor={`institution-name-${institution.id}`}>{x.rename}</label>
                    <input id={`institution-name-${institution.id}`} value={renaming.name} maxLength={100} autoFocus onChange={(e) => setRenaming({ id: institution.id, name: e.target.value })} />
                    <button type="submit" className="bw-button bw-button-outline bw-button-small">{x.rename}</button>
                  </form>
                ) : (
                  <>
                    <span><strong>{institution.name}</strong> · {interpolate(x.accountsCount, { count: institution.accountCount }, locale)}</span>
                    <div className="bw-row-actions">
                      <button type="button" className="bw-link-button" onClick={() => setRenaming({ id: institution.id, name: institution.name })}>{x.rename}</button>
                      {targets.length > 0 && (
                        <form onSubmit={(e) => {
                          e.preventDefault();
                          const target = mergeTarget[institution.id];
                          if (target === "" || target === undefined) return;
                          setMergeTarget((prev) => ({ ...prev, [institution.id]: "" }));
                          void act(() => store.ledger.mergeUserInstitution(institution.id, target));
                        }}>
                          <label className="bw-sr-only" htmlFor={`institution-merge-${institution.id}`}>{x.mergeInto}</label>
                          <select id={`institution-merge-${institution.id}`} value={mergeTarget[institution.id] ?? ""} onChange={(e) => setMergeTarget((prev) => ({ ...prev, [institution.id]: e.target.value === "" ? "" : Number(e.target.value) }))}>
                            <option value="">{x.mergeInto}</option>
                            {targets.map((target) => <option key={target.id} value={target.id}>{target.name}</option>)}
                          </select>
                          <button type="submit" className="bw-button bw-button-outline bw-button-small">{x.mergeInto}</button>
                        </form>
                      )}
                      <button type="button" className="bw-link-button bw-danger" onClick={() => void act(() => store.ledger.removeUserInstitution(institution.id))}>{x.remove}</button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <SharedAccountClassification onCopied={async () => { await refresh(); await reload(); }} kind="user_institutions" />
    </section>
  );
}
