// Where the real PP-OCRv6 models are, for the tests that need them: clients/universal/ocr-models
// (what fetch-models.mjs fills for a build) or the persistent cache. A directory counts only when every
// file in models.lock.json is there with the right SHA-256. Tests never download anything.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CLIENT = join(__dirname, "../..");
const LOCK = join(CLIENT, "src/services/ocr/onnx/models/models.lock.json");

let found: string | null | undefined;

export function verifiedModelDir(): string | null {
  if (found !== undefined) return found;
  if (process.env.BILLIE_OCR_TEST_NO_MODELS === "1") return (found = null); // exercises the skip path
  const lock = JSON.parse(readFileSync(LOCK, "utf8")) as { files: Record<string, { sha256: string }> };
  const candidates = [join(CLIENT, "ocr-models"), process.env.BILLIE_OCR_MODEL_CACHE || join(homedir(), ".cache", "billieweather", "ocr-models")];
  found = candidates.find((dir) => Object.entries(lock.files).every(([name, entry]) => {
    const path = join(dir, name);
    return existsSync(path) && createHash("sha256").update(readFileSync(path)).digest("hex") === entry.sha256;
  })) ?? null;
  return found;
}
