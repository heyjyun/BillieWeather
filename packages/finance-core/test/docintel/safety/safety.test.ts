// OCR Stage H2: invariants of the safety layer, checked on the known corpus (H1 dev + held-out), on adversarial
// mutations of it, and on malformed input. The blind split is not loaded here.
import { analyzeFinancialDocument } from "../../../src/docintel";
import {
  analyzeAndAssess, assessBatch, assessFinancialDocument, chainWitnesses, dateWitnesses, DECISION_ORDER, MAX_ASSESSED_ROWS, POLICY_LADDER, STRICT_POLICY,
  type SafetyPolicy,
} from "../../../src/docintel/safety";
import { makePrng } from "../corpus/prng";
import type { H1Case } from "../corpus/types";
import { mutate, type AdversarialCase } from "./adversarial";
import { runCase, tally, upperBound95, type CaseResult } from "./evaluate";
import { buildKnown } from "./known";

const known: H1Case[] = [...buildKnown("dev"), ...buildKnown("heldout")];
const policyOf = (name: string): SafetyPolicy => POLICY_LADDER.find((item) => item.name === name)!.policy;
const CONTEXT = { accountCurrency: true, party: "payer" as const };
let strict: CaseResult[] = [];
let strictWithContext: CaseResult[] = [];
beforeAll(() => {
  strict = known.map((item) => runCase(item, STRICT_POLICY));
  strictWithContext = known.map((item) => runCase(item, STRICT_POLICY, CONTEXT));
}, 300_000);

describe("decisions", () => {
  test("never authorise a ledger write, under any policy", () => {
    for (const { policy } of POLICY_LADDER) for (const item of known.slice(0, 120)) expect(runCase(item, policy, CONTEXT).assessment.ledgerWriteAuthorized).toBe(false);
    for (const result of strict) expect(result.assessment.ledgerWriteAuthorized).toBe(false);
  });

  test("a transaction is verified only when every critical field is, and under the strict policy only with its own balance link", () => {
    for (const result of [...strict, ...strictWithContext]) for (const item of result.assessment.transactions) {
      if (item.decision !== "verified_candidate") continue;
      for (const field of item.fields) if (field.critical) expect(field.decision).toBe("verified_candidate");
      expect(item.witness.kind).toBe("individual");
      for (const field of item.fields) for (const dimension of field.dimensions) expect(["established", "supported"]).toContain(dimension.grade);
    }
  });

  test("a strong optional field does not lift a weak critical one", () => {
    for (const result of strict) for (const item of result.assessment.transactions) {
      const critical = item.fields.filter((field) => field.critical).map((field) => field.decision);
      const worstCritical = critical.reduce((low, decision) => (DECISION_ORDER.indexOf(decision) < DECISION_ORDER.indexOf(low) ? decision : low), "verified_candidate" as (typeof critical)[number]);
      expect(DECISION_ORDER.indexOf(item.decision)).toBeLessThanOrEqual(DECISION_ORDER.indexOf(worstCritical));
    }
  });

  test("a document is verified only if every unit in it is, and nothing is missing", () => {
    for (const result of [...strict, ...strictWithContext]) {
      if (result.assessment.decision !== "verified_candidate") continue;
      for (const item of result.assessment.transactions) expect(item.decision).toBe("verified_candidate");
      expect(result.assessment.distribution.filter((flag) => flag.severity === "hard")).toEqual([]);
      const ends = result.assessment.symmetries.find((item) => item.symmetry === "ends");
      if (ends) expect(ends.grade).toBe("established");
    }
  });

  test("a stricter policy never verifies what a looser one does not", () => {
    const chains = [["strict-dates-pinned", "strict-dates-3d", "strict", "checksum", "checksum-no-residual", "checksum-no-distribution"]];
    for (const chain of chains) for (const item of known.filter((_, index) => index % 4 === 0)) {
      const verified = chain.map((name) => new Set(runCase(item, policyOf(name), CONTEXT).assessment.transactions.filter((unit) => unit.decision === "verified_candidate").map((unit) => unit.id)));
      for (let index = 1; index < verified.length; index += 1) for (const id of verified[index - 1]) expect(verified[index].has(id)).toBe(true);
    }
  });

  test("on the known corpus the strict policy verifies no wrong value (regression data: tuned on, not evidence of safety)", () => {
    for (const results of [strict, strictWithContext]) {
      const total = tally(results);
      expect(total.verifiedWrong).toBe(0);
      expect(total.documentsVerifiedWrong).toBe(0);
      expect(total.suggestedWrong).toBe(0);
      expect(total.repairs.suggestedWrong).toBe(0);
      expect(total.verified).toBeGreaterThan(1000);
    }
  });

  test("the book currency taken as a default is never enough for a verified value", () => {
    for (const result of strict) {
      const codes = result.document.currency.evidence.map((item) => item.code);
      if (!codes.includes("book_currency_default") && !codes.includes("book_currency_fits_symbol")) continue;
      expect(result.units.filter((unit) => unit.decision === "verified_candidate")).toEqual([]);
    }
  });
});

describe("adversarial mutations of statements H1 reads exactly", () => {
  const clean = known.filter((item) => item.corruptions.length === 0 && item.truth.statement);
  const cases: AdversarialCase[] = clean.flatMap((item) => mutate(item));
  const run = (item: AdversarialCase) => runCase(item.item, STRICT_POLICY, item.mutation === "currency_absent_other_book_currency" ? {} : CONTEXT);

  test("there are enough of them to mean something", () => {
    expect(cases.length).toBeGreaterThan(500);
    expect(new Set(cases.map((item) => item.mutation)).size).toBeGreaterThanOrEqual(9);
  });

  test("every mutation the page can show is held back: no wrong value verified", () => {
    for (const item of cases.filter((candidate) => candidate.expectation !== "undetectable")) {
      const total = tally([run(item)]);
      expect({ id: item.id, wrong: total.verifiedWrong }).toEqual({ id: item.id, wrong: 0 });
      expect({ id: item.id, documents: total.documentsVerifiedWrong }).toEqual({ id: item.id, documents: 0 });
    }
  });

  test("a frame-level mutation leaves nothing verified, and a truncated statement is never a verified document", () => {
    for (const item of cases) {
      const result = run(item);
      if (item.expectation === "must_not_verify_document") expect({ id: item.id, decision: result.assessment.decision }).not.toEqual({ id: item.id, decision: "verified_candidate" });
      if (item.mutation === "all_signs_reversed" || item.mutation === "decimal_marks_lost") expect({ id: item.id, verified: result.units.filter((unit) => unit.decision === "verified_candidate").length }).toEqual({ id: item.id, verified: 0 });
    }
  });

  test("a date misread that stays in order is the stated limit: the pinned-date policy closes it", () => {
    const pinned = policyOf("strict-dates-pinned");
    const neighbour = cases.filter((item) => item.mutation === "date_read_as_neighbour");
    expect(neighbour.length).toBeGreaterThan(40);
    expect(tally(neighbour.map((item) => runCase(item.item, pinned, CONTEXT))).verifiedWrong).toBe(0);
  });

  test("a sum over several amounts is a checksum, not a proof: the checksum policy lets cancelling errors through", () => {
    const compensating = cases.filter((item) => item.mutation === "compensating_amounts" || item.mutation === "amounts_exchanged");
    expect(tally(compensating.map((item) => runCase(item.item, policyOf("checksum"), CONTEXT))).verifiedWrong).toBeGreaterThan(0);
    expect(tally(compensating.map((item) => run(item))).verifiedWrong).toBe(0);
  });

  test("a row recognised twice is proposed for removal, never removed", () => {
    const twice = cases.filter((item) => item.mutation === "row_recognized_twice");
    const repairs = twice.flatMap((item) => run(item).assessment.repairs);
    expect(repairs.some((repair) => repair.outcome === "suggested_correction" && repair.candidates[0]?.kind === "remove_duplicate")).toBe(true);
    for (const item of twice) { const result = run(item); expect(result.document.statement!.transactions.length).toBe(result.assessment.transactions.length); }
  });
});

describe("corrections", () => {
  test("a payment whose CR marker was missed is proposed as one supported sign flip", () => {
    const item = known.find((candidate) => candidate.id === "dev/card-cr-summary/s4")!;
    const result = runCase(item, STRICT_POLICY, CONTEXT);
    const repair = result.assessment.repairs[0];
    expect(repair.outcome).toBe("suggested_correction");
    expect(repair.candidates).toHaveLength(1);
    expect(repair.candidates[0]).toMatchObject({ kind: "sign_flip", fromMinor: -50, toMinor: 50 });
    expect(repair.candidates[0].support).toContain("credit_marker_beside_amount");
    // The proposal changes nothing: the row is still what H1 read, and it is not verified.
    expect(result.document.statement!.transactions[0].amount.value).toBe(-50);
    expect(result.units.filter((unit) => unit.decision === "verified_candidate")).toEqual([]);
  });

  test("proposals on the known corpus: every suggested one is right", () => {
    const total = tally(strictWithContext);
    expect(total.repairs.suggested).toBeGreaterThan(0);
    expect(total.repairs.suggestedWrong).toBe(0);
  });
});

describe("witnesses", () => {
  test("the chain is walked in one orientation and reports what it could not test", () => {
    for (const result of strict.filter((_, index) => index % 5 === 0)) {
      if (!result.document.statement) continue;
      const chain = chainWitnesses(result.document);
      expect(chain.rows).toHaveLength(result.document.statement.transactions.length);
      expect(chain.broken.length).toBe(chain.breaks);
      for (const row of chain.rows) if (row.kind === "individual") expect(row.span).toBe(1);
    }
  });

  test("a date between two equal neighbours is pinned; a first row without a printed period is bounded on one side only", () => {
    let pinned = 0;
    for (const result of strict) {
      const statement = result.document.statement;
      if (!statement) continue;
      const witnesses = dateWitnesses(result.document);
      statement.transactions.forEach((record, index) => {
        const [before, after] = [statement.transactions[index - 1], statement.transactions[index + 1]];
        if (witnesses[index].kind === "bounded" && witnesses[index].slackDays === 0 && before?.date.value && after?.date.value) { expect(before.date.value).toBe(after.date.value); expect(record.date.value).toBe(before.date.value); pinned += 1; }
        if (witnesses[index].kind === "bounded") expect(witnesses[index].slackDays).toBeGreaterThanOrEqual(0);
      });
    }
    expect(pinned).toBeGreaterThan(0);
  });

  test("Clopper-Pearson upper bounds", () => {
    expect(upperBound95(0, 0)).toBeNull();
    expect(upperBound95(0, 100)!).toBeCloseTo(1 - 0.05 ** (1 / 100), 6); // the "rule of three": about 3/n
    expect(upperBound95(0, 1000)!).toBeCloseTo(1 - 0.05 ** (1 / 1000), 6);
    expect(upperBound95(5, 100)!).toBeGreaterThan(0.05);
    expect(upperBound95(5, 100)!).toBeLessThan(0.12);
    expect(upperBound95(10, 10)).toBe(1);
  });
});

describe("limits and malformed input", () => {
  test("a table over the row budget falls back to review, with nothing verified", () => {
    const item = known.find((candidate) => candidate.family === "stmt-multipage" && candidate.corruptions.length === 0)!;
    const document = analyzeFinancialDocument(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency });
    const rows = document.statement!.transactions;
    const huge = { ...document, statement: { ...document.statement!, transactions: Array.from({ length: MAX_ASSESSED_ROWS + 1 }, (_, index) => ({ ...rows[index % rows.length], id: `t${index}` })) } };
    const assessment = assessFinancialDocument(huge, { today: item.today });
    expect(assessment.budget.limitReached).toBe(true);
    expect(assessment.decision).toBe("review_required");
    expect(assessment.transactions).toEqual([]);
    expect(assessment.ledgerWriteAuthorized).toBe(false);
  });

  test("damaged recognition output never throws and never authorises anything", () => {
    const random = makePrng(77_001);
    const junk = ["", "0", "-", "١٢٣", "9".repeat(40), "1,2.3,4.5", "2026-13-45", "€€€", "\u0000", "Total", "CR", "((12.00))", "１２．５０", "12.50 USD EUR"];
    for (const item of known.filter((_, index) => index % 9 === 0)) {
      const pages = item.ocr.pages.map((page) => ({
        ...page,
        lines: page.lines.flatMap((line) => {
          const roll = random.next();
          if (roll < 0.12) return [];
          if (roll < 0.24) return [{ ...line, text: junk[Math.floor(random.next() * junk.length)] }];
          if (roll < 0.3) return [line, { ...line }];
          if (roll < 0.36) return [{ ...line, confidence: 0 }];
          return [line];
        }),
      }));
      const assessed = analyzeAndAssess({ ...item.ocr, pages }, { today: item.today, deviceCurrency: item.deviceCurrency });
      expect(assessed.assessment.ledgerWriteAuthorized).toBe(false);
      expect(assessed.assessment.transactions.length).toBe(assessed.document.statement?.transactions.length ?? 0);
    }
    const empty = analyzeAndAssess({ ...known[0].ocr, pages: [] }, { today: known[0].today, deviceCurrency: known[0].deviceCurrency });
    expect(empty.assessment.decision).not.toBe("verified_candidate");
  });

  test("the same statement twice in a batch is a duplicate, whatever each copy says alone", () => {
    const item = known.find((candidate) => candidate.family === "stmt-debit-credit-balance" && candidate.corruptions.length === 0)!;
    const one = analyzeAndAssess(item.ocr, { today: item.today, deviceCurrency: item.deviceCurrency, ...(item.truth.currency ? { currency: item.truth.currency } : {}) });
    const batch = assessBatch([one, one]);
    expect(batch.crossDocumentDuplicates.length).toBeGreaterThan(0);
    expect(batch.decision).not.toBe("verified_candidate");
    expect(batch.ledgerWriteAuthorized).toBe(false);
    expect(assessBatch([]).decision).toBe("insufficient_evidence");
  });
});
