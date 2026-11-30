//! Cloud APIs against a loopback mock server: request shapes, streaming, error mapping, cancellation,
//! and that a key never leaves the secret store (not in results, settings, or error details).
use super::imp::{self, Bases, Cloud, CloudRuntime};
use crate::local_ai::common::{guarded, Message, MemorySecrets, Requests, Settings, Usage, TEST_PROMPT};
use crate::local_ai::tests::mock::{serve, Reply};
use serde_json::json;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;

const KEY: &str = "sk-test-0123456789abcdefghijklmnopqrstuv";

fn dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("bw-cloud-{name}-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn runtime(base: &str, folder: &std::path::Path) -> CloudRuntime {
    CloudRuntime {
        secrets: Box::new(MemorySecrets::default()),
        settings: Settings { path: folder.join("developer-ai.json") },
        bases: Bases { openai: format!("{base}/v1"), anthropic: format!("{base}/v1"), gemini: format!("{base}/v1beta/openai") },
    }
}

fn user(text: &str) -> Vec<Message> {
    vec![Message { role: "user".into(), content: text.into() }]
}

fn never() -> watch::Receiver<bool> {
    let (sender, receiver) = watch::channel(false);
    std::mem::forget(sender);
    receiver
}

fn collect() -> (Arc<Mutex<Vec<String>>>, impl Fn(&str) + Send + Sync) {
    let deltas = Arc::new(Mutex::new(Vec::new()));
    let sink = deltas.clone();
    (deltas, move |d: &str| sink.lock().unwrap().push(d.to_string()))
}

#[tokio::test]
async fn openai_uses_the_responses_api_and_finishes_on_response_completed() {
    let server = serve(|_| {
        Reply::sse(&[
            r#"{"type":"response.created","response":{"id":"resp_1"}}"#,
            r#"{"type":"response.output_text.delta","delta":"Hel"}"#,
            r#"{"type":"response.output_text.delta","delta":"lo"}"#,
            r#"{"type":"response.completed","response":{"usage":{"input_tokens":11,"output_tokens":2}}}"#,
        ])
    })
    .await;
    let folder = dir("openai");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::OpenAi, KEY, None).unwrap();
    let (deltas, sink) = collect();
    let result = rt.stream(Cloud::OpenAi, "gpt-5-mini", "Be brief.", &user("hi"), never(), Duration::from_secs(10), &sink).await.unwrap();
    assert_eq!(result.text, "Hello");
    assert_eq!(*deltas.lock().unwrap(), vec!["Hel", "lo"]);
    assert_eq!(result.usage, Some(Usage { input_tokens: Some(11), output_tokens: Some(2) }));
    let request = &server.recorded()[0];
    assert_eq!(request.path, "/v1/responses");
    assert_eq!(request.header("authorization"), Some(format!("Bearer {KEY}").as_str()));
    let body = request.json();
    assert_eq!(body["instructions"], "Be brief.");
    assert_eq!(body["store"], false);
    assert_eq!(body["stream"], true);
    assert_eq!(body["input"], json!([{ "role": "user", "content": "hi" }]));
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn openai_failures_incomplete_and_truncated_streams_are_errors() {
    let server = serve(|r| match r.json()["model"].as_str() {
        Some("failed") => Reply::sse(&[r#"{"type":"response.failed","response":{"error":{"code":"rate_limit_exceeded","message":"Rate limit reached"}}}"#]),
        Some("incomplete") => Reply::sse(&[r#"{"type":"response.output_text.delta","delta":"a"}"#, r#"{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}"#]),
        Some("cut") => Reply::sse(&[r#"{"type":"response.output_text.delta","delta":"a"}"#]),
        Some("server") => Reply::json(503, json!({ "error": { "message": "overloaded" } })),
        _ => Reply::json(401, json!({ "error": { "message": format!("Incorrect API key provided: {KEY}") } })),
    })
    .await;
    let folder = dir("openai-errors");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::OpenAi, KEY, None).unwrap();
    let input = user("x");
    let run = |model: &'static str| rt.stream(Cloud::OpenAi, model, "", &input, never(), Duration::from_secs(10), &|_| {});
    assert_eq!(run("failed").await.unwrap_err().code, "usage_limit");
    assert_eq!(run("incomplete").await.unwrap_err().code, "incomplete");
    assert_eq!(run("cut").await.unwrap_err().code, "incomplete");
    assert_eq!(run("server").await.unwrap_err().code, "provider_unavailable");
    let unauthorized = run("bad-key").await.unwrap_err();
    assert_eq!(unauthorized.code, "reauthorization_required");
    assert!(!unauthorized.detail.unwrap().contains(KEY), "a key echoed by the provider is redacted");
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn anthropic_uses_the_messages_api_with_its_headers() {
    let server = serve(|r| match r.json()["model"].as_str() {
        Some("overloaded") => Reply::sse(&[r#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#]),
        Some("long") => Reply::sse(&[r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a"}}"#, r#"{"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":4096}}"#, r#"{"type":"message_stop"}"#]),
        _ => Reply {
            status: 200,
            content_type: "text/event-stream",
            chunks: vec![
                (0, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":9}}}\n\n".into()),
                (5, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"rea\"}}\n\n".into()),
                (5, "event: ping\ndata: {\"type\":\"ping\"}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"dy\"}}\n\n".into()),
                (5, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":2}}\n\n".into()),
                (5, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n".into()),
            ],
            hold: false,
        },
    })
    .await;
    let folder = dir("anthropic");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::Anthropic, KEY, None).unwrap();
    let result = rt.stream(Cloud::Anthropic, "claude-sonnet-4-5", "Be brief.", &user("hi"), never(), Duration::from_secs(10), &|_| {}).await.unwrap();
    assert_eq!(result.text, "ready");
    assert_eq!(result.usage, Some(Usage { input_tokens: Some(9), output_tokens: Some(2) }));
    let request = &server.recorded()[0];
    assert_eq!(request.path, "/v1/messages");
    assert_eq!(request.header("x-api-key"), Some(KEY));
    assert_eq!(request.header("anthropic-version"), Some(imp::ANTHROPIC_VERSION));
    assert!(request.header("authorization").is_none());
    let body = request.json();
    assert_eq!(body["system"], "Be brief.");
    assert!(body["max_tokens"].as_u64().unwrap() > 0);
    assert_eq!(rt.stream(Cloud::Anthropic, "overloaded", "", &user("x"), never(), Duration::from_secs(10), &|_| {}).await.unwrap_err().code, "provider_unavailable");
    assert_eq!(rt.stream(Cloud::Anthropic, "long", "", &user("x"), never(), Duration::from_secs(10), &|_| {}).await.unwrap_err().code, "incomplete");
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn gemini_and_custom_use_openai_compatible_chat() {
    let server = serve(|_| Reply::sse(&[r#"{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}"#, "[DONE]"])).await;
    let folder = dir("compat");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::Gemini, KEY, None).unwrap();
    assert_eq!(rt.stream(Cloud::Gemini, "gemini-2.5-flash", "", &user("x"), never(), Duration::from_secs(10), &|_| {}).await.unwrap().text, "ok");
    assert_eq!(server.recorded()[0].path, "/v1beta/openai/chat/completions");
    rt.save_key(Cloud::Custom, KEY, Some(&format!("{}/custom/v1", server.base))).unwrap();
    assert_eq!(rt.stream(Cloud::Custom, "any", "", &user("x"), never(), Duration::from_secs(10), &|_| {}).await.unwrap().text, "ok");
    let custom = &server.recorded()[1];
    assert_eq!(custom.path, "/custom/v1/chat/completions");
    assert_eq!(custom.header("authorization"), Some(format!("Bearer {KEY}").as_str()));
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn model_discovery_per_provider() {
    let server = serve(|r| match r.path.as_str() {
        "/v1/models?limit=1000" if r.header("x-api-key").is_some() => Reply::json(200, json!({ "data": [{ "id": "claude-sonnet-4-5", "display_name": "Claude Sonnet 4.5" }] })),
        "/v1/models" => Reply::json(200, json!({ "data": [{ "id": "gpt-5-mini" }, { "id": "text-embedding-3-small" }, { "id": "o4-mini" }, { "id": "whisper-1" }, { "id": "gpt-4o-mini-tts" }] })),
        "/v1beta/openai/models" => Reply::json(200, json!({ "data": [{ "id": "models/gemini-2.5-flash" }] })),
        _ => Reply::json(404, json!({})),
    })
    .await;
    let folder = dir("models");
    let rt = runtime(&server.base, &folder);
    assert_eq!(rt.list_models(Cloud::OpenAi).await.unwrap_err().code, "reauthorization_required", "no key, no request");
    assert!(server.recorded().is_empty());
    for kind in [Cloud::OpenAi, Cloud::Anthropic, Cloud::Gemini] {
        rt.save_key(kind, KEY, None).unwrap();
    }
    let ids = |models: Vec<crate::local_ai::common::Model>| models.into_iter().map(|m| (m.id, m.display_name)).collect::<Vec<_>>();
    assert_eq!(ids(rt.list_models(Cloud::OpenAi).await.unwrap()), vec![("gpt-5-mini".into(), "gpt-5-mini".into()), ("o4-mini".into(), "o4-mini".into())]);
    assert_eq!(ids(rt.list_models(Cloud::Anthropic).await.unwrap()), vec![("claude-sonnet-4-5".into(), "Claude Sonnet 4.5".into())]);
    assert_eq!(ids(rt.list_models(Cloud::Gemini).await.unwrap()), vec![("gemini-2.5-flash".into(), "gemini-2.5-flash".into())]);
    let anthropic = server.recorded().into_iter().find(|r| r.header("x-api-key").is_some()).unwrap();
    assert_eq!(anthropic.path, "/v1/models?limit=1000");
    assert_eq!(anthropic.header("anthropic-version"), Some(imp::ANTHROPIC_VERSION));
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn keys_never_leave_the_secret_store() {
    let server = serve(|r| match r.path.as_str() {
        "/v1/responses" if r.json()["model"] == "bad" => Reply::json(401, json!({ "error": { "message": format!("invalid key {KEY}") } })),
        _ => Reply::sse(&[r#"{"type":"response.output_text.delta","delta":"ready"}"#, r#"{"type":"response.completed","response":{}}"#]),
    })
    .await;
    let folder = dir("secrets");
    let rt = runtime(&server.base, &folder);
    let saved = rt.save_key(Cloud::OpenAi, &format!("  {KEY}\n"), None).unwrap();
    assert!(saved.has_key);
    assert_eq!(rt.secrets.get("openai").unwrap().as_deref(), Some(KEY), "trimmed and stored under the provider id");
    let mut serialized = serde_json::to_string(&saved).unwrap();
    let connected = rt.test(Cloud::OpenAi, "gpt-5-mini").await.unwrap();
    assert_eq!(connected.state, "connected");
    assert!(connected.verified_at.is_some());
    assert_eq!(server.recorded()[0].json()["input"][0]["content"], TEST_PROMPT, "the test prompt is synthetic");
    serialized.push_str(&serde_json::to_string(&connected).unwrap());
    let failed = rt.test(Cloud::OpenAi, "bad").await.unwrap();
    assert_eq!((failed.state, failed.error_code.as_deref()), ("reauthorization_required", Some("reauthorization_required")));
    assert!(failed.verified_at.is_none());
    serialized.push_str(&serde_json::to_string(&failed).unwrap());
    for kind in Cloud::ALL {
        serialized.push_str(&serde_json::to_string(&rt.describe(kind)).unwrap());
    }
    let settings = std::fs::read_to_string(folder.join("developer-ai.json")).unwrap();
    for text in [&serialized, &settings] {
        assert!(!text.contains(KEY) && !text.contains("0123456789abcdef"), "{text}");
        assert!(!text.contains("apiKey") && !text.contains("api_key"));
    }
    let removed = rt.remove_key(Cloud::OpenAi).unwrap();
    assert!(!removed.has_key);
    assert_eq!(removed.state, "not_connected");
    assert!(rt.secrets.get("openai").unwrap().is_none());
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn incomplete_credential_rotation_blocks_every_outbound_request() {
    let server = serve(|_| Reply::json(200, json!({}))).await;
    let folder = dir("incomplete-rotation");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::Custom, KEY, Some(&server.base)).unwrap();
    rt.settings.update("cloud", "openai_compatible", |entry| {
        entry.insert("pendingChange".into(), json!(true));
    }).unwrap();
    assert!(rt.list_models(Cloud::Custom).await.is_err());
    assert!(rt.stream(Cloud::Custom, "fixture", "", &user("hello"), never(), Duration::from_secs(1), &|_| {}).await.is_err());
    assert!(server.recorded().is_empty());
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn keys_and_endpoints_are_validated() {
    let folder = dir("validate");
    let rt = runtime("https://unused.example", &folder);
    assert!(rt.save_key(Cloud::OpenAi, "short", None).is_err());
    assert!(rt.save_key(Cloud::OpenAi, "has a space in it", None).is_err());
    assert_eq!(rt.save_key(Cloud::OpenAi, KEY, Some("https://evil.example/v1")).unwrap_err().code, "unsupported_capability", "fixed endpoints cannot be redirected");
    assert!(rt.save_key(Cloud::Custom, KEY, None).is_err(), "custom needs an endpoint");
    assert_eq!(rt.save_key(Cloud::Custom, KEY, Some("http://llm.example.com/v1")).unwrap_err().code, "permission_denied", "remote http is refused");
    assert!(rt.secrets.get("openai_compatible").unwrap().is_none(), "nothing is stored after a refusal");
    let custom = rt.save_key(Cloud::Custom, KEY, Some("https://llm.example.com/v1/")).unwrap();
    assert_eq!(custom.endpoint.as_deref(), Some("https://llm.example.com/v1"));
    assert!(rt.save_key(Cloud::Custom, KEY, Some("http://127.0.0.1:9000")).is_ok(), "loopback http is fine");
    assert_eq!(rt.describe(Cloud::Custom).endpoint.as_deref(), Some("http://127.0.0.1:9000/v1"));
    assert!(Cloud::parse("openclaw").is_err());
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn automated_cloud_models_and_inference_refuse_external_hosts() {
    let folder = std::env::temp_dir().join(format!("billie-cloud-network-fence-{}", std::process::id()));
    let rt = runtime("https://example.invalid", &folder);
    rt.save_key(Cloud::OpenAi, KEY, None).unwrap();
    assert_eq!(rt.list_models(Cloud::OpenAi).await.unwrap_err().code, "permission_denied");
    let result = rt.test(Cloud::OpenAi, "synthetic").await.unwrap();
    assert_eq!(result.error_code.as_deref(), Some("permission_denied"));
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn cancelling_a_cloud_stream() {
    static REQUESTS: Requests = Requests::new();
    let server = serve(|_| Reply { status: 200, content_type: "text/event-stream", chunks: vec![(0, "data: {\"type\":\"response.output_text.delta\",\"delta\":\"a\"}\n\n".into())], hold: true }).await;
    let folder = dir("cancel");
    let rt = runtime(&server.base, &folder);
    rt.save_key(Cloud::OpenAi, KEY, None).unwrap();
    let registration = REQUESTS.register("cloud-1").unwrap();
    let signal = registration.signal();
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        REQUESTS.cancel("cloud-1");
    });
    let started = Instant::now();
    let error = guarded(never(), Duration::from_secs(30), rt.stream(Cloud::OpenAi, "m", "", &user("x"), signal, Duration::from_secs(30), &|_| {})).await.unwrap_err();
    assert_eq!(error.code, "cancelled");
    assert!(started.elapsed() < Duration::from_secs(5));
    drop(registration);
    assert_eq!(REQUESTS.len(), 0);
    std::fs::remove_dir_all(folder).unwrap();
}

#[test]
fn openai_text_model_filter() {
    for yes in ["gpt-5", "gpt-4.1-mini", "o3", "o4-mini", "chatgpt-4o-latest"] {
        assert!(imp::openai_text_model(yes), "{yes}");
    }
    for no in ["text-embedding-3-large", "whisper-1", "dall-e-3", "gpt-4o-realtime-preview", "omni-moderation-latest", "gpt-image-1", "tts-1"] {
        assert!(!imp::openai_text_model(no), "{no}");
    }
}

#[tokio::test]
async fn config_revisions_bind_consent_to_the_saved_configuration() {
    let server = serve(|_| Reply::sse(&[r#"{"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}"#, "[DONE]"])).await;
    let folder = dir("revision");
    let rt = runtime(&server.base, &folder);
    let empty = rt.describe(Cloud::Custom).config_revision;
    let first = rt.save_key(Cloud::Custom, KEY, Some(&format!("{}/a/v1", server.base))).unwrap();
    assert_eq!(first.endpoint.as_deref(), Some(format!("{}/a/v1", server.base).as_str()), "the normalized saved endpoint is returned");
    assert_eq!(first.config_revision.len(), 32);
    assert!(!first.config_revision.contains(KEY));
    assert_eq!(rt.describe(Cloud::Custom).config_revision, first.config_revision, "stable until something changes");
    let same_again = rt.save_key(Cloud::Custom, KEY, None).unwrap();
    let moved = rt.save_key(Cloud::Custom, KEY, Some(&format!("{}/b/v1", server.base))).unwrap();
    let tested = rt.test(Cloud::Custom, "m").await.unwrap();
    assert_eq!(tested.config_revision, moved.config_revision, "a test does not change the configuration");
    assert!(tested.verified_at.is_some());
    let removed = rt.remove_key(Cloud::Custom).unwrap();
    assert!(removed.verified_at.is_none());
    let all = [&empty, &first.config_revision, &same_again.config_revision, &moved.config_revision, &removed.config_revision];
    for (i, a) in all.iter().enumerate() {
        for b in &all[i + 1..] {
            assert_ne!(a, b);
        }
    }
    // A re-save clears verification as well.
    rt.save_key(Cloud::Custom, KEY, None).unwrap();
    assert!(rt.describe(Cloud::Custom).verified_at.is_none());
    let current = rt.describe(Cloud::Custom).config_revision;
    assert_eq!(crate::local_ai::common::check_revision(Some(&moved.config_revision), &current).unwrap_err().code, "consent_required");
    std::fs::remove_dir_all(folder).unwrap();
}

#[tokio::test]
async fn sensitive_prompts_are_refused_before_any_request() {
    let server = serve(|_| Reply::sse(&[r#"{"type":"response.completed","response":{}}"#])).await;
    let folder = dir("sensitive");
    let rt = runtime(&server.base, &folder);
    for kind in [Cloud::OpenAi, Cloud::Anthropic, Cloud::Gemini] {
        rt.save_key(kind, KEY, None).unwrap();
        for (instructions, text) in [("", "card 4111111111111111"), ("", "my password is hunter2hunter2"), ("Bearer abc.def.ghi", "hello")] {
            let error = rt.stream(kind, "m", instructions, &user(text), never(), Duration::from_secs(5), &|_| {}).await.unwrap_err();
            assert_eq!((error.code, error.detail.as_deref()), ("consent_required", Some(crate::ai_privacy::SENSITIVE_DETAIL)), "{kind:?} {text}");
        }
    }
    assert!(server.recorded().is_empty(), "nothing was sent");
    std::fs::remove_dir_all(folder).unwrap();
}
