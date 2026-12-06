// QA (D2): an engine whose recognize() throws synchronously, rejects, never settles, or returns junk: one typed outcome, same fallback.
import { OcrEngineError, type OcrEngineV2 } from "@billie/finance-core";
import { describe, expect, it } from "vitest";
import { OcrOrchestrator } from "../../src/services/ocr/orchestrator/orchestrator";
import { fakeEngine, ManualClock, request, type Behaviour } from "../ocrOrchestrator/helpers";

type Mode = { name: string; behaviour: Behaviour; code: string; outcome: string };
const syncThrow = (value: unknown): Behaviour => ((): never => { throw value; }) as unknown as Behaviour;
const modes: Mode[] = [
  { name: "sync throw Error", behaviour: syncThrow(new Error("boom /Users/x/model.onnx")), code: "recognize_failed", outcome: "failed" },
  { name: "rejected promise Error", behaviour: async () => { throw new Error("boom /Users/x/model.onnx"); }, code: "recognize_failed", outcome: "failed" },
  { name: "sync throw string", behaviour: syncThrow("boom"), code: "recognize_failed", outcome: "failed" },
  { name: "sync throw undefined", behaviour: syncThrow(undefined), code: "recognize_failed", outcome: "failed" },
  { name: "rejected with null", behaviour: () => Promise.reject(null), code: "recognize_failed", outcome: "failed" },
  { name: "sync throw OcrEngineError(crashed)", behaviour: syncThrow(new OcrEngineError("crashed")), code: "crashed", outcome: "failed" },
  { name: "returns undefined", behaviour: (() => undefined) as unknown as Behaviour, code: "invalid_result", outcome: "failed" },
  { name: "returns a string", behaviour: (async () => "text") as unknown as Behaviour, code: "invalid_result", outcome: "failed" },
  { name: "never settles", behaviour: () => new Promise(() => undefined), code: "recognize_timeout", outcome: "timeout" },
];

async function run(orchestrator: OcrOrchestrator, clock: ManualClock, pages = [1, 2]) {
  const settled = orchestrator.recognize(request(pages)).then((value) => ({ value }), (error: unknown) => ({ error }));
  await clock.advance(10 * 60_000);
  return settled;
}

describe("engine failure modes through the orchestrator", () => {
  for (const mode of modes) {
    it(`${mode.name}: single engine gives one typed refusal with the attempt recorded, no hang, no leaked text`, async () => {
      const clock = new ManualClock();
      const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 100 });
      orchestrator.register(fakeEngine("bad", clock, { recognize: mode.behaviour }).engine);
      const outcome = await run(orchestrator, clock);
      expect("error" in outcome).toBe(true);
      const error = (outcome as { error: OcrEngineError }).error;
      expect(error).toBeInstanceOf(OcrEngineError);
      expect(error.code).toBe(mode.code);
      expect(error.attempts?.map((a) => [a.engine.id, a.outcome, a.code])).toEqual([["bad", mode.outcome, mode.code]]);
      expect(JSON.stringify(error)).not.toContain("/Users/x");
      expect(error.message).not.toContain("/Users/x");
      expect(clock.pendingTimers).toBe(0);
      await orchestrator.shutdown();
    });

    it(`${mode.name}: falls back to the next engine, which reads every page, counted as one failure for the breaker`, async () => {
      const clock = new ManualClock();
      const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 100 });
      orchestrator.register(fakeEngine("bad", clock, { recognize: mode.behaviour }).engine, { priority: 1 });
      const good = fakeEngine("good", clock);
      orchestrator.register(good.engine, { priority: 2 });
      const outcome = await run(orchestrator, clock);
      expect("value" in outcome).toBe(true);
      const result = (outcome as { value: Awaited<ReturnType<OcrOrchestrator["recognize"]>> }).value;
      expect(result.pages.map((p) => p.page)).toEqual([1, 2]);
      expect(result.warnings).toContain("fallback_used");
      expect(result.attempts.map((a) => [a.engine.id, a.outcome])).toEqual([["bad", mode.outcome], ["good", "success"]]);
      expect(good.calls.recognize).toEqual([[1, 2]]);
      expect(orchestrator.status().find((s) => s.descriptor.id === "bad")?.consecutiveFailures).toBe(1);
      await orchestrator.shutdown();
    });
  }

  it("a thenable whose then() throws synchronously is a typed failure, not an unhandled exception", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 100 });
    const bad = fakeEngine("bad", clock).engine;
    (bad as { recognize: OcrEngineV2["recognize"] }).recognize = (() => ({ then() { throw new Error("evil"); } })) as never;
    orchestrator.register(bad);
    const outcome = await run(orchestrator, clock);
    expect((outcome as { error: OcrEngineError }).error.code).toBe("recognize_failed");
    await orchestrator.shutdown();
  });

  it("recognize that is not even a function on a registered engine is a typed failure", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 100 });
    const bad = fakeEngine("bad", clock).engine;
    (bad as { recognize: unknown }).recognize = undefined;
    orchestrator.register(bad);
    const outcome = await run(orchestrator, clock);
    expect((outcome as { error: OcrEngineError }).error.code).toBe("recognize_failed");
  });

  it("a never-settling engine that also ignores cancel(): the deadline fires, the grace lapses, the engine is shut down, the slot frees for the next document", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 500 });
    const hanging = fakeEngine("only", clock, { recognize: [() => new Promise(() => undefined), async ({ images }) => ({ engine: { id: "only", version: "1" }, languages: ["en"], pages: images.map((i) => ({ page: i.page, width: 1, height: 1, rotation: 0 as const, lines: [] })), errors: [], unsupported: [] })] });
    orchestrator.register(hanging.engine);
    const first = await run(orchestrator, clock);
    expect((first as { error: OcrEngineError }).error.code).toBe("recognize_timeout");
    expect(hanging.calls.shutdown).toBe(1);
    expect(hanging.calls.cancel).toBe(1);
    expect(orchestrator.status()[0].running).toBe(0);
    // The breaker counts a stuck engine; wait it out, then the engine serves the next document.
    await clock.advance(10 * 60_000);
    const second = await run(orchestrator, clock);
    expect("value" in second).toBe(true);
  });

  it("hooks that throw synchronously (available, initialize, health, cancel, shutdown) never escape as exceptions", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock, cancelGraceMs: 100 });
    const base = fakeEngine("odd", clock, { recognize: () => new Promise(() => undefined) }).engine;
    const thrower = (): never => { throw new Error("sync"); };
    orchestrator.register({ ...base, health: thrower as never, cancel: thrower as never, shutdown: thrower as never });
    const outcome = await run(orchestrator, clock);
    expect((outcome as { error: OcrEngineError }).error.code).toBe("recognize_timeout");
    expect(Object.keys(await orchestrator.health())).toEqual(["odd"]);
    await expect(orchestrator.shutdown()).resolves.toBeUndefined();

    const clock2 = new ManualClock();
    const second = new OcrOrchestrator({ platform: "macos", clock: clock2, cancelGraceMs: 100 });
    second.register({ ...fakeEngine("odd2", clock2).engine, available: thrower as never });
    expect(((await run(second, clock2)) as { error: OcrEngineError }).error.code).toMatch(/^(no_engine|unavailable)$/);
    const clock3 = new ManualClock();
    const third = new OcrOrchestrator({ platform: "macos", clock: clock3, cancelGraceMs: 100 });
    third.register({ ...fakeEngine("odd3", clock3).engine, initialize: thrower as never });
    expect(((await run(third, clock3)) as { error: OcrEngineError }).error.code).toBe("init_failed");
  });
});
