// On-device account screenshot recognition (src/accounts/screenshotOcr.ts), with a fake device
// engine: recognised lines -> text -> the assistant's proposals (services/accountScreenshot.ts). A
// credit limit or available credit is never the balance; a failed or cancelled read proposes nothing;
// nothing reaches the ledger before the person confirms. Synthetic screens only.
import type { OcrEngine, OcrLine, OcrResult } from "@billie/finance-core";
import { accountScreenshotRecognizer, recognizeAccountScreenshot } from "../../src/accounts/screenshotOcr";
import { BackendError } from "../../src/accounts/backend";
import { localBackend } from "../../src/accounts/localBackend";
import { screenshotProposals } from "../../src/services/accountScreenshot";

type Ledger = Parameters<typeof localBackend>[0]["ledger"];

/** A PNG header (signature + IHDR) declaring the given size; the fake engine never decodes it. */
function png(width = 1170, height = 2532): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}
const screenshot = (bytes = png(), name = "card.png") => new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "image/png" });

/** Observations as an engine returns them; each `[text, row, x]` (same row = same printed line). */
function result(observations: Array<[string, number, number?]>, errors: OcrResult["errors"] = []): OcrResult {
  const lines: OcrLine[] = observations.map(([text, row, x = 0]) => ({ text, x, y: row * 40, width: 300, height: 30, confidence: 0.9, words: [] }));
  return { engine: { id: "fake-device", version: "1" }, languages: ["en"], pages: [{ page: 1, width: 1170, height: 2532, rotation: 0, lines }], errors, unsupported: [] };
}
function fakeEngine(answer: (request: { signal?: AbortSignal }) => Promise<OcrResult>, location: "device" | "cloud" = "device") {
  const recognize = vi.fn(answer);
  const engine = { info: { id: "fake-device", location, languages: ["en"] }, recognize } as unknown as OcrEngine;
  const getEngine = vi.fn(async () => engine);
  return { recognize, getEngine };
}
const enabled = { enabled: true } as const;

describe("recognised lines -> proposed accounts", () => {
  it("a credit card screen: the current balance is proposed, never the limit or the available credit", async () => {
    const { getEngine, recognize } = fakeEngine(async () => result([
      ["Chase credit card", 0], ["•••• 4821", 1], ["Credit limit", 2, 0], ["$5,000.00", 2, 600], ["Available credit", 3, 0], ["$4,200.00", 3, 600],
      ["Current balance", 4, 0], ["$800.00", 4, 600],
    ]));
    const text = await recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine });
    expect(text.split("\n")).toContain("Credit limit   $5,000.00");
    const { proposals } = screenshotProposals(text);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ type: "credit_card", amount: "800.00", last4: "4821" });
    // The account_screenshot policy is passed on, and every request carries the languages and images.
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(recognize.mock.calls[0][0]).toMatchObject({ images: [{ page: 1, kind: "png" }] });
  });

  it("a stacked layout (label above the amount) still yields the balance", async () => {
    const { getEngine } = fakeEngine(async () => result([["Chase credit card", 0], ["Current balance", 1], ["$800.00", 2], ["Available credit", 3], ["$4,200.00", 4]]));
    const { proposals } = screenshotProposals(await recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine }));
    expect(proposals[0]).toMatchObject({ type: "credit_card", amount: "800.00" });
  });

  it.each([
    ["only a limit and available credit", [["Chase credit card", 0], ["Credit limit $5,000.00", 1], ["Available credit $4,200.00", 2]]],
    ["可透支余额 (credit line)", [["招商银行 信用卡", 0], ["可透支余额 ¥50,000.00", 1]]],
    ["授信余额", [["招商银行 信用卡", 0], ["授信余额 50,000.00元", 1]]],
  ] as Array<[string, Array<[string, number]>]>)("%s: no balance is proposed", async (_name, observations) => {
    const { getEngine } = fakeEngine(async () => result(observations));
    const { proposals } = screenshotProposals(await recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine }));
    expect(proposals).toHaveLength(1);
    expect(proposals[0].amount).toBe("");
  });

  it("a screen without text gives no proposal", async () => {
    const { getEngine } = fakeEngine(async () => result([]));
    const text = await recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine });
    expect(text).toBe("");
    expect(screenshotProposals(text).proposals).toEqual([]);
  });
});

describe("failed or cancelled reads propose nothing", () => {
  it("an engine failure rejects with 'failed' and the same file can be read again", async () => {
    let calls = 0;
    const { getEngine } = fakeEngine(async () => { calls += 1; if (calls === 1) throw new Error("engine crashed"); return result([["Chase credit card", 0], ["Current balance $800.00", 1]]); });
    const file = screenshot();
    await expect(recognizeAccountScreenshot(file, undefined, { ...enabled, getEngine })).rejects.toMatchObject({ name: "BackendError", kind: "failed" });
    // The File object is untouched: a retry reads it without choosing it again.
    const again = await recognizeAccountScreenshot(file, undefined, { ...enabled, getEngine });
    expect(screenshotProposals(again).proposals[0].amount).toBe("800.00");
  });

  it("a page error alongside text is a failure, not a half-read proposal", async () => {
    const { getEngine } = fakeEngine(async () => result([["Current balance $800.00", 0]], [{ page: 2, code: "recognition_failed", message: "x" }]));
    await expect(recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine })).rejects.toMatchObject({ kind: "failed" });
  });

  it("cancelling while the engine reads rejects with 'aborted'", async () => {
    const controller = new AbortController();
    const { getEngine } = fakeEngine(({ signal }) => new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(Object.assign(new Error("stopped"), { name: "AbortError" })));
      controller.abort();
    }));
    await expect(recognizeAccountScreenshot(screenshot(), controller.signal, { ...enabled, getEngine })).rejects.toMatchObject({ kind: "aborted" });
  });

  it("an already cancelled request never reaches the engine", async () => {
    const controller = new AbortController();
    controller.abort();
    const { getEngine, recognize } = fakeEngine(async () => result([["Current balance $800.00", 0]]));
    await expect(recognizeAccountScreenshot(screenshot(), controller.signal, { ...enabled, getEngine })).rejects.toMatchObject({ kind: "aborted" });
    expect(recognize).not.toHaveBeenCalled();
  });

  it("no on-device engine -> 'unavailable'; a cloud engine is refused the same way", async () => {
    await expect(recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine: async () => null })).rejects.toMatchObject({ kind: "unavailable" });
    const cloud = fakeEngine(async () => result([["Current balance $800.00", 0]]), "cloud");
    await expect(recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine: cloud.getEngine })).rejects.toMatchObject({ kind: "unavailable" });
    expect(cloud.recognize).not.toHaveBeenCalled();
  });

  it("an oversized or unsupported file is refused before any engine is looked up", async () => {
    const { getEngine } = fakeEngine(async () => result([]));
    await expect(recognizeAccountScreenshot(screenshot(png(10_000, 10_000)), undefined, { ...enabled, getEngine })).rejects.toMatchObject({ kind: "invalid" });
    await expect(recognizeAccountScreenshot(new File([new TextEncoder().encode("hello")], "notes.txt"), undefined, { ...enabled, getEngine })).rejects.toMatchObject({ kind: "invalid" });
    expect(getEngine).not.toHaveBeenCalled();
  });

  it("errors are BackendErrors, so the assistant shows its own messages", async () => {
    const { getEngine } = fakeEngine(async () => { throw new Error("boom"); });
    await expect(recognizeAccountScreenshot(screenshot(), undefined, { ...enabled, getEngine })).rejects.toBeInstanceOf(BackendError);
  });
});

describe("nothing is written before confirmation", () => {
  it("recognition and proposals never call the ledger", async () => {
    const touched: string[] = [];
    const ledger = new Proxy({}, { get: (_target, key) => { touched.push(String(key)); return () => { throw new Error(`ledger.${String(key)} called`); }; } }) as unknown as Ledger;
    const refresh = vi.fn(async () => {});
    const { getEngine } = fakeEngine(async () => result([["Chase credit card", 0], ["Current balance $800.00", 1]]));
    const backend = { ...localBackend({ ledger, rows: () => [], today: () => "2026-12-02", primary: () => "USD", refresh }), recognize: accountScreenshotRecognizer({ ...enabled, getEngine }) };
    const { proposals } = screenshotProposals(await backend.recognize!(screenshot()));
    expect(proposals[0].amount).toBe("800.00");
    expect(touched).toEqual([]);
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("availability", () => {
  it("the recognizer exists only when the workflow is on", () => {
    expect(accountScreenshotRecognizer({ enabled: false })).toBeUndefined();
    expect(typeof accountScreenshotRecognizer(enabled)).toBe("function");
  });
  it("a direct call with the workflow off is refused before anything is read", async () => {
    const { getEngine } = fakeEngine(async () => result([]));
    await expect(recognizeAccountScreenshot(screenshot(), undefined, { enabled: false, getEngine })).rejects.toMatchObject({ kind: "unavailable" });
    expect(getEngine).not.toHaveBeenCalled();
  });
});
