import { analyzeFinancialDocument } from "../../../src/docintel";
import { layoutDescriptor, layoutSignature } from "../../../src/docintel/learning/signature";
import { buildKnown } from "../safety/known";

const cases = [...buildKnown("dev"), ...buildKnown("heldout")];
const read = (c: (typeof cases)[number]) => analyzeFinancialDocument(c.ocr, { today: c.today, deviceCurrency: c.deviceCurrency });

describe("layoutSignature", () => {
  it("is shared by documents of one template with different transactions", () => {
    const clean = cases.filter((c) => c.family === "receipt-thermal-us" && c.corruptions.length === 0);
    expect(clean.length).toBeGreaterThanOrEqual(4);
    const signatures = new Set(clean.map((c) => layoutSignature(read(c))));
    expect(signatures.size).toBe(1);
    const texts = new Set(clean.map((c) => JSON.stringify(c.ocr.pages.map((p) => p.lines.map((l) => l.text)))));
    expect(texts.size).toBeGreaterThan(1);
  });

  it("is shared by statements of one template", () => {
    const bySignature = new Map<string, string[]>();
    for (const c of cases.filter((item) => item.family.startsWith("stmt-") && item.corruptions.length === 0)) {
      const key = layoutSignature(read(c));
      bySignature.set(key, [...(bySignature.get(key) ?? []), JSON.stringify(c.truth.statement?.transactions.map((t) => t.amountMinor))]);
    }
    const shared = [...bySignature.values()].filter((list) => list.length >= 2 && new Set(list).size >= 2);
    expect(shared.length).toBeGreaterThan(0);
  });

  it("does not change when every description changes", () => {
    const item = cases.find((c) => c.family === "stmt-signed-balance" && c.corruptions.length === 0)!;
    const before = read(item);
    const descriptions = (item.truth.statement?.transactions ?? []).map((t) => t.description);
    const swap = (text: string) => {
      return descriptions.some((d) => text.includes(d.slice(0, 6))) ? text.replace(/\p{L}/gu, "x") : text;
    };
    const scrambled = { ...item.ocr, pages: item.ocr.pages.map((page) => ({ ...page, lines: page.lines.map((line) => ({ ...line, text: swap(line.text), words: line.words.map((w) => ({ ...w, text: swap(w.text) })) })) })) };
    const after = analyzeFinancialDocument(scrambled, { today: item.today, deviceCurrency: item.deviceCurrency });
    expect(layoutDescriptor(after)).toBe(layoutDescriptor(before));
    expect(layoutSignature(after)).toBe(layoutSignature(before));
    expect(JSON.stringify(item.ocr)).not.toBe(JSON.stringify(scrambled));
  });

  it("contains no digit-bearing body text, amount or date", () => {
    for (const item of cases.filter((c) => c.corruptions.length === 0).slice(0, 60)) {
      const descriptor = layoutDescriptor(read(item));
      // Only column geometry carries digits (bins 0..20), and only in the c= part.
      const withoutColumns = descriptor.replace(/\|c=[^|]*/, "");
      expect(withoutColumns).not.toMatch(/\d/);
      for (const tx of item.truth.statement?.transactions.slice(0, 5) ?? []) {
        expect(descriptor).not.toContain(tx.description);
        expect(descriptor).not.toContain(tx.date);
      }
    }
  });

  it("differs between different layouts and is a fixed-width token", () => {
    const a = layoutSignature(read(cases.find((c) => c.family === "receipt-thermal-us")!));
    const b = layoutSignature(read(cases.find((c) => c.family === "stmt-signed-balance")!));
    expect(a).not.toBe(b);
    expect(a).toMatch(/^L1-[0-9a-f]{8}$/);
  });
});
