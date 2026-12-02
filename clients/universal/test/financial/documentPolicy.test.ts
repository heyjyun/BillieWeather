// readLocalDocument applies the shared OCR document policy (finance-core ocr/policy.ts) before
// anything is decoded: oversized images never reach an engine (D-01), and a PDF with too many pages
// is refused before its text is read or a page is rendered (D-10). Synthetic files only.
import type { OcrEngine, OcrResult } from "@billie/finance-core";
import { makePdf } from "../helpers";

const readPdfPages = vi.fn(async (_bytes: Uint8Array) => ["TOTAL 12.50 for the receipt"]);
vi.mock("../../src/services/pdfText", () => ({ readPdfPages: (bytes: Uint8Array) => readPdfPages(bytes) }));
const { readLocalDocument } = await import("../../src/services/ocr/readLocalDocument");

/** A PNG header (signature + IHDR) declaring the given size; nothing else is needed for the policy. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}
const result: OcrResult = { engine: { id: "fake", version: "1" }, languages: ["en"], pages: [{ page: 1, width: 10, height: 10, rotation: 0, lines: [{ text: "TOTAL 1.00", x: 0, y: 0, width: 5, height: 1, confidence: 0.9, words: [] }] }], errors: [], unsupported: [] };
function engine() {
  const recognize = vi.fn(async () => result);
  const getEngine = vi.fn(async (): Promise<OcrEngine> => ({ info: { id: "fake", location: "device", languages: ["en"] }, recognize }));
  return { recognize, getEngine };
}
beforeEach(() => readPdfPages.mockClear());

describe("images (D-01)", () => {
  it.each([["100 MP", 10_000, 10_000], ["a 1 × 20 000 strip", 1, 20_000]])("refuses %s from its header, before any engine is looked up", async (_name, width, height) => {
    const { recognize, getEngine } = engine();
    await expect(readLocalDocument(png(width, height), "big.png", getEngine, 5)).rejects.toMatchObject({ code: "too_large" });
    expect(getEngine).not.toHaveBeenCalled();
    expect(recognize).not.toHaveBeenCalled();
  });
  it("reads an image inside the limits", async () => {
    const { recognize, getEngine } = engine();
    expect((await readLocalDocument(png(4000, 3000), "ok.png", getEngine, 5)).lines).toHaveLength(1);
    expect(recognize).toHaveBeenCalledTimes(1);
  });
});

describe("PDF pages (D-10)", () => {
  const pdf = (pages: number) => makePdf(Array.from({ length: pages }, (_, index) => [`Page ${index + 1} of a synthetic document`]));
  it("a receipt of six pages is refused before its text is read", async () => {
    const { getEngine } = engine();
    await expect(readLocalDocument(pdf(6), "long.pdf", getEngine, 50, undefined, undefined, undefined, "receipt")).rejects.toMatchObject({ code: "unsupported" });
    expect(readPdfPages).not.toHaveBeenCalled();
    expect(getEngine).not.toHaveBeenCalled();
  });
  it("the caller's own page limit still applies", async () => {
    await expect(readLocalDocument(pdf(3), "three.pdf", engine().getEngine, 2)).rejects.toMatchObject({ code: "unsupported" });
    expect(readPdfPages).not.toHaveBeenCalled();
  });
  it("five pages are read for a receipt", async () => {
    readPdfPages.mockResolvedValueOnce(Array.from({ length: 5 }, () => "TOTAL 12.50 for the receipt"));
    const read = await readLocalDocument(pdf(5), "five.pdf", engine().getEngine, 5, undefined, undefined, undefined, "receipt");
    expect(read).toMatchObject({ source: "pdf_text", pages: 5 });
  });
  it("a file that is not a PDF at all is unreadable, not a crash", async () => {
    const broken = new TextEncoder().encode("%PDF-1.4\nnot really a pdf");
    await expect(readLocalDocument(broken, "broken.pdf", engine().getEngine, 5)).rejects.toMatchObject({ code: "pdf_unreadable" });
  });
});
