// @vitest-environment jsdom
// Development-only OCR safety check (services/ocr/shadowReview.ts, components/ocr/ShadowSafetyPanel.tsx):
// inert outside DEV, a pure mapping of the report inside it, errors swallowed, nothing logged. Synthetic data only.
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OcrEngine, OcrResult, ShadowReport } from "@billie/finance-core";
import { ShadowNotes, ShadowSafetyPanel, StructuredReadNote } from "../src/components/ocr/ShadowSafetyPanel";
import { I18nProvider, LOCALES } from "../src/i18n";
import { SHADOW_REASON_CODES, shadowCopy } from "../src/i18n/shadowSafety";
import {
  captureStatementEngine, clearShadowCapture, rememberReceipt, rememberStatementDraft, shadowReceiptView, shadowStatementView, viewFromReport,
} from "../src/services/ocr/shadowReview";

const control = vi.hoisted(() => ({ throwInShadow: false }));
vi.mock("@billie/finance-core", async (original) => {
  const actual = await original<typeof import("@billie/finance-core")>();
  return { ...actual, shadowFinancialSafety: (...args: Parameters<typeof actual.shadowFinancialSafety>) => { if (control.throwInShadow) throw new Error("boom SECRET-TEXT"); return actual.shadowFinancialSafety(...args); } };
});

const SECRET = "ZZQSECRETMERCHANT 4711.99";
const line = (text: string, y: number, x = 10) => ({ text, x, y, width: 200, height: 12, confidence: 0.9, words: [] });
const ocrResult = (): OcrResult => ({
  engine: { id: "synthetic", version: "1" }, languages: ["en"], errors: [], unsupported: [],
  pages: [{ page: 1, width: 600, height: 800, rotation: 0, lines: [line(SECRET, 20), line("TOTAL 12.34", 40), line("2026-03-04", 60)] }],
});
const engineFor = (result: OcrResult): OcrEngine => ({ info: { id: "synthetic", location: "device", languages: ["en"] }, recognize: async () => result });

const report = (over: Partial<ShadowReport> = {}): ShadowReport => ({
  mode: "shadow", status: "ok", ledgerWriteAuthorized: false, docType: "statement", decision: "review_required", counts: { verified_candidate: 5, review_required: 2 },
  attention: [
    { target: "t3", decision: "review_required", reasons: ["date_bounded_on_one_side_only", "some_new_code"] },
    { target: "t7", decision: "suggested_correction", reasons: ["identity_fails"] },
  ],
  proposals: [{ from: 6, span: 1, differenceMinor: 500, candidates: [{ kind: "alternative_reading", transaction: "t7", fromMinor: 12345, toMinor: 12845, support: [] }], outcome: "suggested_correction", reasons: [] }],
  unfamiliar: [{ code: "odd_layout", severity: "soft" }], legacyComparison: null, ms: 1, error: null, ...over,
});

const stubDev = (value: boolean) => vi.stubEnv("DEV", value);
beforeEach(() => { control.throwInShadow = false; clearShadowCapture(); });
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("outside Development", () => {
  beforeEach(() => stubDev(false));
  it("captures nothing, returns no view and renders nothing", async () => {
    const engine = engineFor(ocrResult());
    expect(captureStatementEngine(engine)).toBe(engine);
    await engine.recognize({ images: [], languages: [] });
    rememberStatementDraft({ fileSha256: "a" });
    const draft = { fileSha256: "a", fallbackCurrency: "USD", effective: { dateOrder: null, decimal: ".", currency: "USD" } } as never;
    expect(shadowStatementView(draft, { today: "2026-03-05", deviceCurrency: "USD" })).toBeNull();
    const recognized = {};
    rememberReceipt(recognized, [ocrResult()]);
    expect(shadowReceiptView(recognized, null, { today: "2026-03-05", accountCurrency: null, bookCurrency: "USD" })).toBeNull();
    const view = viewFromReport("statement", report());
    const { container } = render(<I18nProvider initial="en"><ShadowSafetyPanel view={view} /><ShadowNotes notes={view.rows[2]} /></I18nProvider>);
    expect(container.innerHTML).toBe("");
  });
});

describe("in Development", () => {
  beforeEach(() => stubDev(true));

  it("maps a report to rows, receipt fields and proposals", () => {
    const statement = viewFromReport("statement", report());
    expect(statement.ledgerWriteAuthorized).toBe(false);
    expect(statement.decision).toBe("review_required");
    expect(statement.rows[2].map((note) => [note.code, note.dateCheck])).toEqual([["date_bounded_on_one_side_only", true], ["some_new_code", false]]);
    expect(statement.rows[6][0].code).toBe("identity_fails");
    expect(statement.proposals).toEqual([expect.objectContaining({ row: 7, kind: "alternative_reading", fromMinor: 12345, toMinor: 12845, applied: false })]);
    expect(statement.rowCount).toBe(7);
    const receipt = viewFromReport("receipt", report({ docType: "receipt", attention: [{ target: "receipt", decision: "review_required", reasons: ["day_month_order_not_proven", "minor_unit_not_evidenced", "book_currency_assumed", "single_witness_only"] }], proposals: [] }));
    expect(receipt.fields.date.map((note) => note.code)).toEqual(["day_month_order_not_proven"]);
    expect(receipt.fields.total.map((note) => note.code)).toEqual(["minor_unit_not_evidenced"]);
    expect(receipt.fields.currency.map((note) => note.code)).toEqual(["book_currency_assumed"]);
    expect(receipt.fields.receipt.map((note) => note.code)).toEqual(["single_witness_only"]);
  });

  it("shows the date note, the localized reasons and the proposal text", () => {
    const view = viewFromReport("statement", report());
    const { container, getByText } = render(<I18nProvider initial="en"><ShadowSafetyPanel view={view} rowsShown={8} /><ShadowNotes notes={view.rows[2]} /></I18nProvider>);
    expect(getByText("Dev · safety check (suggestions only, nothing is changed)")).toBeTruthy();
    expect(container.querySelector("[data-shadow-date-check]")?.textContent).toBe("Check this date");
    expect(getByText("The date is only bounded by its neighbours on one side.")).toBeTruthy();
    const generic = container.querySelector('li[title="some_new_code"]');
    expect(generic?.textContent).toBe("Needs review");
    expect(container.textContent).toContain("row 7: reading 123.45 as 128.45 would make the balances add up — not applied");
    expect(container.querySelector("[data-ledger-write-authorized='false']")).toBeTruthy();
  });

  it("swallows an exception inside the shadow call and leaves the import result unchanged", async () => {
    const result = ocrResult();
    const wrapped = captureStatementEngine(engineFor(result));
    const raw = await wrapped.recognize({ images: [], languages: [] });
    expect(raw).toBe(result);
    rememberStatementDraft({ fileSha256: "h1" });
    const draft = { fileSha256: "h1", fallbackCurrency: "USD", effective: { dateOrder: null, decimal: ".", currency: "USD" } } as never;
    expect(shadowStatementView(draft, { today: "2026-03-05", deviceCurrency: "USD" })).not.toBeNull();
    control.throwInShadow = true;
    expect(shadowStatementView(draft, { today: "2026-03-05", deviceCurrency: "USD" })).toBeNull();
    // A broken engine result is still passed through untouched.
    const garbage = { not: "a result" };
    const broken = captureStatementEngine({ info: engineFor(result).info, recognize: async () => garbage as never });
    expect(await broken.recognize({ images: [], languages: [] })).toBe(garbage);
    rememberStatementDraft({ fileSha256: "h2" });
    expect(shadowStatementView({ ...(draft as object), fileSha256: "h2" } as never, { today: "2026-03-05", deviceCurrency: "USD" })).toBeNull();
  });

  it("builds a receipt view from the captured result, and never logs OCR text", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    await captureStatementEngine(engineFor(ocrResult())).recognize({ images: [], languages: [] });
    rememberStatementDraft({ fileSha256: "h3" });
    const draft = { fileSha256: "h3", fallbackCurrency: "USD", effective: { dateOrder: null, decimal: ".", currency: "USD" } } as never;
    const statement = shadowStatementView(draft, { today: "2026-03-05", deviceCurrency: "USD" });
    const recognized = {};
    rememberReceipt(recognized, [ocrResult()]);
    const receipt = shadowReceiptView(recognized, null, { today: "2026-03-05", accountCurrency: null, bookCurrency: "USD" });
    expect(statement).not.toBeNull();
    expect(receipt?.kind).toBe("receipt");
    expect(receipt?.ledgerWriteAuthorized).toBe(false);
    const { container } = render(<I18nProvider initial="en"><ShadowSafetyPanel view={receipt} /><ShadowSafetyPanel view={statement} rowsShown={0} /></I18nProvider>);
    expect(container.querySelector("p [data-shadow-notes], p ul")).toBeNull();
    control.throwInShadow = true;
    shadowReceiptView(recognized, null, { today: "2026-03-05", accountCurrency: null, bookCurrency: "USD" });
    const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    const nestingWarning = spies.flatMap((spy) => spy.mock.calls).flat().find((message) =>
      typeof message === "string" && /validateDOMNesting|<ul>.*<p>|descendant of <p>/i.test(message)
    );
    expect(nestingWarning).toBeUndefined();
    expect(logged).not.toContain("ZZQSECRET");
    expect(logged).not.toContain("4711");
    spies.forEach((spy) => spy.mockRestore());
  });
});

describe("copy", () => {
  it("has every reason, in every language, and the required header", () => {
    expect(shadowCopy.en.header).toBe("Dev · safety check (suggestions only, nothing is changed)");
    for (const locale of LOCALES) {
      const copy = shadowCopy[locale];
      expect(Object.keys(copy.reasons).sort()).toEqual([...SHADOW_REASON_CODES].sort());
      expect(Object.keys(copy).sort()).toEqual(Object.keys(shadowCopy.en).sort());
      const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
      for (const key of ["proposalReading", "proposalSign", "proposalDuplicate", "proposalMissing", "proposalAmbiguous", "proposalNone", "misaligned", "decisionLabel", "structuredUsed", "structuredFallback"] as const) {
        expect(placeholders(copy[key]), `${locale}.${key}`).toBe(placeholders(shadowCopy.en[key]));
      }
    }
  });
});

describe("structured statement reading note", () => {
  const info = (over: Partial<import("@billie/finance-core").StructuredReadInfo> = {}): import("@billie/finance-core").StructuredReadInfo => ({
    used: true, fallback: null, docType: "bank_statement", header: "found", rows: 4, pages: [1, 2], currency: "USD", constraints: [{ code: "running_balance", holds: true, tested: 4, held: 4, differenceMinor: 0 }], issues: [], reviewCells: 0, ...over,
  });
  const show = (value: ReturnType<typeof info> | null) => render(<I18nProvider><StructuredReadNote info={value} /></I18nProvider>);

  it("renders nothing outside Development", () => {
    stubDev(false);
    expect(show(info()).container.innerHTML).toBe("");
  });

  it("shows the balance proof when used and the reason when the existing reader took over", () => {
    stubDev(true);
    expect(show(info()).container.textContent).toContain("4 of 4");
    cleanup();
    const view = show(info({ used: false, fallback: "date_order_ambiguous" }));
    expect(view.container.textContent).toContain("date_order_ambiguous");
    expect(view.container.querySelector("[data-ledger-write-authorized='false']")).not.toBeNull();
  });
});
