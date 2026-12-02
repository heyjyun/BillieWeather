// On-device Tax calculation: packages/tax-knowledge's deterministic calculator (the TypeScript port of
// app/services/tax/calculator.rb, replaying fixtures/calculation-cases.json) fed with exactly the inputs the
// server used (snapshot.engine). It works offline. It only ever runs when the server could calculate too
// (same verified rule pack id and version), so the app never shows a number the website would not.
// Imported by relative path: the @billie/tax-knowledge alias is not in vite.config.ts yet.
import { calculate, rulePackFor, UnsupportedFilingStatus, type CalculationResult, type RulePack } from "../../../../../packages/tax-knowledge/src/index";
import type { TaxEngineInputs, TaxSnapshot } from "./snapshot";

export type { CalculationResult } from "../../../../../packages/tax-knowledge/src/index";

/** The local copy of the rule pack the server used, or null when this build's pack differs (then no local numbers). */
export function localRulePack(engine: TaxEngineInputs): RulePack | null {
  const reference = engine.rule_pack;
  if (!reference) return null;
  const pack = rulePackFor(reference.jurisdiction, reference.tax_year);
  return pack && pack.id === reference.id && pack.version === reference.version ? pack : null;
}

export interface WhatIf { wages?: string; seNet?: string; filingStatus?: string }

const MONEY = /^\d{1,12}(?:\.\d{1,2})?$/;

/** Recomputes the estimate with optional changes; null when it cannot be calculated here. */
export function recompute(engine: TaxEngineInputs, changes: WhatIf = {}): CalculationResult | null {
  if (!engine.calculable) return null;
  const pack = localRulePack(engine);
  const filingStatus = changes.filingStatus ?? engine.filing_status;
  const wages = changes.wages ?? engine.wages ?? "0";
  const seNet = changes.seNet ?? engine.se_net ?? "0";
  if (!pack || !filingStatus || !MONEY.test(wages) || !MONEY.test(seNet)) return null;
  try {
    return calculate(pack, { filingStatus, wages, seNet, agedOrBlindCount: engine.aged_or_blind_count });
  } catch (error) {
    if (error instanceof UnsupportedFilingStatus) return null;
    throw error;
  }
}

/** A scenario applied to the current inputs, the way Tax::Planning.compare changes them. */
export function scenarioChanges(snapshot: TaxSnapshot, type: string, amount: string): WhatIf | null {
  const spec = snapshot.scenario_types.find((entry) => entry.value === type);
  if (!spec?.input || !MONEY.test(amount)) return null;
  const field = spec.input === "wages" ? "wages" : "se_net";
  const current = Number(snapshot.engine[field] ?? "0");
  const next = Math.max(0, Math.round((current + Number(amount) * spec.sign) * 100) / 100);
  return spec.input === "wages" ? { wages: next.toFixed(2) } : { seNet: next.toFixed(2) };
}
