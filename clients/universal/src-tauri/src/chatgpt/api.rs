//! The plan-usage API: model discovery (`GET /models`) and streamed Responses (`POST /responses`),
//! with the provider's error codes mapped to the contract's AiErrorCode.
use super::error::AiError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub display_name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Message {
    pub role: String,
    pub content: String,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<i64>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamResult {
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

/// Provider error code (and/or HTTP status) → contract AiErrorCode.
pub fn map_error(status: Option<u16>, code: Option<&str>) -> &'static str {
    match code.unwrap_or("") {
        "subscription_sharing_user_not_eligible" => "not_eligible",
        "subscription_sharing_usage_limit_exceeded" => "usage_limit",
        "subscription_sharing_usage_unavailable" | "subscription_sharing_user_unavailable" => "provider_unavailable",
        "subscription_sharing_unsupported_capability" | "subscription_sharing_route_not_supported" => "unsupported_capability",
        "subscription_sharing_invalid_user" => "reauthorization_required",
        "chatpass_v2_scope_not_authorized" | "chatpass_v2_invalid_authorization_context" => "permission_denied",
        _ => match status {
            Some(401) => "reauthorization_required",
            Some(403) => "permission_denied",
            Some(429) => "usage_limit",
            Some(s) if s >= 500 => "provider_unavailable",
            _ => "unknown",
        },
    }
}

/// An error from a non-2xx response body: `{"error":{"code","message","param"}}` or `{"detail":"…"}`.
pub fn http_error(status: u16, body: &[u8], request_id: Option<String>) -> AiError {
    let value: Value = serde_json::from_slice(body).unwrap_or_default();
    let code = value["error"]["code"].as_str().or_else(|| value["code"].as_str());
    let mapped = map_error(Some(status), code);
    let mut detail = code.map(str::to_owned).unwrap_or_else(|| format!("HTTP {status}"));
    if let Some(param) = value["error"]["param"].as_str() {
        detail.push_str(&format!(" (param {param})"));
    }
    if let Some(text) = value["detail"].as_str().or_else(|| value["error"]["message"].as_str()) {
        detail.push_str(": ");
        detail.push_str(text);
    }
    AiError::detail(mapped, detail).with_request_id(request_id)
}

pub fn request_id(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers.get("x-request-id").and_then(|v| v.to_str().ok()).map(str::to_owned)
}

/// Entries with visibility == "list", in server order.
pub fn parse_models(body: &Value) -> Vec<Model> {
    body["models"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter(|m| m["visibility"] == "list")
                .filter_map(|m| {
                    let slug = m["slug"].as_str()?;
                    Some(Model { id: slug.into(), display_name: m["display_name"].as_str().unwrap_or(slug).into() })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The Responses body. Only documented fields: no temperature, max_output_tokens, metadata, …
pub fn responses_body(model: &str, instructions: &str, input: &[Message]) -> Value {
    json!({
        "model": model,
        "instructions": instructions,
        "input": input.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect::<Vec<_>>(),
        "store": false,
        "stream": true,
    })
}

/// What one SSE event means.
#[derive(Debug, PartialEq)]
pub enum Event {
    Delta(String),
    Completed(Option<Usage>),
    Failed(AiError),
    Ignored,
}

pub fn interpret(event_name: Option<&str>, data: &str) -> Event {
    let Ok(value) = serde_json::from_str::<Value>(data) else { return Event::Ignored };
    let kind = value["type"].as_str().or(event_name).unwrap_or("");
    match kind {
        "response.output_text.delta" => Event::Delta(value["delta"].as_str().unwrap_or("").to_string()),
        "response.completed" => {
            let usage = &value["response"]["usage"];
            Event::Completed(usage.is_object().then(|| Usage { input_tokens: usage["input_tokens"].as_i64(), output_tokens: usage["output_tokens"].as_i64() }))
        }
        "response.failed" => {
            let error = &value["response"]["error"];
            let code = error["code"].as_str();
            let mut detail = code.unwrap_or("response.failed").to_string();
            if let Some(param) = error["param"].as_str() {
                detail.push_str(&format!(" (param {param})"));
            }
            if let Some(message) = error["message"].as_str() {
                detail.push_str(": ");
                detail.push_str(message);
            }
            let mapped = match map_error(None, code) {
                "unknown" => "provider_unavailable",
                other => other,
            };
            Event::Failed(AiError::detail(mapped, detail))
        }
        "response.incomplete" => {
            let reason = value["response"]["incomplete_details"]["reason"].as_str().unwrap_or("response.incomplete");
            Event::Failed(AiError::detail("incomplete", reason.to_string()))
        }
        "error" => {
            let code = value["code"].as_str().or_else(|| value["error"]["code"].as_str());
            let message = value["message"].as_str().or_else(|| value["error"]["message"].as_str()).unwrap_or("");
            let mapped = match map_error(None, code) {
                "unknown" => "provider_unavailable",
                other => other,
            };
            Event::Failed(AiError::detail(mapped, format!("{}: {message}", code.unwrap_or("error"))))
        }
        _ => Event::Ignored,
    }
}

/// Incremental SSE parser (text/event-stream): feed bytes, get complete events.
#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
}

impl SseParser {
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<(Option<String>, String)> {
        self.buffer.extend_from_slice(bytes);
        // CRLF line endings become LF (a CR at the end waits for the next chunk's LF).
        if self.buffer.windows(2).any(|w| w == b"\r\n") {
            let mut normalized = Vec::with_capacity(self.buffer.len());
            let mut i = 0;
            while i < self.buffer.len() {
                if self.buffer[i] == b'\r' && self.buffer.get(i + 1) == Some(&b'\n') {
                    i += 1;
                    continue;
                }
                normalized.push(self.buffer[i]);
                i += 1;
            }
            self.buffer = normalized;
        }
        let mut events = Vec::new();
        loop {
            let Some(end) = self.buffer.windows(2).position(|w| w == b"\n\n") else { break };
            let len = 2;
            let block = String::from_utf8_lossy(&self.buffer[..end]).into_owned();
            self.buffer.drain(..end + len);
            let mut name = None;
            let mut data = Vec::new();
            for line in block.lines() {
                if let Some(value) = line.strip_prefix("data:") {
                    data.push(value.strip_prefix(' ').unwrap_or(value).to_string());
                } else if let Some(value) = line.strip_prefix("event:") {
                    name = Some(value.trim().to_string());
                }
            }
            if !data.is_empty() {
                events.push((name, data.join("\n")));
            }
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_every_documented_code() {
        assert_eq!(map_error(Some(403), Some("subscription_sharing_user_not_eligible")), "not_eligible");
        assert_eq!(map_error(Some(429), Some("subscription_sharing_usage_limit_exceeded")), "usage_limit");
        assert_eq!(map_error(Some(503), Some("subscription_sharing_usage_unavailable")), "provider_unavailable");
        assert_eq!(map_error(Some(503), Some("subscription_sharing_user_unavailable")), "provider_unavailable");
        assert_eq!(map_error(Some(400), Some("subscription_sharing_unsupported_capability")), "unsupported_capability");
        assert_eq!(map_error(Some(403), Some("subscription_sharing_route_not_supported")), "unsupported_capability");
        assert_eq!(map_error(Some(401), Some("subscription_sharing_invalid_user")), "reauthorization_required");
        assert_eq!(map_error(Some(403), Some("chatpass_v2_scope_not_authorized")), "permission_denied");
        assert_eq!(map_error(Some(403), Some("chatpass_v2_invalid_authorization_context")), "permission_denied");
        assert_eq!(map_error(Some(401), None), "reauthorization_required");
        assert_eq!(map_error(Some(403), None), "permission_denied");
        assert_eq!(map_error(Some(503), None), "provider_unavailable");
        let detail = http_error(403, br#"{"detail":"region"}"#, Some("req_1".into()));
        assert_eq!((detail.code, detail.request_id.as_deref()), ("permission_denied", Some("req_1")));
    }

    #[test]
    fn parses_split_sse_events() {
        let mut parser = SseParser::default();
        assert!(parser.feed(b"event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",").is_empty());
        let events = parser.feed(b"\"delta\":\"Hi\"}\r\n\r\n: comment\n\ndata: {\"type\":\"response.completed\",\"response\":{}}\n\n");
        assert_eq!(events.len(), 2);
        assert_eq!(interpret(events[0].0.as_deref(), &events[0].1), Event::Delta("Hi".into()));
        assert_eq!(interpret(None, &events[1].1), Event::Completed(None));
    }

    #[test]
    fn the_body_has_only_documented_fields() {
        let body = responses_body("m", "Be brief.", &[Message { role: "user".into(), content: "x".into() }]);
        let mut keys: Vec<&String> = body.as_object().unwrap().keys().collect();
        keys.sort();
        assert_eq!(keys, ["input", "instructions", "model", "store", "stream"]);
        assert_eq!((body["store"].clone(), body["stream"].clone()), (json!(false), json!(true)));
    }
}
