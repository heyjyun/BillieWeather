// The part of a classification that both platforms must produce identically, in one fixed shape. The
// TypeScript engine writes fixtures/nlp/engine-cases.json from it (test/nlp/parity.test.ts) and the Ruby
// engine (app/services/finance/nlp) replays that file. Character offsets are left out: JavaScript counts
// UTF-16 units and Ruby counts characters.
import type { Classification } from "./classify";

export interface ParityOutput {
  key: string | null;
  suggestion: string | null;
  candidates: string[];
  score: number;
  band: string;
  method: string;
  semantic: string | null;
  decided: boolean;
  reasons: string[];
  merchant: { id: string | null; name: string; known: boolean; method: string | null; parent: string | null } | null;
  processor: string | null;
  channel: string | null;
  correctionScope: string;
  evidence: Array<{ layer: string; id: string; text: string }>;
  normalized: {
    clean: string; folded: string; merchantText: string; storeNumber: string | null; region: string | null;
    references: string[]; truncated: boolean; instructionText: boolean; steps: string[];
  };
}

export function parityOutput(result: Classification): ParityOutput {
  const { normalized } = result;
  return {
    key: result.key, suggestion: result.suggestion, candidates: result.candidates, score: result.score, band: result.band,
    method: result.method, semantic: result.semantic, decided: result.decided, reasons: result.reasons, merchant: result.merchant,
    processor: result.processor, channel: result.channel, correctionScope: result.correctionScope, evidence: result.evidence,
    normalized: {
      clean: normalized.clean, folded: normalized.folded, merchantText: normalized.merchantText, storeNumber: normalized.storeNumber,
      region: normalized.region, references: normalized.references, truncated: normalized.truncated,
      instructionText: normalized.instructionText, steps: normalized.steps,
    },
  };
}
