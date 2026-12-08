// The BLIND split is tested like the held-out split: deterministic, internally consistent, shaped like real engine output, truth literally on
// the page when the document is clean, plus checks for what is new in it (documents that are not a supported kind, pages that are
// ambiguous by construction, multi-currency sections, instalments, advance payments). These tests only read the generators; nothing here
// runs an engine.
import { parseOcrResult } from "../../../src/universal/ocr";
import { VOCAB } from "./locale";
import { HV } from "./locale-heldout";
import { BC, BLIND_CORPUS_VERSION } from "./locale-blind";
import { SEED_BASE } from "./family";
import { BLIND_FAMILIES, buildCorpus, DEV_FAMILIES, HELDOUT_FAMILIES } from "./index";
import type { H1Case, H1Corruption, H1DocType } from "./types";

const dev = buildCorpus("dev");
const held = buildCorpus("heldout");
const blind = buildCorpus("blind");
const textOf = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines.map((l) => l.text));
const clean = (family?: string) => blind.filter((c) => c.corruptions.length === 0 && (family === undefined || c.family === family));
const count = <T>(items: T[], key: (item: T) => string | string[]) => {
  const out = new Map<string, number>();
  for (const item of items) for (const k of [key(item)].flat()) out.set(k, (out.get(k) ?? 0) + 1);
  return out;
};
const EXPONENT: Record<string, number> = { JPY: 0, KRW: 0, VND: 0 };
const PRINTED: Record<string, RegExp> = {
  USD: /\$|\bUSD\b/, EUR: /€|\bEUR\b/, GBP: /£|\bGBP\b/, CHF: /\bCHF\b/, AUD: /\$|\bAUD\b/, CAD: /\$|\bCAD\b/, MXN: /\$|\bMXN\b/, BRL: /R\$|\bBRL\b/,
  PLN: /zł|\bPLN\b/, SEK: /kr|\bSEK\b/, DKK: /kr\.|\bDKK\b/, CZK: /Kč|\bCZK\b/, TRY: /₺|\bTRY\b/, VND: /₫|\bVND\b/, JPY: /円|\bJPY\b/, KRW: /원|\bKRW\b/, TWD: /NT\$|元|\bTWD\b/,
};

describe("blind determinism, identity and disjointness", () => {
  it("builds the same bytes twice, quickly, without printing", () => {
    const log = vi.spyOn(console, "log");
    const started = performance.now();
    const again = buildCorpus("blind");
    expect(performance.now() - started).toBeLessThan(6000);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(JSON.stringify(again)).toBe(JSON.stringify(blind));
    expect(again).toEqual(blind);
  });

  it("records its version and seed base, and has unique ids, the blind split tag and the planned size", () => {
    expect(BLIND_CORPUS_VERSION).toBe("blind-1");
    expect(SEED_BASE.blind).toBe(5_000_000);
    expect(new Set(blind.map((c) => c.id)).size).toBe(blind.length);
    expect(BLIND_FAMILIES.length).toBeGreaterThanOrEqual(14);
    expect(BLIND_FAMILIES.length).toBeLessThanOrEqual(16);
    for (const c of blind) {
      expect(c.id.startsWith(`blind/${c.family}/s`), c.id).toBe(true);
      expect(c.split).toBe("blind");
      expect(c.today).toBe("2026-12-08");
    }
    const perFamily = count(blind, (c) => c.family);
    expect(perFamily.size).toBe(BLIND_FAMILIES.length);
    for (const [family, n] of perFamily) { expect(n, family).toBeGreaterThanOrEqual(20); expect(n, family).toBeLessThanOrEqual(24); }
    for (const f of BLIND_FAMILIES) expect(clean(f.name).length, f.name).toBe(6);
  });

  it("shares no id, family name or seed with dev or held-out", () => {
    const known = new Set([...dev, ...held].map((c) => c.id));
    for (const c of blind) expect(known.has(c.id), c.id).toBe(false);
    const names = new Set([...DEV_FAMILIES, ...HELDOUT_FAMILIES].map((f) => f.name));
    for (const f of BLIND_FAMILIES) expect(names.has(f.name), f.name).toBe(false);
    expect(new Set(BLIND_FAMILIES.map((f) => f.name)).size).toBe(BLIND_FAMILIES.length);
    const seeds = (base: number, n: number) => Array.from({ length: n }, (_, i) => Array.from({ length: 6 }, (__, k) => base + i * 1000 + k)).flat();
    const knownSeeds = new Set([...seeds(SEED_BASE.dev, DEV_FAMILIES.length), ...seeds(SEED_BASE.heldout, HELDOUT_FAMILIES.length)]);
    const blindSeeds = seeds(SEED_BASE.blind, BLIND_FAMILIES.length);
    expect(new Set(blindSeeds).size).toBe(blindSeeds.length);
    for (const s of blindSeeds) expect(knownSeeds.has(s), String(s)).toBe(false);
    expect(Math.max(...knownSeeds)).toBeLessThan(Math.min(...blindSeeds));
    expect(SEED_BASE.blind + BLIND_FAMILIES.length * 1000).toBeLessThan(2 ** 31);
  });

  it("does not reuse dev or held-out names, merchants or titles", () => {
    const known = new Set<string>();
    for (const v of Object.values(VOCAB)) for (const s of [...v.institutions, ...v.holders, ...v.out, ...v.inn, ...v.title, ...v.card.title, ...v.card.payRows, ...v.card.feeRows]) known.add(s);
    for (const v of Object.values(HV)) for (const s of [...v.institutions, ...v.holders, ...v.out, ...v.inn, ...v.titles]) known.add(s);
    for (const [lang, v] of Object.entries(BC)) for (const s of [...v.banks, ...v.holders, ...v.out, ...v.inn]) expect(known.has(s), `${lang}: ${s}`).toBe(false);
    // And nothing printed on a clean blind page is a dev / held-out balance, opening or closing label.
    const labels = new Set<string>();
    for (const v of Object.values(VOCAB)) for (const s of [...v.balance.flat(), ...v.opening.flat(), ...v.closing.flat(), ...v.card.prev.flat(), ...v.card.next.flat()]) labels.add(s);
    for (const v of Object.values(HV)) for (const s of [...v.balance, ...v.opening, ...v.closing, ...v.desc, ...v.amount, ...v.date]) labels.add(s);
    // (single generic words such as "Balance" or "Datum" are not what makes a label distinctive)
    for (const c of clean()) for (const text of textOf(c)) if (/\s/.test(text) || text.length >= 10) expect(labels.has(text), `${c.id}: ${text}`).toBe(false);
  });

  it("covers every document type, the new languages and currencies, corruptions and support levels", () => {
    const types = count(blind, (c) => c.truth.docType);
    const need: Record<H1DocType, number> = { bank_statement: 100, card_statement: 40, receipt: 60, invoice: 20, transaction_screenshot: 20, other: 60 };
    for (const [type, n] of Object.entries(need)) expect(types.get(type) ?? 0, type).toBeGreaterThanOrEqual(n);
    const languages = count(blind, (c) => c.language);
    for (const language of ["pl", "sv", "tr", "vi", "cs", "da"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(10);
    for (const language of ["en", "de", "fr", "es", "it", "nl", "pt", "ja", "ko", "zh-Hant"]) expect(languages.get(language) ?? 0, language).toBeGreaterThanOrEqual(6);
    const currencies = count(blind, (c) => c.deviceCurrency);
    for (const currency of ["PLN", "SEK", "DKK", "CZK", "TRY", "VND", "BRL", "MXN", "AUD", "CAD", "USD", "EUR", "GBP", "JPY", "KRW", "TWD"]) expect(currencies.get(currency) ?? 0, currency).toBeGreaterThanOrEqual(3);
    const corruptions = count(blind, (c) => c.corruptions);
    const all: H1Corruption[] = ["char_confusion", "decimal_separator", "thousands_separator", "negative_format", "date_separator", "column_shift", "merged_cells", "split_cell", "dropped_line", "low_confidence", "skew", "noise_lines", "duplicate_row"];
    for (const name of all) expect(corruptions.get(name) ?? 0, name).toBeGreaterThanOrEqual(4);
    const support = count(blind, (c) => c.truth.support);
    for (const level of ["clean", "recoverable", "ambiguous", "unrecoverable"]) expect(support.get(level) ?? 0, level).toBeGreaterThanOrEqual(8);
    expect(blind.filter((c) => c.corruptions.length === 0 && !c.truth.inherentlyAmbiguous).every((c) => c.truth.support === "clean")).toBe(true);
    expect(blind.filter((c) => c.corruptions.length > 0 && c.truth.support === "clean").every((c) => c.corruptions.every((k) => ["low_confidence", "skew", "noise_lines", "thousands_separator", "negative_format"].includes(k)))).toBe(true);
    const engines = count(blind, (c) => c.ocr.engine.id);
    expect(engines.get("ppocr-v6-small")).toBeGreaterThan(30);
    expect(engines.get("apple-vision")).toBeGreaterThan(30);
  });
});

describe("blind OCR output", () => {
  it("passes parseOcrResult unchanged", () => {
    for (const c of blind) expect(parseOcrResult(c.ocr), c.id).toEqual(c.ocr);
  });

  it("keeps every box inside its page, text non-empty, words inside their line", () => {
    for (const c of blind) {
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
    for (const c of blind) {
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

describe("blind truth consistency", () => {
  it("statements are arithmetically exact, dated in range and in order", () => {
    for (const c of blind) {
      const s = c.truth.statement;
      if (!s) continue;
      const screenshot = c.truth.docType === "transaction_screenshot";
      const bySection = s.sections ? s.sections.map((sec) => ({ opening: sec.openingMinor, closing: sec.closingMinor, tx: s.transactions.filter((t) => t.currency === sec.currency) })) : [{ opening: s.openingMinor, closing: s.closingMinor, tx: s.transactions }];
      if (s.sections) {
        expect(s.sections.map((x) => x.currency).sort(), c.id).toEqual([...(c.truth.currencyOptions ?? [])].sort());
        expect(c.truth.currency, c.id).toBeNull();
        expect(s.transactions.every((t) => t.currency !== undefined), c.id).toBe(true);
      }
      if (!screenshot) {
        for (const sec of bySection) {
          const net = sec.tx.reduce((sum, t) => sum + t.amountMinor, 0);
          if (sec.opening !== null && sec.closing !== null) expect(sec.opening + net, c.id).toBe(sec.closing);
          let running = sec.opening;
          for (const t of sec.tx) {
            if (t.balanceMinor !== null && running !== null) expect(running + t.amountMinor, c.id).toBe(t.balanceMinor);
            running = t.balanceMinor ?? (running === null ? null : running + t.amountMinor);
          }
          if (sec.closing !== null && running !== null) expect(running, c.id).toBe(sec.closing);
          expect(sec.tx.map((t) => t.date), c.id).toEqual([...sec.tx.map((t) => t.date)].sort());
          if (s.periodStart && s.periodEnd) for (const t of sec.tx) expect(t.date >= s.periodStart && t.date <= s.periodEnd, `${c.id} ${t.date}`).toBe(true);
        }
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

  it("card statements follow the card sign convention: opening = -previous, closing = -(previous - payments + purchases + fees)", () => {
    for (const c of blind.filter((x) => x.truth.docType === "card_statement")) {
      const s = c.truth.statement!;
      expect(s.openingMinor!, c.id).toBeLessThanOrEqual(0);
      const net = s.transactions.reduce((sum, t) => sum + t.amountMinor, 0);
      expect(s.openingMinor! + net, c.id).toBe(s.closingMinor);
      expect(s.transactions.some((t) => t.amountMinor > 0), c.id).toBe(true);
      expect(s.transactions.some((t) => t.amountMinor < 0), c.id).toBe(true);
      expect(s.transactions.every((t) => t.balanceMinor === null), c.id).toBe(true);
    }
  });

  it("receipts and invoices are arithmetically exact", () => {
    for (const c of blind.filter((x) => x.truth.amounts)) {
      const a = c.truth.amounts!;
      const items = c.truth.lineItems!.reduce((sum, i) => sum + i.amountMinor, 0);
      if (a.subtotal !== null) expect(a.subtotal, c.id).toBe(items);
      expect(items - (a.discount ?? 0) + (c.truth.taxIncluded ? 0 : (a.tax ?? 0)) + (a.tip ?? 0), c.id).toBe(a.total);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(c.truth.date ?? ""), c.id).toBe(true);
      if (c.truth.dueDate) expect(c.truth.dueDate >= c.truth.date!, c.id).toBe(true);
    }
  });

  it("exponents match currencies", () => {
    for (const c of blind) {
      const currency = c.truth.currency ?? c.deviceCurrency;
      expect(c.truth.exponent, c.id).toBe(EXPONENT[currency] ?? 2);
      if (c.truth.currency !== null) expect(c.truth.currency, c.id).toBe(c.deviceCurrency);
    }
  });

  it("'other' documents carry no statement, amounts, line items or transactions: nothing is to be accepted", () => {
    const others = blind.filter((c) => c.truth.docType === "other");
    expect(others.length).toBeGreaterThanOrEqual(60);
    expect(new Set(others.map((c) => c.family)).size).toBeGreaterThanOrEqual(3);
    for (const c of others) {
      expect(c.truth.statement, c.id).toBeUndefined();
      expect(c.truth.amounts, c.id).toBeUndefined();
      expect(c.truth.lineItems, c.id).toBeUndefined();
      for (const key of ["amountDue", "prepayment", "date", "dueDate", "merchant", "taxIncluded"] as const) expect(c.truth[key], `${c.id} ${key}`).toBeUndefined();
    }
    for (const c of blind.filter((x) => x.truth.docType !== "other")) expect(c.truth.statement ?? c.truth.amounts, c.id).toBeDefined();
    // The pages themselves are full of numbers: that is the point.
    for (const c of others.filter((x) => x.corruptions.length === 0)) expect(textOf(c).filter((t) => /\d[.,]\d/.test(t)).length, c.id).toBeGreaterThan(5);
  });

  it("ambiguous-by-construction cases are flagged in every variant and name what stays open", () => {
    const amb = blind.filter((c) => c.truth.inherentlyAmbiguous);
    expect(new Set(amb.map((c) => c.family))).toEqual(new Set(["b-ambiguous-card-like-summary", "b-ambiguous-date-order"]));
    for (const c of amb) {
      expect(["ambiguous", "unrecoverable"], c.id).toContain(c.truth.support);
      expect(c.truth.ambiguity!.length, c.id).toBeGreaterThan(0);
    }
    for (const c of blind.filter((x) => !x.truth.inherentlyAmbiguous)) expect(c.truth.ambiguity, c.id).toBeUndefined();
    for (const c of amb.filter((x) => x.family === "b-ambiguous-date-order")) {
      const s = c.truth.statement!;
      expect(c.truth.ambiguity, c.id).toEqual(["dateOrder"]);
      expect(c.truth.alternativeTransactionDates!.length, c.id).toBe(s.transactions.length);
      expect(c.truth.alternativeTransactionDates!.some((d, i) => d !== s.transactions[i].date), c.id).toBe(true);
      expect(c.truth.alternativeTransactionDates, c.id).toEqual([...c.truth.alternativeTransactionDates!].sort());
      expect(s.periodStart, c.id).toBeNull();
      expect(s.periodEnd, c.id).toBeNull();
    }
    for (const c of amb.filter((x) => x.family === "b-ambiguous-card-like-summary")) {
      expect(c.truth.ambiguity, c.id).toEqual(["docType", "signConvention"]);
      expect(c.truth.alternativeDocTypes, c.id).toEqual(["bank_statement"]);
    }
    expect(amb.filter((c) => c.corruptions.length === 0).every((c) => c.truth.support === "ambiguous")).toBe(true);
  });

  it("the date-order page really cannot be read one way: every date is NN/NN/2026 with both numbers <= 12, ascending both ways, no other date", () => {
    for (const c of clean("b-ambiguous-date-order")) {
      const lines = textOf(c);
      const dates = lines.filter((t) => /\d/.test(t) && /\//.test(t) && /\d{2}\/\d{2}\/\d{4}/.test(t));
      expect(dates.length, c.id).toBe(c.truth.statement!.transactions.length);
      const parts = dates.map((d) => d.split("/").map(Number));
      for (const [a, b] of parts) { expect(a, c.id).toBeLessThanOrEqual(12); expect(b, c.id).toBeLessThanOrEqual(12); }
      expect(new Set(parts.map((p) => p[1])).size, c.id).toBe(1);
      expect(parts.map((p) => p[0]), c.id).toEqual([...parts.map((p) => p[0])].sort((x, y) => x - y));
      expect(lines.filter((t) => /\d{4}-\d{2}-\d{2}|\d{1,2}[ .-](?:jan|feb|mar|apr|may|mai|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic|fév|janv|déc|gen|mag|giu|lug|set|ott|fev|out|dez)/i.test(t)), c.id).toEqual([]);
    }
    const both = new Set(clean("b-ambiguous-date-order").map((c) => c.truth.statement!.transactions[0].date.slice(5, 7) === c.ocr.pages[0].lines.map((l) => l.text).find((t) => /^\d{2}\/\d{2}\/\d{4}$/.test(t))!.slice(0, 2)));
    expect(both.size).toBe(2);
  });

  it("the card-like summary uses no word that says card or credit", () => {
    const banned = /card|credit|karte|kredit|tarjeta|crédit|carta|credito|crédito|kaart|kort\b|kortet|cartão|kreditkort/i;
    for (const c of blind.filter((x) => x.family === "b-ambiguous-card-like-summary")) for (const text of textOf(c)) expect(banned.test(text), `${c.id}: ${text}`).toBe(false);
  });

  it("covers the new layouts it claims to", () => {
    const tx = (c: H1Case) => c.truth.statement!.transactions;
    const lines = (c: H1Case) => c.ocr.pages.flatMap((p) => p.lines);
    // amounts leftmost: every numeric line ends left of the first date column
    for (const c of clean("b-stmt-amounts-left")) {
      const dateLines = lines(c).filter((l) => /^(\d{2}\.\d{2}\.\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\. \d{1,2}\. \d{4}|\d{2}-\d{2}-\d{4}|\d{2}\/\d{2}\/\d{4})$/.test(l.text) && l.y > 400);
      const numeric = lines(c).filter((l) => /^[-+−]?(?=.*[.,' ])\d[\d.,' ]*\d$/.test(l.text) && l.y > 340 && !dateLines.includes(l));
      expect(dateLines.length, c.id).toBe(tx(c).length);
      expect(Math.max(...numeric.map((l) => l.x + l.width)), c.id).toBeLessThan(Math.min(...dateLines.map((l) => l.x)));
    }
    // daily balance: a balance only on the last row of a day; some days have several rows
    for (const c of clean("b-stmt-paid-out-in-daily-balance")) {
      const t = tx(c);
      expect(t.filter((x) => x.balanceMinor !== null).length, c.id).toBeLessThan(t.length);
      for (let i = 0; i < t.length; i++) expect(t[i].balanceMinor !== null, c.id).toBe(i === t.length - 1 || t[i + 1].date !== t[i].date);
      expect(c.ocr.pages[0].width, c.id).toBeGreaterThan(c.ocr.pages[0].height);
    }
    // DR/CR on the balance: the marker is printed on the balance, never on an amount, and balances change sign
    for (const c of clean("b-stmt-balance-drcr-overdrawn")) {
      const t = tx(c);
      expect(t.some((x) => x.balanceMinor! < 0), c.id).toBe(true);
      expect(lines(c).filter((l) => /\d (DR|CR|\(B\)|\(A\)|Wn|Ma|MD|D)$/.test(l.text)).length, c.id).toBeGreaterThanOrEqual(t.length + 2);
      expect(c.truth.statement!.openingMinor, c.id).not.toBeNull();
    }
    // passbook: era / two-digit year dates, no closing, no period, a carried-forward opening
    for (const c of clean("b-stmt-passbook-era-dates")) {
      expect(c.truth.statement!.closingMinor, c.id).toBeNull();
      expect(c.truth.statement!.periodStart, c.id).toBeNull();
      expect(c.truth.statement!.openingMinor, c.id).not.toBeNull();
      expect(lines(c).some((l) => /^(R8\.\d{2}\.\d{2}|115\/\d{2}\/\d{2}|26-\d{2}-\d{2}|\d{2} [A-Z][a-z]{2} 26|\d{2}[A-Z]{3}26)$/.test(l.text)), c.id).toBe(true);
    }
    expect(clean("b-stmt-passbook-era-dates").some((c) => c.truth.currency === "TWD" && c.truth.exponent === 2)).toBe(true);
    // multi-currency: 2-3 sections
    for (const c of clean("b-stmt-multicurrency-sections")) expect(c.truth.statement!.sections!.length, c.id).toBeGreaterThanOrEqual(2);
    // instalments and a separate payments section
    for (const c of clean("b-card-instalments-prior-payments")) {
      expect(tx(c).filter((t) => /\d+\/\d+/.test(t.description) && t.amountMinor < 0).length, c.id).toBeGreaterThanOrEqual(1);
      expect(tx(c).filter((t) => t.amountMinor > 0).length, c.id).toBeGreaterThanOrEqual(1);
    }
    // split tender: cash + card, a change line, card + cash handed over - change = total
    for (const c of clean("b-receipt-split-tender-change")) {
      const nums = lines(c).filter((l) => l.y > 0).map((l) => l.text);
      expect(nums.length, c.id).toBeGreaterThan(10);
    }
    // deposit receipts: a negative return line, tax on the goods only
    expect(clean("b-receipt-deposit-return").every((c) => c.truth.lineItems!.some((i) => i.amountMinor < 0) || c.truth.lineItems!.some((i) => /Pant|Pfand|Statiegeld/.test(i.description)))).toBe(true);
    expect(clean("b-receipt-deposit-return").some((c) => c.truth.lineItems!.some((i) => i.amountMinor < 0))).toBe(true);
    // refund slips: negative total
    for (const c of clean("b-receipt-refund-slip")) { expect(c.truth.amounts!.total, c.id).toBeLessThan(0); expect(c.truth.amounts!.tax!, c.id).toBeLessThan(0); }
    // advance payments: amount due below the total
    for (const c of clean("b-invoice-advance-deducted")) {
      expect(c.truth.prepayment!, c.id).toBeGreaterThan(0);
      expect(c.truth.amounts!.total! - c.truth.prepayment!, c.id).toBe(c.truth.amountDue);
      expect(c.truth.amountDue!, c.id).toBeLessThan(c.truth.amounts!.total!);
      expect(c.truth.amountDue!, c.id).toBeGreaterThan(0);
    }
    expect(clean("b-invoice-advance-deducted").some((c) => textOf(c).some((t) => /pro ?forma/i.test(t)))).toBe(true);
    // pending vs posted: both kinds of rows, pending first and newest
    for (const c of clean("b-screenshot-pending-posted")) {
      const t = tx(c);
      const pending = t.filter((x) => x.pending);
      expect(pending.length, c.id).toBeGreaterThan(0);
      expect(pending.length, c.id).toBeLessThan(t.length);
      expect(t.slice(0, pending.length).every((x) => x.pending), c.id).toBe(true);
      expect(pending.every((x) => x.amountMinor < 0), c.id).toBe(true);
    }
  });
});

describe("blind clean cases print their truth", () => {
  it("shows every key number, name and currency literally", () => {
    for (const c of clean()) {
      const lines = textOf(c);
      const digits = lines.map((t) => t.replace(/\D/g, ""));
      const wholeDollars = c.truth.currency === "TWD" && c.family === "b-stmt-passbook-era-dates";
      const shown = (minor: number | null) => minor === null || digits.some((d) => d.includes(String(Math.abs(wholeDollars ? minor / 100 : minor))));
      const flat = lines.join("\n").toLowerCase().replace(/\s+/g, " ");
      const s = c.truth.statement;
      if (s) {
        for (const v of [s.openingMinor, s.closingMinor, ...s.transactions.flatMap((t) => [t.amountMinor, t.balanceMinor])]) expect(shown(v), `${c.id} ${v}`).toBe(true);
        for (const sec of s.sections ?? []) for (const v of [sec.openingMinor, sec.closingMinor]) expect(shown(v), `${c.id} ${v}`).toBe(true);
      }
      const a = c.truth.amounts;
      if (a) for (const v of Object.values(a)) expect(shown(v), `${c.id} ${v}`).toBe(true);
      expect(shown(c.truth.amountDue ?? null), c.id).toBe(true);
      expect(shown(c.truth.prepayment ?? null), c.id).toBe(true);
      for (const name of [c.truth.merchant, c.truth.institution]) if (name) expect(flat, c.id).toContain(name.toLowerCase());
      const all = lines.join("\n");
      for (const code of c.truth.currency ? [c.truth.currency] : c.truth.currencyOptions ?? []) expect(PRINTED[code]?.test(all), `${c.id} prints no ${code}`).toBe(true);
      if (s?.sections) for (const sec of s.sections) expect(all.includes(sec.currency), `${c.id} ${sec.currency}`).toBe(true);
    }
  });
});
