// Synthetic document builders for the H8 matching tests. No recognized text: only the understanding objects.
import { DOCINTEL_VERSION, emptyField, type FinancialDocument, type Field, type FieldStatus, type FinDocType, type TransactionRecord } from "../../../src/docintel/ir";
import { SAFETY_VERSION, type Decision, type DocumentAssessment, type TransactionAssessment } from "../../../src/docintel/safety/types";

export function field<T>(value: T | null, status: FieldStatus = "proven"): Field<T> {
  return { ...emptyField<T>(), value, status: value === null ? "missing" : status };
}

function baseDocument(docType: FinDocType, currency: string | null): FinancialDocument {
  return {
    version: DOCINTEL_VERSION, docType, docTypeCandidates: [], pages: [], engines: [], languages: [], currency: field(currency), exponent: 2, decimal: ".",
    institution: field<string>(null), statement: null, receipt: null, constraints: [], issues: [], accept: true,
  };
}

export interface ReceiptSpec { merchant: string | null; total: number | null; date: string | null; currency?: string | null; tip?: number | null; dueDate?: string | null; docType?: FinDocType; status?: FieldStatus }

export function receiptDoc(spec: ReceiptSpec): FinancialDocument {
  const status = spec.status ?? "proven";
  const document = baseDocument(spec.docType ?? "receipt", spec.currency === undefined ? "USD" : spec.currency);
  document.receipt = {
    merchant: field(spec.merchant, status), date: field(spec.date, status), dueDate: field(spec.dueDate ?? null, status), number: field<string>(null),
    total: field(spec.total, status), subtotal: field<number>(null), tax: field<number>(null), tip: field(spec.tip ?? null), discount: field<number>(null),
    taxIncluded: false, lineItems: [],
  };
  return document;
}

export interface RowSpec { id: string; date: string | null; amount: number | null; description?: string | null; currency?: string; status?: FieldStatus }

export function statementDoc(rows: RowSpec[], currency: string | null = "USD"): FinancialDocument {
  const document = baseDocument("bank_statement", currency);
  const transactions: TransactionRecord[] = rows.map((row, index) => ({
    id: row.id, page: 1, rows: [index], date: field(row.date, row.status ?? "proven"), postingDate: field<string>(null), description: field(row.description ?? null, "read"),
    amount: field(row.amount, row.status ?? "proven"), balance: field<number>(null), continuesAcrossPage: false,
    ...(row.currency ? { currency: field(row.currency) } : {}), issues: [], accept: true,
  }));
  document.statement = {
    columns: [], header: "found", opening: field<number>(null), closing: field<number>(null), periodStart: null, periodEnd: null, transactions,
    sign: "signed", repeatedHeaders: 0,
  };
  return document;
}

/** An assessment with the given decision per record id (amount field carries `amountDecision`, defaulting to the same). */
export function assessmentFor(decisions: Record<string, Decision | { decision: Decision; amount?: Decision }>, receipt: Decision | { decision: Decision; amount?: Decision } | null = null): DocumentAssessment {
  const norm = (value: Decision | { decision: Decision; amount?: Decision }) => (typeof value === "string" ? { decision: value, amount: value } : { decision: value.decision, amount: value.amount ?? value.decision });
  const fields = (value: ReturnType<typeof norm>, name: "amount" | "total") => [{ field: name, critical: true, decision: value.amount, dimensions: [], reasons: [] }];
  const transactions: TransactionAssessment[] = Object.entries(decisions).map(([id, raw]) => {
    const value = norm(raw);
    return { id, decision: value.decision, fields: fields(value, "amount"), witness: { kind: "individual", span: 1, balanceDoublyWitnessed: true }, tier: "t", strength: 1, reasons: [] };
  });
  const r = receipt === null ? null : norm(receipt);
  return {
    version: SAFETY_VERSION, decision: "verified_candidate", dimensions: [], symmetries: [],
    residual: { amountTokens: 0, explained: 0, accountedFor: 0, unexplained: 0, unexplainedDates: 0, unexplainedColumns: 0, unexplainedSegments: [] },
    distribution: [], transactions, receipt: r ? { decision: r.decision, fields: fields(r, "total"), tier: "t", strength: 1, reasons: [] } : null, repairs: [],
    counts: {} as DocumentAssessment["counts"], ledgerWriteAuthorized: false, budget: { rows: 0, limitReached: false, reasons: [] }, reasons: [],
  };
}
