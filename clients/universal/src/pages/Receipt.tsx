import { ocrWorkflowEnabled } from "../services/ocrFeature";
import { AsyncButton, StatusIndicator, useInteractionCopy, useOperation } from "../components/Interaction";
// Receipt capture: Scan (camera) or Upload (photo, screenshot, PDF; drag-and-drop on desktop) ->
// read on this device -> the person reviews every field (uncertain and missing ones are marked,
// never presented as fact) -> duplicate guard against the local ledger -> one manual expense or
// refund. Nothing is merged, deleted or edited automatically. "Send to BillieWeather web" is a
// separate, explicit button; nothing leaves the device otherwise.
import { allCategories, decideReconciliation, EMPTY_RECONCILE_STATE, formatMoney, type MatchResult, type ReconcileAction, type ReconcileState, type ReceiptExtraction, type ReceiptIssue } from "@billie/finance-core";
import { CURRENCIES } from "@billie/shared-types";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ReceiptSuggestion } from "../components/ReceiptSuggestion";
import { DocumentPicker } from "../components/DocumentPicker";
import { currencyOptions, SearchableSelect } from "../components/SearchableSelect";
import { categoryChoices, indented, InlineDialog, PageHeading } from "../components/common";
import { useAccount } from "../hooks/useAccount";
import { radioGroupKeys, useFocusWhenLost } from "../hooks/useFocus";
import { useFinance } from "../hooks/useFinance";
import { categoryLabel, interpolate, useI18n } from "../i18n";
import { AccountError } from "../services/account";
import { DocumentTooLarge, receiptExtensions, webDocuments, type LocalDocument } from "../services/documentInput";
import { randomId } from "../services/ids";
import { LedgerError } from "../services/ledger";
import {
  MAX_RECEIPT_BYTES, REVIEW_FIELDS, amountCents, certaintyOf, checkDuplicates, checkReceipt, entryFromReceipt, extractReceipt, fieldCheck, initialValues, localToday, manualRecognition, matchCandidates, rankedCandidates, ReceiptError, recognizeReceipt, webFields,
  type Certainty, type ReceiptFieldKey, type ReceiptValues, type RecognizedReceipt,
} from "../services/receipt";
import { CheckNote, RecognitionDiagnostics, RecognitionFailure, RecognitionNotices, RecognitionStatus, useRecognitionCopy } from "../components/ocr/Recognition";
import { advance, START, type RecognitionProgress } from "../components/ocr/progress";
import { FieldSuggestion, LineItemSuggestion } from "../components/ocr/FieldSuggestion";
import { ReconcileList } from "../components/ocr/ReconcileList";
import { ShadowSafetyPanel } from "../components/ocr/ShadowSafetyPanel";
import type { ReceiptFieldSuggestion } from "../services/ocr/receiptSuggestions";
import { shadowReceiptView } from "../services/ocr/shadowReview";
import { countCorrections, recordOcrCorrections } from "../components/ocr/corrections";
import { sendReceipt, type WebReceiptResult } from "../services/receiptUpload";
/** Photos and scans of receipts are read only when the "receipt" OCR workflow is on in this build. */
const RECEIPT_OCR = ocrWorkflowEnabled("receipt");

/** One capture: what was read, kept in memory only until it is saved or discarded. */
interface Capture {
  /** Fixed for this capture: the website's idempotency key for "Send", and the local double-save guard. */
  id: string;
  recognized: RecognizedReceipt;
  extraction: ReceiptExtraction;
  file: { bytes: Uint8Array; filename: string; contentType: string };
  /** Filled in by hand: nothing was recognised, so nothing is marked as read and nothing is sent to the website. */
  manual: boolean;
  /** Read by the on-device backup method, and/or partly without a second check (then every read value needs review). */
  notice: { fallback: boolean; unverified: boolean };
}

/** The chosen document, kept in memory until it is saved or discarded, so a failed read can be retried without choosing it again. */
type Kept = { bytes: Uint8Array; name: string; type: string };

type Guard = { result: MatchResult; pick: number | string | null };
type Done = { kind: "saved" | "savedRefund" | "kept"; description: string; amount: string };

/** Fields the person must look at before saving when they were not read reliably. */
const KEY_FIELDS: ReceiptFieldKey[] = ["merchant", "date", "total", "currency"];
/** Review fields the shared financial rules check. */
const REVIEW_CHECKED: ReceiptFieldKey[] = ["merchant", "date", "currency", "total", "subtotal", "tax", "discount", "tip"];
/** Reasons the form already reports in its own words (required fields, the book's currency). */
const COVERED = new Set(["missing", "not_positive", "currency_differs_from_book"]);

const contentTypeOf = (file: { type: string }, recognized: RecognizedReceipt) => file.type || (recognized.source === "image" ? "image/jpeg" : "application/pdf");

export function Receipt() {
  const { m, locale } = useI18n();
  const x = m.receipt;
  const { store, refresh, transactions, accounts, customCategories, categoryTree, currency: bookCurrency } = useFinance();
  const { getToken } = useAccount();
  const [capture, setCapture] = useState<Capture | null>(null);
  const [values, setValues] = useState<ReceiptValues | null>(null);
  const [edited, setEdited] = useState<Set<ReceiptFieldKey>>(new Set());
  const [category, setCategory] = useState("Uncategorized");
  const [categorySuggested, setCategorySuggested] = useState(false);
  const [accountId, setAccountId] = useState<number | "">("");
  const [checked, setChecked] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [guard, setGuard] = useState<Guard | null>(null);
  // B6: confirm / reject / undo / reconsider decisions, kept for this session only (no table stores them yet).
  const [decisions, setDecisions] = useState<ReconcileState>(EMPTY_RECONCILE_STATE);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState<AbortController | null>(null);
  const [progress, setProgress] = useState<RecognitionProgress>(START);
  const [kept, setKept] = useState<Kept | null>(null);
  const rc = useRecognitionCopy();
  const reader = useRef<AbortController | null>(null);
  // The progress of the read in flight, folded synchronously so the review can tell how it was read.
  const live = useRef<RecognitionProgress>(START);
  useEffect(() => () => reader.current?.abort(), []);
  const scan = useOperation();
  const copy = useInteractionCopy();
  const op = useOperation();
  const busy = op.active !== null;
  const [web, setWeb] = useState<{ tone: "ok" | "error"; text: string; result?: WebReceiptResult } | null>(null);
  const upload = useOperation();
  const sending = upload.active !== null;
  // Captures already written to the ledger: a second press (double click, retry) never adds a second entry.
  const saved = useRef(new Set<string>());
  const inFlight = useRef(false);

  // The review form, then the result: each replaces the control that led to it.
  const failure = useFocusWhenLost<HTMLParagraphElement>(error);
  const stage = useFocusWhenLost<HTMLHeadingElement & HTMLParagraphElement>(`${capture?.id}-${done?.kind}`);
  const liveAccounts = useMemo(() => accounts.filter((account) => !account.archived), [accounts]);
  // A purchase never goes to the income or transfer tree.
  const purchaseCategory = (name: string) => categoryTree.kindOf(name) !== "income" && categoryTree.kindOf(name) !== "transfer";
  const categories = useMemo(() => allCategories(customCategories).filter((name) => categoryTree.kindOf(name) !== "income" && categoryTree.kindOf(name) !== "transfer"), [customCategories, categoryTree]);
  const account = liveAccounts.find((item) => item.id === accountId);
  const book = account?.currency ?? bookCurrency ?? null;

  function reset() {
    setCapture(null); setValues(null); setEdited(new Set()); setChecked(false); setProblems([]); setGuard(null); setDone(null); setError(""); setWeb(null); setKept(null); setDecisions(EMPTY_RECONCILE_STATE);
  }

  async function onFile(files: LocalDocument[]) {
    const file = files[0];
    if (!file || reader.current) return;
    reset();
    let bytes: Uint8Array;
    try {
      bytes = await file.read(MAX_RECEIPT_BYTES);
    } catch (caught) {
      setError(x.errors[caught instanceof DocumentTooLarge ? "too_large" : "ocr_failed"]);
      return;
    }
    const document = { bytes, name: file.name, type: file.type };
    setKept(document);
    await read(document);
  }

  /** Reads the kept document. On failure or cancel the document stays for a retry or manual completion. */
  async function read(document: Kept) {
    if (!scan.begin("scan")) return;
    setError("");
    const controller = new AbortController();
    reader.current = controller;
    setReading(controller);
    live.current = START;
    setProgress(START);
    const onEvent = (event: Parameters<typeof advance>[1]) => { if (!controller.signal.aborted) { live.current = advance(live.current, event); setProgress(live.current); } };
    try {
      const recognized = await recognizeReceipt(document.bytes, document.name, controller.signal, onEvent);
      onEvent({ type: "stage", stage: "identifying" });
      const extraction = extractReceipt(recognized.lines, { currency: bookCurrency ?? liveAccounts[0]?.currency ?? null, today: localToday() });
      onEvent({ type: "stage", stage: "preparing" });
      if (controller.signal.aborted) throw new ReceiptError("cancelled");
      await prepare(recognized, extraction, document, false);
    } catch (caught) {
      const code = controller.signal.aborted ? "cancelled" : caught instanceof ReceiptError ? caught.code : caught instanceof DocumentTooLarge ? "too_large" : "ocr_failed";
      setError(code === "cancelled" ? rc.cancelled : x.errors[code]);
    } finally {
      reader.current = null;
      setReading(null);
      scan.end();
    }
  }

  /** Nothing could be read (or the person prefers typing): the same review form, empty, with the document kept. */
  async function fillByHand() {
    if (!kept || reader.current) return;
    setError("");
    const recognized = manualRecognition();
    const extraction = { ...extractReceipt([], { currency: bookCurrency ?? liveAccounts[0]?.currency ?? null, today: localToday() }), issues: [] };
    await prepare(recognized, extraction, kept, true);
  }

  async function prepare(recognized: RecognizedReceipt, extraction: ReturnType<typeof extractReceipt>, document: Kept, manual: boolean) {
    const next = initialValues(extraction);
    const warnings = recognized.warnings ?? [];
    const notice = manual ? { fallback: false, unverified: false }
      : { fallback: live.current.fallback || warnings.includes("fallback_used"), unverified: live.current.unverified || warnings.includes("unverified_reading") };
    setCapture({ id: randomId(), recognized, extraction, file: { bytes: document.bytes, filename: document.name, contentType: contentTypeOf(document, recognized) }, manual, notice });
    setValues(next);
    // Account: the card whose last four digits the receipt shows, else the first real account.
    const byCard = next.cardLast4 ? liveAccounts.find((item) => item.last4 === next.cardLast4) : undefined;
    const byCash = next.paymentMethod === "cash" ? liveAccounts.find((item) => item.type === "cash") : undefined;
    setAccountId((byCard ?? byCash ?? liveAccounts.find((item) => !item.unassigned) ?? liveAccounts[0])?.id ?? "");
    // Category: the existing rule-based categorizer, from the merchant name. Shown as a suggestion.
    if (next.merchant) {
      const categorizer = await store.categorizer();
      const suggestion = categorizer.categorize(next.merchant, -(amountCents(next.total) ?? 1));
      const usable = purchaseCategory(suggestion) && suggestion !== "Uncategorized";
      setCategory(usable ? suggestion : "Uncategorized");
      setCategorySuggested(usable);
    } else {
      setCategory("Uncategorized");
      setCategorySuggested(false);
    }
  }

  function change(key: ReceiptFieldKey, value: string) {
    setValues((current) => (current ? { ...current, [key]: value } : current));
    setEdited((current) => new Set(current).add(key));
    setGuard(null);
  }

  // A reading the OCR layer could not double-check is never presented as read: each value it gave is uncertain.
  const certainty = (key: ReceiptFieldKey): Certainty | "edited" => {
    if (edited.has(key)) return "edited";
    if (!capture) return "missing";
    const state = certaintyOf(capture.extraction, key);
    return state === "read" && capture.notice.unverified ? "uncertain" : state;
  };
  // The shared financial rules: the receipt's arithmetic, currency precision, dates. Confidence is only a hint.
  // Development only: null elsewhere. Suggestions for a person to read; nothing here touches the form or the save.
  const shadow = useMemo(() => (capture && !capture.manual ? shadowReceiptView(capture.recognized, capture.extraction, { today: localToday(), accountCurrency: null, bookCurrency: book }) : null), [capture, book]);
  const validation = useMemo(() => (capture && values ? checkReceipt(values, capture.extraction, { edited, bookCurrency: book, manual: capture.manual }) : null), [capture, values, edited, book]);
  const statusOf = (key: ReceiptFieldKey) => (validation ? fieldCheck(validation, key) : null);
  // A typed-in receipt has nothing "read" to doubt; only the financial checks apply to it.
  const needsCheck = (!capture?.manual && KEY_FIELDS.some((key) => { const state = certainty(key); return state === "missing" || state === "uncertain"; }))
    || REVIEW_CHECKED.some((key) => statusOf(key)?.status === "needs_review");

  function validate(current: ReceiptValues): string[] {
    const found: string[] = [];
    // Values the financial rules refuse (too many decimals for the currency, negative tax, 31 November…).
    for (const key of REVIEW_CHECKED) {
      const check = statusOf(key);
      if (check?.status !== "invalid") continue;
      const reasons = check.reasons.filter((reason) => !COVERED.has(reason));
      if (reasons.length) found.push(`${fieldLabel(key)}: ${reasons.map((reason) => (rc.reasons as Record<string, string>)[reason] ?? reason).join(" ")}`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(current.date)) found.push(x.required.date);
    if (amountCents(current.total) === null) found.push(x.required.total);
    if (accountId === "") found.push(x.required.account);
    const receiptCurrency = current.currency.trim().toUpperCase();
    if (book && receiptCurrency && receiptCurrency !== book) found.push(interpolate(x.required.currency, { currency: receiptCurrency, book }));
    if (needsCheck && !checked) found.push(x.required.confirm);
    return found;
  }

  const describe = (id: number | string) => {
    const row = transactions.find((item) => item.id === id);
    if (!row) return null;
    return { date: row.bookedOn, description: row.description, amount: formatMoney(row.amountCents, book ?? "USD", locale) };
  };

  /** Confirm: checks the ledger first; only a receipt with no plausible existing entry is saved straight away. */
  async function confirm() {
    if (!capture || !values) return;
    if (saved.current.has(capture.id)) return setError(x.done.already);
    const found = validate(values);
    setProblems(found);
    if (found.length > 0) return;
    const result = checkDuplicates(values, matchCandidates(transactions, accounts, bookCurrency));
    if (result.level === "none") return save();
    setGuard({ result, pick: result.level === "ambiguous" ? null : result.best!.ids[0] });
  }

  async function save() {
    if (!capture || !values || accountId === "") return;
    if (saved.current.has(capture.id)) return setError(x.done.already);
    if (inFlight.current) return;
    inFlight.current = true;
    if (!op.begin("save")) return;
    setError("");
    try {
      const input = entryFromReceipt(values, { accountId: Number(accountId), category, words: x.note });
      await store.ledger.createEntry(input);
      saved.current.add(capture.id);
      // Local OCR statistics: how many read values were shown and how many the person corrected (counts only).
      if (!capture.manual) recordOcrCorrections(capture.recognized.engine, "receipt", countCorrections(initialValues(capture.extraction), values, REVIEW_FIELDS));
      await refresh();
      setGuard(null);
      setDone({ kind: values.direction === "refund" ? "savedRefund" : "saved", description: input.description ?? category, amount: formatMoney(input.amountCents, account?.currency ?? book ?? "USD", locale) });
    } catch (caught) {
      setError(caught instanceof LedgerError ? (caught.problems.length > 0 ? caught.problems.map((problem) => m.ledger.problems[problem]).join(" ") : m.ledger.errors[caught.code] ?? m.ledger.errors.unknown) : m.ledger.errors.unknown);
    } finally {
      inFlight.current = false;
      op.end();
    }
  }

  /** "Keep as the same purchase": nothing is added, nothing in the ledger changes. */
  function keepExisting(id: number | string | null, ids: Array<number | string> = id === null ? [] : [id]) {
    if (id === null) return setError(x.duplicate.pickFirst);
    const existing = describe(id);
    if (capture) setDecisions((state) => decideReconciliation(state, { type: "confirm", receiptRef: capture.id, ids }));
    setGuard(null);
    setDone({ kind: "kept", description: existing?.description ?? "", amount: existing?.amount ?? "" });
  }

  async function send() {
    if (!capture || !values) return;
    const token = getToken();
    if (!token) return setWeb({ tone: "error", text: x.web.signIn });
    if (!upload.begin("upload")) return;
    try {
      const result = await sendReceipt(token, {
        clientRequestId: capture.id, engine: capture.recognized.engine, lines: capture.recognized.lines, fields: webFields(values), file: capture.file,
      });
      const status = (x.web.status as Record<string, string>)[result.receipt.status] ?? x.web.status.unknown;
      setWeb({ tone: "ok", text: interpolate(result.created ? x.web.sent : x.web.already, { status }), result });
    } catch (caught) {
      setWeb({ tone: "error", text: caught instanceof AccountError && caught.code === "offline" ? x.web.offline : x.web.failed });
    } finally {
      upload.end();
    }
  }

  // H6 suggestions (Development only): shown for a field the person has not touched and that does not already hold the value.
  const suggestionFor = (key: ReceiptFieldKey): ReceiptFieldSuggestion | undefined => {
    if (edited.has(key) || !values) return undefined;
    return shadow?.suggestions.find((item) => item.field === key && item.value !== values[key]);
  };
  /** One click copies the value into the editable field. It is an edit like any other: the person still saves explicitly. */
  const applySuggestion = (suggestion: ReceiptFieldSuggestion) => change(suggestion.field, suggestion.value);
  const fieldLabel = (key: ReceiptFieldKey) => (key === "subtotal" || key === "discount" ? rc.fields[key] : (x.fields as Record<string, string>)[key]);
  const certaintyTag = (key: ReceiptFieldKey) => {
    const state = certainty(key);
    return <small id={`receipt-${key}-certainty`} className={`bw-certainty is-${state}`}>{x.certainty[state]}</small>;
  };
  const field = (key: ReceiptFieldKey, input: (props: { id: string; "aria-describedby": string; "data-certainty": string; "data-status": string; "aria-invalid"?: boolean }) => ReactNode, grow = false) => (
    <div className={`bw-field${grow ? " bw-grow" : ""}`} key={key}>
      <label htmlFor={`receipt-${key}`}>{fieldLabel(key)}</label>
      {input({ id: `receipt-${key}`, "aria-describedby": `receipt-${key}-certainty receipt-${key}-check`, "data-certainty": certainty(key), "data-status": statusOf(key)?.status ?? "ok", "aria-invalid": statusOf(key)?.status === "invalid" || undefined })}
      {certaintyTag(key)}
      <CheckNote id={`receipt-${key}-check`} check={statusOf(key)} />
      <FieldSuggestion suggestion={suggestionFor(key)} fieldLabel={fieldLabel(key)} onUse={applySuggestion} />
    </div>
  );
  const text = (key: ReceiptFieldKey, extra: Record<string, string | number> = {}) => field(key, (props) => (
    <input {...props} {...extra} value={values?.[key] ?? ""} onChange={(e) => change(key, e.target.value)} />
  ));

  const issues = capture?.extraction.issues ?? [];
  function cancelRead() { reader.current?.abort(); }
  const best = guard?.result.best ? describe(guard.result.best.ids[0]) : null;
  const ranked = useMemo(() => (guard && capture && values ? rankedCandidates(capture.id, values, transactions, accounts, bookCurrency, decisions) : null), [guard, capture, values, transactions, accounts, bookCurrency, decisions]);
  const stateOf = (id: number | string) => ranked?.candidates.find((item) => item.ids.includes(id))?.state ?? "suggested";
  const ambiguousIds = guard && guard.result.level === "ambiguous" ? [...new Set(guard.result.proposals.flatMap((proposal) => proposal.ids))].filter((id) => stateOf(id) !== "rejected") : [];
  const bestRejected = guard?.result.best ? stateOf(guard.result.best.ids[0]) === "rejected" : false;
  const decide = (action: ReconcileAction) => {
    setDecisions((state) => decideReconciliation(state, action));
    if (action.type === "reject" && guard && guard.pick !== null && action.ids.includes(guard.pick)) setGuard({ ...guard, pick: null });
  };
  const reconcileList = ranked && capture && (
    <ReconcileList ranked={ranked} describe={describe} currency={account?.currency ?? book ?? "USD"} canUndo={decisions.history.length > 0} busy={busy}
      onConfirm={(ids) => keepExisting(ids[0], ids)} onReject={(ids) => decide({ type: "reject", receiptRef: capture.id, ids })}
      onReconsider={(ids) => decide({ type: "reconsider", receiptRef: capture.id, ids })} onUndo={() => decide({ type: "undo" })} />
  );

  const webSection = (
    <div className="bw-receipt-web">
      <AsyncButton type="button" className="bw-button bw-button-outline" pending={sending} loadingLabel={x.web.sending} onClick={() => void send()}>{x.web.send}</AsyncButton>
      <small className="bw-muted">{x.web.explain}</small>
      {web && <p className={`bw-message bw-message-${web.tone}`} role={web.tone === "error" ? "alert" : "status"}>{web.text}</p>}
      {web?.result?.receipt.match?.transaction && (
        <small>{interpolate(x.web.matched, { date: web.result.receipt.match.transaction.booked_on, description: web.result.receipt.match.transaction.description, amount: web.result.receipt.match.transaction.amount })}</small>
      )}
    </div>
  );

  return (
    <>
      <PageHeading eyebrow={x.eyebrow} title={x.title} />
      {!capture && (
        <section className="bw-panel bw-import bw-receipt-capture">
          {RECEIPT_OCR && <p>{x.intro}</p>}
          {RECEIPT_OCR && <div className="bw-actions">
            <label className={`bw-button bw-button-dark bw-file-button${reading ? " is-busy" : ""}`}>
              {reading ? <StatusIndicator>{copy.scan}</StatusIndicator> : x.scan}
              <input type="file" accept="image/*" capture="environment" aria-label={x.scan} disabled={Boolean(reading)} onChange={(e) => { void onFile(webDocuments(e.target.files)); e.target.value = ""; }} />
            </label>
          </div>}
          <DocumentPicker extensions={RECEIPT_OCR ? receiptExtensions : ["pdf"]} accept={RECEIPT_OCR ? "image/*,.heic,.heif,.pdf,application/pdf" : ".pdf,application/pdf"}
            label={reading ? x.reading : x.upload} help={RECEIPT_OCR ? x.drop : "PDF"} busy={Boolean(reading)} onChoose={onFile}
            onError={() => setError(x.errors.ocr_failed)} />
          {reading && <RecognitionStatus progress={progress} onCancel={cancelRead} />}
          <p className="bw-caption">{rc.privacy}</p>
        </section>
      )}
      {error && !capture && kept && !reading ? (
        <RecognitionFailure message={error} fileName={kept.name} focusRef={failure}
          onRetry={() => void read(kept)} onManual={() => void fillByHand()} onDiscard={reset} />
      ) : error && <p ref={failure} tabIndex={-1} className="bw-message bw-message-error" role="alert">{error}</p>}

      {capture && values && done && (
        <section className="bw-panel" aria-live="polite">
          <p ref={stage} tabIndex={-1} className="bw-message bw-message-ok" role="status">{interpolate(x.done[done.kind], { description: done.description, amount: done.amount })}</p>
          <div className="bw-actions">
            <button type="button" className="bw-button bw-button-outline" onClick={reset}>{x.done.another}</button>
            {done.kind === "kept" && <button type="button" className="bw-button bw-button-outline" onClick={() => { decide({ type: "undo" }); setDone(null); }}>{x.reconcile.undoKept}</button>}
          </div>
          {!capture.manual && webSection}
        </section>
      )}

      {capture && values && !done && (
        <form className="bw-panel bw-entry-form bw-receipt-review" aria-label={x.review.title} noValidate onSubmit={(e) => { e.preventDefault(); void confirm(); }}>
          <h2 ref={stage} tabIndex={-1}>{x.review.title}</h2>
          <p className="bw-caption">{x.review.intro}</p>
          <RecognitionNotices progress={capture.notice} />
          <ShadowSafetyPanel view={shadow} />
          {validation && validation.status !== "ok" && <p className="bw-message bw-message-warn" role="status">{rc.stage.review}</p>}
          {issues.length > 0 && (
            <div className="bw-message bw-message-warn" role="status">
              <strong>{x.issuesTitle}</strong>
              <ul>{issues.map((issue: ReceiptIssue) => <li key={issue}>{x.issues[issue]}</li>)}</ul>
            </div>
          )}
          <div className="bw-segmented" role="radiogroup" aria-label={x.fields.direction} onKeyDown={radioGroupKeys}>
            {(["purchase", "refund"] as const).map((option) => (
              <button key={option} type="button" role="radio" aria-checked={values.direction === option} className={values.direction === option ? "is-active" : ""}
                onClick={() => { setValues({ ...values, direction: option }); setGuard(null); }}>{x.direction[option]}</button>
            ))}
          </div>
          <div className="bw-form-grid">
            {text("merchant", { maxLength: 60 })}
            {field("date", (props) => <input {...props} type="date" value={values.date} onChange={(e) => change("date", e.target.value)} />)}
            {field("time", (props) => <input {...props} type="time" value={values.time} onChange={(e) => change("time", e.target.value)} />)}
            {text("total", { inputMode: "decimal" })}
            {field("currency", (props) => (
              <SearchableSelect {...props} kind="currency" value={values.currency} onChange={(value) => change("currency", value)}
                options={currencyOptions([...new Set([...(values.currency ? [values.currency] : []), ...CURRENCIES])], "—")} />
            ))}
            {text("subtotal", { inputMode: "decimal" })}
            {text("tax", { inputMode: "decimal" })}
            {text("discount", { inputMode: "decimal" })}
            {text("tip", { inputMode: "decimal" })}
            {field("paymentMethod", (props) => (
              <select {...props} value={values.paymentMethod} onChange={(e) => change("paymentMethod", e.target.value)}>
                <option value="">{x.payment.none}</option>
                {(["card", "cash", "mobile", "other"] as const).map((method) => <option key={method} value={method}>{x.payment[method]}</option>)}
              </select>
            ))}
            {text("cardLast4", { inputMode: "numeric", maxLength: 4 })}
            {text("receiptNumber", { maxLength: 40 })}
            <div className="bw-field">
              <label htmlFor="receipt-category">{x.fields.category}</label>
              <select id="receipt-category" value={category} onChange={(e) => { setCategory(e.target.value); setCategorySuggested(false); }}>
                {categoryChoices(categoryTree, categories, category).map((c) => <option key={c.name} value={c.name}>{indented(categoryLabel(m, c.name), c.depth)}</option>)}
              </select>
              <ReceiptSuggestion merchant={values.merchant} direction={values.direction} tree={categoryTree} choose={next => { setCategory(next); setCategorySuggested(true); }} />
              {categorySuggested && <small className="bw-certainty is-uncertain">{x.categorySuggested}</small>}
            </div>
            <div className="bw-field">
              <label htmlFor="receipt-account">{x.fields.account}</label>
              <select id="receipt-account" value={accountId} onChange={(e) => { setAccountId(e.target.value === "" ? "" : Number(e.target.value)); setGuard(null); }}>
                <option value="">—</option>
                {liveAccounts.map((item) => <option key={item.id} value={item.id}>{item.unassigned ? m.ledger.accounts.unassigned : item.name}</option>)}
              </select>
              {liveAccounts.length === 0 && <small className="bw-field-error">{x.noAccounts}</small>}
            </div>
          </div>
          {validation?.arithmetic.checked && (
            <p className={`bw-arithmetic bw-check-note is-${validation.arithmetic.balanced ? "ok" : "needs_review"}`} role="status">
              {validation.arithmetic.balanced ? rc.arithmetic.balanced : interpolate(rc.arithmetic.mismatch, {
                expected: formatMoney(validation.arithmetic.expectedMinor!, values.currency || book || "USD", locale),
                total: formatMoney(validation.arithmetic.expectedMinor! + validation.arithmetic.differenceMinor!, values.currency || book || "USD", locale),
              })}
            </p>
          )}
          <section aria-label={x.lineItems}>
            <h3>{x.lineItems}</h3>
            {capture.extraction.lineItems.length === 0 && <LineItemSuggestion items={shadow?.lineItems ?? []} />}
            {capture.extraction.lineItems.length === 0 ? <p className="bw-muted">{x.noLineItems}</p> : (
              <ul className="bw-simple-list bw-receipt-items">
                {capture.extraction.lineItems.map((item) => (
                  <li key={item.line}><span>{item.quantity ? `${item.quantity} × ` : ""}{item.description}{item.unitPrice && item.quantity ? ` @ ${item.unitPrice}` : ""}</span> <strong>{item.amount ?? ""}</strong></li>
                ))}
              </ul>
            )}
            <CheckNote id="receipt-items-check" check={validation?.fields.lineItems ?? null} />
          </section>
          {needsCheck && (
            <label className="bw-check"><input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {x.confirmUncertain}</label>
          )}
          {problems.length > 0 && <div className="bw-message bw-message-error" role="alert">{problems.map((problem) => <p key={problem}>{problem}</p>)}</div>}

          {guard && (guard.result.level === "exact" || guard.result.level === "probable") && best && (
            <InlineDialog className="bw-message bw-message-warn" role="alertdialog" label={x.duplicate.title} onCancel={() => setGuard(null)}>
              <strong>{x.duplicate.title}</strong>
              <p>{interpolate(x.duplicate.same, best)}</p>
              {reconcileList}
              <div className="bw-actions">
                {!bestRejected && <button type="button" className="bw-button bw-button-dark" disabled={busy} onClick={() => keepExisting(guard.result.best!.ids[0], guard.result.best!.ids)}>{x.duplicate.keep}</button>}
                <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => void save()}>{x.duplicate.different}</button>
              </div>
            </InlineDialog>
          )}
          {guard && guard.result.level === "ambiguous" && (
            <InlineDialog className="bw-message bw-message-warn" role="alertdialog" label={x.duplicate.ambiguousTitle} onCancel={() => setGuard(null)}>
              <strong>{x.duplicate.ambiguousTitle}</strong>
              <p>{x.duplicate.ambiguous}</p>
              <div role="radiogroup" aria-label={x.duplicate.ambiguousTitle}>
                {ambiguousIds.map((id) => {
                  const row = describe(id);
                  return row && (
                    <label key={String(id)} className="bw-check">
                      <input type="radio" name="receipt-candidate" checked={guard.pick === id} onChange={() => setGuard({ ...guard, pick: id })} />
                      {interpolate(x.duplicate.candidate, row)}
                    </label>
                  );
                })}
              </div>
              {reconcileList}
              <div className="bw-actions">
                <button type="button" className="bw-button bw-button-dark" disabled={busy || guard.pick === null} onClick={() => keepExisting(guard.pick)}>{x.duplicate.pick}</button>
                <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => void save()}>{x.duplicate.none}</button>
              </div>
            </InlineDialog>
          )}

          <div className="bw-actions">
            {!guard && <AsyncButton type="submit" className="bw-button bw-button-dark" disabled={busy} pending={busy} loadingLabel={copy.save}>{x.save}</AsyncButton>}
            <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={reset}>{x.discard}</button>
          </div>
          {!capture.manual && webSection}
          <RecognitionDiagnostics engine={capture.recognized.engine} source={capture.recognized.source} pages={capture.recognized.pages} />
        </form>
      )}
    </>
  );
}
