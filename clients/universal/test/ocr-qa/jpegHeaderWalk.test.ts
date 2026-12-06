// QA: a JPEG header must not hide its real frame size from the pixel policy.
// libjpeg-turbo (Chromium, Firefox), ImageIO and WebKit skip standalone markers (TEM 0xFF01, RSTn, SOI, EOI)
// and stray "FF 00" pairs WITHOUT a length field, then read the first SOF. A walker that treats them as
// length-prefixed segments jumps over the real SOF to a decoy one. Synthetic bytes only.
import { checkOcrImage, ocrImageDimensions } from "../../../../packages/finance-core/src";
import { imageSize } from "../../src/services/ocr/imageSize";

function sof(width: number, height: number): number[] {
  return [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
}
/** SOI, <prefix>, real SOF (huge), SOS marker, then padding where the walker lands and a decoy 1x1 SOF. */
function hidden(prefix: number[], land: (realStart: number) => number): Uint8Array {
  const real = sof(20_000, 20_000);
  const head = [0xff, 0xd8, ...prefix];
  const bytes = [...head, ...real, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0];
  const target = land(head.length);
  while (bytes.length < target) bytes.push(0);
  bytes.push(...sof(1, 1), ...new Array(32).fill(0));
  return Uint8Array.from(bytes);
}
// D-26 (fixed): the walkers advance 2 bytes (no length field) over 0x00, 0x01 and 0xD0-0xD9 and stop at SOS.
describe("JPEG header walk versus decoders", () => {
  it("control: a plain huge SOF is refused, a plain 1x1 is allowed", () => {
    expect(checkOcrImage(Uint8Array.from([0xff, 0xd8, ...sof(20_000, 20_000), ...new Array(20).fill(0)]))).toBe("too_many_pixels");
    expect(checkOcrImage(Uint8Array.from([0xff, 0xd8, ...sof(1, 1), ...new Array(20).fill(0)]))).toBeNull();
  });
  it.each([
    ["TEM (FF 01)", [0xff, 0x01]],
    ["RST0 (FF D0)", [0xff, 0xd0]],
    ["stray FF 00", [0xff, 0x00]],
  ])("a %s before the real SOF does not hide a 400 MP frame", (_name, prefix) => {
    const bytes = hidden(prefix, (start) => start + 2 + 0xffc0 - 2);
    expect(ocrImageDimensions(bytes)).toEqual({ width: 20_000, height: 20_000 });
    expect(checkOcrImage(bytes)).toBe("too_many_pixels");
    expect(imageSize(bytes)).toEqual({ width: 20_000, height: 20_000 });
  });
  it("a decoy frame header after the start of scan is never trusted; the JPEG is refused", () => {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0, 0xff, 0xd0, ...sof(1, 1), ...new Array(20).fill(0)]);
    expect(ocrImageDimensions(bytes)).toBeNull();
    expect(imageSize(bytes)).toBeNull();
    expect(checkOcrImage(bytes)).toBe("too_many_pixels");
  });
});
