# WS12 patches: leftover Bullet Train workflows (owner decision O6, PWA-180)

Prepared 2026-12-10 by `claude-b2962c5e-ws12`. Nothing here is applied: deleting CI workflows waits for the
owner. Everything below was read from the tree at `adafea7e`; no workflow was run on GitHub Actions and the
repository's GitHub settings (default token permissions, stored secrets, past runs) were not inspected, because
this session has no GitHub credentials.

## Apply

```sh
ops/main-commit.sh claim <label> .github/workflows
git apply --check docs/campaigns/fable-deep-architecture/patches/ws12/0001-remove-unused-bullet-train-workflows.patch
git apply docs/campaigns/fable-deep-architecture/patches/ws12/0001-remove-unused-bullet-train-workflows.patch
ops/main-commit.sh commit <label> -m "CI: the unused Bullet Train workflows are removed (O6, PWA-180)" .github/workflows
```

`git apply --check` passed against the working tree at `adafea7e`. The patch was generated in a scratch
repository from `git archive HEAD .github/workflows`, so the tree was never changed. If a workflow it touches
changes first, regenerate it the same way (the list of files and the three edits are below).

After the patch 15 workflows remain; they parse with PyYAML, actionlint 1.7.12 reports nothing, and every
`uses:` is a full commit SHA.

## What the patch does

Deletes ten workflows:

`tag-release.yml`, `version-bump.yml`, `upgrade-bullet-train.yml`, `docker.yml`, `docker-bt-internal.yml`,
`_build_docker_image.yml`, `_deploy_heroku.yml`, `ci-cd-pipeline-bt-internal.yml`,
`_run_super_scaffolding_tests.yml`, `_reusable_workflows.yml`.

Fixes the three workflows that stay and referred to them:

- `ci-cd-pipeline.yml`, `ci-cd-pipeline-main.yml`: the commented-out "Deploy to Heroku" job (the only reference
  to `_deploy_heroku.yml`) and the header line offering a Heroku auto-deploy are removed. No live job changes.
- `_run_tests.yml`: the `use-core-repo` input and the two steps behind it (`bullet-train-co/checkout-repo-with-matching-branch`,
  `bullet-train-co/link-core-gems`) are removed. Only `ci-cd-pipeline-bt-internal.yml` ever passed
  `use-core-repo: true`; both pipelines that stay call `_run_tests.yml` without inputs. Two third-party actions
  fewer.

It does not touch `bin/bump-core`, `bin/super-scaffold`, `test/system/super_scaffolding`, `app.json` (Heroku
button) or `Dockerfile`: those are application files, outside `.github/workflows`.

## Facts that apply to all of them

- All ten files entered the repository in the first commit (`08f0e94b`, 2026-11-06, the Bullet Train starter
  import). Eight were never changed afterwards until `32626c1c`; `version-bump.yml` and
  `_run_super_scaffolding_tests.yml` were touched only by repository-wide commits (`72597467` runner image,
  `d726d660` Ruby upgrade, `6900b982`).
- Nothing outside `.github/workflows` refers to any of them, except `bin/bump-core` (a comment linking to
  the upstream `bullet-train-co/bullet_train` copy of `version-bump.yml`) and the audit records (`NIGHTLY_REVIEW.md`, `docs/audits/project-wide-audit`).
- This repository is `heyjyun/BillieWeather`. It has one branch (`main`), no pull-request flow (AGENTS.md), and
  one tag, `v0.9.1`, created by the owner. Production is released by `ops/release.sh`; a push to `main` deploys
  nothing; Render auto-deploy is off (`render.yaml`). There is no Heroku app and no published container image in
  the release path.

## Evidence per workflow

| Workflow | Triggers | Called by | What it would do here | Verdict |
| --- | --- | --- | --- | --- |
| `tag-release.yml` | `pull_request: closed` on `main` | nobody | When a pull request into `main` is merged: runs `jagthedrummer/action-tag-on-pr-merge@jeremy/replace-set-output-bug-fix` (a personal fork's **branch**, today `07e421ec`, movable by its owner) with `push-tag: true`; then `softprops/action-gh-release@v1` writes a GitHub Release whose text is about `bullet_train-core`; then calls `docker-bt-internal.yml` with `secrets: inherit`. No `permissions:` block, so the token has whatever the repository default is. actionlint: the `v1` release action's runtime is too old to run at all. | Unused, and the one with real risk. Delete. |
| `version-bump.yml` | `workflow_dispatch` | nobody | Runs `./bin/bump-core <input>` (the input is pasted into the shell line unquoted), then `peter-evans/create-pull-request@v8` pushes a branch `core-version-bump/...` and opens a pull request with `secrets.UPGRADE_PR_PAT`. `contents: write`, `pull-requests: write`. It reads `inputs.versionBump`, which does not exist (actionlint). | Unused. Its purpose (a branch and a pull request) contradicts main-only; `main-only-policy.yml` would fail on the branch it creates. Delete. |
| `upgrade-bullet-train.yml` | `workflow_dispatch` | nobody | `bullet-train-co/create-upgrade-pr@v1` (movable tag, today `26994186`) with `secrets.PAT`: opens a pull request from a new branch that upgrades Bullet Train. No `permissions:` block. | Unused; contradicts main-only. Delete. |
| `docker.yml` | `workflow_dispatch` | nobody | One job, one step: checks the repository out. A placeholder. | Unused, harmless. Delete. |
| `docker-bt-internal.yml` | `workflow_dispatch`, `workflow_call` | `tag-release.yml` only | Builds `Dockerfile` for arm64 and amd64 and pushes `ghcr.io/bullet-train-co/bullet_train` with `packages: write`, `attestations: write`, `id-token: write`. That image name belongs to another organization; the push is expected to be refused (not observed). | Unused. Delete. |
| `_build_docker_image.yml` | `workflow_call` | `docker-bt-internal.yml` only | Build-and-push half of the above. | Unused once its caller goes. Delete. |
| `_deploy_heroku.yml` | `workflow_dispatch`, `workflow_call` | nobody (two commented-out blocks in the pipelines) | `curl https://cli-assets.heroku.com/install.sh \| sh`, then `akhileshns/heroku-deploy@v3.14.15` with `secrets.HEROKU_API_KEY` and `secrets.HEROKU_EMAIL`: deploys the checked-out commit to a Heroku app named by the person who dispatches it. | Unused: Production is not on Heroku. A second, unreviewed deploy path. Delete. |
| `ci-cd-pipeline-bt-internal.yml` | `push` to `main`, `pull_request`, `workflow_dispatch` | nobody | Triggers on every push to `main`, but all five jobs carry `if: github.repository == 'bullet-train-co/bullet_train'`, so here every job is skipped. Each push records an all-skipped run. | Does nothing here. Delete. |
| `_run_super_scaffolding_tests.yml` | `workflow_call`, `workflow_dispatch` | `ci-cd-pipeline-bt-internal.yml` only (always skipped) | Runs Bullet Train's Super Scaffolding generator tests. | Unused. Delete. |
| `_reusable_workflows.yml` | `workflow_call` | nobody | `echo`. A separator for the Actions sidebar. | Unused, harmless. Delete. |

Would a push to `main` or a tag push run any of them? A push to `main` starts only
`ci-cd-pipeline-bt-internal.yml`, and it skips every job. A tag push starts none of the ten. The others need a
person with write access to press "Run workflow", or a merged pull request (`tag-release.yml`).

## Risk if they are kept

- `tag-release.yml` is the only one a routine event can start. A merged pull request, which the main-only rule
  forbids but GitHub does not, would run a third party's movable branch with the ability to push a tag into a
  repository whose `vX.Y.Z` tags name owner-approved Production releases.
- `version-bump.yml`, `upgrade-bullet-train.yml` and `_deploy_heroku.yml` are one click away for anyone with
  write access, and each hands a stored secret (if one by that name exists; not checked) to a third-party action.
- The rest cost attention: ten extra entries in the Actions list, one skipped run per push, and unpinned actions
  that every later audit will find again.

## What was already done to them without changing their purpose (`32626c1c`)

A top-level `permissions: contents: read` and a comment pointing here, only where the workflow needs nothing
more: `docker.yml`, `_deploy_heroku.yml` (it pushes to Heroku with its own key, not with the GitHub token),
`_run_super_scaffolding_tests.yml`, `_reusable_workflows.yml`, `ci-cd-pipeline-bt-internal.yml`. In the last
one the two combine jobs also got `actions: write`, because the called workflows now declare it and a called
workflow may not ask for more than its caller grants.

Pre-Fable triage (claude-opus-5-5, 4ffe8524) changed one of these: `tag-release.yml` now has `permissions: contents:
read`. It is the only one a routine event starts, and it is unused, so breaking its purpose (tag and release) costs
nothing while a merged pull request can no longer run the fork's branch-referenced action with a write token. Its
section of the patch was regenerated from 4ffe8524; `git apply --check` passes at that commit.

Left exactly as they were, because a read-only token would change what they are for: `version-bump.yml` (already declares the write permissions it uses),
`upgrade-bullet-train.yml` (opens a pull request), `docker-bt-internal.yml` and `_build_docker_image.yml`
(already declare `packages: write` and the attestation permissions). Their actions are **not** pinned: pinning
was done only for workflows that stay.

## Owner decision

Apply the patch (recommended), or keep the ten files. Waiting costs nothing immediate while no pull request is
merged and nobody dispatches them; the exposure is `tag-release.yml`.

# 0002: the edge Worker drops header names with an underscore (VL2-4, row 14; for the migration lead)

`ops/cloudflare/**` belongs to the migration lead on the Production Mac, so this is a patch, not a commit.

- Finding: the Worker strips `x-request-id` by exact name. `X_Request_Id` and `x-request_id` pass, and Puma/Rack map
  them to `HTTP_X_REQUEST_ID`, so `ActionDispatch::RequestId` adopts a client-chosen id (log tags, Login History rows).
- Measured here (Puma 8.1.2 from Gemfile.lock, raw requests): when both spellings arrive Puma keeps the dashed one
  (`X-Billie-Epoch: 5` + `X_Billie_Epoch: 9` → `5`, either order), so headers the Worker *sets* (epoch, writer,
  standby in failover modes, forwarded host/proto, client IP, origin auth) cannot be overridden. Headers it only
  *strips* can come back: `x-request-id`; `x-billie-standby` in normal mode; `x-billie-standby-age-seconds` (never
  set); the forwarding headers (BillieOriginGuard also drops those for authenticated requests).
- Fix: drop every incoming header whose name contains `_` (nginx's default), before the Worker adds its own.
  Test added to `worker.test.mjs`; `node --test`: 69 pass, 1 skipped, 0 fail with the patch; the new test fails
  without it; `patches/vl2/a/row14_worker_request_id.mjs`: 0 spellings forwarded.
- Not verified (needs a live check): whether Cloudflare and Google's front end deliver underscore names at all.
  The patch is correct either way.
- Apply on the Production Mac checkout: `git apply docs/campaigns/fable-deep-architecture/patches/ws12/0002-worker-drop-underscore-headers.patch`,
  `cd ops/cloudflare && node --test`, then deploy the Worker by the migration lead's procedure.
