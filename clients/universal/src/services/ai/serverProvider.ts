// BillieWeather AI (managed, on the server) as an `AiProvider`, for the Built-in card of the Dev app's
// AI Connections page. AI Insight's server route itself stays in AskBilliePanel, unchanged, and is the
// only code that sends a question to the website ledger (test/privacy.test.ts): this provider answers only
// through an `ask` function its caller passes in. The server applies its own permissions, routing and
// limits, and never hands a credential out.
import { AiProviderError, type AiMessage, type AiProvider, type AiProviderStatus, type AiStreamRequest } from "./contract";
import { fetchAiStatus } from "../aiStatus";

export type ServerAsk = (token: string, routeKey: string, messages: AiMessage[], signal: AbortSignal) => Promise<{ answer: string; tokens?: number }>;

export function serverProvider(getToken: () => string | null | undefined, load: typeof fetchAiStatus = fetchAiStatus, ask?: ServerAsk): AiProvider {
  const status = async (signal?: AbortSignal): Promise<AiProviderStatus> => {
    const token = getToken();
    if (!token) return { id: "billieweather", state: "unavailable_here", errorCode: "network" };
    const result = await load(token, undefined, signal);
    if (!result) return { id: "billieweather", state: "failed", errorCode: "provider_unavailable" };
    return { id: "billieweather", state: result.managed.configured && result.conversation ? "connected" : "not_connected", detail: result.managed.plan_name };
  };
  return {
    id: "billieweather", kind: "builtin", section: "builtin", destination: "billieweather",
    runtime: () => "server",
    status: () => status(),
    listModels: async () => [],
    test: async () => status(),
    async stream(request: AiStreamRequest) {
      if (!ask) throw new AiProviderError("unsupported_capability");
      const token = getToken();
      if (!token) throw new AiProviderError("network");
      const result = await load(token, undefined, request.signal);
      if (!result?.conversation) throw new AiProviderError("provider_unavailable");
      try {
        const answer = await ask(token, result.conversation.route_key, request.input, request.signal ?? new AbortController().signal);
        request.onDelta?.(answer.answer);
        return { text: answer.answer, usage: answer.tokens !== undefined ? { outputTokens: answer.tokens } : undefined };
      } catch (error) {
        if (request.signal?.aborted) throw new AiProviderError("cancelled");
        throw new AiProviderError(error instanceof Error && error.message === "route_changed" ? "consent_required" : "provider_unavailable");
      }
    },
  };
}
