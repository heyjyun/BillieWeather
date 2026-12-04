import { ocrWorkflowEnabled } from "../services/ocrFeature";
import { ProgressIndicator, useOperation } from "../components/Interaction";
import { CURRENCIES, type Currency } from "@billie/shared-types";
import {
  allCategories, ImportError, ImportPipelineError, isPdf, markPdfDuplicates, normalizeRegion, reviseDraft, STATEMENT_REGIONS, MAX_IMPORT_BYTES, templateFrom,
  type ImportContext, type ImportDraft, type ImportReport, type RegionDetection, type RegionSource, type ReviewedPdfRow,
} from "@billie/finance-core";
import { useEffect, useRef, useState } from "react";
import { PageHeading } from "../components/common";
import { DocumentPicker } from "../components/DocumentPicker";
import { ImportPreview } from "../components/ImportPreview";
import { PdfReview, usePdfMessages } from "../components/PdfReview";
import { RegionNotice, useRegionName } from "../components/RegionNotice";
import { currencyOptions, SearchableSelect } from "../components/SearchableSelect";
import { useFocusWhenLost } from "../hooks/useFocus";
import { useFinance } from "../hooks/useFinance";
import { interpolate, useI18n } from "../i18n";
import importErrors from "../i18n/importErrors.json";
import { openFailure } from "../services/databases";
import { randomId } from "../services/ids";
import { importPdfReview, previewPdfFile, type PdfReview as Review } from "../services/importFile";
import { DocumentTooLarge, statementExtensions, type LocalDocument } from "../services/documentInput";
import { StoreError, type FinanceStore } from "../services/store";
import { usePersonal } from "../hooks/usePersonal";
import { RecognitionFailure, RecognitionNotices, RecognitionStatus, useRecognitionCopy } from "../components/ocr/Recognition";
import { advance as advanceProgress, START, type RecognitionProgress } from "../components/ocr/progress";
import { recordOcrCorrections } from "../components/ocr/corrections";
import type { RecognitionEvent } from "../services/ocr/readLocalDocument";
import { commitDraft, detectDraftRegion, ImportBlockedError, importContext, importDraftFile, importScannedPdf, UNIVERSAL_ACCEPT } from "../services/universalImport";

type History = Awaited<ReturnType<FinanceStore["importHistory"]>>;
/** A file waiting for review. The region in effect is `context.categorizer.region`; `region` says how it was decided and what detection found. */
/** `notice`: how an OCR draft was read (on-device backup method, readings without a second check). */
type Waiting = { draft: ImportDraft; context: ImportContext; region: { source: RegionSource | null; detection: RegionDetection }; notice?: Pick<RecognitionProgress, "fallback" | "unverified"> };

/**
 * Local OCR statistics for a committed OCR draft: each row's date, description and amount were read, and
 * the person's edits of those fields are the corrections (counts only, nothing about the rows themselves).
 */
function recordDraftCorrections(draft: ImportDraft): void {
  if (!draft.ocr || (draft.format !== "image" && draft.format !== "pdf_scanned")) return;
  const rows = draft.rows.filter((row) => row.status !== "rejected");
  const ids = new Set(rows.map((row) => row.id));
  const changed = Object.entries(draft.edits).reduce((sum, [id, edit]) => sum + (ids.has(id) && edit ? (["transactionDate", "description", "amount"] as const).filter((key) => edit[key] !== undefined).length : 0), 0);
  recordOcrCorrections(draft.ocr.engine.id, "statement", { fields: rows.length * 3, changed });
}

const importCurrencies = currencyOptions(CURRENCIES);

/** The optional Country / Region dropdown. "" means Not specified. */
function RegionSelect({ id, value, onChange, disabled, label }: { id?: string; value: string; onChange: (code: string) => void; disabled?: boolean; label: string }) {
  const { m } = useI18n();
  const name = useRegionName();
  const options = [{ value: "", label: m.universal.region.none }, ...STATEMENT_REGIONS.map((code) => ({ value: code, label: name(code) }))];
  return <SearchableSelect id={id} aria-label={label} kind="region" options={options} value={value} disabled={disabled} onChange={onChange} />;
}

export function Import({ onReceipt }: { onReceipt?: () => void } = {}) {
  const { m, t, locale } = useI18n();
  const pdf = usePdfMessages();
  const { store, refresh, currency: deviceCurrency, statements, customCategories } = useFinance();
  const [currency, setCurrency] = useState<Currency>(deviceCurrency ?? "USD");
  // Optional; starts as Not specified for every visit and is never guessed.
  const [region, setRegion] = useState("");
  const [editingRegion, setEditingRegion] = useState<{ key: string; value: string } | null>(null);
  const regionName = useRegionName();
  const [filesDone, setFilesDone] = useState<{count: number; total: number} | null>(null);
  const op = useOperation();
  const busy = op.active !== null;
  // `imported`: a statement was just added, so the message opens with "All set, Jyun!".
  const [message, setMessage] = useState<{ tone: "ok" | "warn" | "error"; text: string; imported?: boolean } | null>(null);
  const { p: personal, say } = usePersonal();
  // Files waiting for review, first one shown. Kept in memory only; nothing is written until confirmed.
  const [drafts, setDrafts] = useState<Waiting[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [history, setHistory] = useState<History>([]);
  const [reversing, setReversing] = useState<string | null>(null);
  // Set while an on-device OCR engine is reading; Stop aborts it and nothing is imported.
  const reader = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; reader.current?.abort(); };
  }, []);
  const [recognition, setRecognition] = useState<AbortController | null>(null);
  // Progress of the file being read (real page counts, the automatic switch to the backup method).
  const [progress, setProgress] = useState<RecognitionProgress>(START);
  // Files that could not be read stay in memory (never on disk) so they can be retried without choosing them again.
  const [failed, setFailed] = useState<Array<{ name: string; bytes: Uint8Array; message: string }>>([]);
  const rc = useRecognitionCopy();
  const x = m.import;
  const u = m.universal;

  useEffect(() => {
    let live = true;
    void store.importHistory().then((items) => live && setHistory(items));
    return () => {
      live = false;
    };
  }, [store, statements]);

  function errorText(error: unknown): string {
    if (error instanceof DocumentTooLarge) return u.errors.file_too_large;
    if (error instanceof ImportPipelineError) return u.errors[error.code] ?? x.genericError;
    if (error instanceof ImportBlockedError) return u.errors.blocked;
    if (error instanceof ImportError || error instanceof StoreError) {
      const translated = (importErrors as Record<string, Record<string, string>>)[locale]?.[error.code];
      if (translated) return interpolate(translated, error.vars);
    }
    // The database refused (locked, full, no permission…): say which, and that nothing was saved.
    const refused = openFailure(String((error as Error)?.message ?? error));
    return refused === "other" ? x.genericError : `${x.genericError} ${m.boot.failure[refused]}`;
  }

  async function onFiles(files: LocalDocument[]) {
    if (!files.length) return;
    if (!op.begin("import")) return;
    const errors: string[] = [];
    const retained: Array<{ name: string; bytes: Uint8Array; message: string }> = [];
    const pendingPdf: Review[] = [];
    const pending: Waiting[] = [];
    const cur = deviceCurrency ?? currency;
    const chosenRegion = normalizeRegion(region);
    const chosenSource: RegionSource | null = chosenRegion ? "user" : null;
    const waitingItem = async (draft: ImportDraft, notice?: Waiting["notice"]): Promise<Waiting> => ({
      draft, context: await importContext(store, chosenRegion), region: { source: chosenSource, detection: detectDraftRegion(draft) },
      ...(notice && (notice.fallback || notice.unverified) ? { notice: { fallback: notice.fallback, unverified: notice.unverified } } : {}),
    });

    try {
      if (files.length > 1) setFilesDone({count: 0, total: files.length});
      for (const file of files) {
        if (!mounted.current) break;
        let bytes: Uint8Array | null = null;
        try {
          bytes = await file.read(MAX_IMPORT_BYTES);
          if (!mounted.current) break;
          const controller = new AbortController();
          reader.current = controller;
          let live = START;
          setProgress(START);
          const onEvent = (event: RecognitionEvent) => { if (!controller.signal.aborted) { live = advanceProgress(live, event); setProgress(live); } };
          if (ocrWorkflowEnabled("scanned_pdf")) setRecognition(controller);
          try {
            if (isPdf(bytes, file.name)) {
              const scanned = await importScannedPdf(store, bytes, file.name, cur, controller.signal, chosenRegion, onEvent);
              if (scanned) pending.push(await waitingItem(scanned.draft, live));
              if (!scanned?.allPages) pendingPdf.push(await previewPdfFile(store, bytes, file.name, cur, chosenRegion, chosenSource));
            } else {
              const draft = await importDraftFile(store, bytes, file.name, cur, controller.signal, chosenRegion, onEvent);
              pending.push(await waitingItem(draft, live));
            }
          } finally {
            reader.current = null;
            setRecognition(null);
          }
        } catch (error) {
          const message = t("import.failed", { file: file.name, message: errorText(error) });
          // A read that failed or was cancelled keeps the file for a retry; a refused file (too large, duplicate, wrong format) does not.
          const retryable = bytes !== null && error instanceof ImportPipelineError && ["ocr_failed", "ocr_cancelled", "ocr_unavailable"].includes(error.code);
          if (retryable) retained.push({ name: file.name, bytes: bytes!, message: error.code === "ocr_cancelled" ? `${file.name}: ${rc.cancelled}` : message });
          else errors.push(message);
        } finally {
          setFilesDone(value => value && {...value, count: value.count + 1});
        }
      }
      setReviews((current) => [...current, ...pendingPdf]);
      setDrafts((current) => [...current, ...pending]);
      setFailed((current) => [...current, ...retained]);
      setMessage(errors.length ? { tone: "error", text: errors.join(" ") } : null);
    } finally {
      setFilesDone(null);
      op.end();
    }
  }

  /** After one import is saved, the others are re-checked against what is now stored (duplicates). */
  async function advance(rest: Waiting[]) {
    // Each waiting file keeps the region it was chosen with.
    const next = await Promise.all(rest.map(async (item) => {
      const context = await importContext(store, item.context.categorizer.region);
      return { ...item, draft: reviseDraft(item.draft, {}, context), context };
    }));
    setDrafts(next);
  }

  async function confirmDraft(draft: ImportDraft, context: ImportContext, regionInfo: Waiting["region"], template: { name: string } | null) {
    if (!op.begin("import")) return;
    setReviewError(null);
    try {
      if (template && draft.source.kind === "table" && draft.headerRow !== null) {
        await store.saveTemplate(templateFrom({ id: randomId(), name: template.name, institution: draft.preamble.institution, headers: draft.headers,
          mapping: draft.mapping, conventions: { ...draft.conventions, decimal: draft.effective.decimal, currency: draft.effective.currency }, now: new Date().toISOString() }));
      }
      const result = await commitDraft(store, draft, context, { source: regionInfo.source, detection: regionInfo.detection });
      recordDraftCorrections(draft);
      await refresh();
      const skipped = draft.rows.filter((row) => row.status !== "rejected").length - result.transactions;
      setMessage({ tone: "ok", text: interpolate(u.result, { file: draft.filename, count: result.transactions, skipped, rejected: draft.summary.rejected }), imported: result.transactions > 0 });
      await advance(drafts.slice(1));
    } catch (error) {
      setReviewError(errorText(error));
    } finally {
      op.end();
    }
  }

  /** "Use detected region" before import: the categorizer switches to it and the preview is recomputed. Edits are kept. */
  async function acceptDraftRegion(code: string) {
    const context = await importContext(store, normalizeRegion(code));
    setDrafts((list) => list.length === 0 ? list : [{ ...list[0], draft: reviseDraft(list[0].draft, {}, context), context, region: { ...list[0].region, source: "suggestion" } }, ...list.slice(1)]);
  }

  function keepDraftRegion() {
    setDrafts((list) => list.length === 0 ? list : [{ ...list[0], region: { ...list[0].region, source: "user_confirmed" } }, ...list.slice(1)]);
  }

  function updateReview(review: Review, change: Partial<Review>) {
    setReviews((list) => list.map((item) => (item === review ? { ...item, ...change } : item)));
  }

  /** "Use detected region" for an import that is already saved: set it, then reclassify (only automatic categories can change). */
  async function acceptHistoryRegion(item: History[number], code: string) {
    if (!op.begin("import")) return;
    try {
      const count = await store.record("region", async (book) => {
        await book.setStatementRegion(item.statementIds, code, "suggestion");
        return book.reclassifyStatements(item.statementIds);
      });
      await refresh();
      setHistory(await store.importHistory());
      setMessage({ tone: "ok", text: interpolate(u.region.accepted, { file: item.filename, region: regionName(code), count }) });
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      op.end();
    }
  }

  async function keepHistoryRegion(item: History[number]) {
    if (!op.begin("import")) return;
    try {
      await store.keepStatementRegion(item.statementIds);
      setHistory(await store.importHistory());
      setMessage({ tone: "ok", text: interpolate(u.region.kept, { file: item.filename }) });
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      op.end();
    }
  }

  function cancelDraft(draft: ImportDraft) {
    setDrafts((current) => current.slice(1));
    setReviewError(null);
    setMessage({ tone: "ok", text: interpolate(u.cancelled, { file: draft.filename }) });
  }

  async function confirmReview(review: Review, rows: ReviewedPdfRow[]) {
    if (!op.begin("import")) return;
    setReviewError(null);
    try {
      const result = await importPdfReview(store, review, rows);
      setReviews((current) => current.filter((item) => item !== review));
      setMessage({ tone: "ok", text: `${review.filename}: ${pdf.backend("pdf_review_imported", { count: result.count })}`, imported: result.count > 0 });
      await refresh();
      const index = await store.dedupeIndex();
      setReviews((current) => current.map((item) => ({ ...item, draft: markPdfDuplicates(item.draft, index) })));
    } catch (error) {
      setReviewError(errorText(error));
    } finally {
      op.end();
    }
  }

  function cancelReview(review: Review) {
    setReviews((current) => current.filter((item) => item !== review));
    setReviewError(null);
    setMessage({ tone: "ok", text: t("import.reviewDiscarded", { file: review.filename }) });
  }

  async function reverse(item: History[number]) {
    if (!op.begin("import")) return;
    try {
      const removed = await store.reverseImport(item.statementIds);
      await refresh();
      setMessage({ tone: "ok", text: interpolate(u.history.reversed, { file: item.filename, count: removed }) });
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      setReversing(null);
      op.end();
    }
  }

  async function saveRegion(item: History[number], value: string) {
    if (!op.begin("import")) return;
    try {
      await store.setStatementRegion(item.statementIds, normalizeRegion(value));
      await refresh();
      setHistory(await store.importHistory()); // the statement list itself may be unchanged
      setEditingRegion(null);
      setMessage({ tone: "ok", text: interpolate(u.region.saved, { file: item.filename }) });
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      op.end();
    }
  }

  async function reclassify(item: History[number]) {
    if (!op.begin("import")) return;
    try {
      const count = await store.reclassifyStatements(item.statementIds);
      await refresh();
      setMessage({ tone: "ok", text: interpolate(u.region.reclassified, { file: item.filename, count }) });
    } catch (error) {
      setMessage({ tone: "error", text: errorText(error) });
    } finally {
      op.end();
    }
  }

  const reportLine = (reports: ImportReport[]) => {
    const sum = (pick: (report: ImportReport) => number) => reports.reduce((total, report) => total + pick(report), 0);
    return interpolate(u.history.report, { accepted: sum((r) => r.accepted), duplicates: sum((r) => r.skippedDuplicates), rejected: sum((r) => r.rejected.length) });
  };

  const [current] = drafts;
  const [currentPdf] = reviews;
  // After an import, a cancel or a file that could not be read: the result is where focus continues.
  const result = useFocusWhenLost<HTMLParagraphElement>(current || currentPdf || busy ? null : message);
  return (
    <>
      <PageHeading eyebrow={x.eyebrow} title={x.title} />
      {current ? (
        <>
          {drafts.length + reviews.length > 1 && <p className="bw-message bw-message-warn" role="status">{interpolate(u.waiting, { count: drafts.length + reviews.length - 1 })}</p>}
          <RegionNotice selected={current.context.categorizer.region} source={current.region.source} detection={current.region.detection} busy={busy}
            onAccept={(code) => void acceptDraftRegion(code)} onKeep={keepDraftRegion} />
          {current.notice && <RecognitionNotices progress={current.notice} />}
          <ImportPreview key={current.draft.fileSha256} draft={current.draft} context={current.context} categories={allCategories(customCategories)} busy={busy} error={reviewError}
            onChange={(draft) => setDrafts((list) => [{ ...list[0], draft }, ...list.slice(1)])}
            onConfirm={(draft, template) => void confirmDraft(draft, current.context, current.region, template)} onCancel={() => cancelDraft(current.draft)} />
        </>
      ) : currentPdf ? (
        <>
          {reviews.length > 1 && <p className="bw-message bw-message-warn" role="status">{t("import.reviewQueued", { count: reviews.length - 1 })}</p>}
          <RegionNotice selected={currentPdf.region} source={currentPdf.regionSource} detection={currentPdf.detection} busy={busy}
            onAccept={(code) => updateReview(currentPdf, { region: normalizeRegion(code), regionSource: "suggestion" })}
            onKeep={() => updateReview(currentPdf, { regionSource: "user_confirmed" })} />
          <PdfReview key={currentPdf.sha256} review={currentPdf} busy={busy} error={reviewError}
            onConfirm={(rows) => void confirmReview(currentPdf, rows)} onCancel={() => cancelReview(currentPdf)} />
        </>
      ) : (
        <section className="bw-panel bw-import">
          <p>{x.intro}</p>
          <div className="bw-field">
            <label htmlFor="import-currency">{x.currency}</label>
            <SearchableSelect id="import-currency" kind="currency" options={importCurrencies} value={deviceCurrency ?? currency}
              disabled={Boolean(deviceCurrency)} onChange={(value) => setCurrency(value as Currency)}
              aria-describedby={deviceCurrency ? "import-currency-help" : undefined} />
            {deviceCurrency && <small id="import-currency-help">{x.currencyLocked}</small>}
          </div>
          <div className="bw-field">
            <label htmlFor="import-region">{u.region.label}</label>
            <RegionSelect id="import-region" label={u.region.label} value={region} disabled={busy} onChange={setRegion} />
            <small>{u.region.help}</small>
          </div>
          {filesDone && <ProgressIndicator label={x.importing} value={filesDone.count} max={filesDone.total} />}
          <DocumentPicker extensions={statementExtensions} accept={UNIVERSAL_ACCEPT + ",.pdf,application/pdf"} multiple busy={busy}
            label={recognition ? u.ocr.reading : busy ? x.importing : u.choose} help={u.requirements} onChoose={onFiles}
            onError={() => setMessage({ tone: "error", text: x.genericError })} />
          {recognition && <RecognitionStatus progress={progress} onCancel={() => recognition.abort()} />}
          {!busy && failed.map((item, index) => (
            <RecognitionFailure key={`${item.name}-${index}`} message={item.message} fileName={item.name}
              onRetry={() => { setFailed((list) => list.filter((entry) => entry !== item)); void onFiles([{ name: item.name, type: "", read: async () => item.bytes }]); }}
              onDiscard={() => setFailed((list) => list.filter((entry) => entry !== item))} />
          ))}
          {ocrWorkflowEnabled("receipt") && onReceipt && (
            <p className="bw-caption">{m.receipt.fromImport}{" "}<button type="button" className="bw-link-button" onClick={onReceipt}>{m.receipt.openFromImport}</button></p>
          )}
        </section>
      )}
      {message && (
        <p ref={result} tabIndex={-1} className={`bw-message bw-message-${message.tone}${message.imported ? " bw-message-celebrate" : ""}`} role={message.tone === "error" ? "alert" : "status"}>
          {message.imported && <strong className="bw-message-headline">{say(personal.import_done)}</strong>}
          {message.text}
        </p>
      )}
      {history.length > 0 && (
        <section className="bw-panel">
          <h2>{u.history.title}</h2>
          <ul className="bw-simple-list">
            {history.map((item) => {
              const key = item.statementIds.join(",");
              const rejected = item.reports.flatMap((report) => report.rejected.map((row) => row.row));
              return (
                <li key={key}>
                  <strong>{item.filename}</strong>
                  {item.source === "web" && <span className="bw-tag">{m.sync.fromWeb}</span>}
                  {item.accounts.length > 0 && <span className="bw-tag bw-tag-muted">{item.accounts.join(", ")}</span>}
                  <small>{t("import.historyItem", { count: item.transactionCount, date: item.importedAt.slice(0, 10) })}</small>
                  <small className="bw-muted">{item.reports.length > 0 ? reportLine(item.reports) : u.history.legacy}</small>
                  {item.source === "local" && (editingRegion?.key === key ? (
                    <span role="group">
                      <RegionSelect label={u.region.label} value={editingRegion.value} disabled={busy} onChange={(value) => setEditingRegion({ key, value })} />{" "}
                      <button type="button" className="bw-button bw-button-small" disabled={busy} onClick={() => void saveRegion(item, editingRegion.value)}>{u.region.save}</button>{" "}
                      <button type="button" className="bw-link-button" onClick={() => setEditingRegion(null)}>{u.region.cancel}</button>
                    </span>
                  ) : (
                    <span>
                      <small className="bw-muted">{interpolate(u.region.tag, { region: regionName(item.region) })}</small>{" "}
                      {item.detection.detectedRegion && (
                        <><small className="bw-muted">{interpolate(u.region.detectedTag, { region: regionName(item.detection.detectedRegion), confidence: (u.region.confidence as Record<string, string>)[item.detection.confidence ?? "low"] })}</small>{" "}</>
                      )}
                      <button type="button" className="bw-link-button" disabled={busy} onClick={() => setEditingRegion({ key, value: item.region ?? "" })}>{u.region.change}</button>{" "}
                      <button type="button" className="bw-link-button" disabled={busy} onClick={() => void reclassify(item)}>{u.region.reclassify}</button>
                    </span>
                  ))}
                  {item.source === "local" && editingRegion?.key !== key && (
                    <RegionNotice selected={item.region} source={item.regionSource} detection={item.detection} busy={busy}
                      onAccept={(code) => void acceptHistoryRegion(item, code)} onKeep={() => void keepHistoryRegion(item)} />
                  )}
                  {rejected.length > 0 && <small className="bw-muted">{interpolate(u.history.rejectedRows, { rows: rejected.slice(0, 20).join(", ") })}</small>}
                  {item.source === "local" && (reversing === key ? (
                    <span role="group">
                      <small>{interpolate(u.history.reverseConfirm, { count: item.transactionCount })}</small>{" "}
                      <button type="button" className="bw-button bw-button-small bw-button-danger" disabled={busy} onClick={() => void reverse(item)}>{u.history.reverseYes}</button>{" "}
                      <button type="button" className="bw-link-button" onClick={() => setReversing(null)}>{u.history.reverseNo}</button>
                    </span>
                  ) : (
                    <button type="button" className="bw-link-button" disabled={busy} onClick={() => setReversing(key)}>{u.history.reverse}</button>
                  ))}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
