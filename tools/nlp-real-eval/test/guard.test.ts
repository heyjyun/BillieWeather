import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertInputAllowed, assertPrivateOutputDir, GuardError, insideRepo } from "../guard";

const repo = resolve(__dirname, "../../..");
const scratch = mkdtempSync(join(tmpdir(), "real-eval-guard-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe("guard", () => {
  it("refuses row-level output anywhere in the repo, including paths that do not exist yet", () => {
    expect(() => assertPrivateOutputDir(join(repo, "tools/nlp-real-eval/out"), repo)).toThrow(GuardError);
    expect(() => assertPrivateOutputDir(join(repo, "does/not/exist/yet"), repo)).toThrow(GuardError);
    expect(() => assertPrivateOutputDir(repo, repo)).toThrow(GuardError);
  });
  it("refuses a symlink that points into the repo", async () => {
    const { symlinkSync } = await import("node:fs");
    const link = join(scratch, "sneaky");
    symlinkSync(join(repo, "tools"), link);
    expect(insideRepo(join(link, "x"), repo)).toBe(true);
    expect(() => assertPrivateOutputDir(join(link, "x"), repo)).toThrow(GuardError);
  });
  it("refuses any other Git work tree", () => {
    const other = join(scratch, "other-repo");
    mkdirSync(join(other, ".git"), { recursive: true });
    expect(() => assertPrivateOutputDir(join(other, "out"), repo)).toThrow(GuardError);
  });
  it("accepts a private directory outside every work tree", () => {
    expect(() => assertPrivateOutputDir(join(scratch, "private/out"), repo)).not.toThrow();
  });
  it("reads inputs only from outside the repo, except synthetic fixtures when asked", () => {
    const outside = join(scratch, "statements.csv");
    writeFileSync(outside, "x");
    expect(() => assertInputAllowed(outside, repo, false)).not.toThrow();
    const synthetic = join(repo, "tools/nlp-real-eval/fixtures/synthetic/statements.csv");
    expect(() => assertInputAllowed(synthetic, repo, false)).toThrow(GuardError);
    expect(() => assertInputAllowed(synthetic, repo, true)).not.toThrow();
    expect(() => assertInputAllowed(join(repo, "package.json"), repo, true)).toThrow(GuardError);
    expect(() => assertInputAllowed(join(repo, "tools/nlp-real-eval/fixtures/synthetic/../../eval.ts"), repo, true)).toThrow(GuardError);
  });
});
