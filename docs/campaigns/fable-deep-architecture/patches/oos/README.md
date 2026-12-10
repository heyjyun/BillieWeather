# OOS ready patches (not applied)

Prepared by `claude-b2962c5e-oos` (claude-opus-5-5). Record: `../../workstreams/OOS.md`.

## pwa-157-client-api-error-codes.patch

PWA-157: two client API controllers put an exception sentence in `error`, where every other endpoint puts a
stable code.

- `ClientApi::V1::AiController#ask`: `Ai::Error` and `InvalidQuestion` become
  `{error: <Ai::Error#code or "invalid_question">, message: <localized text>}`. The app
  (`clients/universal/src/services/aiConversation.ts`) keys on status only, so nothing it shows changes.
  Owner: WS09 (Ask Billie).
- `ClientApi::V1::InsightCardsController#create_event`: `RecordInvalid` becomes `{error: "invalid", fields: [...]}`.

Apply from the repository root: `patch -p1 < docs/campaigns/fable-deep-architecture/patches/oos/pwa-157-client-api-error-codes.patch`,
then copy `client_api_error_envelope_test.rb` to `test/controllers/client_api/` and run it with your test tag.
The patch is against HEAD `a6306a4c`; both files were clean then.
