import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchFx = vi.fn();
vi.mock("../src/services/webSync", () => ({ fetchFx: (...args: unknown[]) => fetchFx(...args) }));

const { sharedFetchFx, clearSharedFx, FX_SHARE_MS } = await import("../src/hooks/useFx");

describe("sharedFetchFx", () => {
  beforeEach(() => { clearSharedFx(); fetchFx.mockReset(); fetchFx.mockImplementation(async () => ({ preferences: {} })); });

  it("concurrent and recent mounts share one request per token and archive version", async () => {
    const a = sharedFetchFx("t1", null, false, 1000);
    const b = sharedFetchFx("t1", null, false, 1000 + FX_SHARE_MS - 1);
    expect(a).toBe(b);
    expect(fetchFx).toHaveBeenCalledTimes(1);
    sharedFetchFx("t1", "v2", false, 2000);
    sharedFetchFx("t2", null, false, 2000);
    expect(fetchFx).toHaveBeenCalledTimes(3);
  });

  it("asks again after the sharing window, on an explicit refresh, and after a failure", async () => {
    sharedFetchFx("t1", null, false, 0);
    sharedFetchFx("t1", null, false, FX_SHARE_MS);
    expect(fetchFx).toHaveBeenCalledTimes(2);
    sharedFetchFx("t1", null, true, FX_SHARE_MS + 1);
    expect(fetchFx).toHaveBeenCalledTimes(3);

    fetchFx.mockImplementationOnce(async () => { throw new Error("offline"); });
    await expect(sharedFetchFx("t3", null, false, 10)).rejects.toThrow("offline");
    await Promise.resolve();
    sharedFetchFx("t3", null, false, 11);
    expect(fetchFx).toHaveBeenCalledTimes(5);
  });
});
