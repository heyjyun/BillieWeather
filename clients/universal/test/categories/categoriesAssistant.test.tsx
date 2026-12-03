// @vitest-environment jsdom
// CategoriesAssistant wired into the real, centralized BillieCommand protocol. Drives the real
// @billie/commands createCommandClient against a MOCKED fetch (same convention as
// packages/billie-commands/test/commandPanel.test.tsx), not a hand-rolled fake client — so this also
// exercises the shared transport/sequencer/reduce the global command bar runs; nothing here
// reimplements that engine. The real server-side protocol (BillieCommand::Gateway) is covered by
// test/services/billie_command and test/integration/billie_command_test.rb.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createCommandClient, type CommandEndpoints } from "@billie/commands";
import { CategoriesAssistant } from "../../src/categories/CategoriesAssistant";
import { pageCopy } from "../../src/categories/categoriesMessages";
import type { CategoriesBackend } from "../../src/categories/backend";

afterEach(() => cleanup());

const ENDPOINTS: CommandEndpoints = { interpret: "/app/command/v1/interpret", undo: "/app/command/v1/undo", executionTemplate: "/app/command/v1/executions/__ID__" };
const c = pageCopy("en");

type Ev = Record<string, unknown>;
const seq = (events: Ev[]) => events.map((e, i) => ({ sequence: i + 1, ...e }));
const jsonResponse = (events: Ev[]) => new Response(JSON.stringify({ events }), { status: 200, headers: { "Content-Type": "application/json" } });

function server(handle: (url: string, body: Record<string, unknown> | null) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });
    return handle(url, body);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

function baseBackend(overrides: Partial<CategoriesBackend> = {}): CategoriesBackend {
  return {
    tree: vi.fn(), createCategory: vi.fn(), renameCategory: vi.fn(), moveCategory: vi.fn(), mergeCategory: vi.fn(), deleteCategory: vi.fn(),
    tags: vi.fn(), createTag: vi.fn(), renameTag: vi.fn(), deleteTag: vi.fn(), applyTag: vi.fn(),
    transactions: vi.fn(), reviewQueue: vi.fn(), acceptReview: vi.fn(), dismissReview: vi.fn(), laterReview: vi.fn(), rejectReview: vi.fn(),
    aiPreview: vi.fn(), aiApply: vi.fn(), approveProposal: vi.fn(), dismissProposal: vi.fn(),
    openInTransactionsUrl: vi.fn(() => "/app/transactions"),
    ask: vi.fn(async () => {}),
    ...overrides,
  } as CategoriesBackend;
}

it("falls back to Ask Billie Q&A when the backend has no BillieCommand client (degrades exactly like before)", async () => {
  const ask = vi.fn(async (_text: string, onToken: (chunk: string) => void) => { onToken("Groceries is your biggest category."); });
  render(<CategoriesAssistant c={c} backend={baseBackend({ ask })} locale="en" onActionCommitted={vi.fn()} />);
  fireEvent.change(screen.getByPlaceholderText(c.assistant.placeholder), { target: { value: "what's my biggest category?" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: c.assistant.send })));
  expect(ask).toHaveBeenCalledWith("what's my biggest category?", expect.any(Function), expect.any(AbortSignal));
  await screen.findByText("Groceries is your biggest category.");
});

it("interprets a typed command through the real interpret -> confirm -> execute protocol and tells the page to refresh", async () => {
  const srv = server((url) => {
    if (url.endsWith("/interpret")) {
      return jsonResponse(seq([
        { event: "command.received" },
        { event: "intent.resolved", execution_id: "exec-1", params: { intents: ["tag.create"] } },
        {
          event: "command.confirmation_required", execution_id: "exec-1",
          payload: {
            cards: [{ type: "change", label: "Create tag “Travel”", changes: [{ field: "created", before: null, after: "Travel" }] }],
            risk: "low", confirmation: "confirm", undo: "available", token: "tok-1",
          },
        },
      ]));
    }
    if (url.endsWith("/executions/exec-1/confirm")) {
      return jsonResponse(seq([{
        event: "command.completed", execution_id: "exec-1",
        payload: { committed: true, cards: [{ type: "change", label: "Create tag “Travel”", changes: [], saved: true }] },
      }]));
    }
    throw new Error(`unexpected request: ${url}`);
  });
  const client = createCommandClient({ endpoints: ENDPOINTS, csrfToken: () => "csrf-token", fetch: srv.fetchImpl });
  const onActionCommitted = vi.fn();
  render(<CategoriesAssistant c={c} backend={baseBackend({ command: client })} locale="en" onActionCommitted={onActionCommitted} />);

  fireEvent.change(screen.getByPlaceholderText(c.assistant.placeholder), { target: { value: "create a tag called Travel" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: c.assistant.send })));

  await screen.findByText("Create tag “Travel”");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Confirm" })));

  await waitFor(() => expect(onActionCommitted).toHaveBeenCalled());
  expect(screen.getByText("Saved.")).toBeTruthy();
  expect(srv.calls.some((call) => call.url.endsWith("/executions/exec-1/confirm") && call.body?.token === "tok-1")).toBe(true);
});

it("folds a command failure a conversation could still help with (an ASK_BILLIE_CODE) into this panel's own Q&A, in place", async () => {
  const srv = server((url) => {
    if (url.endsWith("/interpret")) return jsonResponse(seq([{ event: "command.failed", params: { code: "no_match" }, payload: { committed: false } }]));
    throw new Error(`unexpected request: ${url}`);
  });
  const client = createCommandClient({ endpoints: ENDPOINTS, csrfToken: () => "csrf-token", fetch: srv.fetchImpl });
  const ask = vi.fn(async (_text: string, onToken: (chunk: string) => void) => { onToken("No transactions match that."); });
  render(<CategoriesAssistant c={c} backend={baseBackend({ command: client, ask })} locale="en" onActionCommitted={vi.fn()} />);

  fireEvent.change(screen.getByPlaceholderText(c.assistant.placeholder), { target: { value: "move the sprocket category" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: c.assistant.send })));

  await waitFor(() => expect(ask).toHaveBeenCalled());
  await screen.findByText("No transactions match that.");
});
