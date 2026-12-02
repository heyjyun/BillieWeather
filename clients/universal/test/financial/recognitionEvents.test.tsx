// @vitest-environment jsdom
// Recognition events (stages, real page counts, fallback, engine id for diagnostics) and the shared
// status component. Engines that do not know `onEvent` are unaffected. Synthetic data only.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OcrEngine, OcrResult } from "@billie/finance-core";
import { readLocalDocument, type RecognitionEvent } from "../../src/services/ocr/readLocalDocument";
import { advance, START } from "../../src/components/ocr/progress";
import { RecognitionStatus, stageText } from "../../src/components/ocr/Recognition";
import { recognitionCopy } from "../../src/i18n/recognition";
import { receiptSuggestionCopy } from "../../src/i18n/receiptSuggestion";
import { I18nProvider, LOCALES } from "../../src/i18n";

afterEach(cleanup);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const result: OcrResult = { engine: { id: "fake", version: "1" }, languages: ["en"], pages: [{ page: 1, width: 10, height: 10, rotation: 0, lines: [{ text: "TOTAL 1.00", x: 0, y: 0, width: 5, height: 1, confidence: 0.9, words: [] }] }], errors: [], unsupported: [] };

it("forwards well-formed engine events and emits stages and pages", async () => {
  const events: RecognitionEvent[] = [];
  const engine: OcrEngine = {
    info: { id: "fake", location: "device", languages: ["en"] },
    recognize: async (request) => {
      const onEvent = (request as { onEvent?: (event: unknown) => void }).onEvent!;
      onEvent({ type: "fallback" });
      onEvent({ type: "engine", id: "tesseract-js", version: "7" });
      onEvent({ type: "engine", id: "Bad Id With Spaces" }); // dropped
      onEvent({ type: "text", text: "TOTAL 1.00" }); // never forwarded: no document content
      return result;
    },
  };
  await readLocalDocument(PNG, "r.png", async () => engine, 5, undefined, undefined, (event) => events.push(event));
  expect(events).toEqual([{ type: "stage", stage: "reading" }, { type: "page", page: 1, total: 1 }, { type: "fallback" }, { type: "engine", id: "tesseract-js", version: "7" }]);
});

it("an engine without onEvent support works unchanged", async () => {
  const engine: OcrEngine = { info: { id: "fake", location: "device", languages: ["en"] }, recognize: async () => result };
  expect((await readLocalDocument(PNG, "r.png", async () => engine, 5)).lines).toHaveLength(1);
});

it("folds events into progress with real page counts only", () => {
  let state = advance(START, { type: "page", page: 2, total: 3 });
  expect(stageText(recognitionCopy.en, state)).toBe("Reading page 2 of 3…");
  state = advance(state, { type: "page", page: 9, total: 3 }); // impossible: ignored
  expect(state.page).toBe(2);
  state = advance(advance(state, { type: "fallback" }), { type: "stage", stage: "identifying" });
  expect(state.fallback).toBe(true);
  expect(stageText(recognitionCopy.en, state)).toBe("Identifying financial details…");
  expect(stageText(recognitionCopy.en, advance(START, { type: "page", page: 1, total: 1 }))).toBe("Reading your document…");
});

it("the status is live, shows the fallback, and Escape or the button cancels", async () => {
  const cancel = vi.fn();
  render(<I18nProvider initial="en"><RecognitionStatus progress={{ ...START, fallback: true }} onCancel={cancel} /></I18nProvider>);
  expect(screen.getAllByRole("status")[0].getAttribute("aria-live")).toBe("polite");
  expect(screen.getByText("Trying an alternative recognition method…")).toBeTruthy();
  await act(async () => { fireEvent.keyDown(document, { key: "Escape" }); });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancel).toHaveBeenCalledTimes(2);
});

it("every language has the same copy keys and placeholders", () => {
  const leaves = (node: unknown, path = ""): Array<[string, string]> => typeof node === "string" ? [[path, node]]
    : Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => leaves(value, path ? `${path}.${key}` : key));
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const table of [recognitionCopy, receiptSuggestionCopy] as Array<Record<string, unknown>>) {
  const english = new Map(leaves(table.en));
  for (const locale of LOCALES) {
    const entries = leaves(table[locale]);
    expect(entries.map(([key]) => key).sort(), locale).toEqual([...english.keys()].sort());
    for (const [key, text] of entries) {
      expect(text.trim(), `${locale} ${key}`).not.toBe("");
      expect(placeholders(text), `${locale} ${key}`).toEqual(placeholders(english.get(key)!));
    }
  }
  }
});
