// Keep the deadline active while the response body is being read, including on older WebViews.
import contract from "../../../../packages/design-tokens/src/interaction.json";

export class DeadlineExceeded extends Error {}

export async function withDeadline<T>(action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), contract.timeoutMs);
  try { return await action(controller.signal); }
  catch (error) {
    if (controller.signal.aborted) throw new DeadlineExceeded();
    throw error;
  } finally { clearTimeout(timer); }
}
