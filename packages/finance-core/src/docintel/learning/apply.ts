// Applies learned hints to one analysis, and only where the document's own evidence is ambiguous or absent.
import type { OcrResult } from "../../universal/ocr";
import { analyzeFinancialDocument, type AnalyzeOptions } from "../analyze";
import type { FinDocType, FinancialDocument } from "../ir";
import { layoutSignature } from "./signature";
import { hintsFor } from "./store";
import type { AdaptiveState, LearnedHint, LearningScope } from "./types";

export interface IgnoredHint { hint: LearnedHint; reason: string }

export interface LearningResult {
  document: FinancialDocument;
  hintsApplied: LearnedHint[];
  hintsIgnored: IgnoredHint[];
  signature: string;
}

const DOC_TYPES: readonly string[] = ["receipt", "invoice", "bank_statement", "card_statement", "transaction_screenshot"];

export function analyzeWithLearning(ocr: OcrResult, options: AnalyzeOptions, state: AdaptiveState, scope: LearningScope): LearningResult {
  const first = analyzeFinancialDocument(ocr, options);
  const signature = layoutSignature(first);
  const hints = hintsFor(state, scope, signature);
  const applied: LearnedHint[] = [];
  const ignored: IgnoredHint[] = [];
  const next: AnalyzeOptions = { ...options };
  const skip = (hint: LearnedHint, reason: string) => ignored.push({ hint, reason });

  for (const hint of hints) {
    switch (hint.kind) {
      case "date_order":
        if (options.dateOrder) skip(hint, "person_chose");
        else if (!first.issues.some((issue) => issue.code === "date_order_ambiguous")) skip(hint, "document_not_ambiguous");
        else if (hint.value !== "dmy" && hint.value !== "mdy" && hint.value !== "ymd") skip(hint, "invalid_value");
        else { next.dateOrder = hint.value; applied.push(hint); }
        break;
      case "book_currency": {
        const field = first.currency;
        const weak = field.status === "ambiguous" || field.value === null || field.evidence.some((item) => item.code === "book_currency_default");
        if (options.currency) skip(hint, "person_chose");
        else if (!weak) skip(hint, "document_states_currency");
        else if (!/^[A-Z]{3}$/.test(hint.value)) skip(hint, "invalid_value");
        else { next.deviceCurrency = hint.value; applied.push(hint); } // the weak, book-currency channel; never `currency`
        break;
      }
      case "decimal_mark":
        if (options.decimal) skip(hint, "person_chose");
        else if (!first.issues.some((issue) => issue.code === "decimal_ambiguous")) skip(hint, "document_not_ambiguous");
        else if (hint.value !== "." && hint.value !== ",") skip(hint, "invalid_value");
        else { next.decimal = hint.value; applied.push(hint); }
        break;
      case "doc_type":
        if (options.docTypeHint) skip(hint, "person_chose");
        else if (!first.issues.some((issue) => issue.code === "doc_type_uncertain" && issue.severity === "review")) skip(hint, "document_not_ambiguous");
        else if (!DOC_TYPES.includes(hint.value)) skip(hint, "invalid_value");
        else { next.docTypeHint = hint.value as FinDocType; applied.push(hint); }
        break;
      default:
        // sign_frame, merchant_alias and row_rejected act after analysis (review screens, categorisation); recorded, not applied here.
        skip(hint, "not_applicable_at_analysis");
    }
  }
  const document = applied.length === 0 ? first : analyzeFinancialDocument(ocr, next);
  return { document, hintsApplied: applied, hintsIgnored: ignored, signature };
}
