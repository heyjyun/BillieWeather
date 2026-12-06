// Shared fake BillieWeather server and probe for the multi-account tests. Synthetic data only.
import { render } from "@testing-library/react";
import { AccountProvider, useAccount } from "../src/hooks/useAccount";
import { I18nProvider } from "../src/i18n";

export const owner = (n: number) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
export interface FakeUser { email: string; nickname: string | null; owner: string }
export const users: Record<string, FakeUser> = {};
export function makeUser(name: string, n: number, nickname: string | null = name): FakeUser {
  return (users[name] = { email: `${name}@example.test`, nickname, owner: owner(n) });
}

export const server = {
  tokens: new Map<string, string>(), // token -> user name
  issued: 0, down: false, calls: [] as { method: string; path: string; token: string | null }[],
  delay: new Map<string, Promise<void>>(), // token -> gate for GET /account
  reset() { this.tokens.clear(); this.issued = 0; this.down = false; this.calls = []; this.delay.clear(); },
  token(name: string) { const token = `bwa_${name}_${++this.issued}_${"x".repeat(30)}`; this.tokens.set(token, name); return token; },
  revoke(token: string) { this.tokens.delete(token); },
  revoked(token: string) { return !this.tokens.has(token); },
};
const json = (user: FakeUser) => ({ email: user.email, nickname: user.nickname, locale: "en", time_zone: null, usage_region: "US", registered_at: null, badges: [], owner_id: user.owner });

export function installFetch() {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (server.down) throw new TypeError("Failed to fetch");
    const path = new URL(String(input)).pathname.replace("/api/client/v1", "");
    const method = init?.method ?? "GET";
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
    const token = auth?.replace("Bearer ", "") ?? null;
    server.calls.push({ method, path, token });
    if (method === "POST" && path === "/session") {
      const body = JSON.parse(String(init?.body));
      const name = String(body.email).split("@")[0];
      if (!users[name] || body.password !== "pw") return new Response(JSON.stringify({ error: "invalid_credentials" }), { status: 401 });
      return new Response(JSON.stringify({ token: server.token(name), expires_at: "2027-01-01T00:00:00Z", account: json(users[name]) }), { status: 201 });
    }
    if (path === "/account" && method === "GET") {
      const gate = token ? server.delay.get(token) : undefined;
      if (gate) await gate;
      const name = token ? server.tokens.get(token) : undefined;
      return name ? new Response(JSON.stringify({ account: json(users[name]) }), { status: 200 }) : new Response("{}", { status: 401 });
    }
    if (method === "DELETE" && path === "/session") { if (token) server.revoke(token); return new Response(null, { status: 204 }); }
    if (path === "/account" && method === "PATCH") { const name = token ? server.tokens.get(token) : undefined; return name ? new Response(JSON.stringify({ account: json(users[name]) }), { status: 200 }) : new Response("{}", { status: 401 }); }
    return new Response(null, { status: 204 });
  });
}

type Ctx = ReturnType<typeof useAccount>;
export const ctx: { current: Ctx } = { current: undefined as unknown as Ctx };
function Probe() {
  ctx.current = useAccount();
  return <p data-testid="probe">{ctx.current.status}|{ctx.current.account?.email ?? "-"}</p>;
}
export const mount = (extra?: React.ReactNode) => render(<I18nProvider initial="en"><AccountProvider><Probe />{extra}</AccountProvider></I18nProvider>);
export const tokensStored = (): { key: string; token: string }[] => JSON.parse(sessionStorage.getItem("billie.tokens") ?? "[]");
export const metaStored = (): { key: string; status: string; email: string }[] => JSON.parse(localStorage.getItem("billie.accounts.v1") ?? "[]");
export const allLocalText = () => JSON.stringify(Object.entries(localStorage));
/** Renders its children once the saved session has been read, like the app's Gate does. */
export function Ready({ children }: { children: React.ReactNode }) {
  return useAccount().status === "loading" ? null : <>{children}</>;
}
