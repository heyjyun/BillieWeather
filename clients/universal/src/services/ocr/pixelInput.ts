// Pixel-only input boundary for the bundled Tesseract (docs/handoff/ocr/agent-f1-security.md, Stage F).
//
// tesseract.js-core 7.0.0 compiles in 2022-era Leptonica, IJG libjpeg 9a, libpng 1.6.38 and zlib 1.2.12
// (docs/qa/ocr/TESSERACT_ADVISORY_REVIEW.md). Handing it the person's PNG or JPEG file means those decoders
// parse attacker-chosen bytes: CVE-2020-14153 and CVE-2018-11212 (libjpeg 9a) are reachable that way.
// Instead the platform decodes the image (createImageBitmap: the browser's or the WebView's decoders, which
// the OS or browser vendor patches), and Tesseract is given an uncompressed 24-bit BMP that this file writes
// from the decoded pixels. The only bytes Leptonica parses are a header we wrote and raw pixel values, so no
// compressed stream, marker, chunk or Huffman table chosen by a document reaches the bundled decoders.
// (Inside the worker, tesseract.js re-encodes BMP input with bmp-js, pure JavaScript, before Leptonica reads it.)
// Pixel VALUES are still the document's: the Tesseract advisories triggered by image content (GHSA-jrf4,
// GHSA-fhxm, GHSA-xwwv) are not affected by this boundary.
import { checkOcrImage, OCR_DOCUMENT_POLICY, type OcrImage } from "@billie/finance-core";
import { imageSize } from "./imageSize";

/** Decoded image, 8-bit RGBA, rows top to bottom (ImageData layout). */
export interface DecodedPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** Decodes one encoded page with the platform's decoder. */
export type PixelDecoder = (bytes: Uint8Array, kind: OcrImage["kind"]) => Promise<DecodedPixels>;

const BMP_HEADER = 54;

/**
 * Uncompressed 24-bit BMP (BITMAPINFOHEADER, BI_RGB, bottom-up rows padded to 4 bytes). Transparent pixels
 * are composited onto white, as a page would print. Throws on dimensions that do not match the data.
 */
export function encodeBmp24({ width, height, data }: DecodedPixels): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error("undecodable");
  if (data.length !== width * height * 4) throw new Error("undecodable");
  const stride = Math.ceil((width * 3) / 4) * 4;
  const size = BMP_HEADER + stride * height;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out[0] = 0x42; out[1] = 0x4d; // "BM"
  view.setUint32(2, size, true);
  view.setUint32(10, BMP_HEADER, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, width, true);
  view.setInt32(22, height, true); // positive: bottom-up
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, 24, true); // bits per pixel
  view.setUint32(30, 0, true); // BI_RGB
  view.setUint32(34, stride * height, true);
  view.setInt32(38, 2835, true); // 72 dpi
  view.setInt32(42, 2835, true);
  for (let y = 0; y < height; y += 1) {
    const row = BMP_HEADER + (height - 1 - y) * stride;
    for (let x = 0; x < width; x += 1) {
      const source = (y * width + x) * 4;
      const alpha = data[source + 3];
      const over = (channel: number) => (alpha === 255 ? channel : Math.round((channel * alpha + 255 * (255 - alpha)) / 255));
      const target = row + x * 3;
      out[target] = over(data[source + 2]); // B
      out[target + 1] = over(data[source + 1]); // G
      out[target + 2] = over(data[source]); // R
    }
  }
  return out;
}

/** True when the bytes are a BMP this file wrote (or any BMP): what the pixel boundary hands Tesseract. */
export function isBmp(bytes: Uint8Array): boolean {
  return bytes.length >= BMP_HEADER && bytes[0] === 0x42 && bytes[1] === 0x4d;
}

/**
 * The browser's / WebView's decoder: createImageBitmap, then a canvas to read the pixels back. EXIF
 * orientation is applied by the platform (the default imageOrientation), as Leptonica did before.
 * Returns null where the platform has no decoder (Node): callers must then refuse, not fall back.
 */
export function platformPixelDecoder(): PixelDecoder | null {
  if (typeof createImageBitmap !== "function") return null;
  const canvasFor = (width: number, height: number): { context: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null } => {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(width, height);
      return { context: canvas.getContext("2d") };
    }
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      return { context: canvas.getContext("2d") };
    }
    return { context: null };
  };
  return async (bytes, kind) => {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: `image/${kind === "jpeg" ? "jpeg" : kind}` }));
    try {
      const { context } = canvasFor(bitmap.width, bitmap.height);
      if (!context) throw new Error("undecodable");
      context.drawImage(bitmap, 0, 0);
      const image = context.getImageData(0, 0, bitmap.width, bitmap.height);
      return { width: image.width, height: image.height, data: image.data };
    } finally {
      bitmap.close();
    }
  };
}

/**
 * Converts one page for Tesseract through `decode`. The page must be a PNG or JPEG whose header passes the
 * shared document policy (checked again here, before decoding), and the decoded pixel count must equal
 * the header's (EXIF may swap the sides). Anything else throws "undecodable" and the page is refused.
 */
export async function toTesseractPixels(image: Pick<OcrImage, "bytes" | "kind">, decode: PixelDecoder | null): Promise<{ bmp: Uint8Array; width: number; height: number }> {
  if (!decode) throw new Error("undecodable");
  const size = imageSize(image.bytes);
  if (!size || checkOcrImage(image.bytes, OCR_DOCUMENT_POLICY) !== null) throw new Error("undecodable");
  const pixels = await decode(image.bytes, image.kind);
  if (pixels.width * pixels.height !== size.width * size.height) throw new Error("undecodable");
  return { bmp: encodeBmp24(pixels), width: pixels.width, height: pixels.height };
}
