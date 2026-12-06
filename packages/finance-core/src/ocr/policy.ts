// One document-size policy for every OCR path (QA defects D-01, D-10). Checked BEFORE anything is
// decoded or rendered: by readLocalDocument (Document Input), by the PDF rasteriser
// (Preprocessing), by the orchestrator (before any engine sees a page) and by engines themselves.
//
// Pure: header parsing only, no decoding. A file whose dimensions cannot be read from its header
// (HEIC, TIFF) is not refused here; engines that decode it must apply `maxImagePixels` themselves.
import type { OcrDocumentType } from "./contract";

export interface OcrDocumentPolicy {
  /** Largest file accepted, before anything is read. */
  maxBytes: number;
  /** Largest decoded image (width × height) any engine is given. A ~100 KB PNG can declare 100 MP. */
  maxImagePixels: number;
  /** Largest side in pixels (guards against 1 × 50 000 000 strips that pass the area check). */
  maxImageSide: number;
  /** Most pages per document type, checked before any page is rendered. */
  maxPages: Readonly<Record<OcrDocumentType, number>>;
}

export const OCR_DOCUMENT_POLICY: OcrDocumentPolicy = Object.freeze({
  maxBytes: 25 * 1024 * 1024,
  // 50 MP admits a 48 MP phone photo (8064 × 6048 = 48.8 MP) and a 300 dpi rendered page (pdfRaster caps at 24 MP);
  // a decompression bomb (100 MP+) is refused from its header. Agreed value to be confirmed with Agent 1.
  maxImagePixels: 50_000_000,
  maxImageSide: 16_384,
  maxPages: Object.freeze({ receipt: 5, account_screenshot: 5, statement: 50, generic: 50 }),
});

export type OcrPolicyViolation = "too_large_bytes" | "too_many_pixels" | "too_many_pages";

/**
 * Width and height from the image header, without decoding: PNG, JPEG, WebP (VP8, VP8L, VP8X) and GIF.
 * Null when the format is not one of these or the header is malformed.
 */
export function ocrImageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, text: string) => text.split("").every((char, index) => bytes[offset + index] === char.charCodeAt(0));
  // PNG: signature, then IHDR.
  if (bytes.length >= 24 && bytes[0] === 0x89 && ascii(1, "PNG") && ascii(12, "IHDR")) return { width: view.getUint32(16), height: view.getUint32(20) };
  // JPEG: walk the segments to the first start-of-frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      // Decoders (libjpeg, ImageIO) skip extraneous bytes before a marker, so the walk must too:
      // stopping here would let a padded header hide a huge frame from the pixel check (E-1).
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xff) { offset += 1; continue; } // fill byte
      // No length field: a stuffed "FF 00", TEM, RSTn, SOI, EOI. Treating them as length-prefixed jumps
      // over the real frame header to a decoy one (D-26).
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { offset += 2; continue; }
      // Start of scan before any frame header: decoders refuse such a file, and anything after it is
      // entropy-coded data, not a header to trust.
      if (marker === 0xda) return null;
      const length = view.getUint16(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
      if (length < 2) return null;
      offset += 2 + length;
    }
    return null;
  }
  // WebP: RIFF....WEBP then the first chunk.
  if (bytes.length >= 30 && ascii(0, "RIFF") && ascii(8, "WEBP")) {
    if (ascii(12, "VP8X")) return { width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
    if (ascii(12, "VP8L") && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (ascii(12, "VP8 ") && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    return null;
  }
  // GIF: logical screen size.
  if (bytes.length >= 10 && (ascii(0, "GIF87a") || ascii(0, "GIF89a"))) return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  return null;
}

/** Checks one image against the policy before it is decoded. Null when it may be read. */
export function checkOcrImage(bytes: Uint8Array, policy: OcrDocumentPolicy = OCR_DOCUMENT_POLICY): OcrPolicyViolation | null {
  if (bytes.byteLength > policy.maxBytes) return "too_large_bytes";
  const size = ocrImageDimensions(bytes);
  // A JPEG whose frame size cannot be found is refused rather than decoded blind (E-1). Formats without
  // header dimensions here (HEIC, TIFF, BMP) are bounded after decoding, before any pixel buffer exists.
  if (!size && bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "too_many_pixels";
  if (size && (size.width * size.height > policy.maxImagePixels || size.width > policy.maxImageSide || size.height > policy.maxImageSide)) return "too_many_pixels";
  return null;
}

/** Checks a page count before any page is rendered. Null when it may be read. */
export function checkOcrPageCount(pages: number, documentType: OcrDocumentType, policy: OcrDocumentPolicy = OCR_DOCUMENT_POLICY): OcrPolicyViolation | null {
  return pages > policy.maxPages[documentType] ? "too_many_pages" : null;
}
