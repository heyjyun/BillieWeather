# Standardrb technical debt (owner-registered workstream, 2026-12-01)

The owner asked for the existing `standardrb` offenses to be tracked as a separate technical-debt
workstream: resolved incrementally, by whichever session has capacity, without interfering with
active development and without riding into production releases as unrelated diff noise.

## Current count

`bundle exec standardrb` on `main` at `74faa68bac0b` (2026-12-03): **767 auto-fixable problems**
(851 individual offenses across 212 of 1785 scanned files, per `--format json`). The owner's original
estimate was ~531 on 2026-11-30; the gap is new code from concurrent workstreams (BAIE/Ask Billie,
AI Insight 2.0, Receivables Intelligence 2.0, etc.) landing faster than lint is being run before commit,
not regression in already-clean files.

Top offenders by cop (own count, 2026-12-03):

| Cop | Count |
| --- | ---: |
| `Performance/BigDecimalWithNumericArgument` | 136 |
| `Layout/HashAlignment` | 129 |
| `Layout/SpaceInsideArrayLiteralBrackets` | 98 |
| `Style/TernaryParentheses` | 69 |
| `Layout/ArgumentAlignment` | 62 |
| `Layout/SpaceInsideHashLiteralBraces` | 58 |
| `Style/LambdaCall` | 55 |
| `Style/NestedTernaryOperator` | 34 |
| `Layout/ArrayAlignment` | 33 |

Almost everything above is autocorrectable style/layout, not a correctness finding. The CI lint job's
long-standing failures (see `ci-ruby-runner-pin` in session memory / `docs/operations/incidents`) are
this same baseline, confirmed pre-existing via `git blame` before this workstream existed.

## Scope

- In scope: fixing these offenses, file by file or cop by cop, as dedicated commits that touch
  formatting only.
- Out of scope: bundling a lint fix into a feature or bugfix commit. Production release diffs should
  stay reviewable; lint-only commits are their own commits, claimed and committed separately
  (`ops/main-commit.sh claim/commit`) so they never block or get entangled with an active release.
- Claim the specific files you intend to reformat before running `--fix` on them, the same as any
  other edit. Do not run `standardrb --fix` repo-wide in one pass; it would touch files other sessions
  have claimed or have uncommitted work in.
- New code should already be clean (`bundle exec standardrb` on changed files before committing, as
  most workstreams already do per their own handoff docs). This registry is for the backlog, not a
  license to skip linting new work.

## Coordination

Whoever picks up a slice: claim the files, fix, verify `bundle exec standardrb` is clean on exactly
those files, commit with a message like `Standardrb: fix Layout/HashAlignment in app/services/finance/*`,
release the claim. Update the count above opportunistically; it is not kept perfectly in sync.
