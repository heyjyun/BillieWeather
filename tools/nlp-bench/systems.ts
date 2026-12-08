// Systems under evaluation besides the baseline (run.ts).
import { Categorizer } from "../../packages/finance-core/src/categorizer";
import { inferKind, kindForCategorized } from "../../packages/finance-core/src/ledger/domain";
import { sharedNlp, type Classification } from "../../packages/finance-core/src/nlp";
import { ENTITIES, NAMES_OF } from "../../packages/finance-core/src/nlp/lexicon";
import type { BenchCase, Prediction } from "./metrics";
import type { System } from "./run";

const merchantNames = (result: Classification): string[] => {
  if (!result.merchant?.known) return [];
  const names = [result.merchant.name, result.evidence.find((item) => item.layer === "merchant")?.text ?? ""];
  // One business under several names ("Amazon Web Services", "aws"): any of its lexicon names answers the label.
  const entity = result.merchant.id ? ENTITIES.get(result.merchant.id) : undefined;
  if (entity && !entity.group) names.push(...(NAMES_OF.get(entity.id) ?? []));
  // A service counts as its company too ("uber eats" answers "uber"), not the other way round.
  for (let id = result.merchant.parent; id; id = ENTITIES.get(id)?.parent ?? null) names.push(ENTITIES.get(id)?.name ?? "");
  return names.filter(Boolean);
};

const kindOf = (item: BenchCase, key: string | null) => {
  const root = key?.split(".")[0] ?? null;
  return kindForCategorized({
    amountMinor: item.amountMinor, accountType: item.accountType as never, description: item.description,
    category: key ?? "Uncategorized", categoryKind: root === null ? null : root === "transfers" ? "transfer" : root === "income" ? "income" : "expense",
  });
};

/** The engine alone: what it would file on its own evidence, no legacy keyword lists. */
function v2(item: BenchCase): Prediction {
  const result = sharedNlp().classify({ description: item.description, amountMinor: item.amountMinor, accountType: item.accountType as never });
  return { key: result.key, candidates: [result.suggestion, ...result.candidates].filter((key): key is string => !!key), confidence: result.score, merchantNames: merchantNames(result), kind: kindOf(item, result.key) };
}

const legacy = new Categorizer();

/** The shipped arrangement: finance-core Categorizer with the engine inside (categorizer.ts explain). */
function hybrid(item: BenchCase): Prediction {
  const explained = legacy.explain(item.description, item.amountMinor, item.accountType as never);
  const result = explained.nlp ?? sharedNlp().classify({ description: item.description, amountMinor: item.amountMinor, accountType: item.accountType as never });
  return {
    key: explained.key, candidates: [explained.key, result.suggestion, ...result.candidates].filter((key): key is string => !!key),
    confidence: explained.key === null ? 0 : explained.reason === "nlp" ? result.score : 0.7,
    merchantNames: merchantNames(result), kind: kindOf(item, explained.key),
  };
}

export const systems: System[] = [
  { name: "v2-engine", describe: "NLP engine alone (no legacy keyword lists), files at or above the apply threshold", classify: v2 },
  { name: "v2", describe: "Categorizer with the NLP engine inside (what ships)", classify: hybrid },
];
void inferKind;
