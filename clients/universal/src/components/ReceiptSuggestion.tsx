import { aiCategoryPaths, cleanForAi, matchAiCategory, type CategoryTree } from "@billie/finance-core";
import { useEffect, useRef, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { interpolate, useI18n } from "../i18n";
import { receiptSuggestionCopy } from "../i18n/receiptSuggestion";
import { previewClassification, runClassification, type RoutePreview } from "../services/featureClassification";

export function ReceiptSuggestion({ merchant, direction, tree, choose }: {
  merchant: string; direction: "purchase" | "refund"; tree: CategoryTree; choose: (category: string) => void;
}) {
  const { account, getToken } = useAccount();
  const copy = receiptSuggestionCopy[useI18n().locale];
  const owner = account?.ownerId ?? (account?.email ? `email:${account.email.trim().toLowerCase()}` : null);
  const text = cleanForAi(merchant);
  const [preview, setPreview] = useState<RoutePreview | null>(null);
  const [result, setResult] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const categories = aiCategoryPaths(tree);
  const categoriesKey = JSON.stringify(categories);
  useEffect(() => {
    setPreview(null); setResult(""); setProblem(""); setBusy(false);
    return () => { request.current?.abort(); request.current = null; };
  }, [owner, text, direction, categoriesKey]);
  async function run() {
    const token = getToken();
    if (!token || !text || request.current) return;
    const controller = new AbortController();
    request.current = controller; setBusy(true); setProblem("");
    try {
      if (!preview) {
        const next = await previewClassification(owner, "document");
        if (!controller.signal.aborted) setPreview(next);
      } else {
        const items = [{ key: "1", text, direction: direction === "refund" ? "in" as const : "out" as const }];
        const response = await runClassification(owner, "document", preview, token, items, categories, controller.signal);
        if (controller.signal.aborted) return;
        const match = response.find(row => row.key === "1");
        const suggestion = match && matchAiCategory(tree, match.category);
        if (suggestion) setResult(suggestion);
        else setProblem(copy.noMatch);
        setPreview(null);
      }
    } catch {
      if (!controller.signal.aborted) { setProblem(copy.failed); setPreview(null); }
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }
  if (!text || !getToken?.()) return null;
  return <div>
    {preview && <p>{interpolate(copy.send, { text, direction: copy.direction[direction === "refund" ? "in" : "out"], route: preview.label })}</p>}
    {preview && <details><summary>{copy.choices}</summary>{categories.join(", ")}</details>}
    {result ? <button type="button" className="bw-link-button" onClick={() => { choose(result); setResult(""); }}>{interpolate(copy.use, { category: result })}</button> :
      <button type="button" className="bw-link-button" disabled={busy} onClick={() => void run()}>{preview ? copy.confirm : copy.preview}</button>}
    {preview && <button type="button" className="bw-link-button" disabled={busy} onClick={() => setPreview(null)}>{copy.cancel}</button>}
    {problem && <p role="status">{problem}</p>}
  </div>;
}
