// Financial constraint reasoning: which readings does the document's own arithmetic prove?
//
// Both solvers take, for every value, the list of candidate readings (the literal one first) and
// choose the cheapest combination that satisfies the document's identities. Exact integer
// arithmetic in minor units; no tolerance, because a statement or receipt is exact in its own
// currency. They never produce a value that is not one of the candidates: a value implied by the
// arithmetic alone is reported as an alternative for a person, not chosen.
//
//   Statement:  balance[i-1] + amount[i] = balance[i]   and   opening + sum(amounts) = closing
//   Receipt:    subtotal + tax + tip - discount = total (tax left out when prices include it),
//               sum(items) = subtotal, tender = total
import type { FieldStatus } from "./ir";

export interface Candidate {
  minor: number;
  cost: number;
  edits: string[];
}

export interface ChainRow {
  /** Signed candidate amounts, cheapest first. A row whose direction is unknown lists both signs. */
  amounts: Candidate[];
  /** Candidate running balances after the row; null when the row prints none. */
  balances: Candidate[] | null;
}

export interface ChainRowResult {
  amount: Candidate | null;
  balance: Candidate | null;
  /** Whether previous balance + amount = this balance: "held", "broken", or "untested" (no balance on one side). */
  link: "held" | "broken" | "untested";
  amountStatus: FieldStatus;
  balanceStatus: FieldStatus;
  /** previous balance -> this balance, when the link is broken and both balances are trusted by their other neighbours. */
  impliedAmount: number | null;
}

export interface ChainResult {
  rows: ChainRowResult[];
  opening: Candidate | null;
  closing: Candidate | null;
  openingStatus: FieldStatus;
  closingStatus: FieldStatus;
  tested: number;
  held: number;
  /** opening + net - closing with the chosen readings; null when either end is unknown. */
  differenceMinor: number | null;
  /** Another combination of readings satisfies the same identities at nearly the same cost. */
  ambiguous: boolean;
}

/** A broken link costs more than any plausible repair, so a repair that satisfies the arithmetic wins. */
const BREAK = 6;
const MAX_STATES = 96;

interface State {
  /** Balance after the row; null while no balance is known yet. */
  balance: number | null;
  cost: number;
  /** Cost of the next best way to reach this state (Infinity when there is none). */
  second: number;
  previous: number;
  amount: Candidate | null;
  balanceCandidate: Candidate | null;
  link: "held" | "broken" | "untested";
  /** The balance is carried forward from an earlier printed balance, not printed on this row. */
  derived: boolean;
}

function keep(states: Map<string, State>, state: State) {
  const key = `${state.balance}|${state.derived ? 1 : 0}`;
  const known = states.get(key);
  if (!known) states.set(key, state);
  else if (state.cost < known.cost) states.set(key, { ...state, second: Math.min(known.cost, state.second) });
  else known.second = Math.min(known.second, state.cost);
}

function prune(states: Map<string, State>): State[] {
  return [...states.values()].sort((a, b) => a.cost - b.cost).slice(0, MAX_STATES);
}

/**
 * Chooses one reading per amount and balance so that as many running-balance links as possible
 * hold at the lowest total edit cost (a shortest path over the rows). Rows without a printed
 * balance carry the balance forward, so the next printed balance (or the closing balance) still
 * tests them together.
 */
export function solveChain(rows: readonly ChainRow[], opening: readonly Candidate[] | null, closing: readonly Candidate[] | null): ChainResult {
  const layers: State[][] = [];
  const start: State[] = opening && opening.length > 0
    ? opening.map((candidate) => ({ balance: candidate.minor, cost: candidate.cost, second: Infinity, previous: -1, amount: null, balanceCandidate: candidate, link: "untested" as const, derived: false }))
    : [{ balance: null, cost: 0, second: Infinity, previous: -1, amount: null, balanceCandidate: null, link: "untested", derived: false }];
  layers.push(start);
  for (const row of rows) {
    const before = layers[layers.length - 1];
    const next = new Map<string, State>();
    const cheapest = row.amounts[0] ?? null;
    before.forEach((state, index) => {
      if (row.balances && row.balances.length > 0) {
        for (const balance of row.balances) {
          const fitting = state.balance === null ? null : row.amounts.find((amount) => state.balance! + amount.minor === balance.minor) ?? null;
          if (fitting) keep(next, { balance: balance.minor, cost: state.cost + fitting.cost + balance.cost, second: state.second + fitting.cost + balance.cost, previous: index, amount: fitting, balanceCandidate: balance, link: "held", derived: false });
          else {
            const tested = state.balance !== null && cheapest !== null;
            keep(next, {
              balance: balance.minor, cost: state.cost + (cheapest?.cost ?? 0) + balance.cost + (tested ? BREAK : 0), second: Infinity, previous: index,
              amount: cheapest, balanceCandidate: balance, link: tested ? "broken" : "untested", derived: false,
            });
          }
        }
      } else if (row.amounts.length > 0) {
        for (const amount of row.amounts.slice(0, 4)) {
          keep(next, { balance: state.balance === null ? null : state.balance + amount.minor, cost: state.cost + amount.cost, second: state.second + amount.cost, previous: index, amount, balanceCandidate: null, link: "untested", derived: state.balance !== null });
        }
      } else {
        // Neither an amount nor a balance could be read: the chain restarts after this row.
        keep(next, { balance: null, cost: state.cost, second: Infinity, previous: index, amount: null, balanceCandidate: null, link: "untested", derived: false });
      }
    });
    layers.push(prune(next));
  }

  // The closing balance tests the last known balance.
  const last = layers[layers.length - 1];
  let best: { index: number; cost: number; closing: Candidate | null; held: boolean } | null = null;
  let runnerUp = Infinity;
  last.forEach((state, index) => {
    let option: { cost: number; closing: Candidate | null; held: boolean } = { cost: state.cost, closing: closing?.[0] ?? null, held: false };
    if (closing && closing.length > 0 && state.balance !== null) {
      const match = closing.find((candidate) => candidate.minor === state.balance);
      option = match ? { cost: state.cost + match.cost, closing: match, held: true } : { cost: state.cost + closing[0].cost + BREAK, closing: closing[0], held: false };
    }
    if (!best || option.cost < best.cost) {
      if (best) runnerUp = Math.min(runnerUp, best.cost);
      best = { index, ...option };
    } else runnerUp = Math.min(runnerUp, option.cost);
    runnerUp = Math.min(runnerUp, state.second + (option.cost - state.cost));
  });
  const chosen = best as { index: number; cost: number; closing: Candidate | null; held: boolean } | null;

  // Walk back.
  const path: State[] = [];
  let index = chosen?.index ?? 0;
  for (let layer = layers.length - 1; layer >= 0; layer -= 1) {
    const state = layers[layer][index];
    path.unshift(state);
    index = state.previous;
  }
  const openingState = path[0];
  const results: ChainRowResult[] = path.slice(1).map((state) => ({
    amount: state.amount, balance: state.balanceCandidate, link: state.link, amountStatus: state.amount ? "read" : "missing",
    balanceStatus: state.balanceCandidate ? "read" : "missing", impliedAmount: null,
  }));

  // A run of rows between two printed balances is tested by the link that closes it.
  const closingHeld = chosen?.held === true;
  const proves = (literal: boolean): FieldStatus => (literal ? "proven" : "repaired");
  let runStart = 0;
  const settle = (from: number, to: number, held: boolean) => {
    // Rows from..to (inclusive) were tested together by one identity.
    const signFree = (row: number) => {
      const amount = results[row].amount;
      return amount !== null && rows[row].amounts.some((other) => other.minor === -amount.minor && other.minor !== 0);
    };
    const several = to > from;
    for (let row = from; row <= to; row += 1) {
      const amount = results[row].amount;
      if (!amount) continue;
      if (!held) continue;
      // Two rows of unknown direction tested only by their sum prove nothing about each one's sign.
      results[row].amountStatus = several && signFree(row) && Array.from({ length: to - from + 1 }, (_, offset) => from + offset).filter(signFree).length > 1
        ? "ambiguous" : proves(amount.edits.length === 0);
    }
  };
  let [tested, held] = [0, 0];
  results.forEach((result, row) => {
    if (result.link === "untested" && result.balance === null) return; // carried forward
    if (result.link !== "untested") {
      tested += 1;
      if (result.link === "held") held += 1;
      settle(runStart, row, result.link === "held");
    }
    runStart = row + 1;
  });
  if (runStart < results.length && closing && closing.length > 0 && path[path.length - 1].balance !== null) {
    tested += 1;
    if (closingHeld) held += 1;
    settle(runStart, results.length - 1, closingHeld);
  } else if (closing && closing.length > 0 && path[path.length - 1].balance !== null && runStart === results.length) {
    tested += 1;
    if (closingHeld) held += 1;
  }

  // Balances: proven by a held link on either side; a repaired balance needs both sides.
  const linkAfter = (row: number): "held" | "broken" | "untested" => {
    for (let later = row + 1; later < results.length; later += 1) if (results[later].link !== "untested") return results[later].link;
    return closing && closing.length > 0 ? (closingHeld ? "held" : "broken") : "untested";
  };
  results.forEach((result, row) => {
    if (!result.balance) return;
    const [here, after] = [result.link, linkAfter(row)];
    const literal = result.balance.edits.length === 0;
    if (literal && (here === "held" || after === "held")) result.balanceStatus = "proven";
    else if (!literal && here === "held" && after === "held") result.balanceStatus = "repaired";
    else if (!literal) result.balanceStatus = "ambiguous";
    // A repaired amount stands only on balances that are themselves read literally or proven on their far side.
    if (result.amountStatus === "repaired" && !literal && after !== "held") result.amountStatus = "ambiguous";
    if (here === "broken") {
      result.amountStatus = "conflict";
      const previous = path[row].balance;
      const previousTrusted = row === 0 ? openingState.balanceCandidate !== null : results[row - 1].link !== "broken";
      if (previous !== null && previousTrusted && after === "held") result.impliedAmount = result.balance.minor - previous;
    }
  });

  const openingStatus: FieldStatus = !openingState.balanceCandidate ? "missing"
    : (results.find((result) => result.link !== "untested")?.link ?? (closingHeld ? "held" : "untested")) === "held"
      ? proves(openingState.balanceCandidate.edits.length === 0) : "read";
  const closingCandidate = chosen?.closing ?? null;
  const closingStatus: FieldStatus = !closingCandidate ? "missing" : closingHeld ? proves(closingCandidate.edits.length === 0) : "read";
  const finalBalance = path[path.length - 1].balance;
  const net = results.reduce((sum, result) => sum + (result.amount?.minor ?? 0), 0);
  const complete = results.every((result) => result.amount !== null);
  return {
    rows: results, opening: openingState.balanceCandidate, closing: closingCandidate, openingStatus, closingStatus, tested, held,
    differenceMinor: openingState.balanceCandidate && closingCandidate && complete ? openingState.balanceCandidate.minor + net - closingCandidate.minor
      : closingCandidate && finalBalance !== null && !closingHeld ? finalBalance - closingCandidate.minor : null,
    ambiguous: chosen !== null && chosen.cost > 0 && runnerUp - chosen.cost <= 1,
  };
}

// ---------------------------------------------------------------- receipts and invoices

export interface ReceiptCandidates {
  total: Candidate[];
  subtotal: Candidate[];
  tax: Candidate[];
  tip: Candidate[];
  discount: Candidate[];
  /** Amounts tendered (card, cash); any of them equal to the total confirms it. */
  tender: Candidate[];
  /** One list per line item. */
  items: Candidate[][];
  taxIncluded: boolean;
}

export type ReceiptAmountField = "total" | "subtotal" | "tax" | "tip" | "discount";

export interface ReceiptSolution {
  values: Record<ReceiptAmountField, Candidate | null>;
  status: Record<ReceiptAmountField, FieldStatus>;
  items: Array<{ value: Candidate | null; status: FieldStatus }>;
  /** Identities that hold with the chosen readings, e.g. "subtotal+tax=total", "items=subtotal", "tender=total". */
  held: string[];
  /** Identities that could be tested and fail with every combination of readings. */
  failed: string[];
  ambiguous: boolean;
  differenceMinor: number | null;
}

const FIELDS: readonly ReceiptAmountField[] = ["total", "subtotal", "tax", "tip", "discount"];

/** The ways a receipt adds up: tips and discounts are sometimes printed after the total they are not part of. */
function totalForms(subtotal: number, tax: number, tip: number, discount: number, taxIncluded: boolean): Array<[string, number]> {
  const forms: Array<[string, number]> = [];
  const add = (code: string, value: number) => { if (!forms.some(([, known]) => known === value)) forms.push([code, value]); };
  for (const withTax of taxIncluded ? [false, true] : [true, false]) {
    const base = subtotal + (withTax ? tax : 0);
    const name = `subtotal${withTax && tax !== 0 ? "+tax" : ""}`;
    add(`${name}${tip ? "+tip" : ""}${discount ? "-discount" : ""}=total`, base + tip - discount);
    if (tip) add(`${name}${discount ? "-discount" : ""}=total`, base - discount);
    if (discount) add(`${name}${tip ? "+tip" : ""}=total`, base + tip);
    // Only a receipt that says its prices include tax may leave the tax out.
    if (!taxIncluded) break;
  }
  return forms;
}

export function solveReceipt(input: ReceiptCandidates): ReceiptSolution {
  const options = (list: readonly Candidate[]): Array<Candidate | null> => (list.length > 0 ? list.slice(0, 4) : [null]);
  const itemsLiteral = input.items.map((list) => list[0] ?? null);
  const itemsKnown = itemsLiteral.length > 0 && itemsLiteral.every((item) => item !== null);
  const itemsSum = itemsKnown ? itemsLiteral.reduce((sum, item) => sum + item!.minor, 0) : null;
  interface Scored { values: Record<ReceiptAmountField, Candidate | null>; held: string[]; failed: string[]; cost: number; score: number; difference: number | null; itemFix: { index: number; value: Candidate } | null }
  const scored: Scored[] = [];
  for (const total of options(input.total)) for (const subtotal of options(input.subtotal)) for (const tax of options(input.tax)) for (const tip of options(input.tip)) for (const discount of options(input.discount)) {
    const values = { total, subtotal, tax, tip, discount };
    const held: string[] = [];
    const failed: string[] = [];
    let difference: number | null = null;
    let itemFix: Scored["itemFix"] = null;
    let cost = FIELDS.reduce((sum, name) => sum + (values[name]?.cost ?? 0), 0);
    if (total && subtotal) {
      const forms = totalForms(subtotal.minor, tax?.minor ?? 0, tip?.minor ?? 0, discount?.minor ?? 0, input.taxIncluded);
      const match = forms.findIndex(([, value]) => value === total.minor);
      if (match >= 0) {
        held.push(forms[match][0]);
        // A total that leaves a printed tip or discount out is the less likely reading of two printed totals.
        if (match > 0) cost += 1.5;
      } else {
        failed.push("subtotal+tax=total");
        difference = total.minor - forms[0][1];
      }
    }
    if (total && input.tender.some((tender) => tender.minor === total.minor && tender.cost === 0)) held.push("tender=total");
    // Items add up to the subtotal, or to what the total implies when no subtotal is printed.
    const target = subtotal?.minor ?? (total ? total.minor - (input.taxIncluded ? 0 : tax?.minor ?? 0) - (tip?.minor ?? 0) + (discount?.minor ?? 0) : null);
    if (itemsSum !== null && target !== null) {
      const targets = [target, target + (discount?.minor ?? 0), target - (discount?.minor ?? 0)];
      if (targets.includes(itemsSum)) held.push(subtotal ? "items=subtotal" : "items=total");
      else {
        // One item read differently makes the items add up.
        const fixes = input.items.flatMap((list, index) => list.slice(1, 4).filter((alternative) => targets.includes(itemsSum - list[0].minor + alternative.minor)).map((value) => ({ index, value })));
        if (fixes.length === 1) {
          itemFix = fixes[0];
          cost += fixes[0].value.cost;
          held.push(subtotal ? "items=subtotal" : "items=total");
        } else failed.push(subtotal ? "items=subtotal" : "items=total");
      }
    }
    scored.push({ values, held, failed, cost, score: cost - 10 * held.length + 3 * failed.length, difference, itemFix });
  }
  scored.sort((a, b) => a.score - b.score || a.cost - b.cost);
  const best = scored[0];
  const sameValues = (a: Scored, b: Scored) => FIELDS.every((name) => (a.values[name]?.minor ?? null) === (b.values[name]?.minor ?? null));
  const rival = scored.find((other) => other !== best && !sameValues(other, best) && other.held.length >= best.held.length && other.held.length > 0 && other.cost - best.cost <= 1);
  const ambiguous = rival !== undefined;
  const arithmetic = best.held.find((code) => code.endsWith("=total") && code.startsWith("subtotal"));
  const status = {} as Record<ReceiptAmountField, FieldStatus>;
  for (const name of FIELDS) {
    const value = best.values[name];
    if (!value) { status[name] = "missing"; continue; }
    // Which identities involve this field with its chosen value.
    const inArithmetic = arithmetic !== undefined && (name === "total" || name === "subtotal" || arithmetic.includes(name) || (name === "tax" && input.taxIncluded));
    const taxUnused = name === "tax" && arithmetic !== undefined && !arithmetic.includes("tax");
    const proven = (inArithmetic && !taxUnused)
      || (name === "total" && best.held.includes("tender=total"))
      || (name === "total" && best.held.includes("items=total"))
      || (name === "subtotal" && best.held.includes("items=subtotal"));
    status[name] = ambiguous && (rival!.values[name]?.minor ?? null) !== value.minor ? "ambiguous"
      : proven ? (value.edits.length === 0 ? "proven" : "repaired")
        : best.failed.length > 0 && (name === "total" || name === "subtotal") ? "conflict" : "read";
  }
  const itemsHeld = best.held.some((code) => code.startsWith("items="));
  const items = input.items.map((list, index) => {
    const value = best.itemFix?.index === index ? best.itemFix.value : list[0] ?? null;
    return { value, status: (!value ? "missing" : itemsHeld ? (value.edits.length === 0 ? "proven" : "repaired") : "read") as FieldStatus };
  });
  return { values: best.values, status, items, held: best.held, failed: best.failed, ambiguous, differenceMinor: best.difference };
}
