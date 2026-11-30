import { DEVELOPER_AI } from "./ai/contract";
import { requestAiCategories, type AiItem } from "./aiCategorize";

export type ClassificationTask = "classification" | "document" | "rules";
export type RoutePreview = { label: string; revision: string };
const managed: RoutePreview = { label: "BillieWeather-managed AI", revision: '"managed"' };

/** Capture the destination before consent, then pin it when sending the minimized request. */
export async function previewClassification(owner: string | null, task: ClassificationTask) {
  if (DEVELOPER_AI) return (await import("./ai/featureTasks")).previewRoute(owner, task);
  return managed;
}

export async function runClassification(owner: string | null, task: ClassificationTask, preview: RoutePreview,
  token: string, items: readonly AiItem[], categories: readonly string[], signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("Cancelled", "AbortError");
  if (DEVELOPER_AI) return (await import("./ai/featureTasks")).classifyFeature(owner, task, preview.revision, token, items, categories, signal);
  return requestAiCategories(token, items, categories, signal);
}
