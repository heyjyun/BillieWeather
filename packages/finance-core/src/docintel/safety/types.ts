// OCR Stage H2: confidence, correction and financial safety on top of the H1 understanding.
//
// H1 says what a document appears to contain and which values its own arithmetic proves. H2 says how far that can be
// trusted: which kinds of evidence stand behind each critical value, which errors the arithmetic cannot see, and whether
// the system should stand behind the value, suggest it, or ask.
//
// Three kinds of statement are kept apart everywhere in this module:
//   - a grade        an ordinal judgement derived by fixed rules from named evidence ("deterministic"), or from a
//                    convention that usually holds ("heuristic"). A grade is not a probability.
//   - an observation an empirical error frequency measured on a labelled data set, with its sample size and a one-sided
//                    confidence bound. It describes that data set, and nothing else, until shown otherwise.
//   - unresolved     evidence that would settle the question is not on the page. No number is produced for it.

import type { SpanRepair } from "./corrections";

import type { FinancialDocument } from "../ir";

export const SAFETY_VERSION = 1;

/** How well one aspect of a value is supported. Ordered from best to worst for `worst()`. */
export type Grade = "established" | "supported" | "weak" | "absent" | "contradicted";

export const GRADE_ORDER: readonly Grade[] = ["established", "supported", "weak", "absent", "contradicted"];

export type Dimension =
  | "recognition" // the characters: edits, engine-flagged low confidence, garbling. Never a probability (D-12).
  | "layout" // which row and column a token belongs to
  | "semantic" // what the columns and labels mean
  | "currency"
  | "date"
  | "amount"
  | "direction" // which way the money moved for the account holder
  | "classification" // what kind of document this is
  | "constraint" // arithmetic identities and how many independent ones witness the value
  | "completeness" // nothing missing, nothing counted twice
  | "distribution"; // resemblance to documents this reader was validated on

export interface DimensionAssessment {
  dimension: Dimension;
  grade: Grade;
  /** "deterministic": follows from evidence on the page. "heuristic": a convention or a word list. */
  basis: "deterministic" | "heuristic";
  /** Stable codes, e.g. "individual_balance_link", "book_currency_assumed". Never free text from the document. */
  reasons: string[];
}

export type Decision =
  | "verified_candidate" // every critical field is supported by evidence that breaks the errors arithmetic cannot see
  | "suggested_correction" // a reading that differs from the recognized text, uniquely justified; shown beside the original
  | "review_required" // a value is present but something that matters is weak or ambiguous
  | "insufficient_evidence" // a critical value, or the evidence that would settle it, is not on the page
  | "conflicting_evidence" // two pieces of evidence disagree
  | "unsupported_document" // not a kind of document, or not a layout, this reader may stand behind
  | "rejected"; // the interpretation is known to be wrong (an identity fails with every reading)

/** Worst first: a transaction's decision is the worst decision among its critical fields. */
export const DECISION_ORDER: readonly Decision[] = [
  "rejected", "unsupported_document", "conflicting_evidence", "insufficient_evidence", "review_required", "suggested_correction", "verified_candidate",
];

export type CriticalField = "amount" | "currency" | "direction" | "date" | "identity";

export interface FieldAssessment {
  field: CriticalField | "description" | "balance" | "merchant" | "total";
  critical: boolean;
  decision: Decision;
  dimensions: DimensionAssessment[];
  reasons: string[];
}

/** How the arithmetic witnesses one amount. */
export type WitnessKind =
  | "individual" // previous printed balance + this amount = this row's printed balance
  | "joint" // a sum over several amounts matches; any one of them is not pinned (they may be permuted or compensate)
  | "unanchored" // nothing printed tests it
  | "broken"; // an identity that includes it fails

export interface TransactionAssessment {
  id: string;
  decision: Decision;
  fields: FieldAssessment[];
  witness: { kind: WitnessKind; span: number; balanceDoublyWitnessed: boolean };
  /** A stable key of the evidence pattern, used to group transactions for empirical observation. */
  tier: string;
  /** Heuristic ordering only (higher = more evidence). Not a probability; used for risk-coverage curves. */
  strength: number;
  reasons: string[];
}

export interface ReceiptAssessment {
  decision: Decision;
  fields: FieldAssessment[];
  tier: string;
  strength: number;
  reasons: string[];
}

/** One way the checked arithmetic can stay true while the interpretation is wrong, and what on the page rules it out. */
export interface SymmetryCheck {
  symmetry:
    | "sign_frame" // negate every amount and balance: bank account vs amount owed
    | "scale" // multiply everything by a power of ten: decimal mark and minor unit
    | "currency" // relabel the unit
    | "row_association" // move an amount (with its balance) to another row's date and description
    | "ends" // drop rows before the first or after the last printed one
    | "compensation" // change several amounts under one sum so that the sum is unchanged
    | "duplication"; // a row counted twice, or two real rows taken for one
  broken: boolean;
  grade: Grade;
  reasons: string[];
}

export interface ResidualReport {
  /** Money-shaped tokens inside the transaction area. */
  amountTokens: number;
  explained: number;
  /** Restated balances, day or page subtotals, original foreign amounts: accounted for, not transactions. */
  accountedFor: number;
  unexplained: number;
  unexplainedDates: number;
  /** Money-shaped columns filled in most rows that no role explains. */
  unexplainedColumns: number;
  /** Segment ids, for the review screen. */
  unexplainedSegments: number[];
}

export interface DistributionFlag {
  code: string;
  /** "hard": nothing on this document is verified. "soft": reported, lowers no decision by itself. */
  severity: "hard" | "soft";
}

export interface SafetyPolicy {
  /** An amount proven only as part of a sum over several amounts is not verified. */
  requireIndividualWitness: boolean;
  /** The currency must be named by the document or chosen by a person; the book currency as a default is not enough. */
  requireCurrencyEvidence: boolean;
  /** The direction needs evidence that the sign frame is the account holder's. */
  requireDirectionEvidence: boolean;
  /** Hard distribution flags cap every decision at review. */
  enforceDistribution: boolean;
  /** Unexplained money or dates beside a record cap it at review. */
  enforceResidual: boolean;
  /**
   * The widest interval (in days) a date may be left in by its neighbours and still be verified; null = no limit.
   * 0 verifies only dates pinned between two equal neighbours.
   */
  maxDateSlackDays: number | null;
}

export const STRICT_POLICY: SafetyPolicy = {
  requireIndividualWitness: true, requireCurrencyEvidence: true, requireDirectionEvidence: true, enforceDistribution: true, enforceResidual: true, maxDateSlackDays: null,
};

/**
 * Policies from strictest to loosest, each relaxing one more requirement. They exist to measure what each requirement
 * buys (risk against coverage); only STRICT_POLICY is used by default, and none of them authorises a ledger write.
 */
export const POLICY_LADDER: ReadonlyArray<{ name: string; policy: SafetyPolicy }> = [
  { name: "strict-dates-pinned", policy: { ...STRICT_POLICY, maxDateSlackDays: 0 } },
  { name: "strict-dates-3d", policy: { ...STRICT_POLICY, maxDateSlackDays: 3 } },
  { name: "strict", policy: STRICT_POLICY },
  { name: "checksum", policy: { ...STRICT_POLICY, requireIndividualWitness: false } },
  { name: "checksum-no-residual", policy: { ...STRICT_POLICY, requireIndividualWitness: false, enforceResidual: false } },
  { name: "checksum-no-distribution", policy: { ...STRICT_POLICY, requireIndividualWitness: false, enforceResidual: false, enforceDistribution: false } },
  { name: "arithmetic-and-currency", policy: { requireIndividualWitness: false, requireCurrencyEvidence: true, requireDirectionEvidence: false, enforceDistribution: false, enforceResidual: false, maxDateSlackDays: null } },
  { name: "arithmetic-only", policy: { requireIndividualWitness: false, requireCurrencyEvidence: false, requireDirectionEvidence: false, enforceDistribution: false, enforceResidual: false, maxDateSlackDays: null } },
];

export interface DocumentAssessment {
  version: typeof SAFETY_VERSION;
  decision: Decision;
  /** Document-level dimensions: classification, currency, direction frame, completeness, distribution, layout, semantic. */
  dimensions: DimensionAssessment[];
  symmetries: SymmetryCheck[];
  residual: ResidualReport;
  distribution: DistributionFlag[];
  transactions: TransactionAssessment[];
  receipt: ReceiptAssessment | null;
  /** For each failing identity, the single edits that would make it hold. Proposals only: the document is unchanged. */
  repairs: SpanRepair[];
  counts: Record<Decision, number>;
  /**
   * Always false. A verified candidate is an analytical result. Writing to a ledger is decided by the existing review
   * and commit gates, never here.
   */
  ledgerWriteAuthorized: false;
  /** What the search was allowed to do and whether a limit was reached (then the result is the safe fallback). */
  budget: { rows: number; limitReached: boolean; reasons: string[] };
  reasons: string[];
}

export interface AssessedDocument {
  document: FinancialDocument;
  assessment: DocumentAssessment;
}

export const worst = (grades: readonly Grade[]): Grade => grades.reduce<Grade>((low, grade) => (GRADE_ORDER.indexOf(grade) > GRADE_ORDER.indexOf(low) ? grade : low), "established");
export const worstDecision = (decisions: readonly Decision[]): Decision =>
  decisions.reduce<Decision>((low, decision) => (DECISION_ORDER.indexOf(decision) < DECISION_ORDER.indexOf(low) ? decision : low), "verified_candidate");
