// Exercises the distributed public/insights.js (built by scripts/build-overview.mjs from
// web/insights.tsx) against the Rails wire format of Finance::InsightCardsController, the same way
// budgetsWeb.test.tsx does for public/budgets.js. No prior test covered this bundle at all; this also
// proves the committed bundle was rebuilt from web/insights.tsx's current source (grouped For You layout,
// summary tiles, empty state, and the one-conversation Ask Billie wiring).
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
const {JSDOM} = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (html: string, options: object) => {window: Window & typeof globalThis};
};
import {waitFor} from "@testing-library/dom";

const bundle = readFileSync(new URL("../../../public/insights.js", import.meta.url), "utf8");

const copy = {
  forYou: "For You", history: "History", learning: "Learning", empty: "No insights yet.",
  whyAmISeeingThis: "Why am I seeing this?", later: "Later", dismiss: "Dismiss",
  helpful: "Helpful", notHelpful: "Not helpful", changeRating: "Change your feedback", withdrawRating: "Withdraw feedback",
  addDetail: "Add detail (optional)", notePlaceholder: "Anything else to add?", submit: "Submit feedback", cancel: "Cancel",
  freshnessAsOf: "As of", priority: {high: "High priority", medium: "Medium priority", low: "Low priority"},
  learningConfirmedTitle: "What Billie has confirmed", learningPendingTitle: "Still learning", learningHistoryTitle: "Learning history",
  learningEmpty: "Nothing learned yet.", learningReject: "This isn't right", learningFeedbackSummary: "Insight feedback",
  emptyHint: "Billie adds insights here after your next import.", askBillie: "Ask Billie", loading: "Loading insights…",
  confidence: "Confidence", summaryTitle: "Financial Intelligence Summary",
  groups: {priority: "Priority insights", actionable: "Actionable insights", recommendations: "Recommendations", risksAndOpportunities: "Risks & opportunities", trends: "Trends & observations"},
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

// The layout's global Ask Billie widget, reduced to the public DOM contract insights.js relies on.
const WIDGET = `<div data-ask-billie-widget data-abw-ready="1"><button data-abw-launcher aria-expanded="false"></button>` +
  `<textarea data-abw-input placeholder="Ask anything"></textarea></div>`;

const windows: InstanceType<typeof JSDOM>[] = [];
// Let each card's fire-and-forget "displayed"/"opened" event requests settle before the window closes.
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  windows.splice(0).forEach((dom) => dom.window.close());
});

function mount(cards: unknown[], {extraHtml = "", suggestion}: {extraHtml?: string; suggestion?: string} = {}) {
  const dom = new JSDOM(
    `<html lang="en"><head><meta name="csrf-token" content="tok-123"></head><body>` +
      `<div id="insight-cards" data-locale="en"></div>${extraHtml}</body></html>`,
    {url: "https://example.test/app/insights", runScripts: "outside-only"},
  );
  windows.push(dom);
  const w = dom.window;
  const doc = w.document;
  const host = doc.getElementById("insight-cards")!;
  host.dataset.copy = JSON.stringify(copy);
  if (suggestion) host.dataset.askSuggestion = suggestion;
  const launcherClicks = vi.fn();
  doc.querySelector("[data-abw-launcher]")?.addEventListener("click", (event) => {
    launcherClicks();
    (event.currentTarget as HTMLElement).setAttribute("aria-expanded", "true");
  });
  Object.assign(w, {TextEncoder, TextDecoder});
  w.fetch = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes("/app/insights/cards")) return new Response(JSON.stringify({cards}), {status: 200, headers: {"Content-Type": "application/json"}});
    return new Response(JSON.stringify({}), {status: 404});
  });
  w.eval(bundle);
  return {doc, launcherClicks, wait: (assert: () => void) => waitFor(assert, {container: doc.body, timeout: 4000})};
}

const tiles = (doc: Document) => [...doc.querySelectorAll(".fic-summary .bw-metric")].map((t) => [t.querySelector("span")?.textContent, t.querySelector("strong")?.textContent]);
const sections = (doc: Document) => [...doc.querySelectorAll(".fic-group")].map((s) => [s.querySelector("h2")?.textContent, s.querySelectorAll(".fic-card").length]);
const tab = (doc: Document, name: string) => [...doc.querySelectorAll<HTMLButtonElement>(".fic-tabs .bw-pill")].find((b) => b.textContent === name)!;
const action = (steps: boolean) => ({type: "t", label: "Do it", requires_confirmation: false, ...(steps ? {steps: [{intent: "x", parameters: {}}]} : {})});

it("renders styled .bw-pill view tabs, with For You active by default", async () => {
  const {doc, wait} = mount([]);
  await wait(() => expect(doc.querySelectorAll(".fic-tabs .bw-pill").length).toBe(3));
  const tabs = [...doc.querySelectorAll<HTMLButtonElement>(".fic-tabs .bw-pill")];
  expect(tabs.map((b) => b.textContent)).toEqual(["For You", "History", "Learning"]);
  expect(tabs[0].className).toContain("fic-tab-active");
});

it("groups For You into one section per kind of insight, each card exactly once, with matching summary tiles", async () => {
  const {doc, wait} = mount([
    card({id: "1", priority: "high", recommended_action: action(true)}),
    card({id: "2", priority: "high", impact: {direction: "risk"}}),
    card({id: "3", priority: "medium", recommended_action: action(true)}),
    card({id: "4", priority: "low", impact: {direction: "savings"}, recommended_action: action(false)}),
    card({id: "5", priority: "low", impact: {direction: "risk"}}),
    card({id: "6", priority: "medium"}),
  ]);
  await wait(() => expect(sections(doc).length).toBe(5));
  expect(sections(doc)).toEqual([
    ["Priority insights", 2], ["Actionable insights", 1], ["Recommendations", 1], ["Risks & opportunities", 1], ["Trends & observations", 1],
  ]);
  expect(tiles(doc)).toEqual(sections(doc).map(([label, n]) => [label, String(n)]));
  expect(doc.querySelector(".fic-summary")!.getAttribute("aria-label")).toBe("Financial Intelligence Summary");
  expect(doc.querySelectorAll(".fic-card").length).toBe(6);
});

it("omits the summary when only one group has cards, and keeps History as one flat list", async () => {
  const {doc, wait} = mount([card({id: "1", priority: "high"}), card({id: "2", priority: "high"})]);
  await wait(() => expect(sections(doc)).toEqual([["Priority insights", 2]]));
  expect(doc.querySelector(".fic-summary")).toBeNull();

  tab(doc, "History").click();
  await wait(() => expect(doc.querySelectorAll(".fic-card").length).toBe(2));
  expect(doc.querySelector(".fic-group")).toBeNull();
  expect(doc.querySelector(".fic-summary")).toBeNull();
});

it("labels confidence and colors the impact amount by direction", async () => {
  const {doc, wait} = mount([card({id: "1", confidence: 0.82, impact: {amount_cents: 1250, currency: "USD", direction: "savings"}})]);
  await wait(() => expect(doc.querySelector(".fic-impact")).toBeTruthy());
  expect(doc.querySelector(".fic-impact")!.className).toContain("fic-impact-savings");
  expect(doc.querySelector(".fic-confidence")!.textContent).toBe("Confidence 82%");
});

it("shows an empty state whose Ask Billie button opens the page's one conversation", async () => {
  const {doc, wait, launcherClicks} = mount([], {extraHtml: WIDGET});
  await wait(() => expect(doc.querySelector(".fic-empty")).toBeTruthy());
  expect(doc.querySelector(".fic-empty-title")!.textContent).toBe("No insights yet.");
  // Opened once on arrival already; the button must not toggle it shut again.
  expect(launcherClicks).toHaveBeenCalledTimes(1);
  [...doc.querySelectorAll<HTMLButtonElement>(".fic-empty button")].find((b) => b.textContent === "Ask Billie")!.click();
  expect(launcherClicks).toHaveBeenCalledTimes(1);
  expect(doc.querySelector("[data-abw-launcher]")!.getAttribute("aria-expanded")).toBe("true");
});

it("opens the global widget on arrival with the suggestion as placeholder only, never as typed text", async () => {
  const {doc, wait, launcherClicks} = mount([], {extraHtml: WIDGET, suggestion: "How did dining change this month?"});
  await wait(() => expect(launcherClicks).toHaveBeenCalledTimes(1));
  const input = doc.querySelector<HTMLTextAreaElement>("[data-abw-input]")!;
  expect(input.placeholder).toBe("How did dining change this month?");
  expect(input.value).toBe("");
});

it("falls back to the embedded chat when the global widget is not on the page", async () => {
  const {doc, wait} = mount([], {extraHtml: `<textarea id="ask-billie-input"></textarea>`});
  await wait(() => expect(doc.querySelector(".fic-empty button")).toBeTruthy());
  doc.querySelector<HTMLButtonElement>(".fic-empty button")!.click();
  expect(doc.activeElement?.id).toBe("ask-billie-input");
});
