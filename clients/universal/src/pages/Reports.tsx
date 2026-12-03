import { currencyLookup } from "../overview/local";
import { LocalBusinessAccounting } from "../components/LocalBusinessAccounting";
import { AsyncButton, StatusIndicator, useInteractionCopy, useOperation } from "../components/Interaction";
import type { PeriodPreset } from "@billie/shared-types";
import { buildSnapshot, currencyExponent, minorToDecimalString, DIRECT_SUFFIX, localToday, resolvePeriod } from "@billie/finance-core";
import { excelReport, reportFilename, reportRows, transactionCsv } from "@billie/reporting";
import { useEffect, useMemo, useState } from "react";
import { Empty, Money, PageHeading, PeriodPicker } from "../components/common";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, useI18n } from "../i18n";
import translations from "../i18n/fx.json";
import { useFx } from "../hooks/useFx";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import { saveFile } from "../services/platform";

function ReportMoney({minor, currency, signed = false}: {minor: number; currency: string; signed?: boolean}) {
  const units = currencyExponent(currency);
  if (units === 2) return <Money cents={minor} currency={currency} signed={signed}/>;
  return <span>{currency} {signed && minor > 0 ? "+" : ""}{minorToDecimalString(minor, units)}</span>;
}

export function BusinessAccountingLink({ locale, label }: { locale: string; label: string }) {
  const url = websiteUrl("/app/reports", locale) + "#business-accounting";
  return <button type="button" className="bw-link-button" onClick={() => openExternal(url)}>{label} ↗</button>;
}

export function Reports() {
  const { m, t, locale } = useI18n();
  const {state: fx} = useFx();
  const base = fx?.preferences.base_currency;
  const { transactions, statements, currency, store, accounts, categoryTree } = useFinance();
  const [dimension, setDimension] = useState<"category" | "account" | "merchant" | "project" | "tag" | "month">("category");
  // By category: top-level categories first; choosing one shows what is inside it (any depth).
  const [focus, setFocus] = useState<string | null>(null);
  const [report, setReport] = useState<Awaited<ReturnType<typeof store.ledger.report>> | null>(null);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof store.ledger.netWorthHistory>>>([]);
  const [preset, setPreset] = useState<PeriodPreset>("all_time");
  const op = useOperation();
  const copy = useInteractionCopy();
  const [reportPending, setReportPending] = useState(true);
  const [status, setStatus] = useState("");
  const cur = currency ?? "USD";
  const period = useMemo(() => resolvePeriod(preset, { today: localToday() }), [preset]);
  const rows = useMemo(() => reportRows(transactions, statements, period), [transactions, statements, period]);
  const x = m.reports;
  const r = m.ledger.reports;
  useEffect(() => {
    let current = true;
    setReportPending(true);
    void store.ledger.report(dimension, { from: period.startDate, to: period.endDate }, dimension === "category" ? focus : null, base)
      .then(value => { if (current) setReport(value); })
      .catch(() => { if (current) { setReport(null); setStatus(m.ledger.errors.unknown); } })
      .finally(() => { if (current) setReportPending(false); });
    return () => { current = false; };
  }, [store, dimension, period, transactions, focus, base, fx?.sheet?.id, m]);
  const categoryName = (key: string) => (key.endsWith(DIRECT_SUFFIX) ? t("ledger.reports.direct", { name: categoryLabel(m, key.slice(0, -DIRECT_SUFFIX.length)) }) : categoryLabel(m, key));
  const drillable = (key: string) => !key.endsWith(DIRECT_SUFFIX) && (categoryTree.get(key)?.children.length ?? 0) > 0;
  useEffect(() => { void store.ledger.netWorthHistory(12, localToday(), base).then(setHistory); }, [store, transactions, accounts, base, fx?.sheet?.id]);

  // CSV keeps canonical English categories (same as the Rails export); Excel is translated.
  async function exportCsv() {
    const saved = await saveFile(reportFilename(period, localToday(), "csv"), new TextEncoder().encode(transactionCsv(rows)), "text/csv");
    setStatus(saved ? x.csvSaved : x.cancelled);
  }
  async function exportExcel() {
    const code = currencyLookup(accounts, statements, cur);
    const snapshot = buildSnapshot({ transactions: transactions.filter(tx=>code(tx)===cur), statements: statements.filter(s=>s.currency===cur), period, currency: cur });
    const labels = { ...m.excel, disclaimer: m.footer, categoryNames: m.categories as Record<string, string> };
    const bytes = excelReport({ snapshot, rows, period, currency: cur, generatedOn: localToday(), labels });
    const saved = await saveFile(reportFilename(period, localToday(), "xlsx"), bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    setStatus(saved ? x.xlsxSaved : x.cancelled);
  }

  async function download(kind: "csv" | "xlsx") {
    if (!op.begin(kind)) return;
    try { await (kind === "csv" ? exportCsv() : exportExcel()); }
    catch { setStatus(m.ledger.errors.unknown); }
    finally { op.end(); }
  }

  const businessAccounting = <BusinessAccountingLink locale={locale} label={x.cloudBusinessAccounting} />;
  const localAccounting = <LocalBusinessAccounting from={period.startDate} to={period.endDate} />;
  if (transactions.length === 0) return <><PageHeading eyebrow={x.eyebrow} title={x.title}>{businessAccounting}</PageHeading>{localAccounting}<Empty title={x.emptyTitle} body={x.emptyBody} /></>;
  return (
    <>
      <PageHeading eyebrow={x.eyebrow} title={x.title}>{businessAccounting}<PeriodPicker value={preset} onChange={setPreset} /></PageHeading>
      {localAccounting}
      <div className="bw-two-column">
        <section className="bw-panel bw-export">
          <h2>{x.csvTitle}</h2>
          <p>{x.csvBody}</p>
          <AsyncButton className="bw-button bw-button-dark" onClick={() => download("csv")} disabled={op.active !== null || rows.length === 0} pending={op.active === "csv"} loadingLabel={copy.export}>{x.csvButton}</AsyncButton>
        </section>
        <section className="bw-panel bw-export">
          <h2>{x.xlsxTitle}</h2>
          <p>{x.xlsxBody}</p>
          <AsyncButton className="bw-button bw-button-dark" onClick={() => download("xlsx")} disabled={op.active !== null || rows.length === 0} pending={op.active === "xlsx"} loadingLabel={copy.export}>{x.xlsxButton}</AsyncButton>
        </section>
      </div>
      <p className="bw-caption">{t("reports.count", { count: rows.length })}</p>
      {reportPending && <StatusIndicator>{copy.report}</StatusIndicator>}
      {report && report.missing > 0 && <p role="status">{translations[locale].known_only} ({report.missing})</p>}
      {report && (
        <section className="bw-panel bw-section-gap" aria-labelledby="dimension-heading">
          <h2 id="dimension-heading">{r.by}: {r.dimensions[dimension]}</h2>
          <div className="bw-segmented" role="group" aria-label={r.by}>
            {(Object.keys(r.dimensions) as Array<keyof typeof r.dimensions>).map((key) => (
              <button key={key} type="button" className={dimension === key ? "is-active" : ""} aria-pressed={dimension === key} onClick={() => setDimension(key)}>{r.dimensions[key]}</button>
            ))}
          </div>
          <div className="bw-metrics">
            <div className="bw-metric"><span>{r.income}</span><strong><ReportMoney minor={report.incomeMinor} currency={report.currency} /></strong></div>
            <div className="bw-metric"><span>{r.expense}</span><strong><ReportMoney minor={report.expenseMinor} currency={report.currency} /></strong></div>
            <div className="bw-metric bw-metric-accent"><span>{r.net}</span><strong><ReportMoney minor={report.netMinor} currency={report.currency} signed /></strong></div>
          </div>
          <div className="bw-table-scroll">
            <table className="bw-cat-table">
              {dimension === "category" && focus && (
                <caption>
                  {categoryTree.path(focus, (name) => categoryLabel(m, name))}{" "}
                  <button type="button" className="bw-link-button" onClick={() => setFocus(categoryTree.get(focus)?.parent ?? null)}>← {categoryTree.get(focus)?.parent ? categoryLabel(m, categoryTree.get(focus)!.parent!) : r.drillUp}</button>
                </caption>
              )}
              <thead><tr><th scope="col">{r.dimensions[dimension]}</th><th scope="col">{r.income}</th><th scope="col">{r.expense}</th><th scope="col">{r.count}</th></tr></thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.key || "none"}>
                    <td>{row.key ? (dimension === "category" ? (drillable(row.key)
                      ? <button type="button" className="bw-link-button" aria-label={t("ledger.reports.drill", { name: categoryName(row.key) })} onClick={() => setFocus(row.key)}>{categoryName(row.key)} ›</button>
                      : categoryName(row.key)) : row.key) : r.unlabeled}</td>
                    <td><ReportMoney minor={row.incomeMinor} currency={report.currency} /></td>
                    <td><ReportMoney minor={row.expenseMinor} currency={report.currency} /></td>
                    <td>{row.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {accounts.length > 0 && history.length > 0 && (
        <section className="bw-panel bw-section-gap" aria-labelledby="networth-heading">
          <h2 id="networth-heading">{r.netWorthTitle}</h2>
          <div className="bw-table-scroll">
            <table className="bw-cat-table">
              <thead><tr><th scope="col">{r.month}</th><th scope="col">{r.assets}</th><th scope="col">{r.liabilities}</th><th scope="col">{r.netWorth}</th></tr></thead>
              <tbody>{history.map(row => <tr key={row.month}><td>{row.month}</td>
                {row.totals ? (["assets", "liabilities", "net_worth"] as const).map(key =>
                  <td key={key}>{row.currency} {row.totals![key]}</td>) :
                  <td colSpan={3}>{translations[locale].known_only} ({row.missing})</td>}</tr>)}</tbody>
            </table>
          </div>
        </section>
      )}
      <p role="status" aria-live="polite" className="bw-sr-status">{status}</p>
    </>
  );
}
