// Synthetic report fixtures for the export tests (no real data). The section dataset keys are
// placeholders until studio/sections.ts documents the engine's keys; the exporters render any keys.
import { deflateSync } from "node:zlib";
import { CALCULATION_VERSION, type ReportDefinition } from "../../src/studio/definition";
import type { Dataset, ReportResult, ResultColumn } from "../../src/studio/facts";
import type { RenderChart } from "../../src/export";

const dim = (ref: string, key = ref): ResultColumn => ({ key, kind: "dimension", ref });
const met = (ref: string, unit: ResultColumn["unit"] = "money", key = ref): ResultColumn => ({ key, kind: "metric", ref, unit });
const cmp = (ref: string, unit: ResultColumn["unit"] = "money"): ResultColumn => ({ key: `${ref}__cmp`, kind: "comparison", ref, unit });
const chg = (ref: string, unit: ResultColumn["unit"] = "money"): ResultColumn => ({ key: `${ref}__chg`, kind: "change", ref, unit });
const ds = (columns: ResultColumn[], rows: Dataset["rows"], totals: Dataset["totals"] = {}, extra: Partial<Dataset> = {}): Dataset =>
  ({ columns, rows, totals, overlapping: false, notes: [], complete: true, ...extra });

const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
const income = [512000, 498050, 530000, 515075, 499900, 541234];
const spending = [312045, 298800, 350000, 288812, 301010, 322222];

export function definition(overrides: Partial<ReportDefinition> = {}): ReportDefinition {
  return {
    schema: "billie-report/1",
    title: "Household report H1 2026",
    description: "Six months of income, spending and balances.",
    period: { preset: "custom", start: "2026-01-01", end: "2026-06-30" },
    comparison: "previous_period",
    currency: "base",
    filters: [],
    blocks: [
      { id: "executive_summary", type: "section", section: "executive_summary" },
      { id: "income_expense", type: "section", section: "income_expense" },
      { id: "spending_composition", type: "section", section: "spending_composition" },
      { id: "cash_flow_history", type: "section", section: "cash_flow_history" },
      { id: "assets_liabilities", type: "section", section: "assets_liabilities" },
      { id: "budget_vs_actual", type: "section", section: "budget_vs_actual" },
      { id: "notes_text", type: "text", title: "Notes", text: "Rent went up in March.\nSecond line." },
      { id: "top_merchants", type: "table", title: "Top merchants", query: { metrics: ["total_spending"], dimensions: [{ id: "merchant" }], top: { n: 5, other: true } } },
      { id: "commentary", type: "ai_commentary", content: { text: "Spending stayed below income every month.", generatedAt: "2026-07-01T09:00:00Z", layer: "S2", basedOnResult: "abc" } },
      { id: "transaction_register", type: "section", section: "transaction_register" },
    ],
    ...overrides,
  };
}

export function result(overrides: Partial<ReportResult> = {}): ReportResult {
  const monthly = ds([dim("date"), met("total_income"), met("total_spending"), met("surplus")],
    MONTHS.map((m, i) => [m, income[i], spending[i], income[i] - spending[i]]),
    { total_income: income.reduce((a, b) => a + b, 0), total_spending: spending.reduce((a, b) => a + b, 0), surplus: income.reduce((a, b) => a + b, 0) - spending.reduce((a, b) => a + b, 0) });
  const categories = ds([dim("category"), met("total_spending"), cmp("total_spending"), chg("total_spending")], [
    ["Housing", 1080000, 1050000, 30000],
    ["Food > Groceries", 420000, 400100, 19900],
    ["=HYPERLINK(\"http://evil.example\",\"x\")", 99001, null, null],
    ["", 52000, 50000, 2000],
    ["__other__", 221888, 230000, -8112],
  ], { total_spending: 1872889, total_spending__cmp: null, total_spending__chg: null }, { contributors: [["t4"], ["t5", "t6"], [], [], []] });
  const cash = ds([dim("date"), met("cash_inflows"), met("cash_outflows"), met("net_cash_flow")],
    MONTHS.map((m, i) => [m, income[i] + 1000, spending[i] + 500, income[i] + 1000 - spending[i] - 500]),
    { cash_inflows: income.reduce((a, b) => a + b, 0) + 6000, cash_outflows: spending.reduce((a, b) => a + b, 0) + 3000, net_cash_flow: income.reduce((a, b) => a + b, 0) - spending.reduce((a, b) => a + b, 0) + 3000 });
  const netWorth = ds([dim("date"), met("assets"), met("liabilities"), met("net_worth")],
    MONTHS.map((m, i) => [m, 8_000_000 + i * 100_000, i === 2 ? null : 1_200_000 - i * 10_000, i === 2 ? null : 6_800_000 + i * 110_000]),
    {}, { complete: false, notes: [{ key: "missing_balances", params: { count: 1 } }] });
  const transactions = ds([dim("date"), dim("description"), dim("category"), dim("account"), met("amount", "money", "amount")], [
    ["2026-06-28", "@SUM(A1:A9)", "Food > Groceries", "Checking", 4512],
    ["2026-06-27", "Coffee, \"large\"\nwith newline", "Food", "Checking", 450],
    ["2026-06-20", "+cmd|' /C calc'!A0", "", "Card", null],
    ["2026-06-15", "-2+3", "Housing", "Checking", 180000],
    ["2026-06-01", "\tTabbed", "Income", "Checking", -541234],
  ]);
  return {
    schema: "billie-report-result/1",
    calculationVersion: CALCULATION_VERSION,
    policyVersion: "test-policy/1",
    provider: "local",
    generatedAt: "2026-07-01T08:00:00Z",
    currency: "USD",
    exponent: 2,
    period: { start: "2026-01-01", end: "2026-06-30" },
    comparisonPeriod: { start: "2025-07-01", end: "2025-12-31" },
    blocks: {
      executive_summary: { section: "executive_summary", notes: [], datasets: {
        kpis: ds([met("total_income"), cmp("total_income"), chg("total_income"), met("total_spending"), cmp("total_spending"), chg("total_spending"), met("savings_rate", "percent"), met("net_worth")],
          [[3096259, 3000000, 96259, 1872889, 1900000, -27111, 0.3951, null]]),
      } },
      income_expense: { section: "income_expense", notes: [], datasets: { monthly } },
      spending_composition: { section: "spending_composition", notes: [], datasets: { categories } },
      cash_flow_history: { section: "cash_flow_history", notes: [], datasets: { monthly: cash } },
      assets_liabilities: { section: "assets_liabilities", notes: [], datasets: { net_worth: netWorth, accounts: ds([dim("account"), met("assets"), met("liabilities")], [["Checking", 520000, null], ["Mortgage", null, 1150000]], { assets: 520000, liabilities: 1150000 }) } },
      budget_vs_actual: { section: "budget_vs_actual", datasets: null, notes: [{ key: "no_budgets" }] },
      top_merchants: ds([dim("merchant"), met("total_spending")], [["Grocer <b>One</b>", 210000], ["Landlord & Co", 1080000]], { total_spending: 1290000 }, { contributors: [["t1", "t2"], ["t3"]] }),
      transaction_register: { section: "transaction_register", notes: [], datasets: { transactions } },
    },
    quality: { missingRates: 2, uncategorized: 1, truncated: false, earliestData: "2025-03-01", notes: [] },
    exchangeRates: [{ from: "EUR", to: "USD", rate: "1.0825", on: "2026-03-14", source: "ECB" }],
    factsDigest: "f".repeat(64),
    ...overrides,
  };
}

// --- A tiny real PNG encoder (RGB, zlib via node:zlib) for the injected chart renderer double ---
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc(bytes: Uint8Array) { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
  return out;
}
export function solidPng(width: number, height: number, rgb: [number, number, number] = [200, 160, 0]): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height); ihdr[8] = 8; ihdr[9] = 2;
  const raw = new Uint8Array(height * (1 + width * 3));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(rgb, y * (1 + width * 3) + 1 + x * 3);
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Test double for workstream C's renderer; the SVG deliberately carries hostile content to prove sanitizing. */
export const fakeRenderChart: RenderChart = async (blockId, size) => ({
  svg: `<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}" onload="alert(1)"><script>alert(2)</script><rect x="0" y="0" width="10" height="10" fill="url(#g)" onclick="x()"/><image xlink:href="https://evil.example/a.png" width="5" height="5"/><text x="5" y="20">${blockId}${size.dataset ? `/${size.dataset}` : ""} &lt;chart&gt;</text></svg>`,
  png: solidPng(Math.max(1, Math.round(size.width / 8)), Math.max(1, Math.round(size.height / 8))),
});

export const FIXED_TIME = "2026-07-01T10:30:00Z";
