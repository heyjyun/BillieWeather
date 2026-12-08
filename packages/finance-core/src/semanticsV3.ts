// Flags and shared wording of accounting semantics V3 (docs/architecture/nlp-v2/ADR-009-accounting-semantics-v3.md).
// Every flag defaults to false; the defaults are in schema/semantics-v3.json, the file Finance::SemanticsV3 reads too.
import data from "../schema/semantics-v3.json";

export type SemanticsV3Flag = keyof typeof data.flags;
export type SemanticsV3Overrides = Partial<Record<SemanticsV3Flag, boolean>>;

export const SEMANTICS_V3_FLAGS: Readonly<Record<SemanticsV3Flag, boolean>> = data.flags;
export const LOAN_LABEL_KEY: string = data.loan_label_key;
const LOAN_PROCEEDS_PHRASES: readonly string[] = data.loan_proceeds.phrases;

function envOverride(name: string): boolean | null {
  const meta = import.meta as unknown as { env?: Record<string, string | boolean | undefined> };
  if (meta.env?.PROD === true) return null; // the override is for Development only
  const value = meta.env?.[`VITE_BILLIE_SEMV3_${name.replace(/^semv3_/, "").toUpperCase()}`];
  if (value === undefined || value === "") return null;
  return value === true || ["1", "true"].includes(String(value).toLowerCase());
}

/** `overrides` beats the Development environment override, which beats the file default. */
export function semanticsV3Enabled(name: SemanticsV3Flag, overrides?: SemanticsV3Overrides | null): boolean {
  if (!(name in SEMANTICS_V3_FLAGS)) throw new Error(`unknown semantics V3 flag ${name}`);
  if (overrides && name in overrides) return overrides[name] === true;
  return envOverride(name) ?? SEMANTICS_V3_FLAGS[name];
}

/** Does the engine's folded text name loan proceeds? Same matching as Finance::SemanticsV3.loan_proceeds?. */
export function isLoanProceedsText(folded: string): boolean {
  if (!folded) return false;
  const padded = ` ${folded} `;
  return LOAN_PROCEEDS_PHRASES.some((phrase) => (/^[\x00-\x7f]*$/.test(phrase) ? padded.includes(` ${phrase} `) : folded.includes(phrase)));
}
