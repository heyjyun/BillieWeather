import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { analyzeFinancialDocument, type FinancialDocument } from "../../../src/docintel";
import { analyzeWithLearning } from "../../../src/docintel/learning/apply";
import { layoutSignature } from "../../../src/docintel/learning/signature";
import { emptyState, record } from "../../../src/docintel/learning/store";
import type { AdaptiveState } from "../../../src/docintel/learning/types";
import { buildKnown } from "../safety/known";
import type { H1Case } from "../corpus/types";

type Order = "dmy" | "mdy";
const isAmbiguous = (d: FinancialDocument) => d.issues.some((i) => i.code === "date_order_ambiguous");

/** Every date the document read is a date the truth contains (and at least one was read). */
function datesRight(d: FinancialDocument, item: H1Case): boolean {
  if (d.receipt) return item.truth.date !== undefined && item.truth.date !== null && d.receipt.date.value === item.truth.date;
  const truth = new Set((item.truth.statement?.transactions ?? []).map((t) => t.date));
  const read = (d.statement?.transactions ?? []).map((t) => t.date.value).filter((v): v is string => v !== null);
  return read.length > 0 && read.every((v) => truth.has(v));
}

describe("simulation over the known synthetic corpus", () => {
  it("learns date order from two corrections and fixes later documents without making any wrong", () => {
    const all = [...buildKnown("dev"), ...buildKnown("heldout")];
    const families = [...new Set(all.map((c) => c.family))];
    const rows: Array<Record<string, number | string>> = [];
    const total = { families: 0, laterAmbiguous: 0, learnedApplied: 0, becameCorrect: 0, becameWrong: 0, stillAmbiguous: 0 };
    for (const family of families) {
      const items = all.filter((c) => c.family === family);
      const plain = (c: H1Case) => ({ today: c.today, deviceCurrency: c.deviceCurrency });
      const ambiguous = items.filter((c) => isAmbiguous(analyzeFinancialDocument(c.ocr, plain(c))));
      if (ambiguous.length < 3) continue;
      // The correction a person would make: the order under which the document reads as the truth says.
      const truthOrder = (c: H1Case): Order | null => {
        const fits = (["dmy", "mdy"] as const).filter((order) => datesRight(analyzeFinancialDocument(c.ocr, { ...plain(c), dateOrder: order }), c));
        return fits.length === 1 ? fits[0] : null;
      };
      let state: AdaptiveState = emptyState("u1");
      let taught = 0;
      let first = 0;
      for (; first < ambiguous.length && taught < 2; first++) {
        const c = ambiguous[first];
        const order = truthOrder(c);
        if (!order) continue;
        const signature = layoutSignature(analyzeFinancialDocument(c.ocr, plain(c)));
        state = record(state, { id: `${family}-${taught}`, userId: "u1", accountId: family, signature, kind: "date_order", value: order, previous: null, source: "user_corrected", at: "2026-03-01T00:00:00Z" });
        taught++;
      }
      if (taught < 2) continue;
      const row = { family, laterAmbiguous: 0, learnedApplied: 0, becameCorrect: 0, becameWrong: 0, stillAmbiguous: 0 };
      for (const c of ambiguous.slice(first)) {
        row.laterAmbiguous++;
        const out = analyzeWithLearning(c.ocr, plain(c), state, { userId: "u1", accountId: family });
        if (out.hintsApplied.length === 0) { row.stillAmbiguous++; continue; }
        row.learnedApplied++;
        if (isAmbiguous(out.document)) { row.stillAmbiguous++; continue; }
        if (datesRight(out.document, c)) row.becameCorrect++; else row.becameWrong++;
      }
      rows.push(row);
      for (const key of Object.keys(total) as Array<keyof typeof total>) if (key !== "families") total[key] += row[key] as number;
      total.families++;
    }
    const summary = { campaign: "OCR Stage H7", simulation: "date_order learned from the first two ambiguous documents of a family (truth-derived), applied to later ambiguous documents", total, perFamily: rows };
    console.log(`H7 learning simulation: ${JSON.stringify(total)}`);
    for (const row of rows) console.log(`  ${JSON.stringify(row)}`);
    const file = fileURLToPath(new URL("../../../../../tools/ocr-bench/results/h7-learning.json", import.meta.url));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
    expect(total.families).toBeGreaterThan(0);
    expect(total.becameWrong).toBe(0);
    expect(total.becameCorrect).toBeGreaterThan(0);
  });
});
