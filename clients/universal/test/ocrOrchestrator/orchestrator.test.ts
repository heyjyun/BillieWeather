// OCR orchestrator with fake engines and a manual clock: deadlines, fallback, circuit breaker,
// queue, concurrency, cancellation, routing. No real engine, no real time, synthetic data only.
import { OCR_ENGINE_ID, OcrEngineError, type OcrEngineAttempt, type OcrEvent } from "@billie/finance-core";
import { CircuitBreaker } from "../../src/services/ocr/orchestrator/breaker";
import { OcrOrchestrator, type OcrOrchestratorOptions } from "../../src/services/ocr/orchestrator/orchestrator";
import { OcrStats } from "../../src/services/ocr/orchestrator/stats";
import { crashes, fakeEngine, flush, hangsButStops, hangsForever, ManualClock, output, readsAll, request, SECRET_TEXT, slow } from "./helpers";

function setup(options: Partial<OcrOrchestratorOptions> = {}) {
  const clock = new ManualClock();
  const stats = new OcrStats(null);
  const orchestrator = new OcrOrchestrator({ platform: "macos", clock, stats, cancelGraceMs: 2_000, ...options });
  return { clock, stats, orchestrator };
}
const summary = (attempts: OcrEngineAttempt[]) => attempts.map((attempt) => [attempt.engine.id, attempt.outcome, attempt.code ?? null]);

describe("deadlines", () => {
  it("an engine that hangs in initialisation times out, is shut down, and the next engine reads the document", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { init: "hang" });
    const b = fakeEngine("bb", clock);
    orchestrator.register(a.engine, { priority: 0, deadlines: { initMs: 1_000 } });
    orchestrator.register(b.engine, { priority: 1 });
    const pending = orchestrator.recognize(request([1, 2]));
    await clock.advance(1_000);
    const result = await pending;
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "bb"], [2, "bb"]]);
    expect(summary(result.attempts)).toEqual([["aa", "timeout", "init_timeout"], ["bb", "success", null]]);
    expect(result.attempts[0].phase).toBe("init");
    expect(a.calls.recognize).toEqual([]);
    expect(a.calls.shutdown).toBe(1);
    expect(orchestrator.status()[0]).toMatchObject({ lifecycle: "idle", lastError: "init_timeout" });
    expect(result.warnings).toContain("fallback_used");
  });

  it("initialisation and recognition have separate deadlines", async () => {
    const { clock, orchestrator } = setup();
    // 900 ms to load (limit 1 000) and 1 500 ms to read (limit 2 000): both within their own limits, not their sum.
    const a = fakeEngine("aa", clock, { init: 900, recognize: slow("aa", 1_500) });
    orchestrator.register(a.engine, { deadlines: { initMs: 1_000, recognizeBaseMs: 2_000, recognizePerPageMs: 0 } });
    const pending = orchestrator.recognize(request([1]));
    await clock.advance(2_400);
    const result = await pending;
    expect(result.attempts[0]).toMatchObject({ outcome: "success", initMs: 900, recognizeMs: 1_500 });
    expect(result.durationMs).toBe(2_400);
    expect(clock.pendingTimers).toBe(0);
  });

  it("an engine that hangs in recognition is stopped at its deadline and the whole document goes to the next engine", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { recognize: hangsButStops });
    const b = fakeEngine("bb", clock);
    orchestrator.register(a.engine, { priority: 0, deadlines: { recognizeBaseMs: 1_000, recognizePerPageMs: 500 } });
    orchestrator.register(b.engine, { priority: 1 });
    const pending = orchestrator.recognize(request([1, 2, 3]));
    await clock.advance(2_499);
    expect(b.calls.recognize).toEqual([]);
    await clock.advance(1);
    const result = await pending;
    expect(b.calls.recognize).toEqual([[1, 2, 3]]);
    expect(summary(result.attempts)).toEqual([["aa", "timeout", "recognize_timeout"], ["bb", "success", null]]);
    expect(a.calls.cancel).toBe(1);
    expect(a.calls.shutdown).toBe(0); // it stopped within the grace period
    expect(orchestrator.status()[0].consecutiveFailures).toBe(1);
  });
});

describe("failures and fallback", () => {
  it("a crashing engine falls back; a lone crashing engine rejects with the structured error and the attempts", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { recognize: crashes }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    const result = await orchestrator.recognize(request([1]));
    expect(summary(result.attempts)).toEqual([["aa", "failed", "crashed"], ["bb", "success", null]]);

    const lone = setup();
    lone.orchestrator.register(fakeEngine("aa", lone.clock, { recognize: crashes }).engine);
    const error = await lone.orchestrator.recognize(request([1])).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OcrEngineError);
    expect(error).toMatchObject({ code: "crashed", engine: "aa", phase: "recognize", retryable: true, message: "ocr_crashed" });
    expect(summary((error as OcrEngineError).attempts)).toEqual([["aa", "failed", "crashed"]]);
  });

  it("a failing initialisation is reported without the engine's own message", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { init: "throw" }).engine);
    const error = (await orchestrator.recognize(request([1])).then(() => null, (caught: unknown) => caught)) as OcrEngineError;
    expect(error).toMatchObject({ code: "init_failed", phase: "init", message: "ocr_init_failed" });
    expect(JSON.stringify({ ...error, message: error.message })).not.toMatch(/Users|onnx/);
  });

  it("keeps the pages the first engine read and sends only the failed ones to the next", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { recognize: async () => output("aa", [1, 3], [{ page: 2, code: "recognition_failed", message: "Text recognition failed." }, { page: 4, code: "decode_failed", message: "bad image" }]) });
    const b = fakeEngine("bb", clock);
    orchestrator.register(a.engine, { priority: 0 });
    orchestrator.register(b.engine, { priority: 1 });
    const result = await orchestrator.recognize(request([1, 2, 3, 4]));
    // Page 4's image could not be decoded: that is the input, not the engine, so it is not retried.
    expect(b.calls.recognize).toEqual([[2]]);
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "aa"], [2, "bb"], [3, "aa"]]);
    expect(result.errors).toEqual([{ page: 4, code: "decode_failed", message: "bad image" }]);
    expect(result).toMatchObject({ partial: true, missingPages: [4], engine: { id: "aa" } });
    expect(summary(result.attempts)).toEqual([["aa", "partial", null], ["bb", "success", null]]);
    expect(result.attempts[0]).toMatchObject({ pagesRequested: [1, 2, 3, 4], pagesRead: [1, 3] });
  });

  it("returns a partial result when no engine can read a page, with the last engine's reason", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { recognize: async () => output("aa", [1]) }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock, { recognize: async () => output("bb", [], [{ page: 2, code: "engine_unavailable", message: "x" }]) }).engine, { priority: 1 });
    const result = await orchestrator.recognize(request([1, 2]));
    expect(result.missingPages).toEqual([2]);
    expect(result.errors).toEqual([{ page: 2, code: "engine_unavailable", message: "x" }]);
    expect(summary(result.attempts)).toEqual([["aa", "partial", null], ["bb", "failed", null]]);
  });

  it("an engine that returns no result object is treated as invalid and skipped over", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { recognize: async () => null as never }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    const result = await orchestrator.recognize(request([1]));
    expect(summary(result.attempts)).toEqual([["aa", "failed", "invalid_result"], ["bb", "success", null]]);
  });

  it("tries engines by priority, then registration order", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("cc", clock).engine, { priority: 5 });
    orchestrator.register(fakeEngine("aa", clock, { recognize: crashes }).engine, { priority: 1 });
    orchestrator.register(fakeEngine("bb", clock, { recognize: crashes }).engine, { priority: 1 });
    const result = await orchestrator.recognize(request([1]));
    expect(summary(result.attempts)).toEqual([["aa", "failed", "crashed"], ["bb", "failed", "crashed"], ["cc", "success", null]]);
  });

  it("skips engines whose probe says unavailable, and says so when none is left", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { available: false });
    orchestrator.register(a.engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    expect(summary((await orchestrator.recognize(request([1]))).attempts)).toEqual([["aa", "skipped", "unavailable"], ["bb", "success", null]]);
    await orchestrator.recognize(request([1]));
    expect(a.calls.available).toBe(1); // probed once

    const none = setup();
    none.orchestrator.register(fakeEngine("aa", none.clock, { available: false }).engine);
    await expect(none.orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "unavailable" });
  });

  it("refuses malformed requests and cloud or badly named engines", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock).engine);
    await expect(orchestrator.recognize(request([]))).rejects.toMatchObject({ code: "invalid_input" });
    await expect(orchestrator.recognize({ ...request([1]), images: [...request([1]).images, ...request([1]).images] })).rejects.toMatchObject({ code: "invalid_input" });
    const cloud = fakeEngine("cloud", clock).engine;
    expect(() => orchestrator.register({ ...cloud, descriptor: { ...cloud.descriptor, location: "cloud" } })).toThrow(/on-device/);
    const named = fakeEngine("Chase statement.pdf", clock).engine;
    expect(() => orchestrator.register(named)).toThrow();
    expect(() => orchestrator.register(fakeEngine("aa", clock).engine)).toThrow(/already/);
  });
});

describe("circuit breaker", () => {
  it("opens after repeated faults, probes once after the cooldown, and closes on success", async () => {
    const { clock, orchestrator } = setup({ breaker: { failureThreshold: 2, cooldownMs: 1_000, maxCooldownMs: 4_000 } });
    const a = fakeEngine("aa", clock, { recognize: [crashes, crashes, crashes, readsAll("aa")] });
    orchestrator.register(a.engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    await orchestrator.recognize(request([1]));
    await orchestrator.recognize(request([1]));
    expect(orchestrator.status()[0].breaker).toBe("open");
    const skipped = await orchestrator.recognize(request([1]));
    expect(summary(skipped.attempts)).toEqual([["aa", "skipped", "circuit_open"], ["bb", "success", null]]);
    expect(a.calls.recognize.length).toBe(2);

    await clock.advance(1_000);
    expect(orchestrator.status()[0].breaker).toBe("half_open");
    await orchestrator.recognize(request([1])); // the probe fails: open again, cooldown doubled
    expect(a.calls.recognize.length).toBe(3);
    await clock.advance(1_000);
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "open", retryAfterMs: 1_000 });
    await clock.advance(1_000);
    expect(orchestrator.status()[0].breaker).toBe("half_open");
    const recovered = await orchestrator.recognize(request([1]));
    expect(summary(recovered.attempts)).toEqual([["aa", "success", null]]);
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "closed", consecutiveFailures: 0 });
  });

  it("does not count unreadable pages or caller cancellation as engine faults", async () => {
    const { clock, orchestrator } = setup({ breaker: { failureThreshold: 1, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    orchestrator.register(fakeEngine("aa", clock, { recognize: [async () => output("aa", [], [{ page: 1, code: "recognition_failed", message: "" }]), hangsButStops] }).engine);
    await orchestrator.recognize(request([1]));
    expect(orchestrator.status()[0].breaker).toBe("closed");
    const controller = new AbortController();
    const pending = orchestrator.recognize(request([1], { signal: controller.signal }));
    await flush();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await clock.advance(10);
    expect(orchestrator.status()[0].breaker).toBe("closed");
  });

  it("allows exactly one probe while half-open", async () => {
    const clock = new ManualClock();
    const breaker = new CircuitBreaker(clock, { failureThreshold: 1, cooldownMs: 100, maxCooldownMs: 100 });
    breaker.failure();
    expect(breaker.tryAcquire()).toBe(false);
    await clock.advance(100);
    expect(breaker.state).toBe("half_open");
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
    breaker.success();
    expect(breaker.state).toBe("closed");
  });

  it("rejects with circuit_open and a retry time when every engine is cooling down", async () => {
    const { clock, orchestrator } = setup({ breaker: { failureThreshold: 1, cooldownMs: 5_000, maxCooldownMs: 5_000 } });
    orchestrator.register(fakeEngine("aa", clock, { recognize: crashes }).engine);
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "crashed" });
    await clock.advance(1_000);
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "circuit_open", retryable: true, retryAfterMs: 4_000 });
  });
});

describe("cancellation", () => {
  it("acknowledges at once even when the engine ignores it, then shuts the engine down before freeing the slot", async () => {
    const { clock, orchestrator, stats } = setup({ queueLimit: 4 });
    const a = fakeEngine("aa", clock, { recognize: [hangsForever, readsAll("aa")] });
    orchestrator.register(a.engine);
    const controller = new AbortController();
    const first = orchestrator.recognize(request([1], { signal: controller.signal }));
    await flush();
    const second = orchestrator.recognize(request([1]));
    await flush();
    expect(orchestrator.queueDepth).toEqual({ running: 1, waiting: 1 });

    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError", code: "cancelled" });
    expect(clock.now()).toBe(0); // acknowledged with no time passing
    await flush();
    expect(a.calls.cancel).toBe(1);
    expect(orchestrator.queueDepth).toEqual({ running: 1, waiting: 1 }); // still stopping the engine

    await clock.advance(2_000); // grace period: the engine never stopped, so it is shut down
    expect(a.calls.shutdown).toBe(1);
    const result = await second;
    expect(result.engine.id).toBe("aa");
    expect(a.calls.init).toBe(2); // initialised again after the forced shutdown
    expect(stats.snapshot()[0]).toMatchObject({ count: 2, failures: 1, successes: 1 });
  });

  it("a job cancelled while waiting leaves the queue without reaching an engine", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { recognize: [slow("aa", 100), readsAll("aa")] });
    orchestrator.register(a.engine);
    const first = orchestrator.recognize(request([1]));
    const controller = new AbortController();
    const waiting = orchestrator.recognize(request([2], { signal: controller.signal }));
    await flush();
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(orchestrator.queueDepth.waiting).toBe(0);
    await clock.advance(100);
    await first;
    expect(a.calls.recognize).toEqual([[1]]);
  });

  it("an already-aborted signal is refused before anything starts", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock);
    orchestrator.register(a.engine);
    const controller = new AbortController();
    controller.abort();
    await expect(orchestrator.recognize(request([1], { signal: controller.signal }))).rejects.toMatchObject({ name: "AbortError" });
    expect(a.calls.recognize).toEqual([]);
  });
});

describe("queue and concurrency", () => {
  it("refuses work beyond the queue at once", async () => {
    const { clock, orchestrator } = setup({ concurrency: 1, queueLimit: 1 });
    orchestrator.register(fakeEngine("aa", clock, { recognize: slow("aa", 100) }).engine);
    const running = orchestrator.recognize(request([1]));
    const queued = orchestrator.recognize(request([1]));
    await flush();
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "queue_full", retryable: true });
    await clock.advance(100);
    await clock.advance(100);
    const [first, second] = await Promise.all([running, queued]);
    expect(first.queuedMs).toBe(0);
    expect(second.queuedMs).toBe(100);
  });

  it("never runs more recognitions than the global limit, nor more per engine than the engine allows", async () => {
    const global = setup({ concurrency: 2, queueLimit: 10 });
    const a = fakeEngine("aa", global.clock, { recognize: slow("aa", 50), maxConcurrency: 4 });
    global.orchestrator.register(a.engine);
    const jobs = [1, 2, 3, 4, 5].map((n) => global.orchestrator.recognize(request([n])));
    await global.clock.advance(300);
    await Promise.all(jobs);
    expect(a.state.maxInflight).toBe(2);

    const perEngine = setup({ concurrency: 3, queueLimit: 10 });
    const b = fakeEngine("bb", perEngine.clock, { recognize: slow("bb", 50), maxConcurrency: 1 });
    perEngine.orchestrator.register(b.engine);
    const more = [1, 2, 3].map((n) => perEngine.orchestrator.recognize(request([n])));
    await perEngine.clock.advance(300);
    await Promise.all(more);
    expect(b.state.maxInflight).toBe(1);
  });

  it("shutdown refuses waiting and new work and shuts every engine down", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock, { recognize: hangsButStops });
    orchestrator.register(a.engine);
    const running = orchestrator.recognize(request([1]));
    const waiting = orchestrator.recognize(request([2]));
    await flush();
    const done = orchestrator.shutdown();
    await expect(waiting).rejects.toMatchObject({ code: "shutdown" });
    await expect(running).rejects.toMatchObject({ code: "shutdown" });
    await clock.advance(2_000);
    await done;
    expect(a.calls.shutdown).toBeGreaterThanOrEqual(1);
    await expect(orchestrator.recognize(request([1]))).rejects.toMatchObject({ code: "shutdown" });
  });
});

describe("routing", () => {
  it("prefers engines that cover every requested language, warns when only some are covered, and ignores engines with none", async () => {
    const { clock, orchestrator } = setup();
    const english = fakeEngine("en-only", clock, { languages: ["en"] });
    const korean = fakeEngine("ko-only", clock, { languages: ["ko"] });
    const full = fakeEngine("full", clock, { recognize: crashes });
    orchestrator.register(english.engine, { priority: 0 });
    orchestrator.register(korean.engine, { priority: 0 });
    orchestrator.register(full.engine, { priority: 9 });
    const result = await orchestrator.recognize(request([1], { languages: ["en", "zh-Hant"] }));
    expect(summary(result.attempts)).toEqual([["full", "failed", "crashed"], ["en-only", "success", null]]);
    expect(result.warnings).toContain("language_unsupported:zh-Hant");
    expect(korean.calls.recognize).toEqual([]);
  });

  it("routes by document type; a generic request accepts every engine", async () => {
    const { clock, orchestrator } = setup();
    const receipts = fakeEngine("receipts", clock, { documentTypes: ["receipt"] });
    const statements = fakeEngine("statements", clock, { documentTypes: ["statement"] });
    orchestrator.register(receipts.engine, { priority: 0 });
    orchestrator.register(statements.engine, { priority: 1 });
    expect((await orchestrator.recognize(request([1], { documentType: "statement" }))).engine.id).toBe("statements");
    expect((await orchestrator.recognize(request([1], { documentType: "receipt" }))).engine.id).toBe("receipts");
    expect((await orchestrator.recognize(request([1], { documentType: "generic" }))).engine.id).toBe("receipts");
    await expect(orchestrator.recognize(request([1], { documentType: "account_screenshot" }))).rejects.toMatchObject({ code: "no_engine" });
  });

  it("follows the capability controls and the platform", async () => {
    const clock = new ManualClock();
    const vision = fakeEngine("apple-vision", clock, { family: "apple-vision", platforms: ["macos"] });
    const tesseract = fakeEngine("tesseract-js", clock, { family: "tesseract" });
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, allowEngine: (descriptor) => descriptor.family !== "apple-vision", allowDocumentType: (type) => type !== "statement" });
    orchestrator.register(vision.engine, { priority: 0 });
    orchestrator.register(tesseract.engine, { priority: 1 });
    expect(orchestrator.engines().map((engine) => engine.id)).toEqual(["tesseract-js"]);
    expect((await orchestrator.recognize(request([1]))).engine.id).toBe("tesseract-js");
    await expect(orchestrator.recognize(request([1], { documentType: "statement" }))).rejects.toMatchObject({ code: "disabled" });

    const onlyVision = new OcrOrchestrator({ platform: "macos", clock, allowEngine: () => false });
    onlyVision.register(fakeEngine("apple-vision", clock, { family: "apple-vision" }).engine);
    await expect(onlyVision.recognize(request([1]))).rejects.toMatchObject({ code: "disabled" });

    const windows = new OcrOrchestrator({ platform: "windows", clock });
    windows.register(fakeEngine("apple-vision", clock, { platforms: ["macos"] }).engine);
    expect(windows.engines()).toEqual([]);
    await expect(windows.recognize(request([1]))).rejects.toMatchObject({ code: "no_engine" });
  });
});

describe("health", () => {
  it("reports each engine's health, and a hung health check as unavailable", async () => {
    const { clock, orchestrator } = setup();
    const ok = fakeEngine("aa", clock);
    const hung = fakeEngine("bb", clock);
    hung.engine.health = () => new Promise(() => undefined);
    orchestrator.register(ok.engine);
    orchestrator.register(hung.engine);
    const pending = orchestrator.health();
    await clock.advance(2_000);
    expect(await pending).toEqual({ aa: { status: "ready" }, bb: { status: "unavailable", reason: "health_timeout" } });
  });
});

describe("progress events", () => {
  /** Every event must be ids and numbers only: no document text, ever. */
  const expectNoText = (events: OcrEvent[]) => {
    const json = JSON.stringify(events);
    for (const piece of SECRET_TEXT.split(" ")) expect(json).not.toContain(piece);
    for (const event of events) {
      expect(Object.keys(event).every((key) => ["type", "id", "version", "page", "total"].includes(key))).toBe(true);
      if (event.type === "engine") expect(event.id).toMatch(OCR_ENGINE_ID);
    }
  };

  it("a fallback emits exactly one fallback event, between the two engines' events", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { recognize: crashes }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    const events: OcrEvent[] = [];
    const result = await orchestrator.recognize(request([1, 2], { onEvent: (event) => events.push(event) }));
    expect(result.text).toContain("1,234.56");
    expect(events).toEqual([{ type: "engine", id: "aa", version: "test-1" }, { type: "fallback" }, { type: "engine", id: "bb", version: "test-1" }]);
    expect(events.filter((event) => event.type === "fallback")).toHaveLength(1);
    expectNoText(events);
  });

  it("emits no fallback when the first engine reads everything, nor for engines that were skipped", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, { available: false }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("bb", clock).engine, { priority: 1 });
    const events: OcrEvent[] = [];
    await orchestrator.recognize(request([1], { onEvent: (event) => events.push(event) }));
    expect(events).toEqual([{ type: "engine", id: "bb", version: "test-1" }]);
  });

  it("passes on an engine's page progress rebuilt from numbers only, for pages of this request", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock, {
      recognize: async (input) => {
        input.onEvent?.({ type: "page", page: 1, total: 99, text: SECRET_TEXT } as never);
        input.onEvent?.({ type: "page", page: 7, total: 2 });
        input.onEvent?.({ type: "engine", id: "Chase statement.pdf" } as never);
        input.onEvent?.({ type: "page", page: 2, total: 2 });
        return output("aa", [1, 2]);
      },
    }).engine);
    const events: OcrEvent[] = [];
    await orchestrator.recognize(request([1, 2], { onEvent: (event) => events.push(event) }));
    expect(events).toEqual([{ type: "engine", id: "aa", version: "test-1" }, { type: "page", page: 1, total: 2 }, { type: "page", page: 2, total: 2 }]);
    expectNoText(events);
  });

  it("a throwing callback does not affect recognition, and nothing is emitted after cancellation", async () => {
    const { clock, orchestrator } = setup();
    orchestrator.register(fakeEngine("aa", clock).engine);
    const result = await orchestrator.recognize(request([1], { onEvent: () => { throw new Error("UI bug"); } }));
    expect(result.pages).toHaveLength(1);

    const late = setup();
    late.orchestrator.register(fakeEngine("aa", late.clock, { recognize: [crashes] }).engine, { priority: 0 });
    late.orchestrator.register(fakeEngine("bb", late.clock, { recognize: hangsButStops }).engine, { priority: 1 });
    const events: OcrEvent[] = [];
    const controller = new AbortController();
    const pending = late.orchestrator.recognize(request([1], { signal: controller.signal, onEvent: (event) => events.push(event) }));
    await flush();
    const before = events.length;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await late.clock.advance(2_000);
    expect(events.length).toBe(before);
  });
});

describe("document-size policy (QA D-01, D-10)", () => {
  const bomb = () => {
    const bytes = new Uint8Array(33);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    new DataView(bytes.buffer).setUint32(16, 10_000);
    new DataView(bytes.buffer).setUint32(20, 10_000);
    return bytes;
  };

  it("never hands an oversized image to an engine; the page is reported too_large and the rest is read", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock);
    orchestrator.register(a.engine);
    const input = request([1, 2]);
    input.images[1] = { ...input.images[1], bytes: bomb() };
    const result = await orchestrator.recognize(input);
    expect(a.calls.recognize).toEqual([[1]]);
    expect(result.errors).toEqual([{ page: 2, code: "too_large", message: "The image is too large to read." }]);
    expect(result.missingPages).toEqual([2]);
  });

  it("reports a document of oversized images without calling any engine", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock);
    orchestrator.register(a.engine);
    const result = await orchestrator.recognize({ ...request([1]), images: [{ page: 1, bytes: bomb(), kind: "png" }] });
    expect(a.calls).toMatchObject({ init: 0, recognize: [] });
    expect(result).toMatchObject({ pages: [], partial: true, attempts: [], errors: [{ page: 1, code: "too_large" }] });
  });

  it("refuses more pages than the document type allows before queueing or reading anything", async () => {
    const { clock, orchestrator } = setup();
    const a = fakeEngine("aa", clock);
    orchestrator.register(a.engine);
    await expect(orchestrator.recognize(request([1, 2, 3, 4, 5, 6], { documentType: "receipt" }))).rejects.toMatchObject({ code: "too_large", retryable: false });
    expect(a.calls.recognize).toEqual([]);
    expect((await orchestrator.recognize(request([1, 2, 3, 4, 5, 6], { documentType: "statement" }))).pages).toHaveLength(6);
  });
});

describe("an engine that is not answering (QA D-17, D-16, D-07)", () => {
  const notAnswering = async () => { throw new OcrEngineError("unavailable"); };

  it("is passed over at once for a growing hold, the standby engine reads, and the breaker is never touched", async () => {
    const { clock, orchestrator } = setup({ breaker: { failureThreshold: 1, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    const vision = fakeEngine("apple-vision", clock, { recognize: [notAnswering, notAnswering, readsAll("apple-vision")] });
    const tesseract = fakeEngine("tesseract-js", clock);
    orchestrator.register(vision.engine, { priority: 0, unavailableHoldMs: 10_000 });
    orchestrator.register(tesseract.engine, { priority: 10, standbyFor: "apple-vision" });

    const first = await orchestrator.recognize(request([1]));
    expect(summary(first.attempts)).toEqual([["apple-vision", "skipped", "unavailable"], ["tesseract-js", "success", null]]);
    // Held: the next requests do not wait for Vision at all.
    const second = await orchestrator.recognize(request([1]));
    expect(summary(second.attempts)).toEqual([["apple-vision", "skipped", "unavailable"], ["tesseract-js", "success", null]]);
    expect(vision.calls.recognize).toHaveLength(1);
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "closed", consecutiveFailures: 0, heldForMs: 10_000 });

    await clock.advance(10_000); // hold over: Vision is asked again, still not answering, held twice as long
    await orchestrator.recognize(request([1]));
    expect(vision.calls.recognize).toHaveLength(2);
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "closed", heldForMs: 20_000 });

    await clock.advance(20_000); // ready now: Vision reads, and the standby is not used as a page fallback
    const recovered = await orchestrator.recognize(request([1]));
    expect(summary(recovered.attempts)).toEqual([["apple-vision", "success", null]]);
    expect(tesseract.calls.recognize).toHaveLength(3);
    expect(orchestrator.status()[0].heldForMs).toBe(0);
  });

  it("is skipped without a recognition when its health says unavailable (models preparing)", async () => {
    const { clock, orchestrator } = setup();
    const vision = fakeEngine("apple-vision", clock, { recognize: hangsForever });
    vision.engine.health = async () => ({ status: "unavailable", reason: "models_preparing" });
    orchestrator.register(vision.engine, { priority: 0 });
    orchestrator.register(fakeEngine("tesseract-js", clock).engine, { priority: 10, standbyFor: "apple-vision" });
    const result = await orchestrator.recognize(request([1, 2]));
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js", "tesseract-js"]);
    expect(vision.calls).toMatchObject({ init: 0, recognize: [] });
    expect(clock.now()).toBe(0);
  });

  it("a whole document silently re-read by an embedded fallback is announced and holds the engine", async () => {
    const { clock, orchestrator } = setup();
    // The legacy Vision adapter: Vision busy, so its embedded Tesseract read everything (QA D-07).
    const vision = fakeEngine("apple-vision", clock, { recognize: async ({ images: input }) => output("tesseract-js", input.map((image) => image.page)) });
    const standby = fakeEngine("tesseract-js", clock);
    orchestrator.register(vision.engine, { priority: 0 });
    orchestrator.register(standby.engine, { priority: 10, standbyFor: "apple-vision" });
    const events: OcrEvent[] = [];
    const result = await orchestrator.recognize(request([1, 2], { onEvent: (event) => events.push(event) }));
    expect(events).toEqual([{ type: "engine", id: "apple-vision", version: "test-1" }, { type: "fallback" }, { type: "engine", id: "tesseract-js" }]);
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js", "tesseract-js"]);
    expect(standby.calls.recognize).toEqual([]); // nothing left to read
    expect(orchestrator.status()[0].heldForMs).toBe(60_000);
    const next = await orchestrator.recognize(request([1]));
    expect(summary(next.attempts)).toEqual([["apple-vision", "skipped", "unavailable"], ["tesseract-js", "success", null]]);
  });

  it("an engine that refuses every page as engine_unavailable is held too, not counted as a fault", async () => {
    const { clock, orchestrator } = setup({ breaker: { failureThreshold: 1, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    const vision = fakeEngine("apple-vision", clock, { recognize: async ({ images: input }) => output("apple-vision", [], input.map((image) => ({ page: image.page, code: "engine_unavailable" as const, message: "" }))) });
    orchestrator.register(vision.engine, { priority: 0 });
    orchestrator.register(fakeEngine("tesseract-js", clock).engine, { priority: 10 });
    const result = await orchestrator.recognize(request([1, 2]));
    expect(result.pages.map((item) => item.engine)).toEqual(["tesseract-js", "tesseract-js"]);
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "closed", heldForMs: 60_000 });
  });

  it("concurrent requests queue behind one another instead of being refused by a busy engine", async () => {
    const { clock, orchestrator } = setup({ queueLimit: 4 });
    const vision = fakeEngine("apple-vision", clock, { recognize: slow("apple-vision", 100) });
    orchestrator.register(vision.engine);
    const jobs = [1, 2, 3].map((n) => orchestrator.recognize(request([n])));
    await clock.advance(300);
    const results = await Promise.all(jobs);
    expect(results.map((result) => result.engine.id)).toEqual(["apple-vision", "apple-vision", "apple-vision"]);
    expect(vision.state.maxInflight).toBe(1);
  });
});

describe("Stage C2: selection by document type, last resort, second readings", () => {
  const trio = () => {
    const env = setup();
    const onnx = fakeEngine("ppocr-v6-small", env.clock, { family: "onnx", languages: ["en", "zh-Hans", "zh-Hant", "ja"] });
    const vision = fakeEngine("apple-vision", env.clock, { family: "apple-vision", languages: ["en", "zh-Hans", "zh-Hant", "ja", "ko"] });
    const tesseract = fakeEngine("tesseract-js", env.clock, { family: "tesseract" });
    env.orchestrator.register(tesseract.engine, { priority: 10, lastResort: true, notForLanguages: ["ja", "ko"] });
    env.orchestrator.register(vision.engine, { priority: 5, priorityFor: { receipt: 0, account_screenshot: 0 } });
    env.orchestrator.register(onnx.engine, { priority: 2, notForLanguages: ["ko"] });
    return { ...env, onnx, vision, tesseract };
  };
  const order = async (orchestrator: OcrOrchestrator, extra: Parameters<typeof request>[1]) => {
    // Every engine fails in turn, so the attempts list is the full order.
    const error = await orchestrator.recognize(request([1], extra)).then(() => null, (caught: OcrEngineError) => caught);
    return error!.attempts.map((attempt) => attempt.engine.id);
  };

  it("statements and generic reads go ONNX, Vision, Tesseract; receipts and account screenshots Vision, ONNX, Tesseract", async () => {
    const { orchestrator, onnx, vision, tesseract } = trio();
    for (const fake of [onnx, vision, tesseract]) fake.engine.recognize = crashes as never;
    expect(await order(orchestrator, { documentType: "statement" })).toEqual(["ppocr-v6-small", "apple-vision", "tesseract-js"]);
    expect(await order(orchestrator, { documentType: "generic" })).toEqual(["ppocr-v6-small", "apple-vision", "tesseract-js"]);
    expect(await order(orchestrator, { documentType: "receipt" })).toEqual(["apple-vision", "ppocr-v6-small", "tesseract-js"]);
    expect(await order(orchestrator, { documentType: "account_screenshot" })).toEqual(["apple-vision", "ppocr-v6-small", "tesseract-js"]);
  });

  it("Tesseract is the last resort even when it alone covers every language, and is never used for Japanese or Korean", async () => {
    const { orchestrator, onnx, vision, tesseract } = trio();
    for (const fake of [onnx, vision, tesseract]) fake.engine.recognize = crashes as never;
    // Tesseract's descriptor claims every language here; it still goes last.
    expect(await order(orchestrator, { documentType: "statement", languages: ["en", "zh-Hans", "zh-Hant"] })).toEqual(["ppocr-v6-small", "apple-vision", "tesseract-js"]);
    expect(await order(orchestrator, { documentType: "statement", languages: ["ja", "en"] })).toEqual(["ppocr-v6-small", "apple-vision"]);
    expect(await order(orchestrator, { documentType: "statement", languages: ["ja-JP", "en"] })).toEqual(["ppocr-v6-small", "apple-vision"]);
    expect(await order(orchestrator, { documentType: "statement", languages: ["ko", "en"] })).toEqual(["apple-vision"]); // ONNX has no Hangul
  });

  it("a page the first engine does not trust is read again by the next engine, whose reading wins; not a fault, one fallback", async () => {
    const { orchestrator, clock } = setup({ breaker: { failureThreshold: 1, cooldownMs: 1_000, maxCooldownMs: 1_000 } });
    const vision = fakeEngine("apple-vision", clock, { recognize: async ({ images: input }) => ({ ...output("apple-vision", input.map((image) => image.page)), reread: [2, 9] }) });
    const onnx = fakeEngine("ppocr-v6-small", clock);
    orchestrator.register(vision.engine, { priority: 0 });
    orchestrator.register(onnx.engine, { priority: 2 });
    const events: OcrEvent[] = [];
    const result = await orchestrator.recognize(request([1, 2, 3], { onEvent: (event) => events.push(event) }));
    expect(onnx.calls.recognize).toEqual([[2]]);
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "apple-vision"], [2, "ppocr-v6-small"], [3, "apple-vision"]]);
    expect(result).toMatchObject({ partial: false, errors: [] });
    expect(events.filter((event) => event.type === "fallback")).toHaveLength(1);
    expect(result.warnings).not.toContain("unverified_reading");
    expect(orchestrator.status()[0]).toMatchObject({ breaker: "closed", consecutiveFailures: 0, heldForMs: 0 });
  });

  it("keeps the distrusted reading, marked, when no other engine can read the page", async () => {
    const { orchestrator, clock } = setup();
    orchestrator.register(fakeEngine("apple-vision", clock, { recognize: async ({ images: input }) => ({ ...output("apple-vision", input.map((image) => image.page)), reread: [2] }) }).engine, { priority: 0 });
    orchestrator.register(fakeEngine("ppocr-v6-small", clock, { recognize: crashes }).engine, { priority: 2 });
    const result = await orchestrator.recognize(request([1, 2]));
    expect(result.pages.map((item) => [item.page, item.engine])).toEqual([[1, "apple-vision"], [2, "apple-vision"]]);
    expect(result).toMatchObject({ partial: false, errors: [] });
    expect(result.warnings).toContain("unverified_reading");

    const alone = setup();
    alone.orchestrator.register(fakeEngine("apple-vision", alone.clock, { recognize: async ({ images: input }) => ({ ...output("apple-vision", input.map((image) => image.page)), reread: [1] }) }).engine);
    const single = await alone.orchestrator.recognize(request([1]));
    expect(single.pages).toHaveLength(1);
    expect(single.warnings).toContain("unverified_reading");
  });
});
