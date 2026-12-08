// End to end on the SYNTHETIC fixture (tools/nlp-real-eval/fixtures/synthetic). No real data is used anywhere.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PRESETS } from "../adapters";
import { runEval } from "../eval";
import { breakdown, metrics, type Entry } from "../score";
import { readRows } from "../adapters";

const repoRoot = resolve(__dirname, "../../..");
const input = join(repoRoot, "tools/nlp-real-eval/fixtures/synthetic/statements.csv");
const out = mkdtempSync(join(tmpdir(), "real-eval-out-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));
const base = { input, repoRoot, outDir: out, mapping: PRESETS["billie-sqlite"], synthetic: true, heldOut: false };

describe("runEval on synthetic data", () => {
  const dev = runEval({ ...base, set: "dev", writeRows: true });
  type System = { overall: ReturnType<typeof metrics>; byLanguage: Record<string, unknown>; byInstitution: Record<string, unknown>; byKind: Record<string, unknown>; byMerchantType: Record<string, unknown> };
  const systems = dev.report.systems as Record<string, System>;

  it("compares the legacy categorizer with the engine and reports every requested figure", () => {
    expect(Object.keys(systems)).toEqual(["baseline", "v2-engine", "v2"]);
    const overall = systems.v2.overall;
    for (const field of ["accuracy", "precision", "recall", "wrongAutoRate", "merchantResolution", "abstention", "kindAccuracy", "parentAccuracy", "subcategoryAccuracy"] as const) expect(overall[field], field).not.toBeUndefined();
    expect(overall.highConfidence.filed).toBeGreaterThan(0);
    expect(overall.reportingImpact).toHaveProperty("absoluteMinorByCurrency");
    expect(systems.v2.overall.accuracy!).toBeGreaterThan(systems.baseline.overall.accuracy!);
    expect(Object.keys(systems.v2.byInstitution).length).toBeGreaterThan(1);
    expect(Object.keys(systems.v2.byLanguage)).toEqual(expect.arrayContaining(["latin"]));
    expect(Object.keys(systems.v2.byKind).length).toBeGreaterThan(1);
    expect(Object.keys(systems.v2.byMerchantType).length).toBeGreaterThan(1);
  });

  it("counts only user and manual categories as ground truth and reports the rest as unlabeled coverage", () => {
    const coverage = dev.report.unlabeledCoverage as { groundTruth: number; unlabeled: number; rows: number; bySource: Record<string, number> };
    expect(coverage.groundTruth + coverage.unlabeled).toBe(coverage.rows);
    expect(coverage.groundTruth).toBe((coverage.bySource.user ?? 0) + (coverage.bySource.manual ?? 0));
    expect(systems.v2.overall.labelled).toBe(coverage.groundTruth);
  });

  it("writes aggregates and logs the run with the lexicon version; row output stays in the private dir", () => {
    expect(dev.report.lexicon).toMatch(/^\d{4}\./);
    const log = readFileSync(join(out, "runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(log[0]).toMatchObject({ set: "dev", lexicon: dev.report.lexicon, synthetic: true });
    expect(log[0].inputSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(dev.rowsPath && existsSync(dev.rowsPath)).toBe(true);
    expect(readdirSync(join(out, "reports")).length).toBeGreaterThan(0);
  });

  it("never puts a raw description, name, phone number or card in the report or the row file", () => {
    const leaked = /ALEX RIVERA|JORDAN LEE|SAM OKAFOR|RILEY CHEN|CASEY NOVAK|MORGAN PATEL|TAYLOR BROOKS|AVERY KIM|张伟|王芳|李娜|刘洋|陈静|赵磊|415-555|@example\.com|STARBUCKS STORE|瑞幸咖啡/i;
    expect(JSON.stringify(dev.report)).not.toMatch(leaked);
    const rows = readFileSync(dev.rowsPath!, "utf8");
    expect(rows).not.toMatch(/ALEX RIVERA|JORDAN LEE|张伟|王芳|415-555|@example\.com/i);
    expect(rows).toMatch(/\[NAME\]|\[NUM\]|\[REF\]/);
  });

  it("keeps the held-out split sealed unless --held-out is passed", () => {
    expect(() => runEval({ ...base, set: "held-out" })).toThrow(/sealed/);
    const sealed = runEval({ ...base, set: "held-out", heldOut: true });
    expect(sealed.report.set).toBe("held-out");
    expect(sealed.heldOutRuns).toBeGreaterThanOrEqual(1);
  });

  it("splits are disjoint by merchant across dev, validation and held-out", () => {
    const rows = readRows(readFileSync(input, "utf8"), { mapping: PRESETS["billie-sqlite"] }).rows;
    const seen = new Map<string, string>();
    for (const row of rows) { expect(seen.get(row.merchantKey) ?? row.split).toBe(row.split); seen.set(row.merchantKey, row.split); }
    expect(new Set(rows.map((row) => row.split)).size).toBe(3);
  });

  it("refuses row-level output inside the repo and real-looking inputs inside the repo", () => {
    expect(() => runEval({ ...base, set: "dev", outDir: join(repoRoot, "tools/nlp-real-eval/out") })).toThrow(/Git work tree/);
    expect(() => runEval({ ...base, set: "dev", synthetic: false })).toThrow(/outside the repository/);
  });

  it("suppresses small cells", () => {
    const rows = readRows("description,amount\nCOFFEE,-3", { mapping: PRESETS.generic }).rows;
    const entries: Entry[] = rows.map((row) => ({ row, prediction: { key: null }, language: "latin", merchantType: "x", kindGuess: "expense" }));
    expect(breakdown(entries, (entry) => entry.language, { apply: 0.7, suggest: 0.4 })).toEqual({ latin: { suppressed: true, rows: 1, labelled: 0 } });
  });
});
