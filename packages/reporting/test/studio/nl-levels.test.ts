// Natural language Level 0 → 1 → 2 → 3 (fixtures/nl/levels.json; the server half with a MOCKED BAIE gateway is
// test/integration/reports_nl_levels_test.rb). The client resolves deterministically; whatever the server
// returned for a Level 2 request validates here exactly as in Ruby and is editable with refine().
import fixture from "../../fixtures/nl/levels.json";
import type { ReportDefinition } from "../../src/studio/definition";
import { validateDefinition } from "../../src/studio/validate";
import { resolve } from "../../src/studio/resolve";
import { refine } from "../../src/studio/refine";

type Case = { text: string; clientLevel: number; server?: { level: number; definition?: ReportDefinition | null }; refine?: { text: string; visualization: string } };
const cases = (fixture as unknown as { today: string; cases: Case[] }).cases;
const ctx = { locale: "en", today: fixture.today };

describe("NL levels across platforms", () => {
  it("covers every level", () => {
    expect(new Set(cases.map((c) => c.clientLevel))).toEqual(new Set([0, 1, 2, 3]));
    expect(cases.some((c) => c.server?.level === 2) && cases.some((c) => c.server?.level === 3)).toBe(true);
  });

  it.each(cases.map((c) => [c.text, c] as const))("%s", (_text, c) => {
    const outcome = resolve(c.text, ctx);
    expect(outcome.level).toBe(c.clientLevel);
    if (c.clientLevel <= 1) expect(validateDefinition(outcome.definition).ok).toBe(true);
    else expect(outcome.definition).toBeNull(); // Level 2 asks the server; Level 3 is explained, never faked
    const server = c.server?.definition;
    if (!server) return;
    expect(validateDefinition(server)).toEqual({ ok: true, issues: [] });
    const edited = refine(server, c.refine!.text, ctx);
    expect(edited.level).toBe(1);
    const chart = edited.definition!.blocks.find((b) => b.type === "chart");
    expect(chart && chart.type === "chart" && chart.visualization.type).toBe(c.refine!.visualization);
    expect(validateDefinition(edited.definition).ok).toBe(true);
    expect(edited.definition!.origin).toEqual(server.origin); // provenance kept; the edit itself is deterministic
  });
});
