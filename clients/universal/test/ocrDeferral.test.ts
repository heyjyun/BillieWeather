// @vitest-environment jsdom
import { vi, expect, it } from "vitest";
import { fixtureBytes, newStore } from "./helpers";
import { importDraftFile, importScannedPdf, UNIVERSAL_ACCEPT } from "../src/services/universalImport";
import { statementExtensions } from "../src/services/documentInput";

vi.mock("../src/services/ocrFeature", () => ({ OCR_ENABLED: false }));
vi.mock("../src/services/ocrEngine", () => ({
  initOcrEngine: () => { throw new Error("unexpected OCR initialization"); },
  ocrEngine: () => { throw new Error("unexpected OCR engine access"); },
}));

it("keeps statement imports independent of OCR when recognition is disabled", async () => {
  const { store, db } = await newStore();
  try {
    const draft = await importDraftFile(store, fixtureBytes("basic-amount.csv"), "statement.csv", "USD");
    expect(draft.format).toBe("csv");
    expect(statementExtensions).toContain("pdf");
    expect(statementExtensions).not.toContain("png");
    expect(UNIVERSAL_ACCEPT).not.toContain("image/");
    expect(await importScannedPdf(store, new Uint8Array(), "statement.pdf", "USD")).toBeNull();
  } finally {
    db.close();
  }
});
