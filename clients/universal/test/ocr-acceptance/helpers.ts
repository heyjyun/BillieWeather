// Shared helpers for the Agent 6 acceptance harness. Synthetic inputs only: every image and PDF here
// is generated in memory; no real financial document is ever read.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

/** Fails the test with a message that says the check could not run (never a silent skip). */
export function blocked(reason: string): never {
  throw new Error(`BLOCKED: ${reason}`);
}

export const APP_ROOT = join(__dirname, "../..");

// ------------------------------------------------------------------ synthetic PNG / JPEG / PDF

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ihdr(width: number, height: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = 0; // greyscale
  return chunk("IHDR", data);
}

/**
 * A valid, all-white greyscale PNG. Large sizes compress to a few hundred KB: a decompression bomb
 * (100 M pixels is about 100 KB on disk and 400 MB once decoded to RGBA).
 */
export function whitePng(width: number, height: number): Uint8Array {
  const row = Buffer.alloc(width + 1, 0xff);
  row[0] = 0; // filter: none
  const rows = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y += 1) row.copy(rows, y * row.length);
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, ihdr(width, height), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", new Uint8Array())]));
}

/** A PNG whose header claims a huge size but whose pixel data is a few bytes (lies about its size). */
export function lyingPng(width: number, height: number): Uint8Array {
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, ihdr(width, height), chunk("IDAT", deflateSync(Buffer.alloc(64, 0xff))), chunk("IEND", new Uint8Array())]));
}

/** A valid uncompressed baseline TIFF (little-endian, 8-bit grey, all white). Leptonica's libtiff would decode it. */
export function whiteTiff(width: number, height: number): Uint8Array {
  const pixels = Buffer.alloc(width * height, 0xff);
  const entries: Array<[number, number, number, number]> = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1],
    [273, 4, 1, 8], [277, 3, 1, 1], [278, 4, 1, height], [279, 4, 1, pixels.length],
  ];
  const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
  ifd.writeUInt16LE(entries.length, 0);
  entries.forEach(([tag, type, count, value], index) => {
    const at = 2 + index * 12;
    ifd.writeUInt16LE(tag, at); ifd.writeUInt16LE(type, at + 2); ifd.writeUInt32LE(count, at + 4);
    if (type === 3) ifd.writeUInt16LE(value, at + 8); else ifd.writeUInt32LE(value, at + 8);
  });
  const header = Buffer.alloc(8);
  header.write("II", 0, "ascii"); header.writeUInt16LE(42, 2); header.writeUInt32LE(8 + pixels.length, 4);
  return new Uint8Array(Buffer.concat([header, pixels, ifd]));
}

/** A valid 24-bit BMP, all white. tesseract.js would convert it with bmp-js and Leptonica would read it. */
export function whiteBmp(width: number, height: number): Uint8Array {
  const row = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * height, 0xff);
  out.write("BM", 0, "ascii"); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(0, 6); out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14); out.writeInt32LE(width, 18); out.writeInt32LE(height, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28);
  out.writeUInt32LE(0, 30); out.writeUInt32LE(row * height, 34); out.writeInt32LE(2835, 38); out.writeInt32LE(2835, 42); out.writeUInt32LE(0, 46); out.writeUInt32LE(0, 50);
  return new Uint8Array(out);
}

/** The smallest valid lossless WebP (1 x 1). libwebp would decode it. */
export const TINY_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c, 0x0d, 0x00, 0x00, 0x00, 0x2f, 0x00, 0x00, 0x00, 0x10, 0x07, 0x10, 0x11, 0x11, 0x88, 0x88, 0xfe, 0x07, 0x00]);

/** Malformed inputs every engine must refuse with a clean, bounded error (no crash, no hang). */
export function malformedCorpus(): Record<string, Uint8Array> {
  const png = whitePng(64, 64);
  const garbage = new Uint8Array(4096);
  for (let i = 0; i < garbage.length; i += 1) garbage[i] = (i * 2654435761) >>> 24;
  return {
    "empty.png": new Uint8Array(),
    "png-signature-only.png": new Uint8Array(PNG_SIGNATURE),
    "png-truncated.png": png.subarray(0, Math.floor(png.length / 2)),
    "png-bad-crc.png": (() => { const copy = png.slice(); copy[29] ^= 0xff; return copy; })(),
    "png-zero-size.png": lyingPng(0, 0),
    "png-header-lies-1e10px.png": lyingPng(100_000, 100_000),
    "jpeg-soi-only.jpg": new Uint8Array([0xff, 0xd8, 0xff]),
    "jpeg-bogus-sof.jpg": new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0xff, 0xff, 0xff, 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]),
    "jpeg-zero-length-segment.jpg": new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xe0, 0x00, 0x00, 0xff, 0xd9]),
    "heic-header-only.heic": new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 0, 0, 0, 0]),
    "random-bytes.bin": garbage,
    "pdf-header-only.pdf": new TextEncoder().encode("%PDF-1.7\n"),
    "pdf-garbage-xref.pdf": new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 9 0 R >> endobj\nxref\n0 9999999\ntrailer << /Root 1 0 R /Size 9999999 >>\nstartxref\n12\n%%EOF"),
  };
}

/** A small PDF with `count` empty pages (no text layer): tests the page limit before any work. */
export function emptyPagesPdf(count: number): Uint8Array {
  const parts: string[] = ["%PDF-1.4\n"];
  const offsets: number[] = [0];
  const add = (body: string) => { offsets.push(parts.join("").length); parts.push(`${offsets.length - 1} 0 obj\n${body}\nendobj\n`); };
  add("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = Array.from({ length: count }, (_, i) => `${i + 3} 0 R`).join(" ");
  add(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  for (let i = 0; i < count; i += 1) add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>");
  const xref = parts.join("").length;
  const table = ["xref", `0 ${offsets.length}`, "0000000000 65535 f ", ...offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `)].join("\n");
  return new TextEncoder().encode(`${parts.join("")}${table}\ntrailer << /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
}

// ------------------------------------------------------------------ browsers

/** A Chromium the installed playwright-core can drive: BILLIE_QA_CHROMIUM, else any cached headless shell. */
export function chromiumExecutable(): string | undefined {
  if (process.env.BILLIE_QA_CHROMIUM) return process.env.BILLIE_QA_CHROMIUM;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === "darwin" ? join(homedir(), "Library/Caches/ms-playwright") : join(homedir(), ".cache/ms-playwright"));
  if (!existsSync(cache)) return undefined;
  const candidates = readdirSync(cache).filter((name) => name.startsWith("chromium_headless_shell-")).sort().reverse();
  for (const name of candidates) {
    for (const relative of ["chrome-headless-shell-mac-arm64/chrome-headless-shell", "chrome-headless-shell-mac-x64/chrome-headless-shell", "chrome-headless-shell-linux64/chrome-headless-shell"]) {
      const path = join(cache, name, relative);
      if (existsSync(path)) return path;
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ Apple Vision (Swift source the app links)

/**
 * Compiles src-tauri/ocr-apple/BillieVisionOCR.swift + its CLI into a temporary directory. The name
 * stays "billie-vision-cli" so the Neural Engine model cache is shared with the other real-engine
 * tests (a cold compile can take minutes; see test/ocr/realEngine.ts).
 */
export function buildVisionCli(): { cli: string; cleanup: () => void } {
  if (process.platform !== "darwin") blocked("Apple Vision needs macOS");
  try {
    execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore", timeout: 10_000 });
  } catch {
    blocked("xcrun swiftc is not available on this machine");
  }
  const dir = mkdtempSync(join(tmpdir(), "billie-qa-vision-"));
  const swift = join(APP_ROOT, "src-tauri/ocr-apple");
  const cli = join(dir, "billie-vision-cli");
  execFileSync("xcrun", ["swiftc", "-O", join(swift, "BillieVisionOCR.swift"), join(swift, "cli/main.swift"), "-o", cli], { stdio: "pipe", timeout: 300_000, killSignal: "SIGKILL" });
  return { cli, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * Runs a command under /usr/bin/time -l (macOS) in its own process group and returns stdout, wall time
 * and peak RSS. On timeout the whole group is killed, so the measured command is never orphaned (a
 * SIGKILL to /usr/bin/time alone left Vision processes waiting on the Neural Engine compiler).
 * `stdinFile` feeds a file to the command's stdin (the app's worker mode reads the image there).
 */
export function measured(command: string, args: string[], timeoutMs: number, stdinFile?: string): Promise<{ stdout: string; status: number | null; ms: number; maxRssBytes: number | null; killed: boolean }> {
  return new Promise((resolve) => {
    const started = Date.now();
    const input = stdinFile === undefined ? "ignore" as const : openSync(stdinFile, "r");
    const child = spawn("/usr/bin/time", ["-l", command, ...args], { detached: true, stdio: [input, "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let killed = false;
    child.stdout!.on("data", (data) => { stdout += String(data); });
    child.stderr!.on("data", (data) => { stderr += String(data); });
    const timer = setTimeout(() => {
      killed = true;
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    }, timeoutMs);
    child.on("close", (status) => {
      clearTimeout(timer);
      if (typeof input === "number") closeSync(input);
      const rss = /(\d+)\s+maximum resident set size/.exec(stderr);
      resolve({ stdout, status: killed ? null : status, ms: Date.now() - started, maxRssBytes: rss ? Number(rss[1]) : null, killed });
    });
  });
}

export function writeTemp(dir: string, name: string, bytes: Uint8Array): string {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

/** Processes whose command line contains `needle` (pgrep -f), excluding this process. */
export function processesMatching(needle: string): number[] {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", needle], { encoding: "utf8" }).split("\n").filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
  } catch {
    return [];
  }
}

/** Appends one measured result line to $BILLIE_QA_REPORT (or the temp dir), for the baseline docs. */
export function report(line: string): void {
  const path = process.env.BILLIE_QA_REPORT ?? join(tmpdir(), "billie-ocr-acceptance.txt");
  writeFileSync(path, `${new Date().toISOString()} ${line}\n`, { flag: "a" });
  console.log(line);
}
