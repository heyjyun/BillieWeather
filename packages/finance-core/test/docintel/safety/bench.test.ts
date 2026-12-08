// OCR Stage H2 evaluation. Skipped unless H2_BENCH is set.
//
//   H2_BENCH=known   regression (H1 dev + held-out), calibration (fresh seeds of the known families), adversarial, performance
//   H2_BENCH=blind   the independent blind split, loaded only in this mode. Run once on a frozen commit; see FINANCIAL_SAFETY.md.
//   H2_BENCH_WRITE=1 writes tools/ocr-bench/results/h2-<name>.json
//   H2_BENCH_TAG     suffix for the blind result file (the frozen commit)
//
// Nothing is asserted about error counts: they are measured and reported. The only assertions are invariants.
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { POLICY_LADDER, STRICT_POLICY, SAFETY_VERSION } from "../../../src/docintel/safety";
import type { H1Case } from "../corpus/types";
import { mutate } from "./adversarial";
import { runCase, tally, type CaseResult, type Tally } from "./evaluate";
import { buildKnown, KNOWN_SEED_BASE } from "./known";
import { calibrationOf, fitStrengthMap, groupRates, quantile, rate, riskCoverage, thresholdFor, tierTable } from "./metrics";

const mode = process.env.H2_BENCH ?? "";
const write = process.env.H2_BENCH_WRITE === "1";
const resultsDir = fileURLToPath(new URL("../../../../../tools/ocr-bench/results/", import.meta.url));
const CONTEXT = { accountCurrency: true, party: "payer" as const };

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable((value as Record<string, unknown>)[k])]));
  return typeof value === "number" && !Number.isInteger(value) ? Number(value.toPrecision(6)) : value;
}
const save = (name: string, value: unknown) => { if (!write) return; mkdirSync(resultsDir, { recursive: true }); writeFileSync(`${resultsDir}${name}.json`, `${JSON.stringify(stable(value), null, 2)}\n`); };

const summary = (t: Tally) => ({
  cases: t.cases, truthUnits: t.truthUnits, extractedUnits: t.units, rightUnits: t.rightUnits,
  verified: rate(t.verifiedWrong, t.verified), wrongFields: t.wrongFields, wrongCases: t.wrongCases.slice(0, 40),
  coverage: t.truthUnits === 0 ? null : (t.verified - t.verifiedWrong) / t.truthUnits,
  falseRejection: t.rightUnits === 0 ? null : t.rightNotVerified / t.rightUnits,
  h1Accepted: rate(t.h1AcceptedWrong, t.h1Accepted),
  documentsVerified: rate(t.documentsVerifiedWrong, t.documentsVerified),
  suggestedCorrections: rate(t.suggestedWrong, t.suggested), repairs: t.repairs, decisions: t.decisions,
});

/** Every policy of the ladder, without and with what a person importing a document can say (account currency, own invoices). */
function policies(items: readonly H1Case[]) {
  return Object.fromEntries(POLICY_LADDER.flatMap(({ name, policy }) => [
    [name, summary(tally(items.map((item) => runCase(item, policy))))],
    [`${name}+context`, summary(tally(items.map((item) => runCase(item, policy, CONTEXT))))],
  ]));
}

function breakdowns(results: readonly CaseResult[]) {
  return {
    byFamily: groupRates(results, (unit) => unit.family), byDocType: groupRates(results, (unit) => unit.docType), byLanguage: groupRates(results, (unit) => unit.language),
    byCurrency: groupRates(results, (unit) => unit.currency ?? "none"), byCorruption: groupRates(results, (unit) => (unit.corruptions.length === 0 ? ["clean"] : unit.corruptions)),
    whyRightUnitsWereNotVerified: (() => {
      const why = new Map<string, number>();
      for (const result of results) for (const unit of result.units) if (unit.right && unit.decision !== "verified_candidate") { const key = unit.reasons[0] ?? unit.decision; why.set(key, (why.get(key) ?? 0) + 1); }
      return Object.fromEntries([...why.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30));
    })(),
  };
}

function performance_(results: readonly CaseResult[]) {
  const [h1, h2] = [results.map((result) => result.ms.h1), results.map((result) => result.ms.h2)];
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  return { cases: results.length, h1Ms: { median: quantile(h1, 0.5), p95: quantile(h1, 0.95), max: quantile(h1, 1), total: sum(h1) }, h2IncrementalMs: { median: quantile(h2, 0.5), p95: quantile(h2, 0.95), max: quantile(h2, 1), total: sum(h2) }, h2ShareOfH1: sum(h1) === 0 ? null : sum(h2) / sum(h1) };
}

function invariants(results: readonly CaseResult[]) {
  for (const result of results) {
    expect(result.assessment.ledgerWriteAuthorized).toBe(false);
    expect(result.assessment.transactions.length).toBe(result.document.statement?.transactions.length ?? 0);
  }
}

const header = { safetyVersion: SAFETY_VERSION, generatedBy: "packages/finance-core/test/docintel/safety/bench.test.ts", data: "synthetic", note: "Error rates describe this synthetic data set only. Zero observed errors is not zero risk: see the 95 % upper bounds." };

describe.skipIf(mode !== "known")("H2 evaluation on known data", () => {
  test("regression, calibration, adversarial, performance", () => {
    const sets = { dev: buildKnown("dev"), heldout: buildKnown("heldout") };
    const regression: Record<string, unknown> = {};
    const strict: Record<string, CaseResult[]> = {};
    for (const [name, items] of Object.entries(sets)) {
      strict[name] = items.map((item) => runCase(item, STRICT_POLICY));
      const withContext = items.map((item) => runCase(item, STRICT_POLICY, CONTEXT));
      invariants(strict[name]);
      regression[name] = { policies: policies(items), strict: breakdowns(strict[name]), strictWithContext: breakdowns(withContext), performance: performance_(strict[name]) };
      console.log(`H2 ${name}: strict verified ${JSON.stringify(summary(tally(strict[name])).verified)} coverage ${summary(tally(strict[name])).coverage?.toFixed(3)} | +context ${JSON.stringify(summary(tally(withContext)).verified)} coverage ${summary(tally(withContext)).coverage?.toFixed(3)}`);
    }
    save("h2-regression", { ...header, seeds: { dev: KNOWN_SEED_BASE.dev, heldout: KNOWN_SEED_BASE.heldout }, regression });

    // Calibration: fresh documents of the known families. Tiers and the strength map are observed here and then checked on the regression data.
    const calibItems = [...buildKnown("calib-dev"), ...buildKnown("calib-heldout")];
    const calib = calibItems.map((item) => runCase(item, STRICT_POLICY, CONTEXT));
    invariants(calib);
    const map = fitStrengthMap(calib);
    const regressionAll = [...sets.dev, ...sets.heldout].map((item) => runCase(item, STRICT_POLICY, CONTEXT));
    const calibration = {
      ...header, seeds: { "calib-dev": KNOWN_SEED_BASE["calib-dev"], "calib-heldout": KNOWN_SEED_BASE["calib-heldout"] }, context: "account currency and invoice party supplied",
      limits: "The calibration set shares its 30 layout families with the regression data. It measures new content and new corruption draws on known layouts, not unseen layouts.",
      summary: summary(tally(calib)), policies: policies(calibItems), tiers: tierTable(calib).slice(0, 60),
      strengthMap: map, riskCoverage: riskCoverage(calib), thresholds: Object.fromEntries([0.05, 0.02, 0.01, 0.005].map((alpha) => [`upper95<=${alpha}`, thresholdFor(calib, alpha)])),
      mapCheckedOn: { calibrationItself: calibrationOf(map, calib).all, regression: calibrationOf(map, regressionAll).all, regressionByDocType: calibrationOf(map, regressionAll, (unit) => unit.docType), regressionByLanguage: calibrationOf(map, regressionAll, (unit) => unit.language) },
      regressionRiskCoverage: riskCoverage(regressionAll),
    };
    console.log(`H2 calibration: ${JSON.stringify(calibration.summary.verified)} ECE on regression ${calibration.mapCheckedOn.regression?.ece?.toFixed(4)} Brier ${calibration.mapCheckedOn.regression?.brier?.toFixed(4)} AURC ${calibration.riskCoverage.aurc?.toFixed(4)}`);
    save("h2-calibration", calibration);

    // Adversarial: mutations of clean statements that H1 reads exactly.
    const clean = [...sets.dev, ...sets.heldout].filter((item) => item.corruptions.length === 0 && item.truth.statement);
    const cases = clean.flatMap((item) => mutate(item));
    const adversarial: Record<string, unknown> = {};
    for (const { name, policy } of POLICY_LADDER) {
      const by = new Map<string, { expectation: string; results: CaseResult[] }>();
      for (const item of cases) {
        // The currency mutation removes the currency from the page; supplying the account currency would undo it.
        const result = runCase(item.item, policy, item.mutation === "currency_absent_other_book_currency" ? {} : CONTEXT);
        const entry = by.get(item.mutation) ?? { expectation: item.expectation, results: [] };
        entry.results.push(result);
        by.set(item.mutation, entry);
      }
      adversarial[name] = Object.fromEntries([...by.entries()].map(([mutation, { expectation, results }]) => {
        const t = tally(results);
        return [mutation, { expectation, cases: results.length, verified: rate(t.verifiedWrong, t.verified), wrongFields: t.wrongFields, casesWithAnyVerified: results.filter((result) => result.units.some((unit) => unit.decision === "verified_candidate")).length, documentsVerified: rate(t.documentsVerifiedWrong, t.documentsVerified), h1Accepted: rate(t.h1AcceptedWrong, t.h1Accepted), repairs: t.repairs }];
      }));
      if (name === "strict") console.log(`H2 adversarial strict: ${Object.entries(adversarial[name] as Record<string, { verified: { n: number; wrong: number } }>).map(([mutation, value]) => `${mutation}=${value.verified.wrong}/${value.verified.n}`).join(" ")}`);
    }
    save("h2-adversarial", { ...header, cleanStatements: clean.length, cases: cases.length, context: "account currency supplied except for the currency mutation", adversarial });

    // Performance: H2's own cost, separate from H1's.
    const before = process.memoryUsage().heapUsed;
    const timed = [...sets.dev, ...sets.heldout].map((item) => runCase(item, STRICT_POLICY));
    const after = process.memoryUsage().heapUsed;
    const perf = { ...header, node: process.version, ...performance_(timed), heapGrowthMbWhileHoldingAllResults: (after - before) / 1_048_576, largestDocumentRows: Math.max(...timed.map((result) => result.document.statement?.transactions.length ?? 0)) };
    console.log(`H2 perf: h1 median ${perf.h1Ms.median?.toFixed(2)} ms p95 ${perf.h1Ms.p95?.toFixed(2)} | h2 median ${perf.h2IncrementalMs.median?.toFixed(2)} ms p95 ${perf.h2IncrementalMs.p95?.toFixed(2)} share ${perf.h2ShareOfH1?.toFixed(3)}`);
    save("h2-perf", perf);
  }, 600_000);
});

describe.skipIf(mode !== "blind" && mode !== "blind2")("H2 evaluation on the independent blind split", () => {
  test("blind", async () => {
    const { buildCorpus } = await import("../corpus");
    // H3-H10 campaign: H2_BENCH=blind2 runs the second independent split (seed base 7 000 000) with the same scorer.
    const second = mode === "blind2";
    const BLIND_CORPUS_VERSION = second ? (await import("../corpus/families-blind2")).BLIND2_CORPUS_VERSION : (await import("../corpus/locale-blind")).BLIND_CORPUS_VERSION;
    const items = buildCorpus(second ? "blind2" : "blind");
    const results = items.map((item) => runCase(item, STRICT_POLICY));
    const withContext = items.map((item) => runCase(item, STRICT_POLICY, CONTEXT));
    invariants(results);
    const unsupported = results.filter((result) => (result.item.truth.docType as string) === "other");
    const blind = {
      ...header, tag: process.env.H2_BENCH_TAG ?? null, cases: items.length, corpusVersion: BLIND_CORPUS_VERSION, seedBase: second ? 7_000_000 : 5_000_000, policies: policies(items), strict: breakdowns(results), strictWithContext: breakdowns(withContext),
      unsupportedDocuments: {
        cases: unsupported.length,
        casesWithAnyVerified: unsupported.filter((result) => result.units.some((unit) => unit.decision === "verified_candidate")).length,
        verifiedUnits: unsupported.reduce((sum, result) => sum + result.units.filter((unit) => unit.decision === "verified_candidate").length, 0),
        documentDecisions: unsupported.reduce<Record<string, number>>((out, result) => ({ ...out, [result.assessment.decision]: (out[result.assessment.decision] ?? 0) + 1 }), {}),
        h1AcceptedUnits: unsupported.reduce((sum, result) => sum + result.units.filter((unit) => unit.h1Accepted).length, 0),
        flaggedHard: unsupported.filter((result) => result.assessment.distribution.some((flag) => flag.severity === "hard")).length,
      },
      // Pages on which the generator's reading is one of two equally good ones (date order, card or bank). Verifying anything there is a guess.
      inherentlyAmbiguous: (() => {
        const list = results.filter((result) => (result.item.truth as { inherentlyAmbiguous?: boolean }).inherentlyAmbiguous === true);
        const verified = list.flatMap((result) => result.units.filter((unit) => unit.decision === "verified_candidate"));
        return { cases: list.length, casesWithAnyVerified: list.filter((result) => result.units.some((unit) => unit.decision === "verified_candidate")).length, verifiedUnits: verified.length, verifiedWrong: verified.filter((unit) => !unit.right).length, h1AcceptedUnits: list.reduce((sum, result) => sum + result.units.filter((unit) => unit.h1Accepted).length, 0), documentDecisions: list.reduce<Record<string, number>>((out, result) => ({ ...out, [result.assessment.decision]: (out[result.assessment.decision] ?? 0) + 1 }), {}) };
      })(),
      supportedDocumentsFlaggedHard: rate(results.filter((result) => (result.item.truth.docType as string) !== "other" && result.assessment.distribution.some((flag) => flag.severity === "hard")).length, results.length - unsupported.length),
      bySupport: groupRates(results, (unit) => unit.support), riskCoverage: riskCoverage(withContext), performance: performance_(results),
    };
    console.log(`H2 blind: strict ${JSON.stringify(summary(tally(results)).verified)} coverage ${summary(tally(results)).coverage?.toFixed(3)} | +context ${JSON.stringify(summary(tally(withContext)).verified)} | unsupported ${JSON.stringify(blind.unsupportedDocuments)}`);
    save(`${second ? "h3-blind2" : "h2-blind"}${process.env.H2_BENCH_TAG ? `-${process.env.H2_BENCH_TAG}` : ""}`, blind);
  }, 600_000);
});
