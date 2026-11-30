// Text the device AI route refuses to send: account-number-like digit runs and credential-like text.
// A port of Rails Finance::ProviderPrivacy.sensitive? (app/services/finance/provider_privacy.rb), which
// guards the server route; test/aiSensitive.test.ts replays the same cases. The native layer checks
// again and answers consent_required / sensitive_content. Written without look-behind so older WebKit
// parses it.

// 13–19 digits, optionally separated by single spaces or hyphens, not part of a longer digit run.
const NUMBER = /(?:^|\D)(?:\d[ -]?){12,18}\d(?!\d)/;

const CREDENTIAL = new RegExp([
  String.raw`-----BEGIN\s[A-Z\s]*PRIVATE\sKEY-----`,
  String.raw`\bsecret\s*(?:is\b|[=:：])\s*\S+`,
  String.raw`\bBearer\s+[\w.\-]+`,
  String.raw`\b(?:sk-[a-z0-9_-]{12,}|gh[pousr]_[a-z0-9]{16,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,})\b`,
  String.raw`\beyJ[\w-]+\.[\w-]+\.[\w-]+\b`,
  String.raw`\b[\w.+-]+:\/\/[^\s/]+:[^\s/]+@`,
  String.raw`(?:password|passcode|api[_\s-]?key|access[_\s-]?token|client[_\s-]?secret|cvv|cvc|one.time.code|密码|密碼|パスワード|비밀번호|contraseña)\s*(?:is\b|es\b|[=:：]|为|為|\s)\s*\S+`,
].join("|"), "i");

/** Whether `text` looks like it contains an account number or a credential. */
export function sensitive(text: string): boolean {
  return NUMBER.test(text) || CREDENTIAL.test(text);
}

/** The native detail (and the client's) for a refused message. */
export const SENSITIVE_CONTENT = "sensitive_content";
