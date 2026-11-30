// The device route's sensitive-content check (services/ai/sensitive.ts), a port of Rails
// Finance::ProviderPrivacy.sensitive?. Synthetic values only.
import { describe, expect, it } from "vitest";
import { sensitive } from "../src/services/ai/sensitive";

describe("sensitive content", () => {
  it.each([
    "my card is 4111 1111 1111 1111",
    "account 4111-1111-1111-1111 please",
    "IBAN digits 1234567890123",
    "1234567890123456789",
    "-----BEGIN RSA PRIVATE KEY-----",
    "the secret is hunter2",
    "secret: abc",
    "Authorization: Bearer abc.def-123",
    "sk-abcdefghijklmnop",
    "ghp_abcdefghijklmnop1234",
    "AKIAABCDEFGHIJKLMNOP",
    "eyJhbGciOi.eyJzdWIiOi.signature",
    "https://user:pass@example.test/path",
    "password is opensesame",
    "Password: x",
    "api key 123abc",
    "API_KEY=synthetic",
    "access token abc",
    "client secret: zzz",
    "cvv 123",
    "one-time code 123456",
    "What is a password manager?", // as on the server: "password" followed by a word
    "密码：abc", "密碼 abc", "パスワード：abc", "비밀번호: abc", "contraseña es abc",
  ])("refuses %s", (text) => expect(sensitive(text)).toBe(true));

  it.each([
    "How much did I spend on groceries in November?",
    "Compare 2026-10 and 2026-11",
    "I earned 3,000.00 USD and spent 1,234.56",
    "Card ending 1234",
    "123456789012", // 12 digits: below the account-number length
    "12345678901234567890", // 20 digits: part of a longer run
    "Is my secret santa budget fine?",
  ])("allows %s", (text) => expect(sensitive(text)).toBe(false));
});
