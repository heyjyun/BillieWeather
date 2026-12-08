// The held-out split is tested like the dev split: deterministic, internally consistent, shaped like real engine output, truth literally on
// the page when the document is clean. These tests only read the generators; nothing here runs the engine.
import { parseOcrResult } from "../../../src/universal/ocr";
import { VOCAB } from "./locale";
import { HV } from "./locale-heldout";
import { SEED_BASE } from "./family";
import { buildCorpus, DEV_FAMILIES, HELDOUT_FAMILIES } from "./index";
import type { H1Case, H1Corruption, H1DocType } from "./types";

const dev = buildCorpus("dev");
const held = buildCorpus("heldout");
const textOf = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines.map((l) => l.text));
const count = <T>(items: T[], key: (item: T) => string | string[]) => {
  const out = new Map<string, number>();
  for (const item of items) for (const k of [key(item)].flat()) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
};

describe("held-out determinism, identity and disjointness", () => {
  it("builds the same bytes twice, quickly, without printing", () => {
    const log = vi.spyOn(console, "log");
    const started = performance.now();
    const again = buildCorpus("heldout");
    expect(performance.now() - started).toBeLessThan(3000);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(JSON.stringify(again)).toBe(JSON.stringify(held));
    expect(again).toEqual(held);
  });

  it("has unique ids, the held-out split tag and the planned size", () => {
    expect(new Set(held.map((c) => c.id)).size).toBe(held.length);
    expect(HELDOUT_FAMILIES.length).toBeGreaterThanOrEqual(10);
    expect(held.length).toBeGreaterThanOrEqual(200);
    for (const c of held) {
      expect(c.id.startsWith(`heldout/${c.family}/s`), c.id).toBe(true);
      expect(c.split).toBe("heldout");
      expect(c.today).toBe("2026-12-08");
    }
    const perFamily = count(held, (c) => c.family);
    expect(perFamily.size).toBe(HELDOUT_FAMILIES.length);
    for (const [family, n] of perFamily) { expect(n, family).toBeGreaterThanOrEqual(16); expect(n, family).toBeLessThanOrEqual(26); }
  });

  it("shares no id, family name or seed with dev", () => {
    const devIds = new Set(dev.map((c) => c.id));
    for (const c of held) expect(devIds.has(c.id), c.id).toBe(false);
    const devFamilies = new Set(DEV_FAMILIES.map((f) => f.name));
    for (const f of HELDOUT_FAMILIES) expect(devFamilies.has(f.name), f.name).toBe(false);
    expect(new Set(HELDOUT_FAMILIES.map((f) => f.name)).size).toBe(HELDOUT_FAMILIES.length);
    const devSeeds = new Set(DEV_FAMILIES.flatMap((_, i) => Array.from({ length: 6 }, (__, k) => SEED_BASE.dev + i * 1000 + k)));
    const heldSeeds = HELDOUT_FAMILIES.flatMap((_, i) => Array.from({ length: 6 }, (__, k) => SEED_BASE.heldout + i * 1000 + k));
    expect(new Set(heldSeeds).size).toBe(heldSeeds.length);
    for (const seed of heldSeeds) expect(devSeeds.has(seed), String(seed)).toBe(false);
    expect(Math.max(...devSeeds)).toBeLessThan(Math.min(...heldSeeds));
    expect(SEED_BASE.heldout + HELDOUT_FAMILIES.length * 1000).toBeLessThan(2 ** 31);
  });

  it("does not reuse the dev label or description vocabulary where it shares a language", () => {
    for (const lang of ["en", "de", "fr", "es"] as const) {
      const dv = VOCAB[lang];
      const devStrings = new Set<string>([
        ...[dv.date, dv.pdate, dv.desc, dv.debit, dv.credit, dv.amount, dv.balance, dv.opening, dv.closing].flat(2), ...dv.title, ...dv.institutions, ...dv.holders, ...dv.out, ...dv.inn,
        ...[dv.card.prev, dv.card.next].flat(2), ...dv.card.title,
      ]);
      const hv = HV[lang];
      const heldStrings = [...hv.date, ...hv.value, ...hv.desc, ...hv.amount, ...hv.balance, ...hv.opening, ...hv.closing, ...hv.titles, ...hv.institutions, ...hv.holders, ...hv.out, ...hv.inn, hv.bf, hv.cf, hv.dayTotal];
      for (const s of heldStrings) expect(devStrings.has(s), `${lang}: ${s}`).toBe(false);
    }
  });

  it("covers every document type, the new languages, currencies, corruptions and support levels", () => {
    const types = count(held, (c) => c.truth.docType);
    const need: Partial<Record<H1DocType, number>> = { bank_statement: 80, card_statement: 12, receipt: 50, invoice: 30, transaction_screenshot: 12 };
    for (const [type, n] of Object.entries(need)) expect(types.get(type) ?? 0, type).toBeGreaterThanOrEqual(n);
    const languages = count(held, (c) => c.language);
    for (const language of ["en", "de", "fr", "es", "it", "nl", "pt", "ko"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(10);
    const currencies = count(held, (c) => c.deviceCurrency);
    for (const currency of ["USD", "EUR", "GBP", "KRW"]) expect(currencies.get(currency) ?? 0, currency).toBeGreaterThanOrEqual(3);
    const corruptions = count(held, (c) => c.corruptions);
    const all: H1Corruption[] = ["char_confusion", "decimal_separator", "thousands_separator", "negative_format", "date_separator", "column_shift", "merged_cells", "split_cell", "dropped_line", "low_confidence", "skew", "noise_lines", "duplicate_row"];
    for (const name of all) expect(corruptions.get(name) ?? 0, name).toBeGreaterThanOrEqual(4);
    const support = count(held, (c) => c.truth.support);
    for (const level of ["clean", "recoverable", "ambiguous", "unrecoverable"]) expect(support.get(level) ?? 0, level).toBeGreaterThanOrEqual(8);
    expect(held.filter((c) => c.corruptions.length === 0).every((c) => c.truth.support === "clean")).toBe(true);
    expect(held.filter((c) => c.corruptions.length > 0 && c.truth.support === "clean").every((c) => c.corruptions.every((k) => ["low_confidence", "skew", "noise_lines", "thousands_separator", "negative_format"].includes(k)))).toBe(true);
    const engines = count(held, (c) => c.ocr.engine.id);
    expect(engines.get("ppocr-v6-small")).toBeGreaterThan(30);
    expect(engines.get("apple-vision")).toBeGreaterThan(30);
  });
});

describe("held-out OCR output", () => {
  it("passes parseOcrResult unchanged", () => {
    for (const c of held) expect(parseOcrResult(c.ocr), c.id).toEqual(c.ocr);
  });

  it("keeps every box inside its page, text non-empty, words inside their line", () => {
    for (const c of held) {
      for (const page of c.ocr.pages) {
        expect(page.lines.length, c.id).toBeGreaterThan(0);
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
    for (const c of held) {
      const confidences = c.ocr.pages.flatMap((p) => p.lines.map((l) => l.confidence as number));
      if (c.ocr.engine.id === "apple-vision" && !c.corruptions.includes("low_confidence")) for (const v of confidences) expect([1, 0.5, 0.3, 0.93], c.id).toContain(v);
      else if (c.ocr.engine.id === "ppocr-v6-small" && c.corruptions.length === 0) for (const v of confidences) expect(v).toBeGreaterThan(0.89);
    }
  });

  it("lays clean text out without overlapping boxes", () => {
    for (const c of held.filter((x) => x.corruptions.length === 0)) {
      for (const page of c.ocr.pages) {
        const ls = page.lines;
        for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) {
          const [a, b] = [ls[i], ls[j]];
          const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          expect(ix > 2 && iy > 4, `${c.id}: "${a.text}" overlaps "${b.text}"`).toBe(false);
        }
      }
    }
  });

  it("shares right edges within 3 px in the amount columns of clean tables", () => {
    for (const c of held.filter((x) => x.corruptions.length === 0)) {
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

describe("held-out truth consistency", () => {
  it("statements are arithmetically exact, dated in range and in order", () => {
    for (const c of held) {
      const s = c.truth.statement;
      if (!s) continue;
      const screenshot = c.truth.docType === "transaction_screenshot";
      if (!screenshot) {
        const net = s.transactions.reduce((sum, t) => sum + t.amountMinor, 0);
        if (s.openingMinor !== null && s.closingMinor !== null) expect(s.openingMinor + net, c.id).toBe(s.closingMinor);
        let running = s.openingMinor;
        for (const t of s.transactions) {
          if (t.balanceMinor !== null && running !== null) expect(running + t.amountMinor, c.id).toBe(t.balanceMinor);
          running = t.balanceMinor ?? (running === null ? null : running + t.amountMinor);
        }
        expect(s.transactions.map((t) => t.date), c.id).toEqual([...s.transactions.map((t) => t.date)].sort());
        if (s.periodStart && s.periodEnd) for (const t of s.transactions) expect(t.date >= s.periodStart && t.date <= s.periodEnd, `${c.id} ${t.date}`).toBe(true);
      } else {
        const dates = s.transactions.map((t) => t.date);
        expect(dates, c.id).toEqual([...dates].sort().reverse());
      }
      expect(s.transactions.length, c.id).toBeGreaterThan(0);
      expect(s.transactions.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.date) && t.date >= "2025-01-01" && t.date <= c.today), c.id).toBe(true);
      expect(s.transactions.every((t) => t.page >= 1 && t.page <= c.ocr.pages.length), c.id).toBe(true);
      expect(s.transactions.every((t) => t.amountMinor !== 0 && t.description.trim() !== ""), c.id).toBe(true);
      for (const t of s.transactions) if (t.postingDate) expect(t.postingDate >= t.date, c.id).toBe(true);
    }
  });

  it("receipts and invoices are arithmetically exact", () => {
    for (const c of held.filter((x) => x.truth.amounts)) {
      const a = c.truth.amounts!;
      const items = c.truth.lineItems!.reduce((sum, i) => sum + i.amountMinor, 0);
      if (a.subtotal !== null) expect(a.subtotal, c.id).toBe(items);
      expect(items - (a.discount ?? 0) + (c.truth.taxIncluded ? 0 : (a.tax ?? 0)) + (a.tip ?? 0), c.id).toBe(a.total);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(c.truth.date ?? ""), c.id).toBe(true);
      if (c.truth.dueDate) expect(c.truth.dueDate >= c.truth.date!, c.id).toBe(true);
    }
  });

  it("exponents match currencies, multi-page and credit-note structure holds", () => {
    const exponent: Record<string, number> = { JPY: 0, KRW: 0, KWD: 3 };
    for (const c of held) {
      const currency = c.truth.currency ?? c.deviceCurrency;
      expect(c.truth.exponent, c.id).toBe(exponent[currency] ?? 2);
      expect(c.truth.currency, c.id).toBe(c.deviceCurrency);
    }
    const daily = held.filter((c) => c.family === "h-stmt-daily-carry-forward" && c.corruptions.length === 0);
    for (const c of daily) {
      expect(c.ocr.pages.length, c.id).toBeGreaterThanOrEqual(2);
      expect(c.ocr.pages.length, c.id).toBeLessThanOrEqual(4);
    }
    expect(daily.some((c) => c.truth.statement!.transactions.some((t, i, all) => i > 0 && t.page > all[i - 1].page))).toBe(true);
    for (const c of held.filter((x) => x.family === "h-credit-note")) {
      expect(c.truth.amounts!.total, c.id).toBeLessThan(0);
      expect(c.truth.dueDate ?? null, c.id).toBeNull();
    }
    for (const c of held.filter((x) => x.family === "h-invoice-multi-vat")) expect(c.truth.amounts!.total, c.id).toBeGreaterThan(0);
  });

  it("exercises the layouts it claims to", () => {
    const clean = (family: string) => held.filter((c) => c.family === family && c.corruptions.length === 0);
    const tx = (c: H1Case) => c.truth.statement!.transactions;
    expect(clean("h-stmt-negative-parens").some((c) => tx(c).some((t) => (t.balanceMinor ?? 0) < 0))).toBe(true);
    expect(clean("h-stmt-yearless-period").some((c) => tx(c).some((t) => t.date.startsWith("2025-")) && tx(c).some((t) => t.date.startsWith("2026-")))).toBe(true);
    expect(clean("h-stmt-two-line-rows").every((c) => tx(c).every((t) => t.postingDate !== undefined))).toBe(true);
    expect(clean("h-card-foreign-sublines").every((c) => textOf(c).some((t) => /@/.test(t)))).toBe(true);
    expect(clean("h-screenshot-wallet").every((c) => textOf(c).some((t) => /^[+\-−]/.test(t)))).toBe(true);
    expect(clean("h-invoice-multi-vat").some((c) => c.truth.dueDate === null)).toBe(true);
  });
});

describe("held-out clean cases print their truth", () => {
  it("shows every key number, name and currency literally", () => {
    for (const c of held.filter((x) => x.corruptions.length === 0)) {
      const lines = textOf(c);
      const digits = lines.map((t) => t.replace(/\D/g, ""));
      const shown = (minor: number | null) => minor === null || digits.some((d) => d.includes(String(Math.abs(minor))));
      const flat = lines.join("\n").toLowerCase().replace(/\s+/g, " ");
      const s = c.truth.statement;
      if (s) for (const v of [s.openingMinor, s.closingMinor, ...s.transactions.flatMap((t) => [t.amountMinor, t.balanceMinor])]) expect(shown(v), `${c.id} ${v}`).toBe(true);
      const a = c.truth.amounts;
      if (a) for (const v of Object.values(a)) expect(shown(v), `${c.id} ${v}`).toBe(true);
      for (const name of [c.truth.merchant, c.truth.institution]) if (name) expect(flat, c.id).toContain(name.toLowerCase());
      const all = lines.join("\n");
      const named = { USD: /\$|\bUSD\b/, EUR: /€|\bEUR\b/, GBP: /£|\bGBP\b/, CHF: /\bCHF\b/, KRW: /원|₩|\bKRW\b/ }[c.truth.currency as "USD"];
      expect(named?.test(all), `${c.id} prints no currency`).toBe(true);
    }
  });
});
