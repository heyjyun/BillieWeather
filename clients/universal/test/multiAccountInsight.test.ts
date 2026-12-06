// A late answer for account A must never be returned to account B.
import { fetchInsightSuggestion, resetInsightSuggestionCache } from "../src/services/insightSuggestion";

const reply = (text: string) => new Response(JSON.stringify({ suggestion: text }), { status: 200 });

describe("insight suggestion pending request", () => {
  beforeEach(resetInsightSuggestionCache);

  it("is keyed by token: a request in flight for A is not handed to B", async () => {
    let releaseA!: () => void;
    const gate = new Promise<void>((resolve) => { releaseA = resolve; });
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const token = (init?.headers as Record<string, string>).Authorization.replace("Bearer ", "");
      if (token === "token-a") { await gate; return reply("for A"); }
      return reply("for B");
    }) as unknown as typeof fetch;
    const a = fetchInsightSuggestion("token-a", fetcher);
    const b = await fetchInsightSuggestion("token-b", fetcher);
    expect(b).toBe("for B");
    releaseA();
    expect(await a).toBe("for A");
    // B's cache is not replaced by A's late result.
    expect(await fetchInsightSuggestion("token-b", fetcher)).toBe("for B");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("still shares one request for the same token", async () => {
    const fetcher = vi.fn(async () => reply("same")) as unknown as typeof fetch;
    const [x, y] = await Promise.all([fetchInsightSuggestion("t", fetcher), fetchInsightSuggestion("t", fetcher)]);
    expect([x, y]).toEqual(["same", "same"]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
