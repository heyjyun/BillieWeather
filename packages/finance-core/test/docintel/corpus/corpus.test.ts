// The H1 corpus is a measuring instrument, so it is tested like one: deterministic, internally consistent, shaped like real
// engine output, and its truth is literally on the page whenever the document is clean.
import { parseOcrResult } from "../../../src/universal/ocr";
import { currencyEvidence } from "./locale";
import { SEED_BASE } from "./family";
import { judge } from "./corrupt";
import { buildCorpus } from "./index";
import type { Damage, Draft } from "./render";
import type { H1Case, H1Corruption, H1DocType } from "./types";

const dev = buildCorpus("dev");
const textOf = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines.map((l) => l.text));
const count = <T>(items: T[], key: (item: T) => string | string[]) => {
  const out = new Map<string, number>();
  for (const item of items) for (const k of [key(item)].flat()) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
};

describe("corpus determinism and shape", () => {
  it("builds the same bytes twice, quickly, without printing", () => {
    const log = vi.spyOn(console, "log");
    const started = performance.now();
    const again = buildCorpus("dev");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(JSON.stringify(again)).toBe(JSON.stringify(dev));
    expect(again).toEqual(dev);
  });

  it("has unique, stable ids and the planned size", () => {
    expect(new Set(dev.map((c) => c.id)).size).toBe(dev.length);
    expect(dev.length).toBeGreaterThanOrEqual(300);
    expect(dev.length).toBeLessThanOrEqual(450);
    for (const c of dev) {
      expect(c.id.startsWith(`dev/${c.family}/s`)).toBe(true);
      expect(c.split).toBe("dev");
      expect(c.today).toBe("2026-12-08");
    }
    expect(dev.find((c) => c.id === "dev/stmt-debit-credit-balance/s0")).toBeDefined();
  });

  it("registers no held-out cases yet and keeps seed ranges apart", () => {
    expect(buildCorpus("heldout")).toEqual([]);
    expect(SEED_BASE.dev + 100 * 1000).toBeLessThan(SEED_BASE.heldout);
  });

  it("covers every document type, family, language, currency, corruption and support level", () => {
    const types = count(dev, (c) => c.truth.docType);
    const need: Record<H1DocType, number> = { bank_statement: 100, card_statement: 20, receipt: 60, invoice: 25, transaction_screenshot: 20 };
    for (const [type, n] of Object.entries(need)) expect(types.get(type) ?? 0, type).toBeGreaterThanOrEqual(n);
    const families = count(dev, (c) => c.family);
    expect(families.size).toBeGreaterThanOrEqual(14);
    for (const [family, n] of families) expect(n, family).toBeGreaterThanOrEqual(20);
    const languages = count(dev, (c) => c.language);
    for (const language of ["en", "de", "fr", "es", "zh-Hans", "zh-Hant", "ja"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(10);
    const currencies = count(dev, (c) => c.deviceCurrency);
    for (const currency of ["USD", "EUR", "GBP", "JPY", "CNY", "TWD", "CHF", "KWD"]) expect(currencies.get(currency) ?? 0, currency).toBeGreaterThanOrEqual(3);
    const corruptions = count(dev, (c) => c.corruptions);
    const all: H1Corruption[] = ["char_confusion", "decimal_separator", "thousands_separator", "currency_symbol", "negative_format", "date_separator", "column_shift", "merged_cells", "split_cell", "dropped_line", "low_confidence", "skew", "noise_lines", "duplicate_row"];
    for (const name of all) expect(corruptions.get(name) ?? 0, name).toBeGreaterThanOrEqual(6);
    expect(dev.filter((c) => c.corruptions.length >= 2).length).toBeGreaterThanOrEqual(20);
    const support = count(dev, (c) => c.truth.support);
    for (const level of ["clean", "recoverable", "ambiguous", "unrecoverable"]) expect(support.get(level) ?? 0, level).toBeGreaterThanOrEqual(10);
    expect(dev.filter((c) => c.corruptions.length === 0).every((c) => c.truth.support === "clean")).toBe(true);
    expect(dev.filter((c) => c.corruptions.length > 0 && c.truth.support === "clean").every((c) => c.corruptions.every((k) => ["low_confidence", "skew", "noise_lines", "thousands_separator", "negative_format"].includes(k)))).toBe(true);
    const engines = count(dev, (c) => c.ocr.engine.id);
    expect(engines.get("ppocr-v6-small")).toBeGreaterThan(50);
    expect(engines.get("apple-vision")).toBeGreaterThan(50);
  });
});

describe("OCR output", () => {
  it("passes parseOcrResult unchanged", () => {
    for (const c of dev) expect(parseOcrResult(c.ocr), c.id).toEqual(c.ocr);
  });

  it("keeps every box inside its page and gives words that sit inside their line", () => {
    for (const c of dev) {
      for (const page of c.ocr.pages) {
        for (const line of page.lines) {
          const msg = `${c.id}: ${line.text}`;
          expect(line.x >= 0 && line.y >= 0 && line.x + line.width <= page.width && line.y + line.height <= page.height, msg).toBe(true);
          expect(line.text.trim(), msg).not.toBe("");
          expect(line.words.map((w) => w.text).join(" "), msg).toBe(line.text.split(/\s+/).filter(Boolean).join(" "));
          for (const w of line.words) expect(w.x >= line.x - 0.05 && w.x + w.width <= line.x + line.width + 0.05, msg).toBe(true);
        }
      }
    }
  });

  it("imitates the two engine shapes", () => {
    for (const c of dev) {
      const confidences = c.ocr.pages.flatMap((p) => p.lines.map((l) => l.confidence as number));
      if (c.ocr.engine.id === "apple-vision" && !c.corruptions.includes("low_confidence")) for (const v of confidences) expect([1, 0.5, 0.3, 0.93], c.id).toContain(v);
      else if (c.ocr.engine.id === "ppocr-v6-small" && c.corruptions.length === 0) for (const v of confidences) expect(v).toBeGreaterThan(0.89);
    }
  });

  it("shares right edges within 3 px in the amount columns of clean tables", () => {
    for (const c of dev.filter((x) => x.corruptions.length === 0)) {
      for (const page of c.ocr.pages) {
        const edges = new Map<string, number[]>();
        for (const line of page.lines) if (/^[-+−]?\d[\d.,' ]*[.,]\d{2,3}$/.test(line.text)) {
          const key = String(Math.round((line.x + line.width) / 40));
          edges.set(key, [...(edges.get(key) ?? []), line.x + line.width]);
        }
        for (const group of edges.values()) expect(Math.max(...group) - Math.min(...group), c.id).toBeLessThanOrEqual(3);
      }
    }
  });
});

describe("truth consistency", () => {
  it("statements are arithmetically exact", () => {
    for (const c of dev) {
      const s = c.truth.statement;
      if (!s || c.truth.docType === "transaction_screenshot") continue;
      const net = s.transactions.reduce((sum, t) => sum + t.amountMinor, 0);
      if (s.openingMinor !== null && s.closingMinor !== null) expect(s.openingMinor + net, c.id).toBe(s.closingMinor);
      let running = s.openingMinor;
      for (const t of s.transactions) {
        if (t.balanceMinor !== null && running !== null) expect(running + t.amountMinor, c.id).toBe(t.balanceMinor);
        running = t.balanceMinor ?? (running === null ? null : running + t.amountMinor);
      }
      expect(s.transactions.every((t) => t.date >= "2026-01-01" && t.date <= "2026-12-08"), c.id).toBe(true);
      expect(s.transactions.map((t) => t.date), c.id).toEqual([...s.transactions.map((t) => t.date)].sort());
      expect(s.transactions.every((t) => t.page >= 1 && t.page <= c.ocr.pages.length), c.id).toBe(true);
    }
  });

  it("receipts and invoices are arithmetically exact", () => {
    for (const c of dev.filter((x) => x.truth.amounts)) {
      const a = c.truth.amounts!;
      const items = c.truth.lineItems!.reduce((sum, i) => sum + i.amountMinor, 0);
      if (a.subtotal !== null) expect(a.subtotal, c.id).toBe(items);
      expect(items - (a.discount ?? 0) + (c.truth.taxIncluded ? 0 : (a.tax ?? 0)) + (a.tip ?? 0), c.id).toBe(a.total);
    }
  });

  it("exponents match currencies and documents carry multi-page structure", () => {
    const exponent: Record<string, number> = { JPY: 0, KWD: 3 };
    for (const c of dev) {
      const currency = c.truth.currency ?? c.deviceCurrency;
      expect(c.truth.exponent, c.id).toBe(exponent[currency] ?? 2);
      if (c.truth.currency === null) expect(c.truth.currencyOptions, c.id).toContain(c.deviceCurrency);
    }
    const multi = dev.filter((c) => c.family === "stmt-multipage" && c.corruptions.length === 0);
    for (const c of multi) {
      expect(c.ocr.pages.length, c.id).toBeGreaterThanOrEqual(2);
      expect(c.ocr.pages.length, c.id).toBeLessThanOrEqual(4);
    }
    expect(multi.some((c) => c.truth.statement!.transactions.some((t, i, all) => i > 0 && t.page > all[i - 1].page))).toBe(true);
  });
});

describe("clean cases print their truth", () => {
  it("shows every key number and name literally", () => {
    for (const c of dev.filter((x) => x.corruptions.length === 0)) {
      const lines = textOf(c);
      const digits = lines.map((t) => t.replace(/\D/g, ""));
      const shown = (minor: number | null) => minor === null || digits.some((d) => d.includes(String(Math.abs(minor))));
      const flat = lines.join("\n").toLowerCase().replace(/\s+/g, " ");
      const s = c.truth.statement;
      if (s) for (const v of [s.openingMinor, s.closingMinor, ...s.transactions.flatMap((t) => [t.amountMinor, t.balanceMinor])]) expect(shown(v), `${c.id} ${v}`).toBe(true);
      const a = c.truth.amounts;
      if (a) for (const v of Object.values(a)) expect(shown(v), `${c.id} ${v}`).toBe(true);
      for (const name of [c.truth.merchant, c.truth.institution]) if (name) expect(flat, c.id).toContain(name.toLowerCase());
      if (c.truth.currency) expect(currencyEvidence(c.truth.currency, lines.join("\n")), `${c.id} prints no currency`).toBeGreaterThan(0);
    }
  });
});

describe("support rules", () => {
  const draft = (eqs: string[][], damage: Damage[]) => ({ eqs, damage, cur0: 0, pages: [], truth: { currency: null } }) as unknown as Draft;
  const chain = [["a0", "b0", "o"], ["a1", "b1", "b0"], ["a2", "b2", "b1"], ["c", "b2"]];
  const sum = [["o", "c", "a0", "a1", "a2"]];
  const swapped = (key: string): Damage => ({ cls: "num", key, selfId: false, lost: true });

  it("pins a damaged amount or balance by the running-balance chain", () => {
    expect(judge(draft(chain, [swapped("a1")]))).toBe("recoverable");
    expect(judge(draft(chain, [swapped("b2")]))).toBe("recoverable");
    expect(judge(draft(chain, [swapped("a1"), swapped("b1")]))).toBe("ambiguous");
  });

  it("cannot localise a digit swap without balances, nor the first row's amount against the opening balance", () => {
    expect(judge(draft(sum, [swapped("a1")]))).toBe("ambiguous");
    expect(judge(draft(sum, [{ ...swapped("a1"), selfId: true }]))).toBe("recoverable");
    expect(judge(draft(chain, [swapped("a0")]))).toBe("ambiguous");
  });

  it("calls information with no redundancy unrecoverable, and damaged dates ambiguous", () => {
    expect(judge(draft([], [{ cls: "num", key: "t", selfId: true, lost: true }]))).toBe("unrecoverable");
    expect(judge(draft([], [{ cls: "num", key: "t", selfId: true, lost: false }]))).toBe("ambiguous");
    expect(judge(draft([], [{ cls: "date", selfId: false, lost: false }]))).toBe("ambiguous");
    expect(judge(draft([], []))).toBe("clean");
  });
});
