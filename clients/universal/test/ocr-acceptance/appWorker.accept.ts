// The macOS app's own Vision worker modes (`<app binary> --billie-vision-worker|--billie-vision-prepare`):
// orphan protection, its self-limit, refusal of oversized input, and no leaked processes.
// Needs BILLIE_QA_APP_BINARY: a binary built from the commit under test (for example
// clients/universal/src-tauri/target/debug/billieweather after `cargo build`). Never point it at an
// installed app bundle: the rules forbid launching the Dev or Stable app.
// Matrix rows R-3 (hung worker terminated), R-4 (orphans), R-8 (process cleanup), S-2.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { blocked, processesMatching, report } from "./helpers";

const BINARY = process.env.BILLIE_QA_APP_BINARY;
/** src-tauri/src/ocr/vision_process.rs WORKER_LIMIT (20 s) plus the 250 ms poll and process exit. */
const WORKER_LIMIT_MS = 20_000;

function binary(): string {
  if (process.platform !== "darwin") blocked("the Vision worker exists only in macOS builds");
  if (!BINARY) blocked("set BILLIE_QA_APP_BINARY to a binary built from the commit under test (not an installed bundle)");
  if (BINARY.includes(".app/")) blocked("refusing to run an app bundle's executable; build one with cargo instead");
  if (!existsSync(BINARY)) blocked(`${BINARY} does not exist`);
  return BINARY;
}

const exited = (child: ReturnType<typeof spawn>) => new Promise<{ code: number | null; ms: number }>((resolve) => {
  const started = Date.now();
  child.on("exit", (code) => resolve({ code, ms: Date.now() - started }));
});

describe("app binary Vision worker modes", () => {
  afterAll(() => {
    if (!BINARY) return;
    const left = processesMatching("--billie-vision-");
    report(`vision worker processes left after the suite: ${left.length}`);
    expect(left).toEqual([]);
  });

  it("an unknown --billie- argument exits 2 without opening the app", () => {
    const run = spawnSync(binary(), ["--billie-not-a-worker"], { timeout: 10_000, killSignal: "SIGKILL" });
    expect(run.status).toBe(2);
  });

  it("garbage input returns decode_failed through the worker", () => {
    const run = spawnSync(binary(), ["--billie-vision-worker", "en-US", "1"], { input: Buffer.from("not an image"), timeout: 30_000, killSignal: "SIGKILL", encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).errors[0].code).toBe("decode_failed");
  });

  it("input over 40 MB is refused without being decoded", () => {
    const run = spawnSync(binary(), ["--billie-vision-worker", "en-US", "1"], { input: Buffer.alloc(40 * 1024 * 1024 + 1), timeout: 30_000, killSignal: "SIGKILL" });
    expect(run.status).toBe(1);
  });

  it("a worker whose input never arrives stops itself at its limit (hung worker bound)", async () => {
    const child = spawn(binary(), ["--billie-vision-worker", "en-US", "1"], { stdio: ["pipe", "ignore", "ignore"] });
    const { code, ms } = await exited(child); // stdin stays open: the worker blocks in read()
    report(`hung worker self-terminated after ${ms} ms with code ${code}`);
    expect(code).toBe(3);
    expect(ms).toBeLessThanOrEqual(WORKER_LIMIT_MS + 1_500);
  }, 40_000);

  it("a worker whose app is killed exits within 2 s (orphan protection)", async () => {
    // A shell plays the app: it starts the worker with stdin held open, then is SIGKILLed.
    const shell = spawn("/bin/sh", ["-c", `"$0" --billie-vision-worker en-US 1 < /dev/stdin & echo $!; wait`, binary()], { stdio: ["pipe", "pipe", "ignore"] });
    const pid = await new Promise<number>((resolve) => shell.stdout!.once("data", (data) => resolve(Number(String(data).trim()))));
    shell.kill("SIGKILL");
    const started = Date.now();
    let alive = true;
    while (alive && Date.now() - started < 25_000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      alive = spawnSync("/bin/kill", ["-0", String(pid)]).status === 0;
    }
    report(`orphaned worker exited after ${Date.now() - started} ms (alive=${alive})`);
    if (alive) spawnSync("/bin/kill", ["-9", String(pid)]);
    expect(alive).toBe(false);
    expect(Date.now() - started).toBeLessThanOrEqual(2_000);
  }, 40_000);

  it("reads a synthetic statement through the worker in under 18 s once prepared", async () => {
    // Preparation stops when its stdin closes (the app quit), so stdin stays open until it exits.
    const preparing = spawn(binary(), ["--billie-vision-prepare"], { stdio: ["pipe", "ignore", "ignore"] });
    const prepared = await exited(preparing);
    report(`prepare exit ${prepared.code} after ${prepared.ms} ms`);
    expect(prepared.code).toBe(0);
    const started = Date.now();
    const run = spawnSync(binary(), ["--billie-vision-worker", "en-US,zh-Hans,zh-Hant", "1"], {
      input: readFileSync(join(__dirname, "../ocr-fixtures/us-debit-credit.png")), timeout: 30_000, killSignal: "SIGKILL", encoding: "utf8",
    });
    report(`worker statement read in ${Date.now() - started} ms`);
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout).pages[0].lines.length).toBeGreaterThan(5);
    expect(Date.now() - started).toBeLessThan(18_000);
  }, 260_000);
});
