// Billie in the Tax Department (POST tax/assistant, then confirm): an answer with its lines, sources and what is
// still missing; or an editable proposal the person changes and confirms item by item. Nothing is applied before
// "Confirm". AI is used only when the person ticks the consent box for this one question (reset after each
// question). Needs the internet; offline it says so and stays disabled.
import { useState } from "react";
import { askTaxAssistant, confirmTaxProposal, TaxApiError, type AssistantProposal, type AssistantReply, type ProposalItem } from "../../services/tax/api";
import { interpolate } from "../../i18n";
import { useTaxMessages } from "./common";
import type { TaxState } from "./useTax";

type Draft = { value: string; selected: boolean };

const asText = (value: unknown) => value === null || value === undefined ? "" : typeof value === "boolean" ? String(value) : String(value);

function itemValue(item: ProposalItem, draft: Draft): unknown {
  if (item.type === "boolean") return draft.value === "true" ? true : draft.value === "false" ? false : null;
  return draft.value;
}

function ItemEditor({ item, draft, onChange, yes, no }: { item: ProposalItem; draft: Draft; onChange: (draft: Draft) => void; yes: string; no: string }) {
  const id = `tax-billie-item-${item.ref}`;
  if (item.type === "enum" || item.type === "boolean") {
    const options = item.type === "boolean" ? [{ value: "true", label: yes }, { value: "false", label: no }] : item.options ?? [];
    return <select id={id} aria-label={item.label} value={draft.value} disabled={!draft.selected} onChange={(event) => onChange({ ...draft, value: event.target.value })}>
      {!options.some((option) => option.value === draft.value) && <option value={draft.value}>{draft.value}</option>}
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>;
  }
  return <input id={id} aria-label={item.label} type={item.type === "date" ? "date" : "text"} inputMode={item.type === "decimal" ? "decimal" : undefined} value={draft.value} disabled={!draft.selected}
    onChange={(event) => onChange({ ...draft, value: event.target.value })} maxLength={200} />;
}

function Proposal({ proposal, tax, onDone }: { proposal: AssistantProposal; tax: TaxState; onDone: (message: string | null) => void }) {
  const { t } = useTaxMessages();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(proposal.items.map((item) => [item.ref, { value: asText(item.value), selected: item.selected !== false }])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const describe = (item: ProposalItem, value: unknown) => {
    if (item.type === "boolean") return value === true ? t.common.yes : value === false ? t.common.no : t.common.unknown;
    const option = item.options?.find((entry) => entry.value === asText(value));
    return option?.label ?? (asText(value) || t.common.unknown);
  };
  const confirm = async () => {
    const token = tax.token();
    if (!token || !tax.online) return setError(t.app.billieOffline);
    if (!proposal.items.some((item) => drafts[item.ref].selected)) return setError(t.app.billieNoneSelected);
    setBusy(true);
    setError(null);
    try {
      const applied = await confirmTaxProposal(token, proposal, proposal.items.map((item) => ({ ref: item.ref, value: itemValue(item, drafts[item.ref]), selected: drafts[item.ref].selected })));
      await tax.reload();
      onDone(interpolate(t.app.billieApplied, { summary: applied.summary }));
    } catch (reason) {
      const code = reason instanceof TaxApiError ? reason.code : "unknown";
      if (code === "conflict") {
        await tax.reload();
        setError(t.app.conflictReloaded);
      } else setError(code === "invalid" ? t.errors.invalid : code === "offline" ? t.app.billieOffline : t.app.billieFailed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bw-tax-proposal" id="tax-billie-proposal">
      <p><strong>{proposal.summary}</strong></p>
      <p className="bw-caption">{t.app.billieProposalHelp}</p>
      <ul className="bw-tax-proposal-items">
        {proposal.items.map((item) => {
          const draft = drafts[item.ref];
          return (
            <li key={item.ref} data-ref={item.ref}>
              {/* The checkbox is named by aria-label ("Include: …"), so the item's name labels only its value editor. */}
              <span className="bw-tax-include"><input type="checkbox" checked={draft.selected} aria-label={`${t.app.billieInclude}: ${item.label}`}
                onChange={(event) => setDrafts({ ...drafts, [item.ref]: { ...draft, selected: event.target.checked } })} /><span>{item.label}</span></span>
              {item.consequential && <span className="bw-badge bw-tax-badge is-review">{t.proposals.consequential}</span>}
              <ItemEditor item={item} draft={draft} yes={t.common.yes} no={t.common.no} onChange={(next) => setDrafts({ ...drafts, [item.ref]: next })} />
              <small className="bw-caption">{interpolate(t.app.billieBefore, { value: describe(item, item.before) })}{item.evidence ? ` · ${item.evidence}` : ""}</small>
            </li>
          );
        })}
      </ul>
      {error && <p className="bw-tax-notice is-error" role="alert">{error}</p>}
      <div className="bw-tax-actions">
        <button type="button" className="bw-button" disabled={busy || !tax.online} onClick={() => void confirm()}>{t.app.billieConfirm}</button>
        <button type="button" className="bw-button bw-button-outline" disabled={busy} onClick={() => onDone(null)}>{t.app.billieDiscard}</button>
      </div>
    </div>
  );
}

export function BilliePanel({ tax }: { tax: TaxState }) {
  const { t } = useTaxMessages();
  const [text, setText] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<AssistantReply | null>(null);
  const [message, setMessage] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  const ask = async () => {
    const token = tax.token();
    if (!token || !tax.online) return setMessage({ tone: "alert", text: t.app.billieOffline });
    if (!text.trim()) return setMessage({ tone: "alert", text: t.app.billieEmpty });
    setBusy(true);
    setMessage(null);
    setReply(null);
    try {
      setReply(await askTaxAssistant(token, tax.context, text.trim(), consent));
    } catch (reason) {
      const code = reason instanceof TaxApiError ? reason.code : "unknown";
      setMessage({ tone: "alert", text: code === "ai_not_allowed" ? t.app.billieAiNotAllowed : code === "rate_limited" ? t.app.billieRateLimited : code === "offline" ? t.app.billieOffline : t.app.billieFailed });
    } finally {
      setBusy(false);
      setConsent(false); // consent is given per question, never remembered
    }
  };
  return (
    <section className="bw-panel bw-tax-billie" aria-labelledby="tax-billie-title" id="tax-billie">
      <h2 id="tax-billie-title">{t.app.billieTitle}</h2>
      <p className="bw-caption">{t.app.billieHelp}</p>
      <p className="bw-caption" id="tax-billie-internet">{t.app.billieInternet}</p>
      {!tax.online && <p className="bw-tax-notice is-error" role="status">{t.app.billieOffline}</p>}
      <label className="bw-sr-only" htmlFor="tax-billie-text">{t.ask.label}</label>
      <textarea id="tax-billie-text" rows={2} maxLength={2000} placeholder={t.ask.placeholder} value={text} disabled={!tax.online || busy} onChange={(event) => setText(event.target.value)} />
      <label className="bw-tax-include"><input type="checkbox" id="tax-billie-consent" checked={consent} disabled={!tax.online || busy} onChange={(event) => setConsent(event.target.checked)} /><span>{t.app.billieConsent}</span></label>
      <div className="bw-tax-actions"><button type="button" className="bw-button" disabled={!tax.online || busy} onClick={() => void ask()}>{busy ? t.app.billieThinking : t.app.billieAsk}</button></div>
      {message && <p className={message.tone === "alert" ? "bw-tax-notice is-error" : "bw-tax-notice is-success"} role={message.tone}>{message.text}</p>}
      {reply?.kind === "answer" && (
        <div className="bw-tax-answer" id="tax-billie-answer">
          <p>{reply.answer.text}</p>
          {reply.answer.lines.length > 0 && <dl className="bw-tax-lines">{reply.answer.lines.map((line, index) => <div key={index}><dt>{line.label}</dt><dd>{line.value}</dd></div>)}</dl>}
          {reply.answer.explanation && <p className="bw-caption">{reply.answer.explanation}</p>}
          {reply.answer.missing.length > 0 && <p className="bw-caption">{t.app.billieMissing}: {reply.answer.missing.join(", ")}</p>}
          {reply.answer.sources.length > 0 && <p className="bw-caption">{t.app.billieSources}: {reply.answer.sources.map((source, index) => <span key={source.url}>{index > 0 && " · "}<a className="bw-tax-link" href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></span>)}</p>}
          {reply.answer.disclaimer && <p className="bw-caption">{reply.answer.disclaimer}</p>}
        </div>
      )}
      {reply?.kind === "clarification" && <p className="bw-tax-answer" role="status">{reply.question}</p>}
      {reply?.kind === "unsupported" && <p className="bw-tax-answer" role="status">{reply.message}</p>}
      {reply?.kind === "proposal" && <Proposal key={reply.proposal.id} proposal={reply.proposal} tax={tax} onDone={(done) => { setReply(null); if (done) setMessage({ tone: "status", text: done }); }} />}
    </section>
  );
}
