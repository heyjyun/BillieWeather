//! The one error shape every chatgpt_* command returns: {"code": AiErrorCode, "detail"?, "requestId"?}
//! (contract.ts `nativeError`). `detail` is a short provider diagnostic and never holds a credential.
use serde_json::json;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiError {
    pub code: &'static str,
    pub detail: Option<String>,
    pub request_id: Option<String>,
}

impl AiError {
    pub fn new(code: &'static str) -> Self {
        Self { code, detail: None, request_id: None }
    }

    pub fn detail(code: &'static str, detail: impl Into<String>) -> Self {
        let mut detail: String = detail.into();
        if detail.len() > 200 {
            let mut end = 200;
            while !detail.is_char_boundary(end) {
                end -= 1;
            }
            detail.truncate(end);
        }
        Self { code, detail: Some(detail), request_id: None }
    }

    pub fn with_request_id(mut self, request_id: Option<String>) -> Self {
        self.request_id = request_id;
        self
    }

    pub fn to_json(&self) -> String {
        let mut value = json!({ "code": self.code });
        if let Some(detail) = &self.detail {
            value["detail"] = json!(detail);
        }
        if let Some(request_id) = &self.request_id {
            value["requestId"] = json!(request_id);
        }
        value.to_string()
    }
}

impl From<AiError> for String {
    fn from(error: AiError) -> String {
        error.to_json()
    }
}
