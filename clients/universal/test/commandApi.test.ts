import { describe, expect, it, vi } from "vitest";
import { CommandApiError, interpretCommand } from "../src/services/commandApi";

const input = { requestId: "req-1", text: "pay rent", locale: "en", page: null, entities: { accounts: [], categories: [] } };
const plan = { schema_version: "1.0", kind: "plan", steps: [] };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function run(responses: Array<Response | Error>, signal?: AbortSignal) {
  const queue = [...responses];
  const fetchMock = vi.fn(async (_url: unknown, _init?: RequestInit) => {
    const next = queue.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  const sleeps: number[] = [];
  const sleep = async (ms: number) => void sleeps.push(ms);
  const result = interpretCommand("tok", input, signal, { fetch: fetchMock as unknown as typeof fetch, sleep });
  return { result, fetchMock, sleeps };
}

describe("interpretCommand retries", () => {
  it("retries a network failure with the identical body", async () => {
    const { result, fetchMock, sleeps } = run([new TypeError("x"), json(200, { plan, route: "ai", events: [] })]);
    expect((await result).plan).toEqual(plan);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map((c) => c[1]!.body);
    expect(bodies[0]).toBe(bodies[1]);
    expect(JSON.parse(bodies[0] as string).request_id).toBe("req-1");
    expect(sleeps).toEqual([400]);
  });

  it("throws network after three failed fetches", async () => {
    const { result, fetchMock, sleeps } = run([new TypeError("a"), new TypeError("b"), new TypeError("c")]);
    await expect(result).rejects.toMatchObject({ code: "network" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([400, 1200]);
  });

  it("polls while pending, then returns the plan", async () => {
    const { result, fetchMock, sleeps } = run([json(200, { plan: null, pending: true, events: [] }), json(200, { plan, route: "ai", events: [] })]);
    expect((await result).plan).toEqual(plan);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1500]);
  });

  it("returns in_progress when still pending after four polls", async () => {
    const pending = () => json(200, { plan: null, pending: true, route: "r", events: [{ params: { code: "in_progress" } }] });
    const { result, fetchMock } = run([pending(), pending(), pending(), pending(), pending()]);
    expect(await result).toEqual({ plan: null, route: "r", code: "in_progress" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("does not retry 401 or 429", async () => {
    const a = run([json(401, {})]);
    await expect(a.result).rejects.toMatchObject({ code: "unauthorized" });
    expect(a.fetchMock).toHaveBeenCalledTimes(1);
    const b = run([json(429, {})]);
    await expect(b.result).rejects.toMatchObject({ code: "rate_limited" });
    expect(b.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries 503 then succeeds", async () => {
    const { result, fetchMock } = run([json(503, {}), json(200, { plan, events: [] })]);
    expect((await result).plan).toEqual(plan);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not retry after abort", async () => {
    const controller = new AbortController();
    const { result, fetchMock } = run([new DOMException("aborted", "AbortError")], controller.signal);
    controller.abort();
    await expect(result).rejects.toBeInstanceOf(CommandApiError);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
