# Sign in with ChatGPT (Mac Dev App only)

Status: implemented 2026-11-30, verified only against a mocked OpenAI (see §8). Live authorization still
needs the owner (§9). Part of [AI Architecture V2](ai-architecture-v2.md). The command contract is
`CHATGPT_COMMANDS` / `CHATGPT_EVENTS` in
[contract.ts](../../clients/universal/src/services/ai/contract.ts).

This feature is a personal, developer-only experiment. It exists only in BillieWeather Mac Dev App
(`com.billieweather.client.dev`). Public builds (Web, Stable, Windows, iOS, Android) do not contain it.

## 1. Where the code lives

| Layer | File | Role |
| --- | --- | --- |
| Native | `clients/universal/src-tauri/src/chatgpt/mod.rs` | The ten `chatgpt_*` Tauri commands and both gates |
| | `chatgpt/service.rs` | State machine: pending sign-in, refresh locks, streams, status events |
| | `chatgpt/oauth.rs` | Authorize URL, loopback callback listener, code exchange, refresh, revoke, JWKS |
| | `chatgpt/idtoken.rs` | RS256 ID token validation (aws-lc-rs) |
| | `chatgpt/api.rs` | `GET /v1/models`, streamed `POST /v1/responses`, SSE parser, error mapping |
| | `chatgpt/store.rs` | Keychain secrets (behind the `SecretStore` trait), the non-secret account index |
| | `chatgpt/config.rs` | Endpoints and timings. Everything can be injected, so tests use a local mock |
| WebView | `clients/universal/src/services/ai/chatgpt.ts` | `chatgptProvider` (`AiProvider`) and `chatgptAccount` (sign-in, switch, disconnect, status events) |
| Build | `clients/universal/scripts/tauri.mjs` | Enables the feature and the Vite flag for the Dev variant only |

## 2. Gating (three independent layers)

1. **Cargo feature `developer-ai`, off by default.** `scripts/tauri.mjs` passes `--features developer-ai`
   only for the Dev variant: `npm run desktop:dev`, and `BILLIE_VARIANT=dev ... build`, which is what
   `ops/install-dev.sh` and `ops/dev-update.sh` run. A Stable run that names the feature (`--features`,
   `-f`, `--all-features`) is refused. Without the feature, the implementation (and its reqwest, rustls
   and aws-lc-rs dependencies) is not compiled. Only `chatgpt_status` is registered, and it returns
   `{"supported":false,"state":"unavailable_here"}`. The other developer-AI commands (`chatgpt_*`,
   `cloud_api_*`, `local_ai_*`) are not registered at all, so a Stable binary does not contain their
   names. `chatgpt.ts` maps Tauri's "command not found" to `unavailable_here`. After each Stable build,
   `ops/release-build.sh` runs `scripts/developer-ai-scan.mjs` on the dist and the .app. It fails closed
   on `chatgpt_begin_login`, `dynamic_agent_client`, `billie.devAiConnections`, `local_ai_stream`,
   `cloud_api_save_key` or `developer-ai`.
2. **Vite flag `VITE_BILLIE_DEVELOPER_AI=1`**, set by the same script for Dev only. Stable sets it to an
   empty string, so an inherited value cannot leak in. `DEVELOPER_AI` in contract.ts reads it, and
   `chatgpt.ts` refuses every call without it.
3. **Runtime identifier check.** `variant::developer_ai_allowed(identifier)` is true only for
   `com.billieweather.client.dev`, and never for `PRODUCTION_IDENTIFIER`. A binary built with the
   feature but running under another identifier refuses exactly like a build without the feature.

## 3. Sign-in flow

1. `chatgpt_begin_login({accountKey?})` refuses with `login_in_progress` while another attempt is
   pending. Only one attempt can be pending at a time.
2. A fresh PKCE verifier (S256), `state` and `nonce` are created for each attempt (32 CSPRNG bytes each).
3. A loopback listener is bound on `127.0.0.1:<ephemeral port>` **before** the browser opens. The
   `redirect_uri` is `http://127.0.0.1:<port>/auth/callback`.
4. The system browser opens the authorize URL through tauri-plugin-opener. The URL is never logged
   (`oauth::redact` exists for diagnostics). The URL carries:
   - `client_id`: `dynamic_agent_client` plus `agent_name_hint=BillieWeather` for a new registration.
     Reauthorization uses the saved issued client_id plus `id_token_hint`.
   - `ext_agent_host_id`, `response_type=code`, `scope`, `resource=https://api.openai.com/v1`,
     `prompt=consent`.
5. The listener accepts only a `GET /auth/callback` with `Host: 127.0.0.1:<port>` that carries this
   attempt's `state` (compared in constant time). Every other request gets a 400 or 404 and is ignored.
   Each connection is served in its own task with a 3 s deadline. A local process or web page therefore
   cannot end or hijack the attempt. Only the real callback, a cancel or the timeout ends it, and the
   timeout detail counts the ignored requests. The accepted callback is then checked in this order:
   - `error=access_denied` gives `access_denied`.
   - A new registration without an issued `client_id` gives `registration_incomplete`.
   - On reauthorization, a different `client_id` gives `account_mismatch`. A missing one keeps the saved
     client_id.
6. The code is exchanged with a form POST that includes `code_verifier`, the identical `redirect_uri`,
   `resource`, and the issued `client_id` (never `dynamic_agent_client`).
7. The ID token is validated with RS256 against the JWKS. `iss` must be `https://auth.openai.com`, `aud`
   must equal the issued client_id, `exp` must be in the future (60 s leeway), and `nonce` must match
   the attempt (`nonce_mismatch` otherwise). The identity is `sub`. The email is only a label.
8. On reauthorization or account switching, the returned `sub` must equal the stored one, otherwise
   `account_mismatch`. The stored registration is not replaced.
9. If the granted scope lacks `chatgpt.tokens.use.direct`, the sign-in is kept and the state becomes
   `authenticated_no_inference` (`planUsageGranted: false`).
10. Otherwise the native layer discovers models and runs the real connection test. The state becomes
    `connected` only if that test succeeds.

Other ways an attempt ends:

- `chatgpt_cancel_login` restores the previous state, and the attempt ends with `cancelled`.
- After 5 minutes without a callback, the attempt ends with `timeout`.

## 4. Storage

| What | Where | Secret? |
| --- | --- | --- |
| Credential record per registration: email, issuer, subject, client_id, ext_agent_host_id, id_token, access_token, refresh_token, token_type, expires_at, scopes, saved_at | macOS Keychain, service `<identifier>.developer-ai.chatgpt`, account = local account key | yes |
| Account index: host id, accounts (key, client_id, sub, label, host id, planUsageGranted, last settled state, verifiedAt), active account, selected model | `~/Library/Application Support/com.billieweather.client.dev/developer-ai/chatgpt-accounts.json` | no |

- The local account key is `acct_` followed by the first 32 hex characters of
  SHA-256(`client_id` + newline + `sub`). Two registrations are never mixed, even when their emails match.
- The host id is `urn:uuid:<v4>`. It is generated once per bundle and is opaque.
- Before any `chatgpt_stream` or `chatgpt_test` request leaves the Mac, instructions and input are
  checked by `src-tauri/src/ai_privacy.rs`, which mirrors Rails `Finance::ProviderPrivacy`. Text that
  looks like an account number or a credential is refused with `consent_required`, detail
  `sensitive_content`.
- If the Keychain refuses a write (retried 3 times), the credential is kept in memory under the refresh
  lock. It is authoritative until a later write succeeds, so a rotated refresh token is never lost and
  the old one is never reused.
- Each Keychain record is written as a whole. Access token, expiry, scopes and the rotated refresh
  token therefore always change together.
- Tokens are never returned to JS, emitted, logged or put in URLs. The tests assert that no status
  event contains one.

## 5. Tokens

- **Refresh.** Refreshes are serialized per account (a tokio mutex), so concurrent requests cause
  exactly one network refresh. A refresh happens 5 minutes before expiry, or after a 401.
  - The refresh is a form POST with `grant_type=refresh_token`, `client_id`, `refresh_token` and
    `resource`, without `scope`.
  - The rotated refresh token is stored with the new access token.
  - An ID token returned by a refresh is kept as the next `id_token_hint` only if it validates and names
    the same `sub`.
- **Terminal refresh errors.** These are `invalid_grant`, `invalid_refresh_token`, `token_expired`,
  `refresh_token_expired`, `refresh_token_invalidated` and `refresh_token_reused`. The native layer
  clears the access and refresh tokens and sets the state to `reauthorization_required`. It keeps the
  client_id, the host id and the last ID token.
- **`invalid_client`** is reported as a configuration error (`unknown`, detail `invalid_client`).
- **Network errors and 5xx** are retried with backoff (0.5 s, then 2 s). Credentials are never erased
  for these. A still-valid access token keeps being used.
- **401 during a request.** The native layer refreshes once and retries once, before any output.
- **Disconnect.** The refresh token is revoked (form POST `token`, `token_type_hint=refresh_token`,
  `client_id`), then the access and refresh tokens are cleared whether or not revocation succeeded.
  `remoteRevoked` is true only on HTTP 200. If revocation was not confirmed, the status `detail` says so
  and points to ChatGPT Settings. The registration (client_id), host id and ID token are kept.
- **Account switching.** `chatgpt_switch_account` activates a registration that still has tokens.
  A registration without tokens is reauthorized in the browser with its own client_id and
  `id_token_hint`, and the same `sub` is required.

## 6. Models and Responses

- **Models.** `GET /v1/models` keeps the entries with `visibility == "list"`, in server order
  (`slug` → `id`, `display_name` → `displayName`). No model is hard-coded. The selected model is stored
  in the account index and is cleared if it disappears from the list.
- **Responses.** `POST /v1/responses` is sent with exactly `model`, `instructions`, `input` (user and
  assistant messages), `store:false` and `stream:true`.
  - `response.output_text.delta` is emitted as `chatgpt://delta` `{requestId, delta}`.
  - **Only `response.completed` is success.**
  - `response.failed`, `response.incomplete`, `error` events, and an end of stream without
    `response.completed` (`incomplete`) are failures.
  - `x-request-id` is returned as `requestId`, on success and on error.
- **Cancellation.** `chatgpt_cancel_stream({requestId})` cancels a stream. `AbortSignal` in
  `chatgpt.ts` calls it.
- **Deadline.** The overall deadline is `timeoutMs`, 120 s by default, clamped to 1 s to 10 min.
- **Request ids.** A request id is 1 to 128 characters of `[A-Za-z0-9._:-]`. An id that is already in
  use is refused.
- **Size limits.** The SSE parser is linear and accepts CRLF, LF and bare CR. A pending event is
  capped at 4 MB, an answer at 1 MB, an error body at 64 KB and the model list at 4 MB. Past any cap
  the request fails with `invalid_response`.
- **Connection test.** `chatgpt_test({model})` sends a synthetic, non-financial prompt ("Connection
  check. Reply with the single word: ready"). Only its success sets `connected` and `verifiedAt`.

## 7. States and error mapping

The states are the `AiConnectionState` values used by this provider. `chatgpt://status` is emitted on
every state change.

- `not_connected`
- `waiting_for_authorization`
- `testing`
- `connected` (needs `verifiedAt`)
- `authenticated_no_inference`
- `reauthorization_required`
- `usage_limit_reached`
- `failed` (with `errorCode`)
- `unavailable_here`

| Provider signal | AiErrorCode | State change |
| --- | --- | --- |
| `subscription_sharing_user_not_eligible` (403) | `not_eligible` | failed (during the test) |
| `subscription_sharing_usage_limit_exceeded` (429, also mid-stream) | `usage_limit` | `usage_limit_reached`, cleared by the next success |
| `subscription_sharing_usage_unavailable`, `subscription_sharing_user_unavailable` (503) | `provider_unavailable` | none |
| `subscription_sharing_unsupported_capability` (400, `param` in detail), `subscription_sharing_route_not_supported` | `unsupported_capability` | none |
| `subscription_sharing_invalid_user` (401), a terminal refresh error, or 401 after the retry | `reauthorization_required` | `reauthorization_required` |
| `chatpass_v2_scope_not_authorized`, `chatpass_v2_invalid_authorization_context` | `permission_denied` | none |
| `{"detail":…}` admission errors | by HTTP status: 401 `reauthorization_required`, 403 `permission_denied`, 429 `usage_limit`, 5xx `provider_unavailable` | as above |
| `response.incomplete`, or a stream that ends without `response.completed` | `incomplete` | none |
| Connection failure or interrupted stream | `network` | none |
| Deadline | `timeout` | none |
| `chatgpt_cancel_stream`, AbortSignal | `cancelled` | none |

Native errors are JSON strings `{"code","detail"?,"requestId"?}`. `nativeError()` turns them into an
`AiProviderError`.

## 8. Tests (all mocked)

- **`cargo test --features developer-ai`** in `clients/universal/src-tauri` runs
  `src/chatgpt/tests.rs`. A local mock HTTP server stands in for the authorize step (through a
  simulated browser that calls the real loopback listener), the token, revoke, JWKS, models and
  responses endpoints. The mock signs ID tokens with an RSA key generated by the test. Secrets are
  stored in `MemorySecrets`, never the Keychain.
- **Plain `cargo test`** (feature off) checks that the build has no implementation and that both gates
  refuse.
- **Vitest:**
  - `test/chatgpt.test.ts` mocks `@tauri-apps/api` invoke and listen.
  - `test/developerAiBuild.test.ts` covers the `scripts/tauri.mjs` gating.

No test makes a real OpenAI request.

## 9. Eligibility and live acceptance (owner)

**Eligibility.** OpenAI makes plan usage through Sign in with ChatGPT available to open-source projects
and to personal projects that run locally (OpenAI cookbook), plus selected private apps. BillieWeather
Dev is used here as the owner's personal, locally running project. A hosted or paid product would need
OpenAI's approval first, through the interest form at
<https://openai.com/form/sign-in-with-chatgpt-interest/>. Do not enable this in any public build. The
account needs ChatGPT Plus or Pro. Plus has a shared 5-hour limit; usage is shown at
<https://chatgpt.com/settings/usage>.

**Live acceptance.** Only the owner does this, on the owner's Mac.

1. Wait until `ops/dev-update.sh status` shows the commit with this feature as deployed to
   BillieWeather Dev.app.
2. Open BillieWeather Dev, then open AI Connections and choose ChatGPT, then Sign in. The UI is
   Agent 3's work.
3. In the browser, sign in to ChatGPT and approve BillieWeather on the consent screen. The page then
   says you can close the window.
4. Expect the state to go from `waiting_for_authorization` to `testing` to `connected`, with
   `verifiedAt` set and your email as the account label. If plan usage was not granted, expect
   `authenticated_no_inference`.
5. Check the model list and pick a model. Then run the connection test again, and one AI Insight
   question routed to ChatGPT (after consent).
6. Disconnect, and confirm "remote revocation" was reported. Optionally confirm in ChatGPT Settings
   that BillieWeather is no longer connected.
7. Optionally check Keychain Access: the items are under `com.billieweather.client.dev.developer-ai.chatgpt`.
   No item exists for `com.billieweather.client`.

Report any `errorCode`, `detail` and `requestId` shown. They never contain a credential.
