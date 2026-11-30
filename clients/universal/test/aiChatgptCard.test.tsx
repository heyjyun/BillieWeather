// @vitest-environment jsdom
// The Mac Dev App's ChatGPT card (components/ai/ChatgptCard.tsx): every connection state, one sign-in at
// a time, models from chatgpt_list_models only, "Connected" and "Assign to AI features" only after a real
// test, consent naming OpenAI (ChatGPT), and disconnect reporting whether revocation was confirmed.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiConnectionState, NativeChatgptStatus } from "../src/services/ai/contract";

vi.mock("../src/services/ai/contract", async (original) => ({ ...(await original<typeof import("../src/services/ai/contract")>()), DEVELOPER_AI: true }));
vi.mock("../src/hooks/useAccount", () => ({ useAccount: () => ({ account: { ownerId: "owner-1", email: "dev@example.com" }, getToken: () => "tok", offline: false }) }));
vi.mock("../src/hooks/useFinance", () => ({ useFinance: () => ({ transactions: [], accounts: [], statements: [], currency: "USD", store: {} }) }));

const { I18nProvider } = await import("../src/i18n");
const { ChatgptCard, CHATGPT_USAGE_URL } = await import("../src/components/ai/ChatgptCard");
const { aiDeviceRouteKey, developerAiSwitchKey } = await import("../src/services/ai/contract");

const base: NativeChatgptStatus = { supported: true, planUsageGranted: true, state: "not_connected" };
const account = { key: "acct-a", label: "dev@example.com" };

function fakeApi(initial: NativeChatgptStatus = base) {
  let emit: (status: NativeChatgptStatus) => void = () => {};
  const api = {
    status: vi.fn(async () => initial),
    beginLogin: vi.fn(async (): Promise<NativeChatgptStatus> => ({ ...base, state: "waiting_for_authorization" })),
    cancelLogin: vi.fn(async (): Promise<NativeChatgptStatus> => ({ ...base, state: "not_connected" })),
    listModels: vi.fn(async () => [{ id: "synthetic-model-a", displayName: "Synthetic A" }, { id: "synthetic-model-b", displayName: "Synthetic B" }]),
    selectModel: vi.fn(async (model: string): Promise<NativeChatgptStatus> => ({ ...base, state: "authenticated_no_inference", account, selectedModel: model })),
    test: vi.fn(async (model: string): Promise<NativeChatgptStatus> => ({ ...base, state: "connected", account, selectedModel: model, verifiedAt: "2026-11-30T12:00:00.000Z" })),
    switchAccount: vi.fn(async (key: string): Promise<NativeChatgptStatus> => ({ ...base, state: "authenticated_no_inference", account: { key, label: "other@example.com" } })),
    disconnect: vi.fn(async () => ({ remoteRevoked: true, status: { ...base, state: "not_connected" as const } })),
    onStatus: vi.fn(async (handler: (status: NativeChatgptStatus) => void) => { emit = handler; return () => {}; }),
  };
  return { api, emit: (status: NativeChatgptStatus) => act(() => emit(status)) };
}

const view = async (api: ReturnType<typeof fakeApi>["api"]) => { await act(async () => { render(<I18nProvider initial="en"><ChatgptCard api={api} /></I18nProvider>); }); };
const card = () => document.querySelector<HTMLElement>("[data-ai-provider=chatgpt]")!;

beforeEach(() => { localStorage.clear(); localStorage.setItem(developerAiSwitchKey, "1"); });
afterEach(() => { cleanup(); });

describe("ChatGPT sign-in", () => {
  it("Continue with ChatGPT → connecting → waiting (Cancel, no second sign-in) → cancelled", async () => {
    const { api } = fakeApi();
    let finish: (status: NativeChatgptStatus) => void = () => {};
    api.beginLogin.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    await view(api);
    const start = await screen.findByRole("button", { name: "Continue with ChatGPT" });
    await act(async () => { fireEvent.click(start); });
    expect(card().dataset.aiCardState).toBe("connecting");
    const opening = screen.getByRole("button", { name: "Opening your browser…" }) as HTMLButtonElement;
    expect(opening.disabled).toBe(true);
    fireEvent.click(opening);
    expect(api.beginLogin).toHaveBeenCalledTimes(1);
    await act(async () => { finish({ ...base, state: "waiting_for_authorization" }); });
    expect(card().dataset.aiCardState).toBe("waiting_for_authorization");
    const again = screen.getByRole("button", { name: "Continue with ChatGPT" }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    fireEvent.click(again);
    expect(api.beginLogin).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(api.cancelLogin).toHaveBeenCalledTimes(1);
    expect(card().dataset.aiCardState).toBe("not_connected");
  });

  it("after sign-in: models come from chatgpt_list_models, and Connected / Assign to AI features appear only after a real test", async () => {
    const { api, emit } = fakeApi();
    await view(api);
    await screen.findByRole("button", { name: "Continue with ChatGPT" });
    await emit({ ...base, state: "authenticated_no_inference", account });
    expect(await screen.findByText("Signed in as dev@example.com")).toBeTruthy();
    await waitFor(() => expect(api.listModels).toHaveBeenCalledTimes(1));
    const picker = await screen.findByRole("combobox", { name: "Model" }) as HTMLSelectElement;
    expect([...picker.options].filter((option) => !option.disabled).map((option) => option.value)).toEqual(["synthetic-model-a", "synthetic-model-b"]);
    const testButton = screen.getByRole("button", { name: "Test connection" }) as HTMLButtonElement;
    expect(testButton.disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Assign to AI features" })).toBeNull();
    expect(card().dataset.aiCardState).not.toBe("connected");

    await act(async () => { fireEvent.change(picker, { target: { value: "synthetic-model-b" } }); });
    expect(api.selectModel).toHaveBeenCalledWith("synthetic-model-b");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Test connection" })); });
    expect(api.test).toHaveBeenCalledWith("synthetic-model-b");
    expect(card().dataset.aiCardState).toBe("connected");
    expect(screen.getByText(/Test passed/)).toBeTruthy();

    // Consent names the destination; the route is saved only after it is accepted.
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Assign to AI features" })); });
    expect(screen.getByText("Your question and a minimized financial summary will be sent to OpenAI (ChatGPT).")).toBeTruthy();
    expect(document.querySelector("[data-ai-preview] pre")?.textContent).toContain("Monthly totals:");
    const confirm = screen.getByRole("button", { name: "Use ChatGPT" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(localStorage.getItem(aiDeviceRouteKey("owner-1"))).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "I understand and agree" }));
    await act(async () => { fireEvent.click(confirm); });
    const saved = JSON.parse(localStorage.getItem(aiDeviceRouteKey("owner-1"))!);
    expect(saved).toMatchObject({ provider: "chatgpt", model: "synthetic-model-b", destination: "openai", verifiedAt: "2026-11-30T12:00:00.000Z" });
    expect(JSON.stringify(saved)).not.toMatch(/token|secret|key/i);
    expect(await screen.findByText("Used for AI Insight")).toBeTruthy();
  });

  it("a failed test never shows Connected", async () => {
    const { api } = fakeApi({ ...base, state: "authenticated_no_inference", account, selectedModel: "synthetic-model-a" });
    api.test.mockResolvedValueOnce({ ...base, state: "failed", account, errorCode: "permission_denied", detail: "synthetic refusal" });
    await view(api);
    await screen.findByRole("combobox", { name: "Model" });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Test connection" })); });
    expect(card().dataset.aiCardState).toBe("failed");
    expect(card().textContent).toContain("Error code: permission_denied");
    expect(card().textContent).toContain("synthetic refusal");
    expect(screen.queryByRole("button", { name: "Assign to AI features" })).toBeNull();
  });
});

describe("every ChatGPT state is rendered", () => {
  const cases: Array<[AiConnectionState, Partial<NativeChatgptStatus>, (root: HTMLElement) => void]> = [
    ["not_connected", {}, () => expect(screen.getByRole("button", { name: "Continue with ChatGPT" })).toBeTruthy()],
    ["connecting", {}, (root) => expect(root.textContent).toContain("Opening your browser…")],
    ["waiting_for_authorization", {}, () => expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy()],
    ["authenticated_no_inference", { account, planUsageGranted: false }, (root) => expect(root.querySelector("[data-ai-plan-usage]")).toBeTruthy()],
    ["testing", { account }, (root) => expect(root.textContent).toContain("Testing…")],
    ["connected", { account, selectedModel: "synthetic-model-a", verifiedAt: "2026-11-30T12:00:00.000Z" }, () => expect(screen.getByRole("button", { name: "Assign to AI features" })).toBeTruthy()],
    ["reauthorization_required", { account }, () => expect(screen.getByRole("button", { name: "Reconnect" })).toBeTruthy()],
    ["usage_limit_reached", { account }, () => expect(screen.getByRole("link", { name: /See usage on chatgpt.com/ }).getAttribute("href")).toBe(CHATGPT_USAGE_URL)],
    ["failed", { errorCode: "network", detail: "synthetic outage" }, (root) => { expect(root.textContent).toContain("Error code: network"); expect(root.textContent).toContain("synthetic outage"); }],
    ["provider_approval_required", {}, (root) => expect(root.querySelector("[data-ai-approval]")).toBeTruthy()],
    ["unavailable_here", {}, (root) => expect(root.textContent).toContain("not available in this build")],
  ];
  it.each(cases)("%s", async (state, extra, check) => {
    const { api } = fakeApi({ ...base, ...extra, state });
    await view(api);
    await waitFor(() => expect(card().dataset.aiCardState).toBe(state));
    check(card());
  });

  it("an unsupported build is unavailable_here whatever state it reports", async () => {
    const { api } = fakeApi({ ...base, supported: false, state: "not_connected" });
    await view(api);
    await waitFor(() => expect(card().dataset.aiCardState).toBe("unavailable_here"));
    expect(screen.queryByRole("button", { name: "Continue with ChatGPT" })).toBeNull();
  });

  it("Reconnect signs in again for the same account; usage link points at chatgpt.com/settings/usage", async () => {
    const { api } = fakeApi({ ...base, state: "reauthorization_required", account });
    await view(api);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Reconnect" })); });
    expect(api.beginLogin).toHaveBeenCalledWith("acct-a");
    expect(CHATGPT_USAGE_URL).toBe("https://chatgpt.com/settings/usage");
  });
});

describe("ChatGPT accounts", () => {
  it("switches account, adds an account, and reports whether disconnect was revoked remotely", async () => {
    const two = { ...base, state: "authenticated_no_inference" as const, account, accounts: [account, { key: "acct-b", label: "other@example.com" }] };
    const { api } = fakeApi(two);
    await view(api);
    const switcher = await screen.findByRole("combobox", { name: "Switch account" });
    await act(async () => { fireEvent.change(switcher, { target: { value: "acct-b" } }); });
    expect(api.switchAccount).toHaveBeenCalledWith("acct-b");
    expect(await screen.findByText("Signed in as other@example.com")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add account" })); });
    expect(api.beginLogin).toHaveBeenCalledWith(undefined);
    cleanup();

    const { api: second } = fakeApi({ ...base, state: "authenticated_no_inference", account });
    second.disconnect.mockResolvedValueOnce({ remoteRevoked: false, status: { ...base, state: "not_connected" } });
    await view(second);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Disconnect" })); });
    expect(second.disconnect).toHaveBeenCalledWith("acct-a");
    expect(screen.getByText(/OpenAI did not confirm the revocation/)).toBeTruthy();
    cleanup();

    const { api: third } = fakeApi({ ...base, state: "authenticated_no_inference", account });
    await view(third);
    await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Disconnect" })); });
    expect(screen.getByText(/OpenAI confirmed the sign-in was revoked/)).toBeTruthy();
  });
});
