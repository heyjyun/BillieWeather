# Financial NLP & Classification Engine V2 — campaign ledger

Campaign `BW-F12-NLP-CLASSIFICATION-V2`. Lead session label `claude-f4e13327`. This file is the resumable
checkpoint: a new session reads it first, then `docs/handoff/nlp-v2/COORDINATION.md`.

## Ground rules that were decided

- Work happens in the primary checkout on `main` with `ops/main-commit.sh` claims. The brief asked for a
  worktree; AGENTS.md allows a worktree for testing only and wants everything worth keeping on `main`, and the
  earlier worktree campaigns are still waiting for an owner decision on how their branches reach `main`. No
  branch and no worktree were created.
- No database migration, no paid model call, no Production operation, no push.
- The blind held-out set (`tools/nlp-bench/corpus/heldout.jsonl`) is not read by whoever works on the engine
  or the lexicon. Run it for figures only (`run.sh --set heldout` without `--errors`). If its cases are ever
  inspected, say so in `tools/nlp-bench/RESULTS.md`: from then on it is a development set.

## Where things are

| Path | What |
| --- | --- |
| `packages/finance-core/schema/nlp/` | The lexicon: manifest, processors, semantics, institutions, merchants (global, us, cn, intl), terms |
| `packages/finance-core/src/nlp/` | TypeScript engine: fold, lexicon (+ validation), normalize, merchant, classify |
| `packages/finance-core/test/nlp/` | Engine behaviour tests and lexicon validation |
| `app/services/finance/nlp/` | Ruby port (same lexicon, replays `packages/finance-core/fixtures/nlp`) |
| `tools/nlp-bench/` | Labeling guide, corpora (dev, validation, held-out), scoring, runner, results |
| `docs/architecture/nlp-v2/` | Architecture and decision records |
| `docs/handoff/nlp-v2/` | Coordination record, integration and release handoff, final report |

Commands: `tools/nlp-bench/run.sh --set dev --system all [--errors] [--merchants]`;
`cd clients/universal && npx vitest run ../../packages/finance-core/test/nlp`;
`mise exec -- bin/rails test test/services/finance/nlp`.

## Status log

| When (2026-12-08) | Commit | What |
| --- | --- | --- |
| 03:17 | e9df5715 | Coordination record; campaign registered in `tasks.tsv` |
| 03:25 | bb61c033 | Benchmark framework, dev corpus (429), baseline: accuracy 45.7%, precision 91.8%, recall 42.1% |
| 03:30 | 920dce5f | Blind held-out set (480); baseline on it: accuracy 43.1%, precision 83.8%, recall 37.3% |
| 03:50 | 2379b62b | Lexicon 2026.12.1 and the TypeScript engine with tests. Not wired into the categorizer yet: no behaviour change |
| 04:00 | (this commit) | Validation set (360, independent author). Engine alone on first contact, before any change: accuracy 86.9%, precision 92.9%, recall 86.1%, error rate 5.6% (baseline 38.6% / 81.3% / 28.9% / 5.6%). After fixes by general rules (brand word in another sense, instruction-like text left out of lookups, one misread Chinese character, short misread names, majority of disagreeing terms, descriptive words in German/Spanish/French/Japanese): 96.1% / 97.7% / 96.7% / 1.9%. That second figure is tuned on the set and is no longer a generalization figure; the held-out run is |

## Next action

1. Done: validation set run and fixes. Known label-policy disagreements left alone: Toast (`TST*`) lines
   are filed as restaurants (the validation author labels them unknown), 7-Eleven is `food`, a bare
   "deposit" is not income, Amazon Prime is undecided, Spotify is streaming.
2. Ruby port against generated parity fixtures.
3. Wire both ports into `Finance::Categorizer` / `categorizer.ts` in one commit, regenerate
   `packages/finance-core/fixtures/expected`, run the Rails and client suites.
4. Correction scoping, performance figures, security review, architecture documents, final held-out run,
   final report (`docs/handoff/nlp-v2/BW-F12-NLP-CLASSIFICATION-V2-REPORT.zh.md`).

## Open coordination

- The entry for `docs/handoff/CROSS_CAMPAIGN_COORDINATION.md` is written out in
  `docs/handoff/nlp-v2/COORDINATION.md` and not yet appended: that file was claimed by `claude-1aaecdfc`.
