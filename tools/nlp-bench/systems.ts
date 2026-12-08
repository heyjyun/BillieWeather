// Systems under evaluation besides the baseline (run.ts).
import { Categorizer } from "../../packages/finance-core/src/categorizer";
import { inferKind, kindForCategorized } from "../../packages/finance-core/src/ledger/domain";
import { sharedNlp, type Classification } from "../../packages/finance-core/src/nlp";
import { ENTITIES, NAMES_OF } from "../../packages/finance-core/src/nlp/lexicon";
import type { BenchCase, Prediction } from "./metrics";
import type { System } from "./run";
import { runL4, type Base, type L4Trace, type MockKind } from "./l4sim";
import type { Reading } from "./l4";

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
function hybridDetail(item: BenchCase): Base {
  const explained = legacy.explain(item.description, item.amountMinor, item.accountType as never);
  const result = explained.nlp ?? sharedNlp().classify({ description: item.description, amountMinor: item.amountMinor, accountType: item.accountType as never });
  return {
    prediction: {
      key: explained.key, candidates: [explained.key, result.suggestion, ...result.candidates].filter((key): key is string => !!key),
      confidence: explained.key === null ? 0 : explained.reason === "nlp" ? result.score : 0.7,
      merchantNames: merchantNames(result), kind: kindOf(item, explained.key),
    },
    reading: result as unknown as Reading, category: explained.key,
  };
}
const hybrid = (item: BenchCase): Prediction => hybridDetail(item).prediction;

// L4 with a MOCKED model (l4sim.ts): when the hybrid abstains and the escalation policy sends the line, a mock answers.
const argValue = (name: string, fallback: number) => { const at = process.argv.indexOf(name); return at >= 0 ? Number(process.argv[at + 1]) : fallback; };
const l4Options = { answerRate: argValue("--l4-answer-rate", 0.6), errorRate: argValue("--l4-error-rate", 0.1) };

function l4System(kind: MockKind, describe: string): System {
  const cache = new Map<string, { trace: L4Trace; prediction: Prediction }>();
  const run = (item: BenchCase) => {
    const hit = cache.get(item.id);
    if (hit) return hit;
    const base = hybridDetail(item);
    const trace = runL4(kind, item, base, l4Options);
    const prediction = trace.accepted ? { ...base.prediction, key: trace.accepted, candidates: [trace.accepted, ...(base.prediction.candidates ?? [])], confidence: 0.7, kind: kindOf(item, trace.accepted) } : base.prediction;
    const entry = { trace, prediction };
    cache.set(item.id, entry);
    return entry;
  };
  return { name: `v2+l4-${kind}`, describe: `MOCKED: ${describe}`, classify: (item) => run(item).prediction, l4: (item) => run(item).trace };
}

export const systems: System[] = [
  { name: "v2-engine", describe: "NLP engine alone (no legacy keyword lists), files at or above the apply threshold", classify: v2 },
  { name: "v2", describe: "Categorizer with the NLP engine inside (what ships)", classify: hybrid },
  l4System("oracle", "v2, then a model that answers the gold key for each escalated line (upper bound of abstention reduction)"),
  l4System("s1sim", `v2, then a model that answers the gold key with probability ${l4Options.answerRate}, otherwise abstains`),
  l4System("noisy", `v2, then a model that answers a wrong category with probability ${l4Options.errorRate}, otherwise the gold key`),
  l4System("adversarial", "v2, then a model that always answers a wrong category, not looking at the candidates (shows what the restriction blocks)"),
  l4System("adversarial-inside", "v2, then a model that always answers a wrong category inside the candidates when it can (worst case for the restriction)"),
];
void inferKind;
