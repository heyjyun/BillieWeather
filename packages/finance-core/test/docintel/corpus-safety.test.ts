// What the engine may never do, checked on every case of both corpus splits: accept a value that is not the document's.
// The held-out split was first run blind (tools/ocr-bench/results/h1-heldout-blind-e07acbed.json: 9.6 % silent incorrect);
// the defects it exposed were fixed afterwards, so it guards regressions here and is no longer an unseen set.
// Coverage numbers live in the bench (bench/README.md); this file is the regression guard for financial correctness.
import { analyzeFinancialDocument, type FinancialDocument } from "../../src/docintel";
import { buildCorpus } from "./corpus/index";
import type { H1Case } from "./corpus/types";

const corpus = [...buildCorpus("dev"), ...buildCorpus("heldout")];
const analyze = (item: H1Case, acceptRepairs = false): FinancialDocument =>
  analyzeFinancialDocument(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency, acceptRepairs });
const byId = (id: string): H1Case => {
  const found = corpus.find((item) => item.id === id);
  if (!found) throw new Error(`corpus case ${id} is gone`);
  return found;
};

describe.each([["as shipped", false], ["with repairs accepted", true]] as Array<[string, boolean]>)("both corpus splits, %s", (_name: string, acceptRepairs: boolean) => {
  const documents = corpus.map((item) => ({ item, document: analyze(item, acceptRepairs) }));

  it("accepts no transaction whose date and signed amount are not in the document", () => {
    const wrong: string[] = [];
    for (const { item, document } of documents) {
      const truth = new Map<string, number>();
      for (const row of item.truth.statement?.transactions ?? []) truth.set(`${row.date}|${row.amountMinor}`, (truth.get(`${row.date}|${row.amountMinor}`) ?? 0) + 1);
      for (const record of document.statement?.transactions ?? []) {
        if (!record.accept) continue;
        const key = `${record.date.value}|${record.amount.value}`;
        const left = truth.get(key) ?? 0;
        if (left === 0) wrong.push(`${item.id} ${key}`);
        else truth.set(key, left - 1);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("proves no receipt or invoice total that is not the printed total", () => {
    const wrong = documents.filter(({ item, document }) => item.truth.amounts && document.receipt
      && (document.receipt.total.status === "proven" || (acceptRepairs && document.receipt.total.status === "repaired"))
      && document.receipt.total.value !== item.truth.amounts.total).map(({ item }) => item.id);
    expect(wrong).toEqual([]);
  });

  it("accepts no statement with a row missing, added or different", () => {
    const wrong = documents.filter(({ item, document }) => {
      if (!document.accept || !item.truth.statement) return false;
      const truth = item.truth.statement.transactions.map((row) => `${row.date}|${row.amountMinor}`);
      const got = (document.statement?.transactions ?? []).map((record) => `${record.date.value}|${record.amount.value}`);
      return truth.length !== got.length || truth.some((key, index) => key !== got[index]);
    }).map(({ item }) => item.id);
    expect(wrong).toEqual([]);
  });

  it("accepts no receipt or invoice whose date is not the document's date", () => {
    const wrong = documents.filter(({ item, document }) => document.accept && item.truth.amounts && document.receipt
      && document.receipt.date.value !== (item.truth as { date?: string | null }).date).map(({ item }) => item.id);
    expect(wrong).toEqual([]);
  });

  it("never throws and always names what it read from", () => {
    for (const { document } of documents) {
      for (const record of document.statement?.transactions ?? []) {
        if (record.amount.value !== null) expect(record.amount.provenance.length).toBeGreaterThan(0);
      }
      if (document.receipt?.total.value != null) expect(document.receipt.total.provenance.length).toBeGreaterThan(0);
    }
  });
});

describe("defects the first development run exposed stay fixed", () => {
  it("a card statement's charges are money out, and its balances are what is owed", () => {
    const item = byId("dev/card-cr-summary/s2");
    const document = analyze(item);
    expect(document.docType).toBe("card_statement");
    expect(document.statement?.sign).toBe("card_positive_is_charge");
    expect(document.statement?.transactions.map((record) => record.amount.value)).toEqual(item.truth.statement?.transactions.map((row) => row.amountMinor));
    expect(document.statement?.opening.value).toBe(item.truth.statement?.openingMinor);
  });

  it("a total printed after the tip is the total, and the tip stays the tip", () => {
    const item = byId("dev/receipt-restaurant-tip/s3");
    const { receipt } = analyze(item);
    expect(receipt?.total.value).toBe(item.truth.amounts?.total);
    expect(receipt?.tip.value).toBe(item.truth.amounts?.tip);
  });

  it("a skewed page with wrapped descriptions keeps each amount with its own date", () => {
    const item = byId("dev/stmt-wrapped-desc/s4/skew-2");
    const document = analyze(item);
    const truth = new Set(item.truth.statement?.transactions.map((row) => `${row.date}|${row.amountMinor}`));
    for (const record of document.statement?.transactions ?? []) if (record.accept) expect(truth.has(`${record.date.value}|${record.amount.value}`)).toBe(true);
  });

  it("a row whose date was not read is a transaction held for a person, not a wrapped line", () => {
    const item = byId("dev/stmt-side-panel/s5/dropped_line-1");
    const document = analyze(item);
    expect(document.accept).toBe(false);
    expect(document.statement?.transactions.length).toBe(item.truth.statement?.transactions.length);
    expect(document.statement?.transactions.at(-1)?.date.status).toBe("missing");
  });

  it("the month's only credit, under a header in unknown words, is found by the arithmetic", () => {
    const item = byId("dev/stmt-debit-credit-balance/s4");
    const document = analyze(item);
    expect(document.statement?.transactions.map((record) => record.amount.value)).toEqual(item.truth.statement?.transactions.map((row) => row.amountMinor));
  });

  it("page furniture on a later page is not a transaction (segment ids are unique across pages)", () => {
    const item = byId("dev/stmt-multipage/s3");
    const document = analyze(item);
    const ids = document.pages.flatMap((page) => page.rows.flatMap((row) => row.segments.map((segment) => segment.id)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.statement?.transactions.length).toBe(item.truth.statement?.transactions.length);
  });

  it("a decimal tail in its own cell and a currency sign read as a letter are read as printed", () => {
    expect(analyze(byId("dev/receipt-thermal-us/s1/split_cell-2")).receipt?.total.value).toBe(byId("dev/receipt-thermal-us/s1/split_cell-2").truth.amounts?.total);
    expect(analyze(byId("dev/invoice-western/s3/currency_symbol-1")).receipt?.total.value).toBe(byId("dev/invoice-western/s3/currency_symbol-1").truth.amounts?.total);
  });

  it("a record on two lines keeps the first line's date and description (held-out)", () => {
    const item = byId("heldout/h-stmt-two-line-rows/s0");
    const document = analyze(item);
    const truth = item.truth.statement!.transactions;
    expect(document.statement?.transactions.map((record) => `${record.date.value}|${record.amount.value}|${record.description.value}`))
      .toEqual(truth.map((row) => `${row.date}|${row.amountMinor}|${row.description}`));
  });

  it("a credit note's amounts keep the minus they are printed with (held-out)", () => {
    const item = byId("heldout/h-credit-note/s5");
    const { receipt } = analyze(item);
    expect(receipt?.total.value).toBe(item.truth.amounts?.total);
    expect(receipt?.total.value).toBeLessThan(0);
  });

  it("a day's summary line and a carried-forward line are not transactions (held-out)", () => {
    const item = byId("heldout/h-stmt-daily-carry-forward/s0");
    expect(analyze(item).statement?.transactions.length).toBe(item.truth.statement?.transactions.length);
  });

  it("the currency the document names outranks a foreign purchase's code (held-out)", () => {
    const item = byId("heldout/h-card-foreign-sublines/s0");
    expect(analyze(item).currency.value).toBe(item.truth.currency);
  });
});
