// Import one statement file from the device into the local database.
// CSV files are imported directly. PDF statements are read on this device; when nothing
// looks unclear they are imported straight away, otherwise they come back as a draft for
// the person to review (like the website). Drafts live only in memory, never on disk.
//
// A text PDF is account-aware like every other import: the account the statement names is
// detected from its text (finance-core pdfAccountIdentity), its rows are compared with what is
// already stored by the shared duplicate detector (markPdfDuplicates), and any match sends the
// draft to review instead of importing it. Nothing is dropped or duplicated without a person seeing it.
import type { Currency } from "@billie/shared-types";
import {
  accountTypeFromLegacy, checkPdfBytes, decodeStatementBytes, detectRegion, extractPdfStatement, ImportError, isBusinessCategory, isPdf, markPdfDuplicates, parseStatement, pdfDraftToStatement, sha256Hex,
  type PdfDraft, type RegionDetection, type RegionSource, type ReviewedPdfRow,
} from "@billie/finance-core";
import { readPdfPages } from "./pdfText";
import { StoreError, type FinanceStore, type RegionMeta } from "./store";

export interface ImportedFile {
  kind: "imported";
  /** "pdf" when a PDF was imported without review. */
  format: "csv" | "pdf";
  statementId: number;
  recategorized: number;
  count: number;
  closingBalanceCents: number | null;
}

export interface PdfReview {
  kind: "review";
  filename: string;
  currency: Currency;
  sha256: string;
  draft: PdfDraft;
  /** Optional country/region chosen on the Import page (or an accepted suggestion); null = not specified. */
  region: string | null;
  /** How `region` was decided; null with no region. */
  regionSource?: RegionSource | null;
  /** What rule-based detection found in the PDF text. */
  detection?: RegionDetection;
}

async function checkCurrency(store: FinanceStore, currency: Currency) {
  const deviceCurrency = await store.currency();
  if (deviceCurrency && deviceCurrency !== currency) {
    throw new StoreError("currency_mismatch", `This device keeps statements in ${deviceCurrency}. Delete local data to switch currency.`, { currency: deviceCurrency });
  }
}

/** Imports a CSV or a clear PDF, or returns a PDF draft that needs review. */
export async function importFile(store: FinanceStore, bytes: Uint8Array, filename: string, currency: Currency, region: string | null = null, regionMeta?: RegionMeta): Promise<ImportedFile | PdfReview> {
  if (isPdf(bytes, filename)) return importPdf(store, bytes, filename, currency, region, regionMeta?.source ?? null);
  await checkCurrency(store, currency);
  const text = decodeStatementBytes(bytes, filename);
  const parsed = parseStatement(text, { filename, currency, categorizer: await store.categorizer(region) });
  const sha256 = await sha256Hex(bytes);
  const detection = detectRegion({ text, currency, dateOrder: null });
  const result = await store.importStatement({ filename, currency, sha256, parsed, region, regionMeta: { detection, ...regionMeta } });
  return { kind: "imported", format: "csv", ...result, count: parsed.rows.length, closingBalanceCents: parsed.closingBalanceCents };
}

async function importPdf(store: FinanceStore, bytes: Uint8Array, filename: string, currency: Currency, region: string | null, regionSource: RegionSource | null): Promise<ImportedFile | PdfReview> {
  const review = await previewPdfFile(store, bytes, filename, currency, region, regionSource);
  if (!review.draft.autoImportable) return review;
  try {
    return await importPdfReview(store, review, review.draft.rows.map((row) => ({ ...row, include: true })));
  } catch (error) {
    // Keep the draft for review if the import itself is refused (for example, a duplicate).
    if (error instanceof ImportError) return review;
    throw error;
  }
}

/** Same extraction and duplicate checks as the established importer, with no write. */
export async function previewPdfFile(store: FinanceStore, bytes: Uint8Array, filename: string, currency: Currency,
  region: string | null = null, regionSource: RegionSource | null = null): Promise<PdfReview> {
  await checkCurrency(store, currency);
  const base = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
  checkPdfBytes(bytes, base);
  const sha256 = await sha256Hex(bytes);
  // Like the website: say "already imported" before spending time reading the file.
  if ((await store.statements()).some((statement) => statement.sha256 === sha256)) {
    throw new StoreError("statement_duplicate", "This statement was already imported.");
  }
  const pages = await readPdfPages(bytes);
  const draft = markPdfDuplicates(extractPdfStatement(pages, { currency }), await store.dedupeIndex());
  const detection = detectRegion({ text: pages.join("\n"), currency });
  return { kind: "review", filename: base, currency, sha256, draft, region, regionSource: region ? regionSource ?? "user" : null, detection };
}

/** Imports the rows a person reviewed (included rows only). */
export async function importPdfReview(store: FinanceStore, review: PdfReview, rows: ReviewedPdfRow[]): Promise<ImportedFile> {
  await checkCurrency(store, review.currency);
  const categorizer = await store.categorizer(review.region);
  const parsed = pdfDraftToStatement(review.draft, rows, { currency: review.currency, categorizer });
  const account = review.draft.account;
  const accountType = account?.key ? accountTypeFromLegacy(account.kind, "local") : null;
  if (accountType) {
    // The account type changes what money in means: on a credit card it is a refund or a repayment, never income.
    for (const row of parsed.rows) {
      row.category = categorizer.categorize(row.description, row.amountCents, accountType);
      // Any Business subcategory, as in parseStatement (a root-name comparison missed "Software & services").
      row.taxReview = isBusinessCategory(categorizer, row.category);
    }
  }
  const result = await store.importStatement({ filename: review.filename, currency: review.currency, sha256: review.sha256, parsed, region: review.region,
    regionMeta: { source: review.regionSource, detection: review.detection }, account, format: "pdf_text" });
  return { kind: "imported", format: "pdf", ...result, count: parsed.rows.length, closingBalanceCents: parsed.closingBalanceCents };
}
