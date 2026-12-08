// Financial Document Intelligence (OCR Stage H1). See docs/architecture/ocr/DOCUMENT_INTELLIGENCE.md.
export * from "./ir";
export { analyzeFinancialDocument, type AnalyzeOptions } from "./analyze";
export { amountReadings, dateReadings, tokenKind, type AmountContext, type AmountReading, type DateReading } from "./lexical";
export { solveChain, solveReceipt, type Candidate, type ChainResult, type ChainRow, type ReceiptCandidates, type ReceiptSolution } from "./constraints";
export { layoutDocument, layoutPage } from "./layout";
export { BRIDGE_HEADERS, BRIDGE_REVIEW_CONFIDENCE, bridgedReviewCells, statementToSourceTable, understoodStatementTable, type StructuredFallback, type StructuredReadInfo } from "./bridge";
