// The Global Financial Institution Registry (docs/architecture/accounts-redesign.md §institutions).
// Mirrors app/services/finance/institution_domain.rb — both sides read the same
// packages/finance-core/schema/institutions.json, so clients/universal can search and auto-fill
// fully offline (no server round-trip needed for the Quick Add Account institution picker).
import data from "../schema/institutions.json";

export type InstitutionType = (typeof data.institution_types)[number];
export type CategoryHint = (typeof data.category_hints)[number];

export interface Institution {
  id: string;
  display_name: Record<string, string>;
  aliases: string[];
  country: string | null;
  type: InstitutionType;
  default_account_type_hint: string | null;
  crypto_kind?: "exchange" | "self_custody" | "other";
  recommended_currency: string | null;
  category_hint: CategoryHint | null;
  source: string;
  /** Overrides the institution type's default list (account_types_by_institution_type). */
  supported_account_types?: string[];
}

export const INSTITUTIONS: Institution[] = data.institutions as Institution[];
export const INSTITUTION_TYPES = data.institution_types as InstitutionType[];
const BY_ID: Record<string, Institution> = Object.fromEntries(INSTITUTIONS.map((institution) => [institution.id, institution]));

export function findInstitution(id: string): Institution | undefined {
  return BY_ID[id];
}

const BY_TYPE = data.account_types_by_institution_type as Record<string, string[] | null>;

/** The account types this institution offers (financial-schema.json account_types), or null when unconstrained.
 * The same rule as Finance::InstitutionDomain.supported_account_types. */
export function supportedAccountTypes(institution: Institution): readonly string[] | null {
  return institution.supported_account_types ?? BY_TYPE[institution.type] ?? null;
}

/** False only when the institution's list is known and does not include the type (account_subtypes use their base). */
export function institutionSupports(institution: Institution, accountType: string): boolean {
  const list = supportedAccountTypes(institution);
  return list === null || list.includes(accountType);
}

export function institutionDisplayName(institution: Institution, locale = "en"): string {
  return institution.display_name[locale] || institution.display_name.en || institution.id;
}

function searchableNames(institution: Institution, locale: string): string[] {
  return [
    institution.id,
    institution.display_name.en,
    institution.display_name[locale],
    ...institution.aliases,
  ]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.toLowerCase());
}

/** Ranked search: exact match, then prefix, then contains — ties keep the file's curated order. */
export function searchInstitutions(query: string, locale = "en", limit = 20): Institution[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const scored = INSTITUTIONS.map((institution) => {
    const names = searchableNames(institution, locale);
    let score = 0;
    if (names.includes(q)) score = 100;
    else if (names.some((n) => n.startsWith(q))) score = 80;
    else if (names.some((n) => n.includes(q))) score = 50;
    return { institution, score };
  }).filter((row) => row.score > 0);
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map((row) => row.institution);
}

/** Auto-fill hints for Quick Add Account (spec §6) — null account_type_hint means the person must
 *  choose; every hint stays a suggestion the person can override and that nothing overwrites once
 *  they do (spec §6: "All automatically populated values must remain editable"). */
export interface AutoFillHint {
  accountTypeHint: string | null;
  cryptoKind: "exchange" | "self_custody" | "other" | null;
  currency: string | null;
  categoryHint: CategoryHint | null;
}

export function autoFillFor(institution: Institution): AutoFillHint {
  return {
    accountTypeHint: institution.default_account_type_hint,
    cryptoKind: institution.crypto_kind ?? null,
    currency: institution.recommended_currency,
    categoryHint: institution.category_hint,
  };
}
