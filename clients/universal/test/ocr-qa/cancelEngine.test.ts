// QA (D2): cancellation at every phase for the PP-OCRv6 engine, directly and behind the orchestrator, then reuse.
import { OcrEngineError } from "@billie/finance-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import type { TestWorker } from "../ocrOnnx/inProcessWorker";
import { deferred, makeEngine, png, timerLedger, white, workerDeps } from "./ppocrHarness";

const workers: TestWorker[] = [];
const ledger = timerLedger();
beforeEach(() => { workers.length = 0; ledger.install(); });
afterEach(async () => { ledger.restore(); });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const input = (pages: number[], extra: object = {}) => ({ images: pages.map(png), languages: ["en"], documentType: "statement" as const, ...extra });

describe("engine cancellation (v2 face)", () => {
  it("before load: nothing starts, typed cancelled pages, next document works", async () => {
    const engine = makeEngine(workers);
    const controller = new AbortController();
    controller.abort();
    const out = await engine.recognize(input([1, 2], { signal: controller.signal }));
    expect(out.errors.map((e) => [e.page, e.code])).toEqual([[1, "cancelled"], [2, "cancelled"]]);
    expect(out.errors.some((e) => e.code === "engine_unavailable" || e.code === "recognition_failed")).toBe(false);
    expect(out.health).toBeUndefined();
    expect(workers).toHaveLength(0);
    const next = await engine.recognize(input([1]));
    expect(next.errors).toEqual([]);
    expect(next.pages).toHaveLength(1);
    await engine.shutdown();
  });

  it("during model load: rejects with cancelled (AbortError), the Worker is terminated, the next document loads a new Worker", async () => {
    const gate = deferred();
    let first = true;
    const engine = makeEngine(workers, workerDeps({ runtime: async () => { if (first) { first = false; await gate.promise; } return { version: "t", createSession: async () => { throw new Error("x"); }, tensor: (d, dims) => ({ data: d, dims }) }; } }));
    const controller = new AbortController();
    const running = engine.recognize(input([1], { signal: controller.signal })).catch((e: unknown) => e);
    await vi.waitFor(() => expect(workers[0]?.received.length).toBe(1));
    controller.abort();
    const error = await running;
    expect(error).toBeInstanceOf(OcrEngineError);
    expect((error as OcrEngineError).code).toBe("cancelled");
    expect(workers[0].terminated).toBe(true);
    expect(await engine.health()).toMatchObject({ status: "uninitialized" }); // a cancelled load is not a load failure
    gate.resolve();
    // reuse with a healthy runtime
    const healthy = makeEngine(workers);
    expect((await healthy.recognize(input([1]))).pages).toHaveLength(1);
    await healthy.shutdown();
  });

  it("the same engine object is reusable after a load cancel (second document, fresh Worker)", async () => {
    let calls = 0;
    const hold = deferred();
    const engine = makeEngine(workers, workerDeps({ runtime: async () => { calls += 1; if (calls === 1) await hold.promise; return { version: "t", createSession: async (m) => workerDeps().runtime("").then((r) => r.createSession(m)), tensor: (d, dims) => ({ data: d, dims }) }; } }));
    const controller = new AbortController();
    const running = engine.recognize(input([1], { signal: controller.signal })).catch((e: unknown) => e);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    controller.abort();
    await running;
    const next = await engine.recognize(input([1, 2]));
    expect(next.errors).toEqual([]);
    expect(next.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    await engine.shutdown();
    hold.resolve();
  });

  it("mid-page: typed cancelled for that page and every later page, the Worker is terminated, no further decode, next document works", async () => {
    const pageStarted = deferred();
    let decodes = 0;
    const engine = makeEngine(workers, workerDeps({ decode: async () => { decodes += 1; if (decodes === 1) { pageStarted.resolve(); return new Promise(() => undefined); } return white; } }));
    const controller = new AbortController();
    const running = engine.recognize(input([1, 2, 3], { signal: controller.signal }));
    await pageStarted.promise;
    controller.abort();
    const out = await running;
    expect(out.errors.map((e) => [e.page, e.code])).toEqual([[1, "cancelled"], [2, "cancelled"], [3, "cancelled"]]);
    expect(out.errors.every((e) => e.native === undefined)).toBe(true);
    expect(out.health).toBeUndefined(); // a cancel is not an engine fault
    expect(decodes).toBe(1);
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].received.filter((m) => m.type === "page")).toHaveLength(1);
    const next = await engine.recognize(input([1]));
    expect(next.pages).toHaveLength(1);
    expect(workers).toHaveLength(2);
    await engine.shutdown();
  });

  it("between pages of a multi-page document: pages read before the cancel are kept, the rest are cancelled and never sent", async () => {
    const engine = makeEngine(workers);
    const controller = new AbortController();
    const out = await engine.recognize(input([1, 2, 3], { signal: controller.signal, onEvent: (event: { type: string; page?: number }) => { if (event.type === "page" && event.page === 1) controller.abort(); } }));
    expect(out.pages.map((p) => p.page)).toEqual([1]);
    expect(out.errors.map((e) => [e.page, e.code])).toEqual([[2, "cancelled"], [3, "cancelled"]]);
    expect(workers[0].received.filter((m) => m.type === "page")).toHaveLength(1);
    expect(workers).toHaveLength(1);
    // The Worker was healthy and idle: it is kept for the next document and released after the idle limit.
    const next = await engine.recognize(input([1, 2]));
    expect(next.errors).toEqual([]);
    expect(workers).toHaveLength(1);
    await engine.shutdown();
  });

  it("after completion: aborting later changes nothing and leaves the engine usable", async () => {
    const engine = makeEngine(workers);
    const controller = new AbortController();
    const out = await engine.recognize(input([1], { signal: controller.signal }));
    controller.abort();
    expect(out.errors).toEqual([]);
    expect(workers[0].terminated).toBe(false);
    const next = await engine.recognize(input([1]));
    expect(next.pages).toHaveLength(1);
    expect(workers).toHaveLength(1);
    await engine.shutdown();
  });

  it("no dangling timers and no unhandled rejections after cancels at every phase and shutdown", async () => {
    const engine = makeEngine(workers, workerDeps(), { limits: { idle: 20, load: 5_000, page: 5_000 } });
    const phases: Array<(c: AbortController) => Promise<unknown>> = [
      async (c) => { c.abort(); return engine.recognize(input([1], { signal: c.signal })); },
      async (c) => engine.recognize(input([1, 2], { signal: c.signal, onEvent: (e: { type: string }) => { if (e.type === "engine") c.abort(); } })).catch(() => undefined),
      async (c) => engine.recognize(input([1, 2], { signal: c.signal, onEvent: (e: { type: string; page?: number }) => { if (e.type === "page") c.abort(); } })),
    ];
    for (const phase of phases) await phase(new AbortController());
    await engine.recognize(input([1]));
    await engine.shutdown();
    await wait(60);
    expect(ledger.live).toEqual([]);
    expect(ledger.unhandled).toEqual([]);
  });
});

describe("engine cancellation behind the orchestrator", () => {
  function setup(deps = workerDeps(), limits = {}) {
    const engine = makeEngine(workers, deps, { limits: { idle: 40, ...limits } });
    const orchestrator = new OcrOrchestrator({ platform: "web", cancelGraceMs: 200 });
    orchestrator.register(engine);
    return { engine, orchestrator };
  }
  const request = (pages: number[], extra: object = {}) => ({ images: pages.map(png), languages: ["en"], documentType: "statement" as const, ...extra });

  it("abort before the call, during load, mid-page and between pages: always a cancelled rejection, never a fault; the next document succeeds", async () => {
    const holdLoad = deferred();
    let loads = 0;
    const holdPage = deferred();
    let decodes = 0;
    const { orchestrator } = setup(workerDeps({
      runtime: async () => { loads += 1; if (loads === 1) await holdLoad.promise; return workerDeps().runtime(""); },
      decode: async () => { decodes += 1; if (decodes === 2) { holdPage.resolve(); return new Promise(() => undefined); } return white; },
    }));
    const outcomes: string[] = [];
    const settle = (p: Promise<unknown>) => p.then(() => "resolved", (e: OcrEngineError) => `${e.code}`);

    const pre = new AbortController(); pre.abort();
    outcomes.push(await settle(orchestrator.recognize(request([1], { signal: pre.signal }))));

    const duringLoad = new AbortController();
    const p2 = settle(orchestrator.recognize(request([1], { signal: duringLoad.signal })));
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    duringLoad.abort();
    outcomes.push(await p2);
    expect(workers[0].terminated).toBe(false); // see D-29: the shared init keeps running
    holdLoad.resolve();
    await wait(10);

    // mid-page (second decode)
    const midPage = new AbortController();
    const p3 = settle(orchestrator.recognize(request([1, 2, 3], { signal: midPage.signal })));
    await holdPage.promise;
    midPage.abort();
    outcomes.push(await p3);
    expect(decodes).toBe(2);

    // between pages
    const between = new AbortController();
    const p4 = settle(orchestrator.recognize(request([1, 2, 3], { signal: between.signal, onEvent: (e: { type: string; page?: number }) => { if (e.type === "page" && e.page === 1) between.abort(); } })));
    outcomes.push(await p4);
    expect(outcomes).toEqual(["cancelled", "cancelled", "cancelled", "cancelled"]);

    const final = await orchestrator.recognize(request([1, 2]));
    expect(final.pages.map((p) => p.page)).toEqual([1, 2]);
    expect(final.errors).toEqual([]);
    await orchestrator.shutdown();
  });

  it("an abort during model load does not leave a loaded Worker resident (it is released after the idle limit)", async () => {
    const holdLoad = deferred();
    const { orchestrator } = setup(workerDeps({ runtime: async () => { await holdLoad.promise; return workerDeps().runtime(""); } }));
    const controller = new AbortController();
    const running = orchestrator.recognize(request([1], { signal: controller.signal })).catch((e: unknown) => e);
    await vi.waitFor(() => expect(workers).toHaveLength(1));
    controller.abort();
    await running;
    holdLoad.resolve(); // the load finishes after nobody wants it
    await wait(250); // idle limit is 40 ms
    expect(workers[0].terminated).toBe(true);
    await orchestrator.shutdown();
  });
});
