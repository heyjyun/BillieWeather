// OCR Stage H2: confidence, correction and financial safety. See docs/architecture/ocr/FINANCIAL_SAFETY.md.
export * from "./types";
export { analyzeAndAssess, assessBatch, assessFinancialDocument, distributionFlags, MAX_ASSESSED_ROWS, type BatchAssessment, type SafetyOptions } from "./assess";
export { chainWitnesses, currencyGrade, dateWitnesses, type DateWitness } from "./statementSafety";
export { MAX_REPAIR_SPAN, repairSpans, type BrokenSpan, type CorrectionCandidate, type SpanRepair } from "./corrections";
export { shadowFinancialSafety, type ShadowReport, type ShadowSuggestion } from "./shadow";
