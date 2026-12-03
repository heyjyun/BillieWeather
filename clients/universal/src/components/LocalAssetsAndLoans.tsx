import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CloudLoanAllocations } from "./CloudLoanAllocations";
import { CURRENCIES } from "@billie/shared-types";
import { centsToDecimalString, localToday } from "@billie/finance-core";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { assetOption, localAssetCopy } from "../i18n/localAssetsAndLoans";
import {
  addValuation,
  assetCategories,
  assetUses,
  disposeAsset,
  disposalMethods,
  frequencies,
  money,
  percentage,
  privateAssetsOverview,
  projectLoan,
  saveAsset,
  saveLoanTerms,
  setAssetLoan,
  type AssetDraft,
  type Asset,
  type LoanTerms,
  type TermsDraft,
} from "../services/localAssetsAndLoans";

type Overview = Awaited<ReturnType<typeof privateAssetsOverview>>;
type Submit = (
  event: FormEvent<HTMLFormElement>,
  work: (form: FormData) => Promise<unknown>,
) => void;
function value(f: FormData, key: string) {
  return String(f.get(key) ?? "").trim();
}
function optional(f: FormData, key: string) {
  return value(f, key) || null;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="bw-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function LocalAssetsAndLoans() {
  const { ownerKey, activeDatabaseId } = useFinance();
  return <PrivateRegister key={JSON.stringify([ownerKey, activeDatabaseId])} />;
}
function PrivateRegister() {
  const { store, transactions, accounts, currency, refresh } = useFinance();
  const { locale } = useI18n(),
    c = localAssetCopy[locale];
  const [data, setData] = useState<Overview | null>(null),
    [editing, setEditing] = useState<Asset | "new" | null>(null);
  const [termDraft, setTermDraft] = useState<LoanTerms | null>(null);
  const [version, setVersion] = useState(0),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const today = localToday();
  useEffect(() => {
    let live = true;
    privateAssetsOverview(store, today)
      .then((x) => {
        if (live) {
          setData(x);
          setFailed(false);
        }
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [store, today, accounts, transactions, version]);
  const submit: Submit = (event, work) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setFailed(false);
    void work(form)
      .then(async () => {
        setEditing(null);
        setTermDraft(null);
        setVersion((v) => v + 1);
        await refresh();
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  const options = (choices: readonly string[]) =>
    choices.map((v) => (
      <option key={v} value={v}>
        {assetOption(locale, v)}
      </option>
    ));
  const number = (name: string, initial = "", required = false) => (
    <input
      name={name}
      inputMode="decimal"
      defaultValue={initial}
      required={required}
    />
  );
  const date = (name: string, initial = "", required = false) => (
    <input name={name} type="date" defaultValue={initial} required={required} />
  );
  const save = (
    <button className="bw-button bw-button-dark" disabled={busy}>
      {c.save}
    </button>
  );
  const code = currency ?? "USD";
  const chosen = editing && editing !== "new" ? editing : undefined;
  const shown = (n: number | null, cc: string) =>
    n === null ? c.unknown : money(n, cc) + " " + cc;
  return (
    <section
      id="local-assets-and-loans"
      tabIndex={-1}
      className="bw-panel bw-section-gap"
    >
      <h2>{c.title}</h2>
      <CloudLoanAllocations />
      {failed && (
        <p role="alert">
          {c.error}{" "}
          <button type="button" onClick={() => setVersion((v) => v + 1)}>
            {c.reload}
          </button>
        </p>
      )}
      <button
        type="button"
        className="bw-button"
        onClick={() => setEditing("new")}
      >
        {c.add}
      </button>
      {editing && (
        <form
          key={chosen?.uuid ?? "new"}
          onSubmit={(e) =>
            submit(e, (f) =>
              saveAsset(
                store,
                {
                  name: value(f, "name"),
                  category: value(f, "category") as AssetDraft["category"],
                  use: value(f, "use") as AssetDraft["use"],
                  currency: chosen?.currency ?? value(f, "currency"),
                  ownership: value(f, "ownership"),
                  financing: value(f, "financing") as AssetDraft["financing"],
                  acquiredOn: optional(f, "acquired"),
                  purchase: optional(f, "purchase"),
                  costs: optional(f, "costs"),
                  included: f.has("included"),
                },
                chosen,
              ),
            )
          }
        >
          <h3>{chosen ? c.edit : c.add}</h3>
          <fieldset disabled={busy} className="bw-form-grid">
            <Field label={c.name}>
              <input
                name="name"
                defaultValue={chosen?.name}
                maxLength={100}
                required
              />
            </Field>
            <Field label={c.category}>
              <select name="category" defaultValue={chosen?.category}>
                {options(assetCategories)}
              </select>
            </Field>
            <Field label={c.use}>
              <select name="use" defaultValue={chosen?.asset_use}>
                {options(assetUses)}
              </select>
            </Field>
            <Field label={c.currency}>
              <select
                name="currency"
                defaultValue={chosen?.currency ?? code}
                disabled={!!chosen}
              >
                {CURRENCIES.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
            <Field label={c.owned}>
              {number(
                "ownership",
                chosen ? percentage(chosen.ownership_bps) : "100",
                true,
              )}
            </Field>
            <Field label={c.financing}>
              <select name="financing" defaultValue={chosen?.financing_status}>
                {options(["unspecified", "fully_owned", "financed"])}
              </select>
            </Field>
            <Field label={c.acquired}>
              {date("acquired", chosen?.acquired_on ?? "")}
            </Field>
            <Field label={c.purchase}>
              {number(
                "purchase",
                chosen?.purchase_minor != null
                  ? money(chosen.purchase_minor, chosen.currency)
                  : "",
              )}
            </Field>
            <Field label={c.costs}>
              {number(
                "costs",
                chosen?.costs_minor != null
                  ? money(chosen.costs_minor, chosen.currency)
                  : "",
              )}
            </Field>
            <label>
              <input
                type="checkbox"
                name="included"
                defaultChecked={chosen ? !!chosen.include_in_net_worth : true}
              />
              {c.include}
            </label>
            {save}
            <button type="button" onClick={() => setEditing(null)}>
              {c.cancel}
            </button>
          </fieldset>
        </form>
      )}
      {data && !data.assets.length && <p>{c.empty}</p>}
      {data?.assets.map((a) => (
        <details key={a.uuid} className="bw-section-gap">
          <summary>
            {a.name} · {assetOption(locale, a.category)}
            {a.disposed_on ? " · " + c.disposed : ""}
          </summary>
          <dl>
            <dt>{c.owned}</dt>
            <dd>{percentage(a.ownership_bps)}%</dd>
            <dt>{c.market}</dt>
            <dd>
              {shown(a.market, a.currency)}
              {a.valuation
                ? " · " +
                  assetOption(locale, a.valuation.basis) +
                  " · " +
                  a.valuation.valued_on
                : ""}
            </dd>
            <dt>{c.debt}</dt>
            <dd>{shown(a.debt, a.currency)}</dd>
            <dt>{c.equity}</dt>
            <dd>{shown(a.equity, a.currency)}</dd>
            <dt>{c.purchase}</dt>
            <dd>{shown(a.purchase_minor, a.currency)}</dd>
            <dt>{c.costs}</dt>
            <dd>{shown(a.costs_minor, a.currency)}</dd>
          </dl>
          {!!data.values.filter((v) => v.asset_uuid === a.uuid).length && (
            <details>
              <summary>{c.history}</summary>
              <ul>
                {data.values
                  .filter((v) => v.asset_uuid === a.uuid)
                  .map((v) => (
                    <li key={v.uuid}>
                      {v.valued_on} · {shown(v.value_minor, a.currency)} ·{" "}
                      {assetOption(locale, v.basis)} {v.note}
                    </li>
                  ))}
              </ul>
            </details>
          )}
          {a.disposed_on ? (
            <p>
              {c.disposed} · {a.disposed_on} ·{" "}
              {assetOption(locale, a.disposal_method!)} · {c.proceeds}{" "}
              {shown(a.proceeds_minor, a.currency)} · {c.expenses}{" "}
              {shown(a.disposal_costs_minor, a.currency)}
            </p>
          ) : (
            <>
              <button type="button" onClick={() => setEditing(a)}>
                {c.edit}
              </button>
              <details>
                <summary>{c.valuation}</summary>
                <form
                  onSubmit={(e) =>
                    submit(e, (f) =>
                      addValuation(
                        store,
                        a,
                        value(f, "on"),
                        value(f, "value"),
                        value(f, "basis") as Parameters<typeof addValuation>[4],
                        value(f, "note"),
                      ),
                    )
                  }
                >
                  <fieldset disabled={busy} className="bw-form-grid">
                    <Field label={c.day}>{date("on", today, true)}</Field>
                    <Field label={c.value + " · " + a.currency}>
                      {number("value", "", true)}
                    </Field>
                    <Field label={c.basis}>
                      <select name="basis">
                        {options([
                          "owner_estimate",
                          "professional_appraisal",
                          "completed_sale",
                        ])}
                      </select>
                    </Field>
                    <Field label={c.note}>
                      <input name="note" maxLength={500} />
                    </Field>
                    {save}
                  </fieldset>
                </form>
              </details>
              {a.links.map((l) => (
                <form
                  key={l.account_id}
                  onSubmit={(e) =>
                    submit(e, () => setAssetLoan(store, a, l.account_id, null))
                  }
                >
                  <span>
                    {data.loans.find((x) => x.id === l.account_id)?.name} ·{" "}
                    {percentage(l.debt_share_bps)}%{" "}
                  </span>
                  <button disabled={busy}>{c.unlink}</button>
                </form>
              ))}
              {!!data.loans.filter((l) => !l.archived).length && (
                <details>
                  <summary>{c.link}</summary>
                  <form
                    onSubmit={(e) =>
                      submit(e, (f) =>
                        setAssetLoan(
                          store,
                          a,
                          Number(value(f, "loan")),
                          value(f, "share"),
                        ),
                      )
                    }
                  >
                    <fieldset disabled={busy} className="bw-form-grid">
                      <Field label={c.loan}>
                        <select name="loan">
                          {data.loans
                            .filter((l) => !l.archived)
                            .map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name} · {l.currency}
                              </option>
                            ))}
                        </select>
                      </Field>
                      <Field label={c.allocation}>
                        {number("share", "100", true)}
                      </Field>
                      {save}
                    </fieldset>
                  </form>
                </details>
              )}
              <details>
                <summary>{c.dispose}</summary>
                <form
                  onSubmit={(e) =>
                    submit(e, (f) =>
                      disposeAsset(
                        store,
                        a,
                        value(f, "on"),
                        value(f, "method") as (typeof disposalMethods)[number],
                        optional(f, "proceeds"),
                        optional(f, "costs"),
                      ),
                    )
                  }
                >
                  <fieldset disabled={busy} className="bw-form-grid">
                    <Field label={c.day}>{date("on", today, true)}</Field>
                    <Field label={c.method}>
                      <select name="method">{options(disposalMethods)}</select>
                    </Field>
                    <Field label={c.proceeds + " · " + a.currency}>
                      {number("proceeds")}
                    </Field>
                    <Field label={c.expenses + " · " + a.currency}>
                      {number("costs")}
                    </Field>
                    {save}
                  </fieldset>
                </form>
              </details>
            </>
          )}
        </details>
      ))}
      <h3>{c.terms}</h3>
      {data && !data.loans.length && <p>{c.emptyLoans}</p>}
      {data?.loans.map((loan) => {
        const terms = data.terms.filter((t) => t.account_id === loan.id);
        const draft = termDraft?.account_id === loan.id ? termDraft : null;
        return (
          <details key={loan.uuid}>
            <summary>
              {loan.name} · {c.actual}{" "}
              {loan.outstanding === null
                ? c.unknown
                : centsToDecimalString(loan.outstanding) + " " + loan.currency}
            </summary>
            {terms.map((t) => {
              const projection = projectLoan(t);
              return (
                <details key={t.effective_on}>
                  <summary>
                    {c.estimate} · {t.effective_on} · {t.annual_percent}%
                  </summary>
                  <table>
                    <thead>
                      <tr>
                        {[
                          c.day,
                          c.due,
                          c.paidPrincipal,
                          c.interest,
                          c.balance,
                        ].map((h) => (
                          <th key={h}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {projection.rows.map((r) => (
                        <tr key={r.on}>
                          <th>{r.on}</th>
                          {[r.payment, r.principal, r.interest, r.balance].map(
                            (n, i) => (
                              <td key={i}>{money(n, loan.currency)}</td>
                            ),
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!loan.archived && (
                    <button type="button" onClick={() => setTermDraft(t)}>
                      {c.edit} · {c.terms}
                    </button>
                  )}
                </details>
              );
            })}
            {!loan.archived && (
              <form
                key={draft ? draft.effective_on + "-" + draft.version : "new"}
                onSubmit={(e) =>
                  submit(e, (f) => {
                    const effective =
                      draft?.effective_on ?? value(f, "effective");
                    return saveLoanTerms(
                      store,
                      loan.id,
                      {
                        effectiveOn: effective,
                        principal: value(f, "principal"),
                        annualPercent: value(f, "rate"),
                        frequency: value(
                          f,
                          "frequency",
                        ) as TermsDraft["frequency"],
                        periods: Number(value(f, "periods")),
                        firstPaymentOn: value(f, "first"),
                        payment: optional(f, "payment"),
                      },
                      draft?.version,
                    );
                  })
                }
              >
                <fieldset disabled={busy} className="bw-form-grid">
                  <Field label={c.effective}>
                    {draft ? (
                      <input type="date" disabled value={draft.effective_on} />
                    ) : (
                      date("effective", today, true)
                    )}
                  </Field>
                  <Field label={c.principal + " · " + loan.currency}>
                    {number(
                      "principal",
                      draft ? money(draft.principal_minor, loan.currency) : "",
                      true,
                    )}
                  </Field>
                  <Field label={c.apr}>
                    {number("rate", draft?.annual_percent ?? "", true)}
                  </Field>
                  <Field label={c.freq}>
                    <select
                      name="frequency"
                      defaultValue={draft?.frequency ?? "monthly"}
                    >
                      {options(Object.keys(frequencies))}
                    </select>
                  </Field>
                  <Field label={c.periods}>
                    <input
                      type="number"
                      min={1}
                      max={1200}
                      name="periods"
                      defaultValue={draft?.periods}
                      required
                    />
                  </Field>
                  <Field label={c.first}>
                    {date("first", draft?.first_payment_on ?? today, true)}
                  </Field>
                  <Field label={c.payment}>
                    {number(
                      "payment",
                      draft?.payment_minor != null
                        ? money(draft.payment_minor, loan.currency)
                        : "",
                    )}
                  </Field>
                  {save}
                  {draft && (
                    <button type="button" onClick={() => setTermDraft(null)}>
                      {c.cancel}
                    </button>
                  )}
                </fieldset>
              </form>
            )}
            <p>{c.receipt}</p>
          </details>
        );
      })}
    </section>
  );
}
