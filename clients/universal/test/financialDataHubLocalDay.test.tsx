// @vitest-environment jsdom
// PWA-147: the Hub's "today" and current month are the device's local date. 2026-11-30T16:30:00Z is already
// 2026-12-01 00:30 in Asia/Shanghai; with the UTC date the coverage window would end in November.
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { I18nProvider } from "../src/i18n";
import { newStore } from "./helpers";

const finance = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const coverage = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => finance.current, useOptionalCategoryTree: () => null }));
vi.mock("../src/pages/Import", () => ({ Import: () => <div data-testid="import-marker" /> }));
vi.mock("../src/pages/Receipt", () => ({ Receipt: () => <div data-testid="receipt-marker" /> }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: null, offline: true, getToken: () => null }) }));
vi.mock("../src/services/statementObservations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/services/statementObservations")>()), accountCoverage: coverage }));
const { FinancialDataHub } = await import("../src/pages/FinancialDataHub");

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "Asia/Shanghai"; });
afterAll(() => { process.env.TZ = zone; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("uses the local date for today and the current month just after local midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-30T16:30:00Z"));
  const { store } = await newStore();
  finance.current = { store, refresh: vi.fn(async () => undefined), currency: "USD", customCategories: [] };
  render(<I18nProvider><FinancialDataHub /></I18nProvider>);
  await waitFor(() => expect(coverage).toHaveBeenCalled());
  expect(coverage).toHaveBeenCalledWith(store, "2026-10", "2026-12", "2026-12-01");
});
