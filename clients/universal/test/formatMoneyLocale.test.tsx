// @vitest-environment jsdom
// PWA-144 follow-up: money shown in the import preview follows the interface language and the
// currency's own decimals (finance-core formatMoney takes the locale). Synthetic data only.
import { act, cleanup, render } from "@testing-library/react";
import { allCategories, formatMoney } from "@billie/finance-core";
import { ImportPreview } from "../src/components/ImportPreview";
import { I18nProvider, type Locale } from "../src/i18n";
import { newStore } from "./helpers";
import { importContext, importDraftFile } from "../src/services/universalImport";

afterEach(cleanup);

async function amountCell(csv: string, currency: "EUR" | "USD", locale: Locale) {
  const { store } = await newStore();
  const draft = await importDraftFile(store, new TextEncoder().encode(csv), "statement.csv", currency);
  const context = { ...(await importContext(store)), deviceCurrency: currency };
  await act(async () => {
    render(<I18nProvider initial={locale}><ImportPreview draft={draft} context={context} categories={allCategories([])} busy={false} error={null} onChange={() => undefined} onConfirm={() => undefined} onCancel={() => undefined} /></I18nProvider>);
  });
  const row = document.querySelector('tr[data-row="r2"]') as HTMLElement;
  return row.querySelector("td.bw-money")!.textContent!.replace(/\s/g, " ");
}

it("shows a EUR amount with the Spanish decimal comma and trailing symbol", async () => {
  const text = await amountCell("Date,Description,Amount\n2026-03-01,Cafe,-1234.56\n", "EUR", "es");
  expect(text).toBe(formatMoney(-123456, "EUR", "es").replace(/\s/g, " "));
  expect(text).toBe("-1234,56 €");
});

it("keeps the English output for English", async () => {
  expect(await amountCell("Date,Description,Amount\n2026-03-01,Cafe,-1234.56\n", "EUR", "en")).toBe("-€1,234.56");
});
