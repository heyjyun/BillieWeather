// Exercises the distributed public/insights.js (built by scripts/build-overview.mjs from
// web/insights.tsx) against the Rails wire format of Finance::InsightCardsController, the same way
// budgetsWeb.test.tsx does for public/budgets.js. No prior test covered this bundle at all; this also
// proves the committed bundle was rebuilt from web/insights.tsx's current source (the summary strip and
// .bw-pill tab styling added for AI Insight 2.0's visual/IA redesign, §4).
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
const {JSDOM} = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: object) => {window: Window & typeof globalThis};
};
import {waitFor} from "@testing-library/dom";

const bundle = readFileSync(new URL("../../../public/insights.js", import.meta.url), "utf8");

const copy = {
  forYou: "For You", history: "History", learning: "Learning", empty: "No insights yet.",
  whyAmISeeingThis: "Why am I seeing this?", reviewAction: "Review", later: "Later", dismiss: "Dismiss",
  helpful: "Helpful", notHelpful: "Not helpful", changeRating: "Change your feedback", withdrawRating: "Withdraw feedback",
  addDetail: "Add detail (optional)", notePlaceholder: "Anything else to add?", submit: "Submit feedback", cancel: "Cancel",
  freshnessAsOf: "As of", priority: {high: "High priority", medium: "Medium priority", low: "Low priority"},
  summary: {priority: "Priority insights", actions: "Recommended actions", risksAndOpportunities: "Risks & opportunities"},
  positiveReasons: {}, negativeReasons: {},
};

function card(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "1", kind: "test", category: null, priority: "medium", title: "Title", description: "Description",
    evidence: [], explanation: "Explanation", impact: {}, recommended_action: null, context: {},
    data_freshness: {}, generated_at: "2026-12-04T00:00:00Z", confidence: null, feedback: null,
    action_state: "new", outcome_state: "pending", ...overrides,
  };
}

const windows: InstanceType<typeof JSDOM>[] = [];
afterEach(() => { windows.splice(0).forEach((dom) => dom.window.close()); });

function mount(cards: unknown[]) {
  const dom = new JSDOM(
    `<html lang="en"><head><meta name="csrf-token" content="tok-123"></head><body>` +
      `<div id="insight-cards" data-locale="en"></div></body></html>`,
    {url: "https://example.test/app/insights", runScripts: "outside-only"},
  );
  windows.push(dom);
  const w = dom.window;
  const doc = w.document;
  const host = doc.getElementById("insight-cards")!;
  host.dataset.copy = JSON.stringify(copy);
  Object.assign(w, {TextEncoder, TextDecoder});
  w.fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/app/insights/cards")) return new Response(JSON.stringify({cards}), {status: 200, headers: {"Content-Type": "application/json"}});
    return new Response(JSON.stringify({}), {status: 404});
  });
  w.eval(bundle);
  return {doc, fetch: vi.mocked(w.fetch), wait: (assert: () => void) => waitFor(assert, {container: doc.body, timeout: 4000})};
}

const tiles = (doc: Document) => [...doc.querySelectorAll(".bw-metric")].map((t) => [t.querySelector("span")?.textContent, t.querySelector("strong")?.textContent]);

it("renders styled .bw-pill view tabs, with For You active by default", async () => {
  const {doc, wait} = mount([]);
  await wait(() => expect(doc.querySelectorAll(".fic-tabs .bw-pill").length).toBe(3));
  const tabs = [...doc.querySelectorAll<HTMLButtonElement>(".fic-tabs .bw-pill")];
  expect(tabs.map((b) => b.textContent)).toEqual(["For You", "History", "Learning"]);
  expect(tabs[0].className).toContain("fic-tab-active");
});

it("shows a summary strip derived from the loaded cards, reusing the app's existing bw-metrics tiles", async () => {
  const cards = [
    card({id: "1", priority: "high", recommended_action: {type: "t", label: "Fix it", requires_confirmation: false, steps: [{intent: "x", parameters: {}}]}}),
    card({id: "2", priority: "high", impact: {direction: "risk"}}),
    card({id: "3", priority: "low", impact: {direction: "savings"}, recommended_action: {type: "t", label: "Consider", requires_confirmation: false}}),
    card({id: "4", priority: "medium"}),
  ];
  const {doc, wait} = mount(cards);
  await wait(() => expect(tiles(doc).length).toBe(3));
  expect(tiles(doc)).toEqual([
    ["Priority insights", "2"],
    ["Recommended actions", "2"],
    ["Risks & opportunities", "2"],
  ]);
});

it("hides the summary strip when there are no cards, and on the History tab", async () => {
  const {doc, wait} = mount([]);
  await wait(() => expect(doc.querySelector(".fic-tabs")).toBeTruthy());
  expect(doc.querySelector(".fic-summary")).toBeNull();

  const {doc: doc2, wait: wait2} = mount([card({id: "1", priority: "high"})]);
  await wait2(() => expect(doc2.querySelector(".fic-summary")).toBeTruthy());
  [...doc2.querySelectorAll<HTMLButtonElement>(".fic-tabs .bw-pill")].find((b) => b.textContent === "History")!.click();
  await wait2(() => expect(doc2.querySelector(".fic-summary")).toBeNull());
});
