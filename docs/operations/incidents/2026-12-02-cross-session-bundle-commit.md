# Incident 2026-12-02: another session's uncommitted bundle rebuild committed to `main`

| | |
| --- | --- |
| Severity | Low. Development only, corrected one minute later. No Production, Stable or push impact; no data or work lost. |
| Session | `claude-e7c99098` (Billie Command) |
| Bad commit | `f8f0115f` (16:33) "Web bundles: rebuild accounts-table.{js,css} and financial-overview.js from committed main" |
| Correction | `ede6f790` (16:34), forward fix; history not rewritten |
| Affected paths | `public/accounts-table.js`, `public/accounts-table.css`, `public/financial-overview.js` |

## What happened

The three committed web bundles were stale against committed sources. Their working-tree copies held another session's
uncommitted rebuilds (`claude-acctredesign`, pending Settings sections). The intended procedure was:

1. claim the paths;
2. back up the other session's copies;
3. copy in bundles built from a `git archive HEAD` export;
4. commit with `ops/main-commit.sh`;
5. restore the backups byte for byte.

The procedure ran in zsh with the paths in one string variable (`F="a b c"`). zsh does not word-split `$F`, so the
backup and copy steps each received one non-existent path and did nothing. Errors were printed, but the one-shot script
continued. The wrapper call `ops/main-commit.sh commit … $F` did split the paths: `set -- $(for p in "$@"; do norm "$p";
done)` at `ops/main-commit.sh:102` re-splits on whitespace. So it committed the three working-tree files, which were
the other session's builds from **uncommitted** sources, under a message claiming the opposite.

The working-tree copies were never modified, so nothing was lost. `ede6f790` replaced the committed files with true
builds of committed `main`, verified by a byte comparison with a fresh export build. The other session's copies were
then confirmed unchanged by shasum.

## Root cause

1. **Shell portability**: an operator script relied on word splitting that zsh does not perform. It had no `set -e` and
   did not check that each step had actually happened before committing.
2. **Wrapper path handling**: `ops/main-commit.sh` re-splits arguments, so one malformed argument became several valid
   paths instead of being refused.
3. **No guard for generated files**: nothing checks that a committed generated bundle corresponds to committed sources,
   or that the committer produced the working-tree content it commits. A claim records who may edit a path, not who
   produced its current contents.

## Recommended enforceable safeguards (narrow; not implemented here)

1. **Wrapper: refuse rather than reinterpret.** In `ops/main-commit.sh`, keep arguments as an array. Refuse any path
   argument that contains whitespace, or that does not exist and is not a tracked deletion. Small change; it would have
   stopped this commit.
2. **Claim snapshot.** `claim` records the path's working-tree blob hash when the path is already dirty. `commit` then
   refuses a path whose content still equals that pre-claim hash, i.e. content the committer did not produce, unless an
   explicit `--adopt-dirty <path>` is given.
3. **Generated-bundle freshness in tests.** Every committed bundle from `clients/universal/scripts/build-overview.mjs`
   gets the same freshness check that `packages/billie-commands/test/webBuild.test.ts` gives the command bar: build in
   memory, compare with the committed file. Run from a `git archive` export or in CI, it fails any commit whose bundle
   does not match committed sources.
4. **Operator scripts**: write multi-path procedures in `bash` with arrays and `set -euo pipefail`, and verify each
   step's postcondition (e.g. `cmp` of the copied file) before calling `commit`. Recorded in the session memory.

## Follow-up status

- Committed bundles verified fresh against `main` on 2026-12-02 (all nine web bundles byte-identical to a fresh build).
- Recommendations 1–3 await the owner of `ops/main-commit.sh` / the agent-governance tooling. No change to repository
  governance was made as part of this incident.
