// Minimal image helpers in plain TypeScript (no native code): PNG/JPEG decoding with pngjs/jpeg-js,
// quarter-turn rotation and PNG encoding. RGBA, 8 bits per channel.
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

export interface Rgba { width: number; height: number; data: Uint8Array }

export function decode(bytes: Uint8Array): Rgba {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buffer[0] === 0x89 && buffer[1] === 0x50) {
    const png = PNG.sync.read(buffer);
    return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    const img = jpeg.decode(buffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024, maxResolutionInMP: 100 });
    return { width: img.width, height: img.height, data: img.data };
  }
  throw new Error("undecodable");
}

export function encodePng(image: Rgba): Uint8Array {
  const png = new PNG({ width: image.width, height: image.height });
  png.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  return new Uint8Array(PNG.sync.write(png));
}

/** Clockwise quarter turns. */
export function rotate(image: Rgba, degrees: 90 | 180 | 270): Rgba {
  const { width: w, height: h, data } = image;
  const swapped = degrees !== 180;
  const W = swapped ? h : w;
  const H = swapped ? w : h;
  const out = new Uint8Array(W * H * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let X: number; let Y: number;
      if (degrees === 90) { X = h - 1 - y; Y = x; } else if (degrees === 180) { X = w - 1 - x; Y = h - 1 - y; } else { X = y; Y = w - 1 - x; }
      const s = (y * w + x) * 4;
      const d = (Y * W + X) * 4;
      out[d] = data[s]; out[d + 1] = data[s + 1]; out[d + 2] = data[s + 2]; out[d + 3] = data[s + 3];
    }
  }
  return { width: W, height: H, data: out };
}
