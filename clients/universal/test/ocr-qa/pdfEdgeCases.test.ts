// QA (D2): PDF edge cases through readLocalDocument / pdfRaster / importScannedPdf / createOcrDraft:
// 0 pages, exactly the page limit and one over, truncated, corrupt and encrypted files. Typed errors, no ledger writes, no hang.
import { OcrEngineError, type OcrEngine, type OcrImage, type OcrResult } from "@billie/finance-core";
import { describe, expect, it, vi } from "vitest";
import { makePdf, newStore } from "../helpers";

const renderPages = vi.fn(async (_bytes: Uint8Array, pages: readonly number[], signal?: AbortSignal): Promise<OcrImage[]> => {
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  return pages.map((page) => ({ page, bytes: new Uint8Array([page]), kind: "png" as const }));
});
vi.mock("../../src/services/ocr/pdfRaster", async (original) => ({ ...(await original<typeof import("../../src/services/ocr/pdfRaster")>()), renderPages: (b: Uint8Array, p: readonly number[], s?: AbortSignal) => renderPages(b, p, s) }));
const { readLocalDocument } = await import("../../src/services/ocr/readLocalDocument");
const { importScannedPdf } = await import("../../src/services/universalImport");
const { importFile } = await import("../../src/services/importFile");
const { OcrOrchestrator } = await import("../../src/services/ocr/orchestrator/orchestrator");
const { fakeEngine, ManualClock, request } = await import("../ocrOrchestrator/helpers");

const text = (n: number) => `Page ${n} of a synthetic document TOTAL 12.50`;
const textPdf = (pages: number) => makePdf(Array.from({ length: pages }, (_, i) => [text(i + 1)]));
const scannedPdf = (pages: number) => makePdf(Array.from({ length: pages }, () => []));

const okResult = (images: OcrImage[]): OcrResult => ({ engine: { id: "fake", version: "1" }, languages: ["en"], unsupported: [], errors: [],
  pages: images.map((i) => ({ page: i.page, width: 10, height: 10, rotation: 0 as const, lines: [{ text: `SCANNED TOTAL ${i.page}.00`, x: 0, y: 0, width: 5, height: 1, confidence: 0.9, words: [] }] })) });
function engine(recognize: (images: OcrImage[], signal?: AbortSignal) => Promise<OcrResult> = async (images) => okResult(images)) {
  const spy = vi.fn(async ({ images, signal }: { images: OcrImage[]; signal?: AbortSignal }) => recognize(images, signal));
  const value: OcrEngine = { info: { id: "fake", location: "device", languages: ["en"] }, recognize: spy as never };
  return { value, spy, getEngine: vi.fn(async () => value) };
}
const timed = <T,>(promise: Promise<T>, ms = 8_000) => Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("HANG")), ms))]);

/** A PDF that asks for a password: an /Encrypt dictionary the (empty) user password cannot open. */
function encryptedPdf(): Uint8Array {
  const hex = (n: number) => Array.from({ length: n }, (_, i) => ((i * 7 + 3) & 255).toString(16).padStart(2, "0")).join("");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
    "<< /Length 0 >>\nstream\n\nendstream",
    `<< /Filter /Standard /V 1 /R 2 /O <${hex(32)}> /U <${hex(32)}> /P -4 >>`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 5 0 R /ID [<${hex(16)}> <${hex(16)}>] >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("readLocalDocument: page-count boundary", () => {
  // The text reader (finance-core PDF_MAX_PAGES) stops at 20 pages, below the statement policy's 50: the effective statement boundary is 20.
  it.each([["receipt", 5], ["statement", 20]] as const)("%s: exactly %i pages are read, one more is refused with `unsupported`, before rendering", async (type, limit) => {
    const eng = engine();
    const ok = await timed(readLocalDocument(scannedPdf(limit), "a.pdf", eng.getEngine, 100, undefined, undefined, undefined, type));
    expect(ok.pages).toBe(limit);
    expect(ok.source).toBe("pdf_scanned");
    expect(renderPages).toHaveBeenCalledTimes(limit);
    renderPages.mockClear();
    eng.getEngine.mockClear();
    await expect(timed(readLocalDocument(scannedPdf(limit + 1), "b.pdf", eng.getEngine, 100, undefined, undefined, undefined, type))).rejects.toMatchObject({ code: "unsupported" });
    expect(renderPages).not.toHaveBeenCalled();
    expect(eng.getEngine).not.toHaveBeenCalled();
  });

  it("text PDF at the caller's page limit works, one over is refused", async () => {
    const eng = engine();
    expect((await timed(readLocalDocument(textPdf(3), "t.pdf", eng.getEngine, 3))).pages).toBe(3);
    await expect(timed(readLocalDocument(textPdf(4), "t.pdf", eng.getEngine, 3))).rejects.toMatchObject({ code: "unsupported" });
    expect(eng.spy).not.toHaveBeenCalled();
  });

  it("a mixed PDF keeps page order and reads only the scanned pages", async () => {
    const mixed = makePdf([[text(1)], [], [text(3)], []]);
    const eng = engine();
    const read = await timed(readLocalDocument(mixed, "m.pdf", eng.getEngine, 10));
    expect(read.lines.map((l) => l.text)).toEqual([text(1), "SCANNED TOTAL 2.00", text(3), "SCANNED TOTAL 4.00"]);
    expect(eng.spy.mock.calls.map(([r]) => r.images.map((i) => i.page))).toEqual([[2], [4]]);
  });
});

describe("readLocalDocument: broken PDFs", () => {
  it("a PDF with zero pages is a typed error (no engine, no hang)", async () => {
    const eng = engine();
    const error = await timed(readLocalDocument(makePdf([]), "zero.pdf", eng.getEngine, 10)).catch((e: unknown) => e);
    expect(error).toMatchObject({ name: "ReceiptError" });
    expect(["pdf_unreadable", "no_text", "unsupported"]).toContain((error as { code: string }).code);
    expect(eng.spy).not.toHaveBeenCalled();
  });

  it("truncated at several points: pdf_unreadable or a clean read, never a hang or an untyped error", async () => {
    const full = makePdf([[text(1)], [text(2)]]);
    for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const cut = full.slice(0, Math.floor(full.length * fraction));
      const eng = engine();
      const outcome = await timed(readLocalDocument(cut, "cut.pdf", eng.getEngine, 10)).then(() => "read", (e: unknown) => e);
      if (outcome !== "read") expect(outcome).toMatchObject({ name: "ReceiptError", code: expect.stringMatching(/^(pdf_unreadable|no_text)$/) });
      expect(eng.spy).not.toHaveBeenCalled();
    }
  });

  it("a header-only file, a garbage body and a wrong startxref are pdf_unreadable", async () => {
    const full = new TextDecoder().decode(makePdf([[text(1)]]));
    const bad = [
      new TextEncoder().encode("%PDF-1.7\n"),
      new TextEncoder().encode("%PDF-1.4\n" + "\u0000\u0001garbage".repeat(500)),
      new TextEncoder().encode(full.replace(/startxref\n\d+/, "startxref\n99999999")),
    ];
    for (const bytes of bad) {
      const eng = engine();
      const outcome = await timed(readLocalDocument(bytes, "x.pdf", eng.getEngine, 10)).then(() => "read", (e: unknown) => e);
      if (outcome !== "read") expect(outcome).toMatchObject({ name: "ReceiptError", code: "pdf_unreadable" });
    }
  });

  it("an encrypted PDF is pdf_unreadable (the password is never asked for) and nothing is rendered or read", async () => {
    const eng = engine();
    renderPages.mockClear();
    await expect(timed(readLocalDocument(encryptedPdf(), "enc.pdf", eng.getEngine, 10))).rejects.toMatchObject({ name: "ReceiptError", code: "pdf_unreadable" });
    expect(renderPages).not.toHaveBeenCalled();
    expect(eng.spy).not.toHaveBeenCalled();
  });

  it("a page that fails to render is pdf_unreadable and the engine is not given the rest", async () => {
    renderPages.mockImplementationOnce(async () => { throw new Error("render_failed"); });
    const eng = engine();
    await expect(readLocalDocument(scannedPdf(3), "r.pdf", eng.getEngine, 10)).rejects.toMatchObject({ code: "pdf_unreadable" });
    expect(eng.spy).not.toHaveBeenCalled();
  });

  it("an engine that fails on page 2 of 3 refuses the whole document (no partial reading), and pages 3 is never read", async () => {
    const eng = engine(async (images) => (images[0].page === 2 ? { ...okResult(images), pages: [], errors: [{ page: 2, code: "recognition_failed", message: "x" }] } : okResult(images)));
    await expect(readLocalDocument(scannedPdf(3), "p.pdf", eng.getEngine, 10)).rejects.toMatchObject({ code: "ocr_failed" });
    expect(eng.spy.mock.calls.map(([r]) => r.images[0].page)).toEqual([1, 2]);
  });

  it("aborting between pages of a scanned PDF is `cancelled`, later pages are never rendered or read, and the next read works", async () => {
    const controller = new AbortController();
    const eng = engine(async (images) => { controller.abort(); return okResult(images); });
    renderPages.mockClear();
    await expect(readLocalDocument(scannedPdf(4), "c.pdf", eng.getEngine, 10, controller.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(eng.spy).toHaveBeenCalledTimes(1);
    expect(renderPages).toHaveBeenCalledTimes(1);
    const next = engine();
    expect((await readLocalDocument(scannedPdf(2), "d.pdf", next.getEngine, 10)).pages).toBe(2);
  });

  it("aborting before the call: cancelled for an image-less PDF too, nothing opened", async () => {
    const controller = new AbortController();
    controller.abort();
    const eng = engine();
    await expect(readLocalDocument(scannedPdf(2), "c.pdf", eng.getEngine, 10, controller.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(eng.spy).not.toHaveBeenCalled();
  });
});

describe("statement import of scanned PDFs: no ledger writes on any failure", () => {
  const counts = async (store: Awaited<ReturnType<typeof newStore>>["store"]) => [(await store.transactions()).length, (await store.statements()).length];

  it("zero-page, truncated and encrypted files: importScannedPdf yields no draft, the regular path gives a typed error, the ledger is untouched", async () => {
    const { store } = await newStore();
    const files: Array<[string, Uint8Array]> = [["zero.pdf", makePdf([])], ["cut.pdf", makePdf([[text(1)]]).slice(0, 200)], ["enc.pdf", encryptedPdf()]];
    for (const [name, bytes] of files) {
      expect(await timed(importScannedPdf(store, bytes, name, "USD"))).toBeNull();
      const error = await timed(importFile(store, bytes, name, "USD")).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: expect.stringMatching(/^pdf_/) });
    }
    expect(await counts(store)).toEqual([0, 0]);
  });

  it("21 scanned pages (above the statement PDF limit of 20): no OCR attempt, a typed page-limit error, ledger untouched", async () => {
    const { store } = await newStore();
    const bytes = scannedPdf(21);
    renderPages.mockClear();
    expect(await timed(importScannedPdf(store, bytes, "big.pdf", "USD"))).toBeNull();
    expect(renderPages).not.toHaveBeenCalled();
    await expect(timed(importFile(store, bytes, "big.pdf", "USD"))).rejects.toMatchObject({ code: "pdf_page_limit" });
    expect(await counts(store)).toEqual([0, 0]);
  });

  it("an engine that rejects on a scanned statement is ocr_failed; cancel is ocr_cancelled; nothing is stored", async () => {
    const { store } = await newStore();
    const failing: OcrEngine = { info: { id: "fake", location: "device", languages: ["en"] }, recognize: async () => { throw new Error("native crash"); } };
    const { createOcrDraft } = await import("@billie/finance-core");
    const { importContext } = await import("../../src/services/universalImport");
    const context = { ...(await importContext(store, null)), ocr: failing };
    const image = { page: 1, bytes: new Uint8Array([1, 2, 3]), kind: "png" as const };
    await expect(createOcrDraft({ bytes: new Uint8Array([9]), filename: "s.pdf", format: "pdf_scanned", images: [image] }, context)).rejects.toMatchObject({ code: "ocr_failed" });
    const aborting: OcrEngine = { info: failing.info, recognize: async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); } };
    await expect(createOcrDraft({ bytes: new Uint8Array([9]), filename: "s.pdf", format: "pdf_scanned", images: [image] }, { ...context, ocr: aborting })).rejects.toMatchObject({ code: "ocr_cancelled" });
    await expect(createOcrDraft({ bytes: new Uint8Array([9]), filename: "s.pdf", format: "pdf_scanned", images: [] }, context)).rejects.toMatchObject({ code: "no_rows" });
    const empty: OcrEngine = { info: failing.info, recognize: async () => ({ ...okResult([image]), pages: [{ page: 1, width: 1, height: 1, rotation: 0 as const, lines: [] }] }) };
    await expect(createOcrDraft({ bytes: new Uint8Array([9]), filename: "s.pdf", format: "pdf_scanned", images: [image] }, { ...context, ocr: empty })).rejects.toMatchObject({ code: "ocr_failed" });
    expect(await counts(store)).toEqual([0, 0]);
  });
});

describe("orchestrator document policy at the boundary (createOcrDraft's engine)", () => {
  it.each([["receipt", 5], ["statement", 50]] as const)("%s: %i page images are read, %i + 1 are refused with too_large before any engine call", async (type, limit) => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock });
    const fake = fakeEngine("fake", clock);
    orchestrator.register(fake.engine);
    const pages = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const ok = await orchestrator.recognize(request(pages(limit), { documentType: type }));
    expect(ok.pages).toHaveLength(limit);
    fake.calls.recognize.length = 0;
    const error = await orchestrator.recognize(request(pages(limit + 1), { documentType: type })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OcrEngineError);
    expect((error as OcrEngineError).code).toBe("too_large");
    expect(fake.calls.recognize).toEqual([]);
    expect(fake.calls.init).toBe(1); // only the first document initialised it
  });
  it("zero images, duplicate and negative page numbers are invalid_input", async () => {
    const clock = new ManualClock();
    const orchestrator = new OcrOrchestrator({ platform: "macos", clock });
    orchestrator.register(fakeEngine("fake", clock).engine);
    for (const pages of [[], [1, 1], [-1], [1.5]]) {
      await expect(orchestrator.recognize(request(pages))).rejects.toMatchObject({ code: "invalid_input" });
    }
  });
});
