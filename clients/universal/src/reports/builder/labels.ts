// Display labels for Builder/My Reports objects, from builder/messages.ts.
import type { studio } from "@billie/reporting";
import type { ResolveOutcome } from "../backend";
import { fill, type BuilderMessages } from "./messages";

export function blockLabel(block: studio.Block, m: BuilderMessages): string {
  if (block.title?.trim()) return block.title.trim();
  if (block.type === "heading" && block.text.trim()) return block.text.trim();
  if (block.type === "section") return m.sections[block.section] ?? m.blocks.section;
  if (block.type === "chart") return `${m.blocks.chart}: ${block.query.metrics.map((id) => m.metrics[id]).join(", ")}`;
  return m.blocks[block.type] ?? block.type;
}

export function reasonText(code: string, m: BuilderMessages): string {
  return m.reasons[code] ?? code.replace(/_/g, " ");
}

/** A resolver/AI explanation: a known reason code, or the key made readable with its parameters. */
export function explanationText(explanation: ResolveOutcome["explanation"], m: BuilderMessages): string {
  if (m.reasons[explanation.key]) return fill(m.reasons[explanation.key], explanation.params);
  const params = Object.values(explanation.params ?? {}).map(String);
  const words = explanation.key.split(".").pop()!.replace(/_/g, " ");
  return params.length ? `${words}: ${params.join(", ")}` : words;
}

export function issueText(issue: studio.Issue, m: BuilderMessages): string {
  return m.reasons[issue.code] ? reasonText(issue.code, m) : fill(m.ui.issue, { code: issue.code.replace(/_/g, " "), path: issue.path });
}
