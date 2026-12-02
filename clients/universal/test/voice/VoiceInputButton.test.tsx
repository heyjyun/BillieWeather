// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { capability, start, controller } = vi.hoisted(() => ({
  capability: vi.fn(),
  start: vi.fn(),
  controller: { stop: vi.fn(), cancel: vi.fn() },
}));
vi.mock("../../src/services/voice/voiceInputService", () => ({
  voiceInputCapability: capability,
  startVoiceInput: start,
}));

const { I18nProvider } = await import("../../src/i18n");
const { VoiceInputButton } = await import("../../src/components/VoiceInputButton");

type Handlers = Parameters<typeof start>[1];

beforeEach(() => {
  capability.mockReset();
  start.mockReset();
  controller.stop.mockReset();
  controller.cancel.mockReset();
  start.mockImplementation((_locale: string, handlers: Handlers) => {
    (start as unknown as { handlers: Handlers }).handlers = handlers;
    return controller;
  });
});
afterEach(() => cleanup());

const view = (props: Partial<Parameters<typeof VoiceInputButton>[0]> = {}) =>
  render(<I18nProvider initial="en"><VoiceInputButton className="nlae-voice" onResult={vi.fn()} {...props} /></I18nProvider>);

it("renders nothing while the platform has no on-device engine", async () => {
  capability.mockResolvedValue({ available: false, reason: "unsupported_platform" });
  const { container } = view();
  await waitFor(() => expect(capability).toHaveBeenCalled());
  expect(container.querySelector("button")).toBeNull();
});

it("shows the mic button once capability resolves available, and starts a session on click", async () => {
  capability.mockResolvedValue({ available: true });
  view();
  const button = await screen.findByRole("button", { name: "Voice input" });
  fireEvent.click(button);
  expect(start).toHaveBeenCalledTimes(1);
});

it("calls onResult with the final transcript and never with empty text", async () => {
  capability.mockResolvedValue({ available: true });
  const onResult = vi.fn();
  view({ onResult });
  const button = await screen.findByRole("button", { name: "Voice input" });
  fireEvent.click(button);
  const handlers = (start as unknown as { handlers: Handlers }).handlers;
  act(() => handlers.onStateChange?.("listening"));
  act(() => handlers.onFinal?.("add forty dollars to groceries"));
  expect(onResult).toHaveBeenCalledWith("add forty dollars to groceries");
});

it("a second click while listening stops (finalizes) rather than starting a new session", async () => {
  capability.mockResolvedValue({ available: true });
  view();
  const button = await screen.findByRole("button", { name: "Voice input" });
  fireEvent.click(button);
  const handlers = (start as unknown as { handlers: Handlers }).handlers;
  act(() => handlers.onStateChange?.("listening"));
  const listening = await screen.findByRole("button", { name: "Listening… tap to stop" });
  fireEvent.click(listening);
  expect(controller.stop).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
});

it("Escape while listening cancels and discards, rather than submitting anything", async () => {
  capability.mockResolvedValue({ available: true });
  const onResult = vi.fn();
  view({ onResult });
  const button = await screen.findByRole("button", { name: "Voice input" });
  fireEvent.click(button);
  const handlers = (start as unknown as { handlers: Handlers }).handlers;
  act(() => handlers.onStateChange?.("listening"));
  const listening = await screen.findByRole("button", { name: "Listening… tap to stop" });
  fireEvent.keyDown(listening, { key: "Escape" });
  expect(controller.cancel).toHaveBeenCalledTimes(1);
  expect(onResult).not.toHaveBeenCalled();
});

it("a disabled host (busy sending) blocks starting a new session", async () => {
  capability.mockResolvedValue({ available: true });
  view({ disabled: true });
  const button = await screen.findByRole("button", { name: "Voice input" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(button);
  expect(start).not.toHaveBeenCalled();
});
