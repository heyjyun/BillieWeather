//! Endpoints and timings. `Settings::default()` is OpenAI's published configuration
//! (https://auth.openai.com/.well-known/openid-configuration); tests point every URL at a local mock.
use std::time::Duration;

pub const DYNAMIC_CLIENT_ID: &str = "dynamic_agent_client";
pub const AGENT_NAME_HINT: &str = "BillieWeather";
pub const SCOPES: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
pub const PLAN_USAGE_SCOPE: &str = "chatgpt.tokens.use.direct";
pub const CALLBACK_PATH: &str = "/auth/callback";

#[derive(Clone, Debug)]
pub struct Endpoints {
    pub issuer: String,
    pub authorize: String,
    pub token: String,
    pub revoke: String,
    pub jwks: String,
    /// Base of the plan-usage API (`/models`, `/responses`).
    pub api_base: String,
    /// The `resource` parameter sent on authorize, exchange and refresh.
    pub resource: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            issuer: "https://auth.openai.com".into(),
            authorize: "https://auth.openai.com/api/accounts/authorize".into(),
            token: "https://auth.openai.com/api/accounts/oauth/token".into(),
            revoke: "https://auth.openai.com/api/accounts/oauth/revoke".into(),
            jwks: "https://auth.openai.com/.well-known/jwks.json".into(),
            api_base: "https://api.openai.com/v1".into(),
            resource: "https://api.openai.com/v1".into(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Settings {
    pub endpoints: Endpoints,
    /// How long one sign-in attempt waits for the browser callback.
    pub login_timeout: Duration,
    /// Refresh this long before the access token expires.
    pub refresh_skew: Duration,
    /// Waits between retries of a refresh that failed for a temporary reason (network, 5xx).
    pub refresh_backoff: Vec<Duration>,
    /// Default overall deadline for one streamed answer.
    pub stream_timeout: Duration,
    /// Loopback test rig convenience; production sign-in never performs inference.
    #[cfg(test)]
    pub verify_after_login: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            endpoints: Endpoints::default(),
            login_timeout: Duration::from_secs(5 * 60),
            refresh_skew: Duration::from_secs(5 * 60),
            refresh_backoff: vec![Duration::from_millis(500), Duration::from_secs(2)],
            stream_timeout: Duration::from_secs(120),
            #[cfg(test)]
            verify_after_login: false,
        }
    }
}
