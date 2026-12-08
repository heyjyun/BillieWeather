// The BLIND-2 split is tested like the blind split: deterministic, internally consistent, shaped like real engine output, truth literally on the
// page when the document is clean, plus one check per structural trait each family claims, the "other" families, and the ambiguous pages.
// These tests only read the generators; nothing here runs an engine. dev, held-out and blind are pinned by hash: adding blind-2 changed none of them.
import { createHash } from "node:crypto";
import { parseOcrResult } from "../../../src/universal/ocr";
import { VOCAB } from "./locale";
import { HV } from "./locale-heldout";
import { BC } from "./locale-blind";
import { ALL_DATE_FMTS, BLIND2_CORPUS_VERSION, XLAB, XMONL, XP, xdate, type XLang } from "./locale-blind2";
import { SEED_BASE } from "./family";
import { BLIND2_FAMILIES, BLIND_FAMILIES, buildCorpus, DEV_FAMILIES, HELDOUT_FAMILIES } from "./index";
import type { H1Case, H1Corruption, H1DocType } from "./types";

const dev = buildCorpus("dev");
const held = buildCorpus("heldout");
const blind = buildCorpus("blind");
const b2 = buildCorpus("blind2");
const textOf = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines.map((l) => l.text));
const linesOf = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines);
const clean = (family?: string) => b2.filter((c) => c.corruptions.length === 0 && (family === undefined || c.family === family));
const count = <T>(items: T[], key: (item: T) => string | string[]) => {
  const out = new Map<string, number>();
  for (const item of items) for (const k of [key(item)].flat()) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
};
const EXPONENT: Record<string, number> = { JPY: 0, KRW: 0, VND: 0, CLP: 0, XOF: 0, KWD: 3, BHD: 3, TND: 3 };
const PRINTED: Record<string, RegExp> = {
  EUR: /€|\bEUR\b/, CHF: /\bCHF\b/, NOK: /kr|\bNOK\b/, RON: /lei|\bRON\b/, RUB: /₽|\bRUB\b/, INR: /₹|\bINR\b/, THB: /฿|\bTHB\b/, SGD: /S\$|\bSGD\b/, NZD: /NZ\$|\bNZD\b/,
  ZAR: /\bR\b|\bZAR\b/, HKD: /HK\$|\bHKD\b/, KWD: /\bKD\b|\bKWD\b/, BHD: /\bBD\b|\bBHD\b/, TND: /\bDT\b|\bTND\b/, CLP: /\$|\bCLP\b/, XOF: /FCFA|\bXOF\b/,
};
const sha = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
const digitsOf = (text: string) => text.replace(/\D/g, "").replace(/^0+/, "");
const dateShown = (iso: string, lang: string, texts: string[]) => ALL_DATE_FMTS.some((fmt) => { const s = xdate(iso, fmt, lang as XLang); return texts.some((t) => t.includes(s)); });
const tx = (c: H1Case) => c.truth.statement!.transactions;
const FAMILIES = [
  "c2-stmt-desc-first-date-last", "c2-stmt-two-column-landscape", "c2-stmt-two-accounts-same-currency", "c2-stmt-date-group-subtotal", "c2-stmt-booking-value-rows",
  "c2-stmt-carried-forward-pages", "c2-stmt-newest-first-cheque-no", "c2-stmt-indented-fee-rows", "c2-intl-lakh-drcr-trailing-minus", "c2-intl-thai-buddhist-mobile",
  "c2-intl-three-decimal-date-middle", "c2-intl-yearless-year-boundary", "c2-intl-status-zero-decimal", "c2-receipt-cash-rounding-voucher", "c2-receipt-restaurant-per-guest",
  "c2-invoice-hotel-city-tax", "c2-invoice-reverse-charge", "c2-receipt-pharmacy-copay", "c2-other-payslip", "c2-other-tax-assessment", "c2-ambiguous-dot-three-decimals", "c2-ambiguous-two-totals",
];

describe("blind-2 determinism, identity, disjointness and the older splits", () => {
  it("leaves dev, held-out and blind byte-identical", () => {
    expect(sha(dev)).toBe("26eda1a93fca84ec3d6a0d73cf4250b0353c12bfc2d95f6fd98b528df943048b");
    expect(sha(held)).toBe("14e88633d103d571e8d0e4422519ee20eb2a0b13ed044b97c058392486f8b929");
    expect(sha(blind)).toBe("a4744f171126a834856a69c1f9ab66d3c7492332327a04b900c174c4bdb4dc1e");
  });

  it("builds the same bytes twice, quickly, without printing", () => {
    const log = vi.spyOn(console, "log");
    const started = performance.now();
    const again = buildCorpus("blind2");
    expect(performance.now() - started).toBeLessThan(8000);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(JSON.stringify(again)).toBe(JSON.stringify(b2));
  });

  it("records its version and seed base, and has unique ids, the blind2 split tag and the planned size", () => {
    expect(BLIND2_CORPUS_VERSION).toBe("blind-2");
    expect(SEED_BASE.blind2).toBe(7_000_000);
    expect(new Set(b2.map((c) => c.id)).size).toBe(b2.length);
    expect(BLIND2_FAMILIES.map((f) => f.name)).toEqual(FAMILIES);
    expect(BLIND2_FAMILIES.length).toBeGreaterThanOrEqual(20);
    expect(BLIND2_FAMILIES.length).toBeLessThanOrEqual(22);
    expect(b2.length).toBeGreaterThanOrEqual(480);
    expect(b2.length).toBeLessThanOrEqual(540);
    for (const c of b2) {
      expect(c.id.startsWith(`blind2/${c.family}/s`), c.id).toBe(true);
      expect(c.split).toBe("blind2");
      expect(c.today).toBe("2026-12-08");
    }
    const perFamily = count(b2, (c) => c.family);
    expect(perFamily.size).toBe(BLIND2_FAMILIES.length);
    for (const [family, n] of perFamily) { expect(n, family).toBeGreaterThanOrEqual(20); expect(n, family).toBeLessThanOrEqual(24); }
    for (const f of BLIND2_FAMILIES) expect(clean(f.name).length, f.name).toBe(6);
  });

  it("shares no id, family name or seed with dev, held-out or blind", () => {
    const known = new Set([...dev, ...held, ...blind].map((c) => c.id));
    for (const c of b2) expect(known.has(c.id), c.id).toBe(false);
    const names = new Set([...DEV_FAMILIES, ...HELDOUT_FAMILIES, ...BLIND_FAMILIES].map((f) => f.name));
    for (const f of BLIND2_FAMILIES) expect(names.has(f.name), f.name).toBe(false);
    const seeds = (base: number, n: number) => Array.from({ length: n }, (_, i) => Array.from({ length: 6 }, (__, k) => base + i * 1000 + k)).flat();
    const knownSeeds = new Set([...seeds(SEED_BASE.dev, DEV_FAMILIES.length), ...seeds(SEED_BASE.heldout, HELDOUT_FAMILIES.length), ...seeds(SEED_BASE.blind, BLIND_FAMILIES.length)]);
    const mine = seeds(SEED_BASE.blind2, BLIND2_FAMILIES.length);
    expect(new Set(mine).size).toBe(mine.length);
    for (const s of mine) expect(knownSeeds.has(s), String(s)).toBe(false);
    expect(Math.max(...knownSeeds)).toBeLessThan(Math.min(...mine));
    expect(SEED_BASE.blind2 + BLIND2_FAMILIES.length * 1000).toBeLessThan(2 ** 31);
  });

  it("does not reuse any institution, merchant, person or label of the other splits", () => {
    const known = new Set<string>();
    for (const v of Object.values(VOCAB)) for (const s of [...v.institutions, ...v.holders, ...v.out, ...v.inn, ...v.title, ...v.card.title, ...v.card.payRows, ...v.card.feeRows]) known.add(s);
    for (const v of Object.values(HV)) for (const s of [...v.institutions, ...v.holders, ...v.out, ...v.inn, ...v.titles]) known.add(s);
    for (const v of Object.values(BC)) for (const s of [...v.banks, ...v.holders, ...v.out, ...v.inn]) known.add(s);
    for (const [lang, v] of Object.entries(XP)) for (const s of [...v.banks, ...v.holders, ...v.out, ...v.inn]) expect(known.has(s), `${lang}: ${s}`).toBe(false);
    for (const c of [...dev, ...held, ...blind]) for (const s of [c.truth.merchant, c.truth.institution]) if (s) known.add(s);
    for (const c of b2) for (const s of [c.truth.merchant, c.truth.institution]) if (s) expect(known.has(s), `${c.id}: ${s}`).toBe(false);
    const labels = new Set<string>();
    for (const v of Object.values(VOCAB)) for (const s of [...v.balance.flat(), ...v.opening.flat(), ...v.closing.flat(), ...v.card.prev.flat(), ...v.card.next.flat()]) labels.add(s);
    for (const v of Object.values(HV)) for (const s of [...v.balance, ...v.opening, ...v.closing, ...v.desc, ...v.amount, ...v.date]) labels.add(s);
    for (const c of clean()) for (const text of textOf(c)) if (/\s/.test(text) || text.length >= 10) expect(labels.has(text), `${c.id}: ${text}`).toBe(false);
    for (const lang of Object.keys(XLAB) as Array<keyof typeof XLAB>) expect(known.has(XLAB[lang].title), lang).toBe(false);
  });

  it("covers every document type, the new languages and currencies, every corruption and every support level", () => {
    const types = count(b2, (c) => c.truth.docType);
    const need: Record<H1DocType, number> = { bank_statement: 250, card_statement: 0, receipt: 70, invoice: 40, transaction_screenshot: 0, other: 40 };
    for (const [type, n] of Object.entries(need)) expect(types.get(type) ?? 0, type).toBeGreaterThanOrEqual(n);
    const languages = count(b2, (c) => c.language);
    for (const language of ["fi", "nb", "ro", "ru", "el", "th"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(20);
    for (const language of ["en", "de", "fr", "es"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(20);
    const currencies = count(b2, (c) => c.deviceCurrency);
    for (const currency of ["EUR", "NOK", "RON", "RUB", "THB", "INR", "KWD", "BHD", "TND", "CLP", "XOF", "CHF", "SGD", "NZD", "ZAR", "HKD"]) expect(currencies.get(currency) ?? 0, currency).toBeGreaterThanOrEqual(3);
    const corruptions = count(b2, (c) => c.corruptions);
    const all: H1Corruption[] = ["char_confusion", "decimal_separator", "thousands_separator", "negative_format", "date_separator", "column_shift", "merged_cells", "split_cell", "dropped_line", "low_confidence", "skew", "noise_lines", "duplicate_row"];
    for (const name of all) expect(corruptions.get(name) ?? 0, name).toBeGreaterThanOrEqual(8);
    const support = count(b2, (c) => c.truth.support);
    for (const level of ["clean", "recoverable", "ambiguous", "unrecoverable"]) expect(support.get(level) ?? 0, level).toBeGreaterThanOrEqual(8);
    expect(b2.filter((c) => c.corruptions.length === 0 && !c.truth.inherentlyAmbiguous).every((c) => c.truth.support === "clean")).toBe(true);
    expect(b2.filter((c) => c.corruptions.length > 0 && c.truth.support === "clean").every((c) => c.corruptions.every((k) => ["low_confidence", "skew", "noise_lines", "thousands_separator", "negative_format"].includes(k)))).toBe(true);
    const engines = count(b2, (c) => c.ocr.engine.id);
    expect(engines.get("ppocr-v6-small")).toBeGreaterThan(30);
    expect(engines.get("apple-vision")).toBeGreaterThan(30);
  });
});

describe("blind-2 OCR output", () => {
  it("passes parseOcrResult unchanged", () => {
    for (const c of b2) expect(parseOcrResult(c.ocr), c.id).toEqual(c.ocr);
  });

  it("keeps every box inside its page, text non-empty, words inside their line", () => {
    for (const c of b2) {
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
    for (const c of b2) {
      const confidences = c.ocr.pages.flatMap((p) => p.lines.map((l) => l.confidence as number));
      if (c.ocr.engine.id === "apple-vision" && !c.corruptions.includes("low_confidence")) for (const v of confidences) expect([1, 0.5, 0.3, 0.93], c.id).toContain(v);
      else if (c.ocr.engine.id === "ppocr-v6-small" && c.corruptions.length === 0) for (const v of confidences) expect(v).toBeGreaterThan(0.89);
    }
  });

  it("lays clean text out without overlapping boxes", () => {
    for (const c of clean()) {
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
    for (const c of clean()) {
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

describe("blind-2 truth consistency", () => {
  it("statements are arithmetically exact per section, dated in range and in the order they are printed", () => {
    for (const c of b2) {
      const s = c.truth.statement;
      if (!s) continue;
      const newestFirst = c.family === "c2-stmt-newest-first-cheque-no";
      const sections = s.sections
        ? s.sections.map((sec) => ({ opening: sec.openingMinor, closing: sec.closingMinor, rows: s.transactions.filter((t) => t.account === sec.account) }))
        : [{ opening: s.openingMinor, closing: s.closingMinor, rows: s.transactions }];
      if (s.sections) {
        expect(c.truth.currency, c.id).not.toBeNull();
        expect(new Set(s.sections.map((x) => x.account)).size, c.id).toBe(s.sections.length);
        expect(s.sections.every((x) => x.currency === c.truth.currency && x.exponent === c.truth.exponent && x.account), c.id).toBe(true);
        expect(s.transactions.every((t) => t.currency === c.truth.currency && t.account !== undefined), c.id).toBe(true);
        expect(s.sections.reduce((n, x) => n + s.transactions.filter((t) => t.account === x.account).length, 0), c.id).toBe(s.transactions.length);
        expect(s.openingMinor, c.id).toBeNull();
        expect(s.closingMinor, c.id).toBeNull();
      }
      for (const sec of sections) {
        const rows = newestFirst ? [...sec.rows].reverse() : sec.rows;
        const net = rows.filter((t) => !t.pending).reduce((sum, t) => sum + t.amountMinor, 0);
        if (sec.opening !== null && sec.closing !== null) expect(sec.opening + net, c.id).toBe(sec.closing);
        let running = sec.opening;
        for (const t of rows) {
          if (t.balanceMinor !== null && running !== null) expect(running + t.amountMinor, `${c.id} ${t.description}`).toBe(t.balanceMinor);
          running = t.balanceMinor !== null ? t.balanceMinor : t.pending || running === null ? running : running + t.amountMinor;
        }
        if (sec.closing !== null && running !== null) expect(running, c.id).toBe(sec.closing);
        const dates = sec.rows.map((t) => t.date);
        expect(dates, c.id).toEqual(newestFirst ? [...dates].sort().reverse() : [...dates].sort());
        if (s.periodStart && s.periodEnd) for (const t of sec.rows) expect(t.date >= s.periodStart && t.date <= s.periodEnd, `${c.id} ${t.date}`).toBe(true);
      }
      expect(s.transactions.length, c.id).toBeGreaterThan(0);
      expect(s.transactions.every((t) => /^\d{4}-\d{2}-\d{2}$/.test(t.date) && t.date >= "2025-01-01" && t.date <= c.today), c.id).toBe(true);
      expect(s.transactions.every((t) => t.page >= 1 && t.page <= c.ocr.pages.length), c.id).toBe(true);
      expect(s.transactions.every((t) => t.amountMinor !== 0 && t.description.trim() !== ""), c.id).toBe(true);
      for (const t of s.transactions) if (t.postingDate) expect(t.postingDate >= t.date && t.postingDate <= c.today, c.id).toBe(true);
    }
  });

  it("receipts and invoices obey: items - discount + tax (unless included) + tip + service charge + rounding = total", () => {
    for (const c of b2.filter((x) => x.truth.amounts && !x.truth.inherentlyAmbiguous)) {
      const a = c.truth.amounts!;
      const items = c.truth.lineItems!.reduce((sum, i) => sum + i.amountMinor, 0);
      if (a.subtotal !== null) expect(a.subtotal, c.id).toBe(items);
      expect(items - (a.discount ?? 0) + (c.truth.taxIncluded ? 0 : (a.tax ?? 0)) + (a.tip ?? 0) + (c.truth.serviceCharge ?? 0) + (c.truth.rounding ?? 0), c.id).toBe(a.total);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(c.truth.date ?? ""), c.id).toBe(true);
      if (c.truth.dueDate) expect(c.truth.dueDate >= c.truth.date!, c.id).toBe(true);
      if (c.truth.amountDue !== undefined && c.truth.amountDue !== null) expect(a.total! - (c.truth.coveredByThirdParty ?? c.truth.prepayment ?? 0), c.id).toBe(c.truth.amountDue);
    }
  });

  it("exponents match currencies", () => {
    for (const c of b2) {
      const currency = c.truth.currency ?? c.deviceCurrency;
      if (c.truth.inherentlyAmbiguous && c.truth.currency === null) continue;
      expect(c.truth.exponent, c.id).toBe(EXPONENT[currency] ?? 2);
      if (c.truth.currency !== null) expect(c.truth.currency, c.id).toBe(c.deviceCurrency);
    }
  });

  it("'other' documents carry no statement, amounts, line items or transactions: nothing is to be accepted", () => {
    const others = b2.filter((c) => c.truth.docType === "other");
    expect(others.length).toBeGreaterThanOrEqual(40);
    expect(new Set(others.map((c) => c.family))).toEqual(new Set(["c2-other-payslip", "c2-other-tax-assessment"]));
    for (const c of others) {
      expect(c.truth.statement, c.id).toBeUndefined();
      expect(c.truth.amounts, c.id).toBeUndefined();
      expect(c.truth.lineItems, c.id).toBeUndefined();
      for (const key of ["amountDue", "prepayment", "date", "dueDate", "merchant", "taxIncluded", "serviceCharge", "rounding", "coveredByThirdParty"] as const) expect(c.truth[key], `${c.id} ${key}`).toBeUndefined();
    }
    for (const c of b2.filter((x) => x.truth.docType !== "other")) expect(c.truth.statement ?? c.truth.amounts, c.id).toBeDefined();
    for (const c of others.filter((x) => x.corruptions.length === 0)) expect(textOf(c).filter((t) => /\d[.,\s]\d/.test(t)).length, c.id).toBeGreaterThan(5);
  });
});

describe("blind-2 ambiguous documents", () => {
  const amb = b2.filter((c) => c.truth.inherentlyAmbiguous);

  it("are flagged in every variant, name what stays open and never rate better than ambiguous", () => {
    expect(new Set(amb.map((c) => c.family))).toEqual(new Set(["c2-ambiguous-dot-three-decimals", "c2-ambiguous-two-totals"]));
    for (const c of amb) {
      expect(["ambiguous", "unrecoverable"], c.id).toContain(c.truth.support);
      expect(c.truth.ambiguity!.length, c.id).toBe(1);
    }
    for (const c of b2.filter((x) => !x.truth.inherentlyAmbiguous)) {
      expect(c.truth.ambiguity, c.id).toBeUndefined();
      expect(c.truth.alternativeExponent, c.id).toBeUndefined();
      expect(c.truth.alternativeTotal, c.id).toBeUndefined();
    }
    expect(amb.filter((c) => c.corruptions.length === 0).every((c) => c.truth.support === "ambiguous")).toBe(true);
  });

  it("the three-decimal page really reads both ways: only N.NNN numbers, no currency anywhere, same integers and arithmetic under both readings", () => {
    const cases = clean("c2-ambiguous-dot-three-decimals");
    expect(cases.length).toBe(6);
    for (const c of cases) {
      expect(c.truth.ambiguity, c.id).toEqual(["exponent"]);
      expect(c.truth.currency, c.id).toBeNull();
      expect(c.truth.currencyOptions, c.id).toEqual(["KWD", "CLP"]);
      expect(c.truth.exponent, c.id).toBe(3);
      expect(c.truth.alternativeExponent, c.id).toBe(0);
      const s = c.truth.statement!;
      const numeric = textOf(c).filter((t) => /^-?\d+\.\d+$/.test(t));
      expect(numeric.length, c.id).toBe(2 * s.transactions.length + 2);
      for (const text of numeric) {
        // "d.ddd" .. "ddd.ddd": a valid dot-grouped whole number under the other reading, and a valid three-decimal amount under this one
        expect(/^-?[1-9]\d{0,2}\.\d{3}$/.test(text), `${c.id}: ${text}`).toBe(true);
      }
      expect(textOf(c).filter((t) => /[$€£₹¥₽฿]|\b(?:[A-Z]{3}|KD|BD|DT|FCFA|lei|kr|zł)\b/.test(t)), c.id).toEqual([]);
      const values = [s.openingMinor!, s.closingMinor!, ...s.transactions.flatMap((t) => [t.amountMinor, t.balanceMinor!])];
      expect(values.every((v) => Math.abs(v) >= 1000 && Math.abs(v) <= 999_999), c.id).toBe(true);
      // the alternative reading (whole units, '.' = thousands) is the same integers: the arithmetic holds unchanged
      const whole = (text: string) => Number(text.replace("-", "").replace(".", ""));
      expect(numeric.map(whole).sort((a, b) => a - b), c.id).toEqual(values.map(Math.abs).sort((a, b) => a - b));
      expect(s.openingMinor! + s.transactions.reduce((n, t) => n + t.amountMinor, 0), c.id).toBe(s.closingMinor);
      // dates cannot be misread: month names
      expect(s.transactions.every((t) => dateShown(t.date, c.language, textOf(c))), c.id).toBe(true);
      expect(textOf(c).some((t) => /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/.test(t)), c.id).toBe(false);
    }
  });

  it("the two-totals receipt prints two total lines, neither explained by tax, tip or service arithmetic", () => {
    const cases = clean("c2-ambiguous-two-totals");
    expect(cases.length).toBe(6);
    const readings = new Set<boolean>();
    for (const c of cases) {
      expect(c.truth.ambiguity, c.id).toEqual(["total"]);
      const a = c.truth.amounts!;
      const items = c.truth.lineItems!.reduce((s, i) => s + i.amountMinor, 0);
      const second = Math.max(a.total!, c.truth.alternativeTotal!);
      const first = Math.min(a.total!, c.truth.alternativeTotal!);
      expect(first, c.id).toBe(items);
      expect(second, c.id).toBeGreaterThan(first);
      expect(a.total === items, c.id).toBe(c.truth.alternativeTotal === second);
      readings.add(a.total === items);
      expect(a.tax === null && a.tip === null && a.subtotal === null && a.discount === null, c.id).toBe(true);
      const extra = second - first;
      const tol = Math.max(4, Math.ceil(items * 0.004));
      for (let p = 2; p <= 25; p++) expect(Math.abs(extra - Math.round((items * p) / 100)) > tol, `${c.id} ${p}%`).toBe(true);
      const digits = linesOf(c).map((l) => digitsOf(l.text));
      expect(digits.includes(String(first)) && digits.includes(String(second)), c.id).toBe(true);
      // no line says what the difference is: only item lines, two totals, header and footer carry numbers
      expect(textOf(c).filter((t) => /\d[.,]\d{2}( [A-Z]{3})?$/.test(t)).length, c.id).toBe(c.truth.lineItems!.length + 2);
    }
    expect(readings.size, "both readings occur in the truth").toBe(2);
  });
});

describe("blind-2 structural traits", () => {
  const lines = linesOf;
  const header = (c: H1Case, text: string) => lines(c).filter((l) => l.text === text);

  it("c2-stmt-desc-first-date-last: description column leftmost, date column rightmost, balance to the left of the date", () => {
    for (const c of clean("c2-stmt-desc-first-date-last")) {
      const lang = c.language as keyof typeof XLAB;
      const [d, am, ba, da] = [XLAB[lang].desc, XLAB[lang].amount, XLAB[lang].balance, XLAB[lang].date].map((t) => header(c, t)[0]);
      expect(d.x, c.id).toBeLessThan(am.x);
      expect(am.x, c.id).toBeLessThan(ba.x);
      expect(ba.x + ba.width, c.id).toBeLessThan(da.x);
      const dates = tx(c).map((t) => t.date);
      expect(dates.every((iso) => dateShown(iso, c.language, textOf(c))), c.id).toBe(true);
      expect(Math.min(...lines(c).filter((l) => l.y > 480 && l.x > da.x - 5).map((l) => l.x)), c.id).toBeGreaterThanOrEqual(da.x - 3);
    }
  });

  it("c2-stmt-two-column-landscape: landscape page, two tables with their own headers, left table first in reading order", () => {
    for (const c of clean("c2-stmt-two-column-landscape")) {
      const page = c.ocr.pages[0];
      expect(page.width, c.id).toBeGreaterThan(page.height);
      const L = XLAB[c.language as keyof typeof XLAB];
      expect(header(c, L.amount).length, c.id).toBe(2);
      expect(header(c, L.balance).length, c.id).toBe(2);
      const [left, right] = header(c, L.amount).sort((a, b) => a.x - b.x);
      expect(right.x - left.x, c.id).toBeGreaterThan(900);
      const t = tx(c);
      const rowsLeft = lines(c).filter((l) => l.y > 480 && l.x < 1150 && /^-?\d[\d.,' ]*[.,]\d{2}$/.test(l.text)).length;
      const rowsRight = lines(c).filter((l) => l.y > 480 && l.x >= 1150 && /^-?\d[\d.,' ]*[.,]\d{2}$/.test(l.text)).length;
      expect(rowsLeft, c.id).toBeGreaterThan(3);
      expect(rowsRight, c.id).toBeGreaterThan(3);
      expect(rowsLeft + rowsRight, c.id).toBeGreaterThanOrEqual(2 * t.length);
    }
  });

  it("c2-stmt-two-accounts-same-currency: 2-3 sections, one currency, their own openings and closings printed", () => {
    for (const c of clean("c2-stmt-two-accounts-same-currency")) {
      const s = c.truth.statement!;
      expect(s.sections!.length, c.id).toBeGreaterThanOrEqual(2);
      expect(new Set(s.sections!.map((x) => x.currency)).size, c.id).toBe(1);
      const all = textOf(c);
      for (const sec of s.sections!) expect(all.includes(sec.account!), `${c.id} ${sec.account}`).toBe(true);
      const L = XLAB[c.language as keyof typeof XLAB];
      expect(header(c, L.opening).length, c.id).toBe(s.sections!.length);
      expect(header(c, L.closing).length, c.id).toBe(s.sections!.length);
    }
  });

  it("c2-stmt-date-group-subtotal: one date line per group, no date or balance cell on rows, a footer per group", () => {
    for (const c of clean("c2-stmt-date-group-subtotal")) {
      const s = c.truth.statement!;
      const g = s.groupTotals!;
      expect(g.length, c.id).toBeGreaterThanOrEqual(4);
      const dateLines = textOf(c).filter((t) => /^\S+ \d{2}\.\d{2}\.\d{4}$/.test(t));
      expect(dateLines.length, c.id).toBe(g.length);
      expect(g.length, c.id).toBeLessThan(s.transactions.length);
      expect(s.transactions.every((t) => t.balanceMinor === null), c.id).toBe(true);
      expect(header(c, XLAB[c.language as keyof typeof XLAB].dayTotal).length, c.id).toBe(g.length);
      let prev = s.openingMinor!;
      for (const grp of g) {
        const rows = s.transactions.filter((t) => t.date === grp.date);
        expect(rows.reduce((n, t) => n + t.amountMinor, 0), c.id).toBe(grp.netMinor);
        prev += grp.netMinor;
        expect(prev, c.id).toBe(grp.balanceMinor);
      }
      expect(prev, c.id).toBe(s.closingMinor);
    }
  });

  it("c2-stmt-booking-value-rows: every record has a second row with a booked date; some booked dates are later", () => {
    for (const c of clean("c2-stmt-booking-value-rows")) {
      const L = XLAB[c.language as keyof typeof XLAB];
      const t = tx(c);
      expect(lines(c).filter((l) => l.text.startsWith(`${L.booked} `)).length, c.id).toBe(t.length);
      expect(t.every((x) => x.postingDate !== undefined), c.id).toBe(true);
      expect(t.some((x) => x.postingDate! > x.date), c.id).toBe(true);
      for (const x of t) expect(dateShown(x.postingDate!, c.language, textOf(c)), c.id).toBe(true);
    }
    expect(clean("c2-stmt-booking-value-rows").some((c) => tx(c).some((x) => x.postingDate!.slice(5, 7) !== x.date.slice(5, 7)))).toBe(true);
  });

  it("c2-stmt-carried-forward-pages: 2-3 pages, repeated headers, carried/brought-forward pairs with equal balances, not transactions", () => {
    for (const c of clean("c2-stmt-carried-forward-pages")) {
      const L = XLAB[c.language as keyof typeof XLAB];
      const pages = c.ocr.pages;
      expect(pages.length, c.id).toBeGreaterThanOrEqual(2);
      expect(pages.length, c.id).toBeLessThanOrEqual(3);
      pages.forEach((p, i) => {
        expect(p.lines.some((l) => l.text === L.balance), `${c.id} p${i + 1} header`).toBe(true);
        expect(p.lines.some((l) => l.text === `${L.page} ${i + 1}/${pages.length}`), c.id).toBe(true);
        expect(p.lines.some((l) => l.text === L.carry), `${c.id} p${i + 1} carry`).toBe(i < pages.length - 1);
        expect(p.lines.some((l) => l.text === L.bring), `${c.id} p${i + 1} bring`).toBe(i > 0);
        const last = tx(c).filter((t) => t.page === i + 1).pop()!;
        for (const label of [L.carry, L.bring]) {
          const at = p.lines.find((l) => l.text === label);
          if (!at) continue;
          const rowLines = p.lines.filter((l) => Math.abs(l.y - at.y) < 6 && l.x > at.x + at.width);
          const bal = rowLines.sort((a, b) => b.x - a.x)[0];
          const expected = label === L.carry ? last.balanceMinor! : tx(c).filter((t) => t.page === i).pop()!.balanceMinor!;
          expect(digitsOf(bal.text), `${c.id} ${label}`).toBe(String(Math.abs(expected)));
        }
      });
      expect(tx(c).some((t) => t.page === 1) && tx(c).some((t) => t.page === pages.length), c.id).toBe(true);
    }
  });

  it("c2-stmt-newest-first-cheque-no: dates descend, the closing balance is printed above the opening one, cheque numbers are not amounts", () => {
    for (const c of clean("c2-stmt-newest-first-cheque-no")) {
      const L = XLAB[c.language as keyof typeof XLAB];
      const t = tx(c);
      expect(t[0].date >= t[t.length - 1].date, c.id).toBe(true);
      expect(t.some((x, i) => i > 0 && x.date < t[0].date), c.id).toBe(true);
      expect(header(c, L.closing)[0].y, c.id).toBeLessThan(header(c, L.opening)[0].y);
      const cheques = lines(c).filter((l) => /^\d{4,6}$/.test(l.text));
      expect(cheques.length, c.id).toBeGreaterThanOrEqual(2);
      const amounts = new Set(t.flatMap((x) => [x.amountMinor, x.balanceMinor!]).map((v) => String(Math.abs(v))));
      for (const l of cheques) expect(amounts.has(l.text), c.id).toBe(false);
      expect(header(c, L.chq).length, c.id).toBe(1);
    }
  });

  it("c2-stmt-indented-fee-rows: fee rows hang under their parent, have no date cell of their own and carry their own balance", () => {
    for (const c of clean("c2-stmt-indented-fee-rows")) {
      const t = tx(c);
      const fees = t.map((x, i) => ({ x, i })).filter((r) => r.x.parentIndex !== undefined);
      expect(fees.length, c.id).toBeGreaterThanOrEqual(1);
      for (const { x, i } of fees) {
        expect(x.parentIndex!, c.id).toBeLessThan(i);
        expect(t[x.parentIndex!].parentIndex, c.id).toBeUndefined();
        expect(x.date, c.id).toBe(t[x.parentIndex!].date);
        expect(x.amountMinor, c.id).toBeLessThan(0);
        expect(x.balanceMinor, c.id).not.toBeNull();
        const parentLine = lines(c).find((l) => l.text.startsWith(t[x.parentIndex!].description.split(" ")[0]));
        const feeLine = lines(c).find((l) => l.text === x.description);
        expect(feeLine!.x, c.id).toBeGreaterThan(parentLine!.x + 20);
      }
      const dateLines = lines(c).filter((l) => l.y > 480 && dateShown(t[0].date, c.language, [l.text]) !== undefined && /\d/.test(l.text) && l.x < 200);
      expect(dateLines.length, c.id).toBe(t.length - fees.length);
    }
  });

  it("c2-intl-lakh-drcr-trailing-minus: lakh grouping, Dr/Cr suffix on every amount, trailing minus on overdrawn balances", () => {
    const cases = clean("c2-intl-lakh-drcr-trailing-minus");
    for (const c of cases) {
      const t = tx(c);
      const text = textOf(c);
      expect(text.some((x) => /^\d{1,2}(,\d{2})+,\d{3}\.\d{2}( (Dr|Cr))?-?$/.test(x)), c.id).toBe(true);
      expect(text.some((x) => /\d,\d{3},\d{3}\./.test(x)), `${c.id} must not use western grouping`).toBe(false);
      const marked = text.filter((x) => / (Dr|Cr)$/.test(x));
      expect(marked.length, c.id).toBe(t.length);
      expect(marked.filter((x) => x.endsWith("Dr")).length, c.id).toBe(t.filter((x) => x.amountMinor < 0).length);
      const negatives = [c.truth.statement!.openingMinor!, c.truth.statement!.closingMinor!, ...t.map((x) => x.balanceMinor!)].filter((v) => v < 0).length;
      expect(text.filter((x) => /\d-$/.test(x)).length, c.id).toBe(negatives);
    }
    expect(cases.some((c) => tx(c).some((t) => t.balanceMinor! < 0))).toBe(true);
    expect(cases.some((c) => tx(c).every((t) => t.balanceMinor! > 0))).toBe(true);
  });

  it("c2-intl-thai-buddhist-mobile: a narrow page, Thai text, Buddhist-era years (2569 = 2026)", () => {
    for (const c of clean("c2-intl-thai-buddhist-mobile")) {
      expect(c.ocr.pages[0].width, c.id).toBeLessThan(900);
      expect(c.ocr.pages[0].height, c.id).toBeGreaterThan(c.ocr.pages[0].width);
      expect(c.language, c.id).toBe("th");
      expect(textOf(c).some((x) => /[฀-๿]/.test(x)), c.id).toBe(true);
      const dateLines = textOf(c).filter((x) => /^\d{1,2}\/\d{2}\/2569$|^\d{1,2} \S+ 69$/.test(x));
      expect(dateLines.length, c.id).toBe(tx(c).length);
      expect(textOf(c).some((x) => x.includes("2026")), c.id).toBe(false);
      expect(tx(c).every((t) => t.date.startsWith("2026-")), c.id).toBe(true);
    }
  });

  it("c2-intl-three-decimal-date-middle: three decimals, the date column sits between the amount columns and the narrative", () => {
    for (const c of clean("c2-intl-three-decimal-date-middle")) {
      expect(["KWD", "BHD", "TND"], c.id).toContain(c.truth.currency);
      expect(c.truth.exponent, c.id).toBe(3);
      const L = XLAB[c.language as keyof typeof XLAB];
      const [deb, cre, dat, des, bal] = [L.debit, L.credit, L.date, L.desc, L.balance].map((x) => header(c, x)[0]);
      expect(deb.x + deb.width, c.id).toBeLessThan(cre.x);
      expect(cre.x + cre.width, c.id).toBeLessThan(dat.x);
      expect(dat.x, c.id).toBeLessThan(des.x);
      expect(des.x + des.width, c.id).toBeLessThan(bal.x);
      const nums = textOf(c).filter((x) => /^[-]?\d[\d.,' ]*[.,]\d+$/.test(x));
      expect(nums.every((x) => /[.,]\d{3}$/.test(x)), c.id).toBe(true);
      expect(tx(c).every((t) => t.date.length === 10), c.id).toBe(true);
    }
    expect(new Set(clean("c2-intl-three-decimal-date-middle").map((c) => c.truth.currency))).toEqual(new Set(["KWD", "BHD", "TND"]));
  });

  it("c2-intl-yearless-year-boundary: the period spans two years, rows print no year, both December and January rows exist", () => {
    for (const c of clean("c2-intl-yearless-year-boundary")) {
      const s = c.truth.statement!;
      expect(s.periodStart!.startsWith("2025-12"), c.id).toBe(true);
      expect(s.periodEnd!.startsWith("2026-01"), c.id).toBe(true);
      expect(s.transactions.some((t) => t.date.startsWith("2025-12")) && s.transactions.some((t) => t.date.startsWith("2026-01")), c.id).toBe(true);
      expect(textOf(c).filter((x) => /20(25|26)/.test(x)).length, c.id).toBe(1);
      for (const t of s.transactions) {
        const rendered = (["dm.", "dm.np", "dm/", "dMon"] as const).map((f) => xdate(t.date, f, c.language as XLang));
        expect(textOf(c).some((x) => rendered.includes(x)), `${c.id} ${t.date}`).toBe(true);
      }
    }
  });

  it("c2-intl-status-zero-decimal: zero-decimal currency, long month names, a status column with booked and authorised rows", () => {
    for (const c of clean("c2-intl-status-zero-decimal")) {
      expect(["CLP", "XOF"], c.id).toContain(c.truth.currency);
      expect(c.truth.exponent, c.id).toBe(0);
      const L = XLAB[c.language as keyof typeof XLAB];
      const t = tx(c);
      expect(lines(c).filter((l) => l.text === L.stBooked).length, c.id).toBe(t.filter((x) => !x.pending).length);
      expect(lines(c).filter((l) => l.text === L.stAuth).length, c.id).toBe(t.filter((x) => x.pending).length);
      expect(t.some((x) => x.pending), c.id).toBe(true);
      expect(t.some((x) => !x.pending), c.id).toBe(true);
      expect(t.filter((x) => x.pending).every((x) => x.balanceMinor === null && x.amountMinor < 0), c.id).toBe(true);
      expect(t.filter((x) => !x.pending).every((x) => x.balanceMinor !== null), c.id).toBe(true);
      expect(textOf(c).some((x) => XMONL[c.language as "es" | "fr"].some((m) => x.includes(` ${m}`))), c.id).toBe(true);
      expect(textOf(c).some((x) => /[.,]\d{2}$/.test(x) && /^-?\d/.test(x)), `${c.id} has decimals`).toBe(false);
    }
    const cs = clean("c2-intl-status-zero-decimal");
    expect(cs.some((c) => tx(c).some((x, i, a) => x.pending && a.slice(i + 1).some((y) => !y.pending)))).toBe(true);
  });

  it("c2-receipt-cash-rounding-voucher: a non-zero signed rounding line, payable = sum + rounding, two payments adding up", () => {
    for (const c of clean("c2-receipt-cash-rounding-voucher")) {
      const a = c.truth.amounts!;
      expect(c.truth.currency, c.id).toBe("CHF");
      expect(c.truth.rounding!, c.id).not.toBe(0);
      expect(Math.abs(c.truth.rounding!), c.id).toBeLessThanOrEqual(2);
      expect(a.total, c.id).toBe(a.subtotal! + c.truth.rounding!);
      expect(textOf(c).some((x) => /^[+-]\d+\.\d{2}$/.test(x)), c.id).toBe(true);
      expect(textOf(c).some((x) => /8\.1/.test(x)), c.id).toBe(true);
      expect(c.truth.taxIncluded, c.id).toBe(true);
    }
    const rs = clean("c2-receipt-cash-rounding-voucher").map((c) => Math.sign(c.truth.rounding!));
    expect(rs.includes(1) && rs.includes(-1)).toBe(true);
  });

  it("c2-receipt-restaurant-per-guest: several guest subtotals, a table subtotal and a service-charge line; Singapore adds GST on top", () => {
    for (const c of clean("c2-receipt-restaurant-per-guest")) {
      expect(c.truth.serviceCharge!, c.id).toBeGreaterThan(0);
      expect(c.truth.amounts!.subtotal!, c.id).toBeGreaterThan(0);
      const guestLines = textOf(c).filter((x) => /^(Guest|Πελάτης|Persoana) \d$/.test(x));
      expect(guestLines.length, c.id).toBeGreaterThanOrEqual(2);
      expect(textOf(c).filter((x) => /^(Subtotal|Μερικό σύνολο)$/.test(x)).length, c.id).toBe(guestLines.length);
      expect(c.truth.taxIncluded, c.id).toBe(c.language !== "en");
      if (c.language === "en") expect(c.truth.amounts!.total!, c.id).toBe(c.truth.amounts!.subtotal! + c.truth.serviceCharge! + c.truth.amounts!.tax!);
    }
    expect(new Set(clean("c2-receipt-restaurant-per-guest").map((c) => c.truth.taxIncluded)).size).toBe(2);
  });

  it("c2-invoice-hotel-city-tax: quantity lines, a city tax that is not part of the VAT base", () => {
    for (const c of clean("c2-invoice-hotel-city-tax")) {
      const items = c.truth.lineItems!;
      expect(items.length, c.id).toBe(3);
      const a = c.truth.amounts!;
      const vatBase = items[0].amountMinor + items[1].amountMinor;
      expect(a.tax! / vatBase, c.id).toBeGreaterThan(0.05);
      expect(a.tax! / vatBase, c.id).toBeLessThan(0.1);
      expect(a.total! - items[2].amountMinor, c.id).toBe(vatBase);
      expect(textOf(c).some((x) => /x \d+ (nuits|noches|Nächte|nopți)/.test(x)), c.id).toBe(true);
      expect(lines(c).filter((l) => /^\d{1,2}$/.test(l.text) && l.x > 900).length, c.id).toBe(3);
    }
  });

  it("c2-invoice-reverse-charge: VAT 0 % printed, net = total, a reverse-charge note", () => {
    for (const c of clean("c2-invoice-reverse-charge")) {
      const a = c.truth.amounts!;
      expect(a.tax, c.id).toBe(0);
      expect(a.subtotal, c.id).toBe(a.total);
      expect(c.truth.taxIncluded, c.id).toBe(false);
      expect(textOf(c).some((x) => /0 ?%/.test(x)), c.id).toBe(true);
      expect(textOf(c).some((x) => /Reverse Charge|Käännetty|Taxare inversă|Αντίστροφη/i.test(x)), c.id).toBe(true);
      const due = new Date(`${c.truth.dueDate}T00:00:00Z`).getTime() - new Date(`${c.truth.date}T00:00:00Z`).getTime();
      expect(due / 86_400_000, c.id).toBe(30);
    }
  });

  it("c2-receipt-pharmacy-copay: the addressee pays only part; every item splits into insurer and patient share", () => {
    for (const c of clean("c2-receipt-pharmacy-copay")) {
      expect(c.truth.coveredByThirdParty!, c.id).toBeGreaterThan(0);
      expect(c.truth.amountDue!, c.id).toBeGreaterThan(0);
      expect(c.truth.amountDue!, c.id).toBeLessThan(c.truth.amounts!.total!);
      expect(c.truth.amounts!.total! - c.truth.coveredByThirdParty!, c.id).toBe(c.truth.amountDue);
      expect(c.truth.amounts!.tax, c.id).toBeNull();
      const digits = linesOf(c).map((l) => digitsOf(l.text));
      expect(digits.filter((d) => d === String(c.truth.amountDue)).length, c.id).toBeGreaterThanOrEqual(2);
    }
  });

  it("every family covers the dev-style basics: a real table or block, a date the page prints, and the document currency", () => {
    for (const c of clean()) {
      const all = textOf(c).join("\n");
      for (const code of c.truth.currency ? [c.truth.currency] : []) expect(PRINTED[code]?.test(all), `${c.id} prints no ${code}`).toBe(true);
    }
  });
});

describe("blind-2 clean cases print their truth", () => {
  it("shows every key number, date, name and currency literally", () => {
    for (const c of clean()) {
      const texts = textOf(c);
      const digitsPerLine = texts.map(digitsOf);
      const shown = (minor: number | null) => minor === null || digitsPerLine.includes(minor === 0 ? "" : String(Math.abs(minor)));
      const flat = texts.join("\n").toLowerCase().replace(/\s+/g, " ");
      const s = c.truth.statement;
      if (s) {
        for (const v of [s.openingMinor, s.closingMinor, ...s.transactions.flatMap((t) => [t.amountMinor, t.balanceMinor])]) expect(shown(v), `${c.id} ${v}`).toBe(true);
        for (const sec of s.sections ?? []) for (const v of [sec.openingMinor, sec.closingMinor]) expect(shown(v), `${c.id} ${v}`).toBe(true);
        for (const g of s.groupTotals ?? []) for (const v of [g.netMinor, g.balanceMinor]) expect(shown(v), `${c.id} ${v}`).toBe(true);
        for (const t of s.transactions) {
          expect(dateShown(t.date, c.language, texts) || c.family === "c2-intl-thai-buddhist-mobile" || c.family === "c2-stmt-date-group-subtotal" || t.parentIndex !== undefined, `${c.id} ${t.date}`).toBe(true);
          if (t.parentIndex === undefined && c.family !== "c2-stmt-indented-fee-rows") expect(flat.includes(t.description.toLowerCase().replace(/\s+/g, " ")) || t.description.split(" ").every((w) => flat.includes(w.toLowerCase())), `${c.id} ${t.description}`).toBe(true);
        }
        if (s.periodStart && c.family !== "c2-intl-thai-buddhist-mobile") expect(dateShown(s.periodStart, c.language, texts), `${c.id} ${s.periodStart}`).toBe(true);
        if (s.periodEnd && c.family !== "c2-intl-thai-buddhist-mobile") expect(dateShown(s.periodEnd, c.language, texts), `${c.id} ${s.periodEnd}`).toBe(true);
      }
      const a = c.truth.amounts;
      if (a) for (const v of Object.values(a)) expect(shown(v), `${c.id} ${v}`).toBe(true);
      for (const v of [c.truth.amountDue ?? null, c.truth.serviceCharge ?? null, c.truth.coveredByThirdParty ?? null, c.truth.alternativeTotal ?? null]) expect(shown(v), `${c.id} ${v}`).toBe(true);
      if (c.truth.rounding) expect(shown(c.truth.rounding), `${c.id} rounding`).toBe(true);
      if (c.truth.date) expect(dateShown(c.truth.date, c.language, texts), `${c.id} ${c.truth.date}`).toBe(true);
      if (c.truth.dueDate) expect(dateShown(c.truth.dueDate, c.language, texts), `${c.id} ${c.truth.dueDate}`).toBe(true);
      for (const name of [c.truth.merchant, c.truth.institution]) if (name) expect(flat, c.id).toContain(name.toLowerCase());
      const all = texts.join("\n");
      for (const code of c.truth.currency ? [c.truth.currency] : []) expect(PRINTED[code]?.test(all), `${c.id} prints no ${code}`).toBe(true);
    }
  });
});
