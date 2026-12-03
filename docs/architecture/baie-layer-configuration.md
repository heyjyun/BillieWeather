# BAIE managed intelligence configuration

| Layer | Execution | Reserved credential | Operator model selection |
| --- | --- | --- | --- |
| S0 | Local rules, reviewed knowledge and deterministic financial calculations | None | Built into the application |
| S1 | Google Gemini Decision 1: calibrated, typed merchant decisions through the Decisions API | `BAIE_S1_GEMINI_API_KEY` | Default `gemini-decision-1` |
| S2 | Google Gemini Flash-Lite for bounded generative work and monthly nominations | `BAIE_S2_GEMINI_API_KEY` | Default `gemini-3.1-flash-lite` |
| S3 | Google Gemini for advanced interpretation, assistant and reasoning | `BAIE_S3_GEMINI_API_KEY` | Flash defaults to `gemini-3.6-flash`. Pro selects `gemini-3.1-pro-preview` |

Published model identifiers are editable. Account entitlements and model availability must be confirmed by the operator before authorizing inference. [Gemini Decisions API](https://aistudio.google.com/docs/decisions-api) · [Google Gemini model catalog](https://ai.google.dev/gemini-api/docs/models). Each managed task has one eligible tier, provider and credential. Existing personal connections in Mac Dev retain their separate feature-override workflow. A plan can further restrict which models its members may use. Missing configuration leaves S0 available.

## Enter the keys in Mac Development

1. Sign in to **BillieWeather Dev** with a Development operator account listed in `BILLIE_ADMIN_OWNER_IDS`. Open **Settings → Features & Sidebar → AI Connections → Open AI Connections**, then **Development credentials and intelligence layers**. Operator access works with the personal connections switch off.
2. In **S1 — Decision Intelligence**, enter S1's own Gemini key in **Managed backend API key**. Keep `gemini-decision-1` or another `gemini-decision-*` identifier authorized for your account, and an optional Google Cloud project ID. Click **Save S1 backend settings**.
3. In **S2 — Lightweight Intelligence**, enter its dedicated Gemini key, Flash-Lite identifier and optional Google Cloud project ID. Click **Save S2 backend settings**.
4. In **S3 — Advanced Reasoning**, choose **Flash** or **Pro**. Enter the matching model identifier, a different Gemini key and the optional S3 project ID. Click **Save S3 backend settings**. Keys can belong to separate Google Cloud projects. The project field is an operator label. Google attributes requests according to the key actually issued by the project.
5. Set a requests-per-minute ceiling and monthly request, token and spend ceilings for each tier. Monetary limits are in millionths of a US dollar. Use the operator's price catalog for the exact provider/model before authorizing a finite spending budget. Gemini prices use input/output micro-USD per million tokens. In **Support admin → BillieWeather AI → Model prices**, enter each layer's exact provider and model with its input/output micro-USD per million tokens (S1: provider `gemini_decisions`, model `gemini-decision-1`). Unknown pricing blocks a budgeted request. The account and plan's own limits and financial-data consent also apply.
6. When ready to authorize a tier, select **Enable S1**, **Enable S2** or **Enable S3** and save. The default monthly budgets are zero. A backend explicitly started with `BILLIE_DEV_AI_LIVE=0` also requires removing the emergency stop or setting it to `1` and restarting. Saving and enabling configuration perform no provider validation. Normal eligible requests can use an enabled tier after these requirements are met.

A blank key field preserves the stored value. To rotate, enter the new key in the same section and save. **Delete Sx backend key** clears the stored secret and disables the tier while retaining the model and limits. Each change applies to newly admitted requests without recompilation or redeployment. Rotation invalidates the previous managed learning grant. A request already dispatched can complete. A compromised key should also be revoked at its issuer.

The optional **Mac Keychain** controls store, replace or delete an independent local copy in the Dev bundle's `.baie.development` Keychain service under the named reference. The app returns presence only. The personal connections switch controls local Keychain actions and per-feature overrides. Use **Managed backend API key** to configure managed inference. An offline Mac cannot supply a credential to a remote worker.

## Encrypted storage and cloud deployment

Local Development Rails creates its vault on the first settings write. The encrypted JSON lives at `~/.billieweather-dev/baie/layers.json.enc`. Its mode-0600 master key lives separately at `~/.config/billieweather/development/baie/master.key`. The directory permissions, authenticated encryption, atomic replacement and cross-process write lock protect the persistent configuration. Back up and restrict the master key separately. Losing it requires restoring the matching backup or manually re-entering credentials into a newly initialized vault. The API returns masked presence and non-secret settings. Keys are excluded from ledger exports, synchronization, prompts and learning history.

For a cloud deployment, bind each reserved reference separately. The Development namespace is `BILLIE_DEVELOPMENT_` and the Production namespace is `BILLIE_PRODUCTION_`. For example, `BILLIE_PRODUCTION_BAIE_S2_GEMINI_API_KEY_FILE` points to the file mounted for S2. The service reopens the file for each resolution. An environment-specific secret injected directly under the same name without `_FILE` requires process restart on rotation. Each cloud binding also requires the shared environment-specific registry described below. Local saves of a replacement key and deletions create a fresh generation automatically. Only one binding method can be active for each reference. Mounted or injected credentials are read-only in the Mac UI. Generic provider keys and legacy shared references cannot activate BAIE. Never put real values into the dotenv template.

`ops/cloud-run/service.py` and `ops/cloud-run/fx_job.py` accept a repeatable non-secret argument:
```text
--baie-layer TIER,FAMILY,MODEL,PROJECT,RPM,MONTHLY_REQUESTS,TOKENS,COST_MICROS
```
The Rails service accepts S1–S3. The cloud fallback worker optionally accepts S2 for separately consented, budgeted monthly nominations. The renderer binds the environment's named Secret Manager volume, for example `billie-prod-baie-s2-gemini-api-key`, using version `latest`. A new version of that same secret takes effect without a new deployment. The first binding, IAM grants and any actual cloud release are operator actions. Grant a workload access only to its required secret resources. Populate model choices and limits using the [secret-free configuration example](../../config/baie.example.json).

The separate `billie-dev-baie-key-registry` or `billie-prod-baie-key-registry` volume contains only environment-scoped SHA-256 fingerprints and generation IDs. The web service and worker mount the same registry; a worker can verify its S2 key belongs exclusively to S2 without access to S1 or S3 keys. Missing, mismatched or duplicate bindings block inference. Before configuring a cloud environment, prepare this file in a private terminal outside Git, substituting the environment and the tiers being deployed:

```sh
python3 ops/cloud-run/baie_key_fingerprints.py development /private/operator/path/new-registry.json S1 S2 S3
```

The tool prompts without echo and contacts no provider. Publish the output as the registry secret's next version through your authorized deployment process. On rotation, pass `--previous /private/operator/path/current-registry.json` and include all enabled tiers. Unchanged bindings retain their generation. Use `--renew S2`, for example, when restoring the identical S2 key and deliberately invalidating older receipts. Publish both the affected slot's new secret version and the new registry version. During the transition a mismatch disables only that slot. The Mac Dev encrypted vault performs the uniqueness check internally.

## Retired: TypeSafe Jev (until 2026-11-30)

S1 used TypeSafe Jev (`jev-latest`, `BAIE_S1_JEV_API_KEY`) until 2026-11-30. The adapter, provider entry, model IDs,
price fallback, verifier and secret bindings were removed. They are not kept as a fallback. Usage events and
knowledge records from that time keep their stored provider (`typesafe`) and model for audit. The empty secret
containers `billie-prod-baie-s1-jev-api-key` and `billie-dev-baie-s1-jev-api-key` are no longer referenced and can be
deleted by the owner.

## Credential inventory and verification

Six independent keys exist, one per layer and environment. S0 needs none.

| Layer | Production secret | Development secret | Local Mac Development |
| --- | --- | --- | --- |
| S1 Gemini Decision 1 | `billie-prod-baie-s1-gemini-api-key` | `billie-dev-baie-s1-gemini-api-key` | encrypted vault (S1 section) |
| S2 Gemini Flash-Lite | `billie-prod-baie-s2-gemini-api-key` | `billie-dev-baie-s2-gemini-api-key` | encrypted vault (S2 section) |
| S3 Gemini Flash/Pro | `billie-prod-baie-s3-gemini-api-key` | `billie-dev-baie-s3-gemini-api-key` | encrypted vault (S3 section) |

Each environment also has a key registry: `billie-prod-baie-key-registry` and `billie-dev-baie-key-registry`.
Only that environment's Rails runtime account can read its secrets: `billie-prod-rails` or `billie-dev-rails`. The Mac
Development vault and the `billie-dev-*` secrets both hold the Development keys. A Production key never goes into
either of them. S1 has no fallback: if S1 is missing, categorization stays on S0. S2 and S3 never take its place, and no S1 key serves S2 or S3.

On December 3, 2026, Secret Manager version metadata showed an enabled version for each of the six environment-specific secrets above.
The serving Production Rails revision `billie-prod-rails-00018-bgx` bound the S3 secret and key registry and selected `gemini-3.8-flash`.
S1 and S2 had no managed layer binding on that revision. The hosted Development Rails service had no managed layer mounts.
Local Mac Development has its own vault. This inventory used configuration metadata only. It did not access any key payload, run inference, or change spending limits.

Owner-run checks. Each reads keys into memory only and prints no secret values:

- `ops/cloud-run/verify_gemini.py --tier S1 --secret billie-prod-baie-s1-gemini-api-key --version N --model gemini-decision-1`
  checks the key and model with `GET v1beta/models/{id}` only. That call is free and runs no decision. `--generate`
  is refused for S1.
- For S2 and S3 the same tool also counts tokens. `--generate` is the billable step there.
- `ops/cloud-run/baie_distinct.py` compares all six keys by SHA-256 in memory and fails if any two match. The
  registry fingerprints are salted per environment, so the registry alone cannot detect a key reused across
  environments.

**Prices are required before a tier can serve requests.** A tier can only be enabled with a positive monthly cost
ceiling. When a reservation's cost can't be priced, the request is refused (`blocked_by_policy`) and S0 continues.
In each environment's database, add a row under **Support admin → BillieWeather AI → Model prices** for each exact
model ID that is deployed:

- Gemini S2/S3 rows take input and output micro-USD per million tokens.
- The S1 row is provider `gemini_decisions`, model `gemini-decision-1`. Google lists it at USD 0.10 per million input
  tokens and USD 0 for output, with a free tier, so enter input `100000` and output `0` micro-USD per million tokens.
  The shared input (items and category labels) is billed once per request, however many questions it holds. The
  ledger records the `usage.total_input_tokens` Google reports.
- A per-decision price column remains for any provider that quotes one. None of the current layers does.

Every limit in `--baie-layer` must be positive; `0` is refused.

## Measurement and learning

Layer statistics cover the signed-in account and environment over the last 90 calendar days. The managed credential's admission ceilings apply across users. Reservations are serialized per tier before transmission. The ledger stores the requested and reported model, environment, tier and symbolic credential reference. Reports separate simulated events, reported tokens and billing units, estimated reservations, and actual charges when a provider supplies them. A missing charge remains unknown. Partial reports include their coverage. Latency percentiles measure transport attempts. An S1 answer's confidence is Google's calibrated probability that the top choice is right. It is recorded per request (mean), and only answers at or above 0.95 are applied. Classification accuracy requires an independent ledger review linked to a recorded decision.

S1 merchant nominations and S2/S3 monthly observations enter the existing append-only knowledge pipeline. Independent evidence and holdouts govern activation. Dated counts associate promotions with their originating usage events. S0 import and reclassification counts distinguish locally learned decisions from external classifications. They describe observed dependence over time. No historical savings or accuracy is inferred for older events without provenance. Correcting or invalidating evidence triggers the existing revocation and rollback workflow.

The S1 adapter (`Ai::Adapters::GeminiDecision`) sends one `choice` question per item over shared input to `POST v1beta/decisions` with the `x-goog-api-key` header. Item text and category labels stay in `input` as data, and the option descriptions are fixed. The Gemini adapter uses Google's OpenAI-compatible chat endpoint. Provider access, model availability, latency, billing, accuracy and hardware Keychain operations require separate operator validation. [Gemini Decisions API reference](https://aistudio.google.com/docs/decisions-api) · [Google Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai)

See the [local-first learning guide](learning-cycle.md) for manual runs, evidence, costs and the fallback deadline.
