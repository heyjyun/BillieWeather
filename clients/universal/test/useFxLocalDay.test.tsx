// @vitest-environment jsdom
// PWA-038: useFx must pick the FX sheet by the device's local date, the same day FxPosition values holdings on.
// 2026-12-10T16:30:00Z is already 2026-12-11 00:30 in Asia/Shanghai; the UTC date would choose the previous sheet.
import { renderHook, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { FxCache } from "../src/services/fxCache";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));
const { useFx } = await import("../src/hooks/useFx");

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "Asia/Shanghai"; });
afterAll(() => { process.env.TZ = zone; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("loads the sheet for the local day, not the UTC day, just after local midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T16:30:00Z"));
  const asOf = vi.spyOn(FxCache.prototype, "asOf").mockResolvedValue(null);
  finance.current = { store: { sql: {}, ledger: { setting: async () => null } }, currency: "USD" };
  const { result } = renderHook(() => useFx());
  await waitFor(() => expect(result.current.state).toBeTruthy());
  expect(asOf).toHaveBeenCalledWith("2026-12-11");
  expect(asOf).not.toHaveBeenCalledWith("2026-12-10");
});
