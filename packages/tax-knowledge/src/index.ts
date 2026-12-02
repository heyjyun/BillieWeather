import facts from "../knowledge/facts.json";
import jurisdictions from "../knowledge/jurisdictions.json";
import us2025 from "../rules/us-federal-individual-2025.json";
import us2026 from "../rules/us-federal-individual-2026.json";
import type { RulePack } from "./calculator";

export * from "./calculator";
export * from "./decimal";

export const FACT_CATALOG = facts;
export const JURISDICTIONS = jurisdictions.jurisdictions;
export const RULE_PACKS: readonly RulePack[] = [us2025, us2026] as unknown as RulePack[];

/** The verified pack that calculates for a jurisdiction and tax year, or undefined (knowledge only). */
export function rulePackFor(jurisdiction: string, taxYear: number): RulePack | undefined {
  const families = JURISDICTIONS.find((entry) => entry.code === jurisdiction.toUpperCase())?.calculation ?? [];
  return RULE_PACKS.find((pack) => families.includes(pack.id.replace(/\.\d{4}$/, "")) && pack.tax_year === taxYear && pack.verification_status === "verified_official_source");
}
