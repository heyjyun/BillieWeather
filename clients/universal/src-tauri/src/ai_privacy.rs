//! Refuses developer-AI prompts that carry account numbers or credentials before they leave the Mac.
//! Mirrors Rails `Finance::ProviderPrivacy` (app/services/finance/provider_privacy.rb): the same two
//! patterns, with Ruby's ASCII `\d`/`\w`/`\s`/`\b` spelled out and the digit lookarounds written as
//! explicit non-digit (or edge) guards. Used by src/chatgpt, src/cloud_api and src/local_ai; a match is
//! reported as {"code":"consent_required","detail":"sensitive_content"}.
use regex::Regex;
use std::sync::OnceLock;

/// The detail string callers return with `consent_required`.
pub const SENSITIVE_DETAIL: &str = "sensitive_content";

/// 13 to 19 digits, optionally separated by single spaces or hyphens, not part of a longer number.
const NUMBER: &str = r"(?:^|[^0-9])(?:[0-9][\x20-]?){12,18}[0-9](?:[^0-9]|$)";

// %S = Ruby \s, %N = Ruby \S, %W = Ruby \w, %B = Ruby \b (all ASCII; Rust's are Unicode-aware).
const CREDENTIAL: &str = r"(?ix)
    -----BEGIN %S [A-Z%S]* PRIVATE %S KEY----- |
    %B secret %S* (?: is %B | [=:：] ) %S* %N+ |
    %B Bearer %S+ [%W.\-]+ |
    %B (?: sk-[a-z0-9_-]{12,} | gh[pousr]_[a-z0-9]{16,} | AKIA[A-Z0-9]{16} | AIza[A-Za-z0-9_-]{30,} ) %B |
    %B eyJ [%W-]+ \. [%W-]+ \. [%W-]+ %B |
    %B [%W.+-]+ :// [^%S/]+ : [^%S/]+ @ |
    (?: password | passcode | api[_%S-]?key | access[_%S-]?token | client[_%S-]?secret | cvv | cvc | one.time.code
        | 密码 | 密碼 | パスワード | 비밀번호 | contraseña )
    %S* (?: is %B | es %B | [=:：] | 为 | 為 | %S ) %S* %N+
";

fn credential_source() -> String {
    const SPACE: &str = r"\t\n\x0B\x0C\r\x20";
    CREDENTIAL
        .replace("[A-Z%S]", &format!("[A-Z{SPACE}]"))
        .replace("[_%S-]", &format!("[_{SPACE}-]"))
        .replace("[^%S/]", &format!("[^{SPACE}/]"))
        .replace("%W", "A-Za-z0-9_")
        .replace("%N", &format!("[^{SPACE}]"))
        .replace("%S", &format!("[{SPACE}]"))
        .replace("%B", r"(?-u:\b)")
}

fn patterns() -> &'static (Regex, Regex) {
    static PATTERNS: OnceLock<(Regex, Regex)> = OnceLock::new();
    PATTERNS.get_or_init(|| (Regex::new(NUMBER).expect("number pattern"), Regex::new(&credential_source()).expect("credential pattern")))
}

/// True when `text` looks like it contains an account/card number or a credential.
pub fn sensitive(text: &str) -> bool {
    let (number, credential) = patterns();
    number.is_match(text) || credential.is_match(text)
}

#[cfg(test)]
mod tests {
    use super::sensitive;

    #[test]
    fn account_numbers_are_sensitive() {
        for text in ["card 4111111111111111 please", "4111 1111 1111 1111", "4111-1111-1111-1111", "IBAN-ish 1234567890123", "x1234567890123456789y"] {
            assert!(sensitive(text), "{text}");
        }
        for text in ["123456789012", "spent 1,234.56 on 2026-11-30", "a 20-digit run 12345678901234567890", "phone 555 123 4567", "12  345678901"] {
            assert!(!sensitive(text), "{text}");
        }
    }

    #[test]
    fn credentials_are_sensitive() {
        for text in [
            "-----BEGIN RSA PRIVATE KEY-----",
            "-----begin private key-----",
            "the secret is hunter2",
            "secret: abc",
            "Authorization: Bearer abc.def-123",
            // Split so the repository credential scan (test/privacy.test.ts) never sees a literal key or URL.
            concat!("key sk", "-abcdefghijklmnop"),
            "ghp_abcdefghijklmnop1234",
            "AKIAABCDEFGHIJKLMNOP",
            "token eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl",
            concat!("postgres", "://user:pass@host/db"),
            "password: hunter2",
            "My Password is hunter2",
            "api key = abc",
            "API_KEY=abc",
            "access-token xyz",
            "client secret: s3",
            "cvv 123",
            "one time code 445566",
            "密码：abc123",
            "パスワード abc",
            "비밀번호 1234",
            "la contraseña es gato",
        ] {
            assert!(sensitive(text), "{text}");
        }
        for text in ["How much did I spend on groceries last month?", "Connection check. Reply with the single word: ready", "reset passwords", "secretary", "the bearer", "https://example.com/path"] {
            assert!(!sensitive(text), "{text}");
        }
    }
}
