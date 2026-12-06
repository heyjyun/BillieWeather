// @vitest-environment jsdom
// Web/Universal parity: the website widget (restored history) and the apps' ResponseView render the same stored
// billie-response/1 payload with the same component registry, to identical markup.
import { cleanup, render } from "@testing-library/react";
import { waitFor } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import "../../../public/ask-billie-widget.js";
import { ResponseView } from "../src/components/AskBilliePanel";
import { STORED_RESPONSE } from "./billieResponseFixture";

vi.mock("../src/hooks/useAccount", () => ({useAccount: () => ({account: null, getToken: () => null, offline: true})}));

afterEach(() => { cleanup(); document.body.replaceChildren(); sessionStorage.clear(); vi.restoreAllMocks(); });

const ANSWER = "## October\n- Income 17.01\n- Expenses 4.09";

async function webMarkup(response: unknown) {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({permission: {state: "allowed"}, financial_access: true, available: true,
    messages: [{id: 7, role: "assistant", content: ANSWER, financial_context: true, response}]}));
  const host = document.createElement("div");
  host.innerHTML = `<div data-ask-billie-widget data-show-url="/synthetic/history" data-messages-url="/synthetic/messages">
    <button data-abw-launcher>Open</button><section data-abw-panel><div class="abw-scroll"><div data-abw-log></div></div>
    <form data-abw-form><textarea data-abw-input></textarea><button data-abw-send>Send</button></form><button data-abw-minimize>Minimize</button></section></div>`;
  document.body.append(host);
  document.dispatchEvent(new Event("turbo:load"));
  host.querySelector<HTMLButtonElement>("[data-abw-launcher]")!.click();
  await waitFor(() => expect(host.querySelector(".abw-message-assistant .abw-bubble")?.textContent).toContain("October"));
  const bubble = host.querySelector(".abw-message-assistant .abw-bubble")!.innerHTML;
  host.remove();
  return bubble;
}

function appMarkup(response: unknown) {
  const { container, unmount } = render(<ResponseView answer={ANSWER} response={response} final historical />);
  const markup = container.querySelector(".abw-bubble")!.innerHTML;
  unmount();
  return markup;
}

it("renders the same stored payload with the same components on the website and in the apps", async () => {
  const web = await webMarkup(STORED_RESPONSE);
  const app = appMarkup(STORED_RESPONSE);
  expect(web).toBe(app);
  for (const selector of ["table", ".abw-forecast", ".abw-sources a", ".abw-proposal", ".abw-clarification button[disabled]", ".abw-notice", ".abw-disclaimer"]) {
    const holder = document.createElement("div");
    holder.innerHTML = app;
    expect(holder.querySelector(selector), selector).not.toBeNull();
  }
});

it("degrades identically for legacy, corrupt and unknown payloads", async () => {
  for (const response of [undefined, {version: "billie-response/1", blocks: [{type: "markdown", ref: "answer"}], degraded: true},
    {version: "billie-response/9", blocks: STORED_RESPONSE.blocks}, {version: "billie-response/1", blocks: [{type: "html", v: 1, data: {html: "<b>x</b>"}}]}]) {
    const web = await webMarkup(response);
    const app = appMarkup(response);
    expect(web).toBe(app);
    expect(app).not.toContain("<table");
    expect(app).not.toContain("<b>");
  }
});
