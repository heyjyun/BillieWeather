//! ID token validation: RS256 signature against the issuer's JWKS, then iss, aud (== the issued
//! client_id), exp and nonce. Identity is `sub`; email is only a label (not unique).
use super::crypto::b64url_decode;
use super::error::AiError;
use aws_lc_rs::signature::{RsaPublicKeyComponents, RSA_PKCS1_2048_8192_SHA256};
use serde_json::Value;

/// Clock skew allowed on `exp`.
const LEEWAY_SECS: i64 = 60;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub sub: String,
    pub email: Option<String>,
    pub name: Option<String>,
}

impl Identity {
    pub fn label(&self) -> String {
        self.email.clone().or_else(|| self.name.clone()).unwrap_or_else(|| "ChatGPT account".into())
    }
}

fn invalid(what: &str) -> AiError {
    AiError::detail("invalid_response", format!("ID token rejected: {what}"))
}

/// `nonce` is None only for ID tokens returned by a refresh, which carry no attempt nonce.
pub fn validate(token: &str, jwks: &Value, issuer: &str, client_id: &str, nonce: Option<&str>, now: i64) -> Result<Identity, AiError> {
    let mut parts = token.split('.');
    let (Some(h), Some(p), Some(s), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err(invalid("malformed"));
    };
    let header: Value = b64url_decode(h).and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(|| invalid("malformed header"))?;
    if header["alg"] != "RS256" {
        return Err(invalid("algorithm"));
    }
    let signature = b64url_decode(s).ok_or_else(|| invalid("malformed signature"))?;
    let keys: Vec<&Value> = jwks["keys"].as_array().map(|k| k.iter().filter(|k| k["kty"] == "RSA").collect()).unwrap_or_default();
    let key = match header["kid"].as_str() {
        Some(kid) => keys.iter().find(|k| k["kid"] == kid),
        None if keys.len() == 1 => keys.first(),
        None => None,
    }
    .ok_or_else(|| invalid("unknown signing key"))?;
    let n = key["n"].as_str().and_then(b64url_decode).ok_or_else(|| invalid("signing key"))?;
    let e = key["e"].as_str().and_then(b64url_decode).ok_or_else(|| invalid("signing key"))?;
    let signed = &token[..h.len() + 1 + p.len()];
    RsaPublicKeyComponents { n: &n, e: &e }
        .verify(&RSA_PKCS1_2048_8192_SHA256, signed.as_bytes(), &signature)
        .map_err(|_| invalid("signature"))?;

    let claims: Value = b64url_decode(p).and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(|| invalid("malformed claims"))?;
    if claims["iss"] != issuer {
        return Err(invalid("issuer"));
    }
    let audience_ok = match &claims["aud"] {
        Value::String(aud) => aud == client_id,
        Value::Array(list) => list.iter().any(|a| a == client_id),
        _ => false,
    };
    if !audience_ok {
        return Err(invalid("audience"));
    }
    match claims["exp"].as_i64() {
        Some(exp) if exp + LEEWAY_SECS > now => {}
        _ => return Err(invalid("expired")),
    }
    if let Some(expected) = nonce {
        if claims["nonce"].as_str() != Some(expected) {
            return Err(AiError::new("nonce_mismatch"));
        }
    }
    let sub = claims["sub"].as_str().filter(|s| !s.is_empty()).ok_or_else(|| invalid("subject"))?;
    Ok(Identity {
        sub: sub.to_string(),
        email: claims["email"].as_str().map(str::to_owned),
        name: claims["name"].as_str().map(str::to_owned),
    })
}
