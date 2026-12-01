import { afterEach, describe, expect, it, vi } from "vitest";
import { clientPlatform, signIn } from "../src/services/account";

// The desktop app tells the server its operating system for the sign-in history, because some app requests reach
// the server without a User-Agent (docs/operations/LOGIN_HISTORY.md). Only a coarse label is sent.
describe("client platform header", () => {
  afterEach(() => vi.restoreAllMocks());

  it("maps the web view's platform to a coarse label", () => {
    expect(clientPlatform({ platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)" })).toBe("macos");
    expect(clientPlatform({ platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0" })).toBe("windows");
    expect(clientPlatform({ platform: "Linux x86_64", userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe("linux");
    expect(clientPlatform({ platform: "MacIntel", userAgent: "" })).toBe("macos");
    expect(clientPlatform({ platform: "", userAgent: "" })).toBe("unknown");
    expect(clientPlatform({})).toBe("unknown");
  });

  it("sends the label, never the User-Agent string, on sign-in", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ token: "t", expires_at: "2026-12-31T00:00:00Z", account: { email: "a@example.com" } }), { status: 201, headers: { "Content-Type": "application/json" } }));
    await signIn("a@example.com", "secret");
    const headers = fetch.mock.calls[0][1]!.headers as Record<string, string>;
    expect(headers["X-Billie-Client-Platform"]).toBe(clientPlatform());
    expect(["macos", "windows", "linux", "ios", "android", "unknown"]).toContain(headers["X-Billie-Client-Platform"]);
    expect(Object.keys(headers).map((h) => h.toLowerCase())).not.toContain("user-agent");
  });
});
