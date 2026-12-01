# BAIE managed intelligence configuration

| Layer | Execution | Reserved credential | Operator model selection |
| --- | --- | --- | --- |
| S0 | Local rules, reviewed knowledge and deterministic financial calculations | None | Built into the application |
| S1 | TypeSafe Jev typed merchant decisions | `BAIE_S1_JEV_API_KEY` | Default `jev-latest` |
| S2 | Google Gemini Flash-Lite for bounded generative work and monthly nominations | `BAIE_S2_GEMINI_API_KEY` | Default `gemini-3.1-flash-lite` |
| S3 | Google Gemini for advanced interpretation, assistant and reasoning | `BAIE_S3_GEMINI_API_KEY` | Flash defaults to `gemini-3.6-flash`. Pro selects `gemini-3.1-pro-preview` |

Published model identifiers are editable. Account entitlements and model availability must be confirmed by the operator before authorizing inference. [TypeSafe System One](https://docs.typesafe.ai/api/system-one) · [Google Gemini model catalog](https://ai.google.dev/gemini-api/docs/models). Each managed task has one eligible tier, provider and credential. Existing personal connections in Mac Dev retain their separate feature-override workflow. A plan can further restrict which models its members may use. Missing configuration leaves S0 available.

## Enter the keys in Mac Development

1. Sign in to **BillieWeather Dev** with a Development operator account listed in `BILLIE_ADMIN_OWNER_IDS`. Open **Settings → Features & Sidebar → AI Connections → Open AI Connections**, then **Development credentials and intelligence layers**. Operator access works with the personal connections switch off.
2. In **S1 — Decision Intelligence**, enter the TypeSafe key in **Managed backend API key**. Keep the default or select the Jev identifier authorized for your account. Click **Save S1 backend settings**.
3. In **S2 — Lightweight Intelligence**, enter its dedicated Gemini key, Flash-Lite identifier and optional Google Cloud project ID. Click **Save S2 backend settings**.
4. In **S3 — Advanced Reasoning**, choose **Flash** or **Pro**. Enter the matching model identifier, a different Gemini key and the optional S3 project ID. Click **Save S3 backend settings**. Keys can belong to separate Google Cloud projects. The project field is an operator label. Google attributes requests according to the key actually issued by the project.
5. Set a requests-per-minute ceiling and monthly request, token and spend ceilings for each tier. Monetary limits are in millionths of a US dollar. Use the operator's price catalog for the exact provider/model before authorizing a finite spending budget. Gemini prices use input/output micro-USD per million tokens. In **Support admin → BillieWeather AI → Model prices**, enter provider `typesafe`, its exact model ID and the **TypeSafe price per decision (micro-USD)**, or provide the backend setting `BILLIE_AI_S1_DECISION_PRICE_MICROS`. Unknown pricing blocks a budgeted request. The account and plan's own limits and financial-data consent also apply.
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
The Rails service accepts S1–S3. The cloud fallback worker optionally accepts S2 for separately consented, budgeted monthly nominations. Leave PROJECT empty for Jev. The renderer binds the environment's named Secret Manager volume, for example `billie-prod-baie-s2-gemini-api-key`, using version `latest`. A new version of that same secret takes effect without a new deployment. The first binding, IAM grants and any actual cloud release are operator actions. Grant a workload access only to its required secret resources. Populate model choices and limits using the [secret-free configuration example](../../config/baie.example.json).

The separate `billie-dev-baie-key-registry` or `billie-prod-baie-key-registry` volume contains only environment-scoped SHA-256 fingerprints and generation IDs. The web service and worker mount the same registry; a worker can verify its S2 key belongs exclusively to S2 without access to S1 or S3 keys. Missing, mismatched or duplicate bindings block inference. Before configuring a cloud environment, prepare this file in a private terminal outside Git, substituting the environment and the tiers being deployed:

```sh
python3 ops/cloud-run/baie_key_fingerprints.py development /private/operator/path/new-registry.json S1 S2 S3
```

The tool prompts without echo and contacts no provider. Publish the output as the registry secret's next version through your authorized deployment process. On rotation, pass `--previous /private/operator/path/current-registry.json` and include all enabled tiers. Unchanged bindings retain their generation. Use `--renew S2`, for example, when restoring the identical S2 key and deliberately invalidating older receipts. Publish both the affected slot's new secret version and the new registry version. During the transition a mismatch disables only that slot. The Mac Dev encrypted vault performs the uniqueness check internally.

## Credential inventory and verification

Six independent keys exist, one per layer and environment. S0 needs none.

| Layer | Production secret | Development secret | Local Mac Development |
| --- | --- | --- | --- |
| S1 TypeSafe Jev | `billie-prod-baie-s1-jev-api-key` | `billie-dev-baie-s1-jev-api-key` | encrypted vault (S1 section) |
| S2 Gemini Flash-Lite | `billie-prod-baie-s2-gemini-api-key` | `billie-dev-baie-s2-gemini-api-key` | encrypted vault (S2 section) |
| S3 Gemini Flash/Pro | `billie-prod-baie-s3-gemini-api-key` | `billie-dev-baie-s3-gemini-api-key` | encrypted vault (S3 section) |

Each environment also has a key registry: `billie-prod-baie-key-registry` and `billie-dev-baie-key-registry`.
Only that environment's Rails runtime account can read its secrets: `billie-prod-rails` or `billie-dev-rails`. The Mac
Development vault and the `billie-dev-*` secrets both hold the Development keys. A Production key never goes into
either of them. S1 has no fallback: if S1 is missing, categorization stays on S0, and Gemini never takes its place.

Owner-run checks. Each reads keys into memory only and prints no secret values:

- `ops/cloud-run/verify_jev.py --secret billie-prod-baie-s1-jev-api-key --version N [--registry ...:N] [--decide]`.
  By default it calls only `GET https://api.typesafe.ai/v1/models`, which runs no inference. `--decide` sends one
  synthetic choice question in the exact shape the adapter uses. That call is billable, but only for a few hundred
  input tokens.
- `ops/cloud-run/verify_gemini.py` does the same for S2 and S3 (`--generate` is the billable step).
- `ops/cloud-run/baie_distinct.py` compares all six keys by SHA-256 in memory and fails if any two match. The
  registry fingerprints are salted per environment, so the registry alone cannot detect a key reused across
  environments.

**Prices are required before a tier can serve requests.** A tier can only be enabled with a positive monthly cost
ceiling. When a reservation's cost can't be priced, the request is refused (`blocked_by_policy`) and S0 continues.
In each environment's database, add a row under **Support admin → BillieWeather AI → Model prices** for each exact
model ID that is deployed:

- Gemini S2/S3 rows take input and output micro-USD per million tokens.
- The TypeSafe row takes **micro-USD per decision**. The backend fallback `BILLIE_AI_S1_DECISION_PRICE_MICROS` works
  only for local Development, because the Cloud Run renderer does not set it.

TypeSafe bills input tokens only: Jev 1.14 is listed at USD 0.042 per million tokens, and output is free. Each
decision repeats the full category list as its criteria, so set the per-decision price as a ceiling. For example,
100 micro-USD covers roughly 2,400 input tokens per decision. The ledger records the actual input tokens TypeSafe
reports for later comparison. Every limit in `--baie-layer` must be positive; `0` is refused.

## Measurement and learning

Layer statistics cover the signed-in account and environment over the last 90 calendar days. The managed credential's admission ceilings apply across users. Reservations are serialized per tier before transmission. The ledger stores the requested and reported model, environment, tier and symbolic credential reference. Reports separate simulated events, reported tokens and billing units, estimated reservations, and actual charges when a provider supplies them. A missing charge remains unknown. Partial reports include their coverage. Latency percentiles measure transport attempts. A Jev choice's confidence is a model signal. Classification accuracy requires an independent ledger review linked to a recorded decision.

S1 merchant nominations and S2/S3 monthly observations enter the existing append-only knowledge pipeline. Independent evidence and holdouts govern activation. Dated counts associate promotions with their originating usage events. S0 import and reclassification counts distinguish locally learned decisions from external classifications. They describe observed dependence over time. No historical savings or accuracy is inferred for older events without provenance. Correcting or invalidating evidence triggers the existing revocation and rollback workflow.

The typed Jev adapter follows the published System One choice contract. The Gemini adapter uses Google's OpenAI-compatible chat endpoint. Provider access, model availability, latency, billing, accuracy and hardware Keychain operations require separate operator validation. [TypeSafe System One reference](https://docs.typesafe.ai/api/system-one) · [Google Gemini compatibility](https://ai.google.dev/gemini-api/docs/openai)

See the [local-first learning guide](learning-cycle.md) for manual runs, evidence, costs and the fallback deadline.
