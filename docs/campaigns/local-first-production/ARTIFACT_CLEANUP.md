# Artifact Registry cleanup (dry-run only)

Owner approval 2026-12-09: cleanup approved after dry-run verification, provided active images, scheduled-job images and rollback versions are preserved. Repository `us-east5-docker.pkg.dev/billieweather/billie-images`. Status: **policy applied in DRY-RUN mode only; nothing deleted, not enforced.** Simulated at 2026-12-09 12:00 UTC against the live image list.

## Protected digests (tagged `keep-*`, tags are additive)

| Package | Digest | Tags | Why |
|---|---|---|---|
| identity | `sha256:1d280cbe1e48...` | keep-rollback-l3-identity | Level 3 rollback (identity 00028-vim / 00024-giw) |
| identity | `sha256:276dba79a69a...` | keep-serving-dev-identity | serving billie-dev-identity 00004 |
| identity | `sha256:5f0e7875d8fc...` | keep-prev-prod-identity-job-retention | previous distinct prod-identity (00017); job billie-prod-identity-retention |
| identity | `sha256:caf8be8e0458...` | keep-release-9127f5ea-identity, keep-serving-prod-identity | serving prod-identity 00023 (latest ready); Production release 9127f5ea |
| rails | `sha256:0254c2e018cc...` | keep-job-command-retention | job billie-prod-command-retention |
| rails | `sha256:0b3d3185d1c4...` | keep-job-benchmark | job billie-presentation-benchmark |
| rails | `sha256:37917ba77eac...` | keep-release-9127f5ea-rails, keep-serving-prod-rails | serving prod-rails 00029 (latest ready) and 00028; Production release 9127f5ea |
| rails | `sha256:b3b773619e49...` | keep-rollback-l3-rails | Level 3 rollback (rails 00039-wey / 00036-yec) |
| rails | `sha256:c8e48ca4249d...` | keep-serving-dev-rails-job-insight | serving billie-dev-rails 00010; job billie-prod-insight-outcomes |
| rails | `sha256:f307e15de8b5...` | keep-prev-prod-rails-job-fx-privacy | previous distinct prod-rails (00027); jobs billie-prod-fx, billie-prod-privacy-retention |

Job `perf-rtt-probe` (us-east1) uses `python:3.12-slim`, not in this repository. Dev services were checked: only their latest/serving revision is protected by tag.

## Policy (`ops/cloud-run/artifact-cleanup-policy.json`)

Keep tagged `keep-*`; keep the 5 most recent versions per package; delete anything else older than 14 days. Keep rules win over Delete.

## Simulation

Total 58 versions (11875 MB). **Would keep 58 (11875 MB); would delete 0 (0 MB).** Cross-check: protected digests in would-delete = 0. Oldest version is 8.8 days old.

### Would delete

None today: the repository's first image is only 8.8 days old, so the 14-day `olderThan` rule matches nothing. The first deletions appear from about 2026-12-14 (unprotected versions beyond the 5 most recent per package); re-run the simulation then and judge the dry-run log at that point.

| Package | Digest | Age (days) | Size | Tags |
|---|---|---|---|---|

### Would keep

| Package | Digest | Age (days) | Size | Reason | Tags |
|---|---|---|---|---|---|
| benchmark | `sha256:6cf42ad89fc0...` | 8.8 | 242 MB | 5 most recent | 6e741eae647e888e60f37ffb71cbf72ef7f8fd11 |
| identity | `sha256:a4b1cc13399f...` | 8.8 | 85 MB |  | 104619f21821a4833c933f8cdade58e0063f6d60 |
| identity | `sha256:cd8f2012ab80...` | 8.8 | 85 MB |  | e55b6433587d0b2acbd05654525690cbe8d18896 |
| identity | `sha256:91a28a930e3c...` | 8.8 | 85 MB |  | a4e4cabf1e83cd59679291b236a8b36d2b51b170 |
| identity | `sha256:348751b062fa...` | 8.6 | 85 MB |  | 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b |
| identity | `sha256:31e44b7ca3fd...` | 8.4 | 85 MB |  | 45de80422e9e428cd56e72c0fd2dde14eacc4d55 |
| identity | `sha256:d2e4f2b3e5e8...` | 8.4 | 85 MB |  | 8a7a0126069068699f589c73f8f61408c892bd01 |
| identity | `sha256:074ebefae602...` | 8.3 | 85 MB |  | c6602c964a5c3c35bfc7b87e7a800226202a2a90 |
| identity | `sha256:ec1d938f9022...` | 8.3 | 85 MB |  | 16cae8960713bb8c54c39ce489f7f6cd6ac0e37c |
| identity | `sha256:26c5e98e0f3e...` | 8.2 | 85 MB |  | c473164d40910618b728a4a1b2e7fb4863eea5ec |
| identity | `sha256:485244892a84...` | 8.1 | 85 MB |  | f11b6e8eab7c20ebd426cfa46006471ba255e1ca |
| identity | `sha256:c01f2ce83137...` | 8.1 | 85 MB |  | 5ef7e01e33056abfaba7f0e1439b5ca75b27661f |
| identity | `sha256:6e211a960dd6...` | 8.1 | 85 MB |  | fbe590948dbe3e821a081a7838890946ffcbf0be |
| identity | `sha256:276dba79a69a...` | 8.1 | 85 MB | keep- tag, 5 most recent | 05c14758a5e2ab2f7a5483b9c14c745a6dad8797, 0dc4b9e56dc4beda83d75e7934f968bf3fba9aba, 246d66c526355f2873161bf0722b69a5d53ccfe0, 31dba3dd4d9a89bf2686fc4db58c99f7c0afafd4, fc674af96f0339d44690954a2d0c89ef229c04ba, keep-serving-dev-identity |
| identity | `sha256:6beb2bf39f26...` | 6.3 | 85 MB | 5 most recent | 00fe49049f9e311e2c2fea85988eaa81dc1156d1 |
| identity | `sha256:1d280cbe1e48...` | 3.3 | 85 MB | keep- tag, 5 most recent | 27a8cba88379579640c770e4862bff08a7174820, keep-rollback-l3-identity |
| identity | `sha256:5f0e7875d8fc...` | 3.0 | 85 MB | keep- tag, 5 most recent | 123f1a43cadd3380c8ed226ecade2f246d57b26b, keep-prev-prod-identity-job-retention |
| identity | `sha256:caf8be8e0458...` | 0.3 | 85 MB | keep- tag, 5 most recent | 9127f5eaf036ee78f23fabaa28eceaafabc066d9, keep-release-9127f5ea-identity, keep-serving-prod-identity |
| rails | `sha256:f436b60564dc...` | 8.8 | 242 MB |  | e55b6433587d0b2acbd05654525690cbe8d18896 |
| rails | `sha256:0b3d3185d1c4...` | 8.8 | 242 MB | keep- tag | a4e4cabf1e83cd59679291b236a8b36d2b51b170, keep-job-benchmark |
| rails | `sha256:dc2229a5c5ca...` | 8.7 | 242 MB |  | 9dbe117cd63a648c508469b4977ab6b55a562e18 |
| rails | `sha256:7e423b5ebf37...` | 8.7 | 242 MB |  | 4b1cf8a774ef6f87764d8803b731488b0caa5502 |
| rails | `sha256:bfbb36841bff...` | 8.6 | 253 MB |  | 0d7b9c19d41b25b67ce1c4a1a1200579f7f8511b |
| rails | `sha256:c2b375db70fb...` | 8.4 | 253 MB |  | 45de80422e9e428cd56e72c0fd2dde14eacc4d55 |
| rails | `sha256:1730fee83258...` | 8.4 | 253 MB |  | 8a7a0126069068699f589c73f8f61408c892bd01 |
| rails | `sha256:6f8a97c64a08...` | 8.3 | 253 MB |  | c6602c964a5c3c35bfc7b87e7a800226202a2a90 |
| rails | `sha256:a23bbd256f43...` | 8.3 | 253 MB |  | 49d1848056b7970b1b27f3c07843cfc80f3e63c8 |
| rails | `sha256:19fd9da285be...` | 8.3 | 253 MB |  | 16cae8960713bb8c54c39ce489f7f6cd6ac0e37c |
| rails | `sha256:2516dd213a88...` | 8.3 | 253 MB |  | 805ca6338ef619bd23cc1740dbb6144c1a7cb707 |
| rails | `sha256:e56904c4ca64...` | 8.3 | 253 MB |  | 65db030af672db955488021c7cb4a264d05f0534 |
| rails | `sha256:16194d29ff8a...` | 8.3 | 253 MB |  | 2bcc34037cf1d3dff0745ed6aae5464ef313aad4 |
| rails | `sha256:944878ead9c8...` | 8.2 | 253 MB |  | 6f18b7e8add747c77d5eb103d42c27c0c2cbacee |
| rails | `sha256:e33a22512412...` | 8.2 | 253 MB |  | c473164d40910618b728a4a1b2e7fb4863eea5ec |
| rails | `sha256:460a17d9ac45...` | 8.2 | 253 MB |  | 6024638d3de901c3117b466a356bb2543c0c0568 |
| rails | `sha256:bb7d91a30101...` | 8.2 | 253 MB |  | 361a393fa18ee913f813b8dcffbcd0681e583d08 |
| rails | `sha256:3526747d4004...` | 8.2 | 253 MB |  | f11b6e8eab7c20ebd426cfa46006471ba255e1ca |
| rails | `sha256:ad3673b3b7c7...` | 8.1 | 253 MB |  | 5ef7e01e33056abfaba7f0e1439b5ca75b27661f |
| rails | `sha256:772cf3cf341d...` | 8.1 | 253 MB |  | 9a1690bf6a56f1269ede061bbb79c4cd1564a809 |
| rails | `sha256:7aa9d1c4127f...` | 8.1 | 253 MB |  | 6827e6caa6cabc61507eb5a02974915f37413e76 |
| rails | `sha256:8f830d5516ea...` | 8.1 | 253 MB |  | fbe590948dbe3e821a081a7838890946ffcbf0be |
| rails | `sha256:f5f6d6b39f12...` | 8.1 | 253 MB |  | 0dc4b9e56dc4beda83d75e7934f968bf3fba9aba |
| rails | `sha256:487d75aa6d99...` | 8.1 | 253 MB |  | 246d66c526355f2873161bf0722b69a5d53ccfe0 |
| rails | `sha256:8396ffec0db3...` | 7.9 | 253 MB |  | 31dba3dd4d9a89bf2686fc4db58c99f7c0afafd4 |
| rails | `sha256:27e0f6910711...` | 7.9 | 253 MB |  | fc674af96f0339d44690954a2d0c89ef229c04ba |
| rails | `sha256:4f538db002eb...` | 7.8 | 254 MB |  | 05c14758a5e2ab2f7a5483b9c14c745a6dad8797 |
| rails | `sha256:55764b85b8ed...` | 7.7 | 254 MB |  | e07e67466a58b266246157b306600acf3c86caab |
| rails | `sha256:987b55ec9821...` | 7.6 | 255 MB |  | a5a264e1f4cb5c9d2e2814b1a74fedb6d5042441 |
| rails | `sha256:836e351773de...` | 7.6 | 255 MB |  | 1b37728711207f3aead486a1011832aef3c57d42 |
| rails | `sha256:0254c2e018cc...` | 7.5 | 255 MB | keep- tag | d96338147d8812a397fbe4fa07b623f986f432bf, keep-job-command-retention |
| rails | `sha256:c8e48ca4249d...` | 6.3 | 255 MB | keep- tag | 00fe49049f9e311e2c2fea85988eaa81dc1156d1, keep-serving-dev-rails-job-insight |
| rails | `sha256:9221b171a0ae...` | 5.2 | 257 MB |  | 74faa68bac0bceb09b4728f8563df6bb35b3468e |
| rails | `sha256:c34c0bc5a4f5...` | 4.1 | 261 MB |  | 9c0c8ab352a3692d12fa85a6d8d13a5c7fdf1996 |
| rails | `sha256:557495c217bc...` | 3.8 | 266 MB |  | c4034493385908f89f6b597535ee6b91b54d8649 |
| rails | `sha256:b3b773619e49...` | 3.3 | 266 MB | keep- tag, 5 most recent | 27a8cba88379579640c770e4862bff08a7174820, keep-rollback-l3-rails |
| rails | `sha256:3b4809027034...` | 3.0 | 266 MB | 5 most recent | 123f1a43cadd3380c8ed226ecade2f246d57b26b |
| rails | `sha256:a5995e3dac76...` | 2.5 | 266 MB | 5 most recent | 03b9c7e79673b323d4e93b319993a911fa322c4e |
| rails | `sha256:f307e15de8b5...` | 2.5 | 266 MB | keep- tag, 5 most recent | db73d001939298c2b3772f190fceb428fc35e724, keep-prev-prod-rails-job-fx-privacy |
| rails | `sha256:37917ba77eac...` | 0.3 | 267 MB | keep- tag, 5 most recent | 9127f5eaf036ee78f23fabaa28eceaafabc066d9, keep-release-9127f5ea-rails, keep-serving-prod-rails |

## Dry-run applied

```
gcloud artifacts repositories set-cleanup-policies billie-images --location us-east5 --project billieweather --policy=ops/cloud-run/artifact-cleanup-policy.json --dry-run
```

## Reading dry-run results

Artifact Registry logs what it would delete in Cloud Audit Logs (usually within a day) and deletes nothing:

```
gcloud logging read 'resource.type="audited_resource" AND protoPayload.serviceName="artifactregistry.googleapis.com" AND protoPayload.methodName="CleanupPolicyDryRun"' --project billieweather --freshness=2d --format=json
```

(If the method name differs, filter on `serviceName="artifactregistry.googleapis.com"` and the text `dry run` / `cleanup`.) Compare the digests with the would-delete list above. Re-run the simulation first if new images were pushed. Proceed only if no `keep-*` digest, serving revision, job image or rollback digest appears.

## Switch to enforcement (only after the logged deletions match; owner go-ahead)

```
gcloud artifacts repositories set-cleanup-policies billie-images --location us-east5 --project billieweather --policy=ops/cloud-run/artifact-cleanup-policy.json --no-dry-run
```

Before enforcing, re-tag any digest that a new deploy or job update now uses (`gcloud artifacts docker tags add <image>@<digest> <image>:keep-<name>`). Deleted images cannot be restored.
