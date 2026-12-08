// Path guard: real statements never enter the repository. Inputs must be outside the repo (the synthetic
// fixture directory is the one exception, and only when asked for), and row-level output must be outside
// every Git work tree. Pure node:fs/node:path; no network.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export class GuardError extends Error {}

/** realpath of the nearest existing ancestor plus the remaining path, so a not-yet-created output path resolves. */
export function realish(path: string): string {
  const absolute = resolve(path);
  let probe = absolute, rest = "";
  while (!existsSync(probe)) { rest = join(probe.slice(dirname(probe).length + 1), rest); probe = dirname(probe); if (probe === dirname(probe)) break; }
  return join(realpathSync(probe), rest);
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

export function insideRepo(path: string, repoRoot: string): boolean { return inside(realish(path), realish(repoRoot)); }

/** True when some ancestor of the path holds a `.git` entry (a work tree of any repository). */
export function insideAnyWorkTree(path: string): boolean {
  let dir = realish(path);
  for (;;) {
    if (existsSync(join(dir, ".git"))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

export const SYNTHETIC_DIR = "tools/nlp-real-eval/fixtures/synthetic";

/** An input file: outside the repo, except the synthetic fixtures when `allowSynthetic` is set. */
export function assertInputAllowed(path: string, repoRoot: string, allowSynthetic: boolean): void {
  if (!insideRepo(path, repoRoot)) return;
  if (allowSynthetic && inside(realish(path), realish(join(repoRoot, SYNTHETIC_DIR)))) return;
  throw new GuardError(`refusing to read ${path}: real data must live outside the repository (for example ~/.billieweather-eval/). Only ${SYNTHETIC_DIR} may be read, and only with --synthetic.`);
}

/** A directory that will receive row-level or run-log output: outside the repo and outside any Git work tree. */
export function assertPrivateOutputDir(path: string, repoRoot: string): void {
  if (insideRepo(path, repoRoot) || insideAnyWorkTree(path)) {
    throw new GuardError(`refusing to write row-level output to ${path}: it is inside a Git work tree. Use a directory outside the repository, for example ~/.billieweather-eval/out.`);
  }
}
