// Pixel-only input to the bundled Tesseract (src/services/ocr/pixelInput.ts): pages are decoded by the
// platform and Tesseract receives a BMP written from the pixels, never the document's PNG/JPEG bytes.
// Synthetic images only.
import { encodeBmp24, isBmp, toTesseractPixels, type DecodedPixels } from "../../src/services/ocr/pixelInput";
import { TESSERACT_LIMITS, tesseractEngine } from "../../src/services/ocr/tesseractEngine";

const { createWorker } = vi.hoisted(() => ({ createWorker: vi.fn() }));
vi.mock("tesseract.js", () => ({ createWorker, OEM: { LSTM_ONLY: 1 } }));

/** PNG signature + IHDR declaring width x height (no image data: only the header is read here). */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}
/** JPEG SOI + SOF0 declaring width x height. */
function jpegHeader(width: number, height: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0, 0]);
}
const pixels = (width: number, height: number, rgba: number[] = [10, 20, 30, 255]): DecodedPixels =>
  ({ width, height, data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => rgba[index % 4]) });

describe("encodeBmp24", () => {
  it("writes a bottom-up 24-bit BI_RGB BMP with 4-byte row padding", () => {
    // 3 x 2: row 0 red, green, blue; row 1 white, black, half-transparent black.
    const data = Uint8ClampedArray.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 128]);
    const bmp = encodeBmp24({ width: 3, height: 2, data });
    const view = new DataView(bmp.buffer);
    expect(isBmp(bmp)).toBe(true);
    expect(bmp.length).toBe(54 + 12 * 2);
    expect(view.getUint32(2, true)).toBe(bmp.length);
    expect(view.getUint32(10, true)).toBe(54);
    expect([view.getUint32(14, true), view.getInt32(18, true), view.getInt32(22, true), view.getUint16(26, true), view.getUint16(28, true), view.getUint32(30, true)]).toEqual([40, 3, 2, 1, 24, 0]);
    // File row 0 is image row 1 (bottom-up), BGR order, alpha 128 over white = 127.
    expect([...bmp.slice(54, 66)]).toEqual([255, 255, 255, 0, 0, 0, 127, 127, 127, 0, 0, 0]);
    expect([...bmp.slice(66, 78)]).toEqual([0, 0, 255, 0, 255, 0, 255, 0, 0, 0, 0, 0]);
  });

  it("refuses dimensions that do not match the pixel data", () => {
    expect(() => encodeBmp24({ width: 2, height: 2, data: new Uint8ClampedArray(12) })).toThrow("undecodable");
    expect(() => encodeBmp24({ width: 0, height: 2, data: new Uint8ClampedArray(0) })).toThrow("undecodable");
    expect(() => encodeBmp24({ width: 1.5, height: 2, data: new Uint8ClampedArray(12) })).toThrow("undecodable");
  });
});

describe("toTesseractPixels", () => {
  it("decodes a PNG or JPEG with the platform decoder and returns a BMP of the decoded pixels", async () => {
    for (const [bytes, kind] of [[pngHeader(4, 3), "png"], [jpegHeader(4, 3), "jpeg"]] as const) {
      const decode = vi.fn(async () => pixels(4, 3));
      const out = await toTesseractPixels({ bytes, kind }, decode);
      expect(decode).toHaveBeenCalledWith(bytes, kind);
      expect(isBmp(out.bmp)).toBe(true);
      expect([out.width, out.height]).toEqual([4, 3]);
      expect(out.bmp).toEqual(encodeBmp24(pixels(4, 3)));
    }
  });

  it("accepts sides swapped by EXIF orientation", async () => {
    const out = await toTesseractPixels({ bytes: jpegHeader(4, 3), kind: "jpeg" }, async () => pixels(3, 4));
    expect([out.width, out.height]).toEqual([3, 4]);
  });

  it("refuses, without decoding, anything that is not a PNG/JPEG within the document policy", async () => {
    const decode = vi.fn(async () => pixels(1, 1));
    const webp = new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8L");
    const bmp = encodeBmp24(pixels(1, 1));
    for (const bytes of [webp, bmp, new Uint8Array(0), pngHeader(20_000, 16), pngHeader(10_000, 6_000)]) {
      await expect(toTesseractPixels({ bytes, kind: "png" }, decode)).rejects.toThrow("undecodable");
    }
    expect(decode).not.toHaveBeenCalled();
  });

  it("refuses when the platform has no decoder (never falls back to the encoded bytes)", async () => {
    await expect(toTesseractPixels({ bytes: pngHeader(4, 3), kind: "png" }, null)).rejects.toThrow("undecodable");
  });

  it("refuses when the decoded image does not match the header's size", async () => {
    await expect(toTesseractPixels({ bytes: pngHeader(4, 3), kind: "png" }, async () => pixels(40, 30))).rejects.toThrow("undecodable");
  });
});

describe("Tesseract engine with the pixel boundary on", () => {
  const line = { text: "TOTAL 1.00", confidence: 95, bbox: { x0: 0, y0: 0, x1: 5, y1: 5 } };
  const good = async () => ({ data: { blocks: [{ paragraphs: [{ lines: [{ ...line, words: [line] }] }] }] } });
  beforeEach(() => createWorker.mockReset());

  it("gives the worker only BMPs written from decoded pixels, never the document's bytes", async () => {
    const recognize = vi.fn(good);
    createWorker.mockResolvedValue({ recognize, reinitialize: vi.fn(), terminate: vi.fn(async () => undefined) });
    const decode = vi.fn(async () => pixels(4, 3));
    const png = pngHeader(4, 3);
    const jpeg = jpegHeader(4, 3);
    const engine = tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "none", pixels: decode });
    const result = await engine.recognize({ images: [{ page: 1, bytes: png, kind: "png" }, { page: 2, bytes: jpeg, kind: "jpeg" }], languages: ["en"] });
    expect(result.pages.map((page) => [page.page, page.width, page.height])).toEqual([[1, 4, 3], [2, 4, 3]]);
    expect(recognize).toHaveBeenCalledTimes(2);
    for (const [input] of recognize.mock.calls as unknown as Array<[Uint8Array]>) {
      expect(isBmp(input)).toBe(true);
      expect(input).toEqual(encodeBmp24(pixels(4, 3)));
    }
  });

  it("rotated copies go through the decoder too", async () => {
    const recognize = vi.fn(async () => ({ data: { blocks: [] } }));
    createWorker.mockResolvedValue({ recognize, reinitialize: vi.fn(), terminate: vi.fn(async () => undefined) });
    const rotated = pngHeader(3, 4);
    const engine = tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "none", pixels: async (bytes) => (bytes === rotated ? pixels(3, 4) : pixels(4, 3)), rotate: async () => rotated });
    await engine.recognize({ images: [{ page: 1, bytes: pngHeader(4, 3), kind: "png" }], languages: ["en"] });
    expect(recognize).toHaveBeenCalledTimes(4);
    for (const [input] of recognize.mock.calls as unknown as Array<[Uint8Array]>) expect(isBmp(input)).toBe(true);
  });

  it("with the boundary required but no platform decoder, every page is refused and nothing reaches the worker", async () => {
    const recognize = vi.fn(good);
    createWorker.mockResolvedValue({ recognize, reinitialize: vi.fn(), terminate: vi.fn(async () => undefined) });
    const engine = tesseractEngine({ workerPath: "w", corePath: "c", langPath: "l", cacheMethod: "none", pixels: null });
    const result = await engine.recognize({ images: [{ page: 1, bytes: pngHeader(4, 3), kind: "png" }], languages: ["en"] });
    expect(result.pages).toEqual([]);
    expect(result.errors).toMatchObject([{ page: 1, code: "recognition_failed" }]);
    expect(recognize).not.toHaveBeenCalled();
  });

  it("keeps the engine's limits unchanged", () => {
    expect(TESSERACT_LIMITS).toEqual({ load: 60_000, page: 90_000 });
  });
});
