import { useEffect, useRef, useState } from "react";
import { localToday } from "@billie/finance-core";
import type { RuleDraft } from "./backend";
import type { AmountKind, Frequency, Kind, PersonalOrBusiness, RecordingMethod } from "./model";
import type { PageMessages } from "./recurringMessages";

export interface AccountOption { id: string; name: string; currency: string }
export interface Template { kind: Kind; name?: string; category?: string; frequency?: Frequency }

/**
 * UI-level recurrence presets. The server only stores {frequency, interval} from Finance::Domain's
 * canonical set (daily/weekly/monthly/yearly) — these presets are what the person picks, resolved to
 * that pair below. "twice_monthly" has no single-rule representation; it sets `secondMonthlyDay`
 * instead, and RecurringPage creates a second linked monthly rule for it.
 */
type Preset = "daily" | "weekly" | "biweekly" | "twice_monthly" | "monthly" | "quarterly" | "yearly" | "custom";
const PRESETS: Preset[] = ["daily", "weekly", "biweekly", "twice_monthly", "monthly", "quarterly", "yearly", "custom"];
const PRESET_SCHEDULES: Partial<Record<Preset, { frequency: Frequency; interval: number }>> = {
  daily: {frequency: "daily", interval: 1},
  weekly: {frequency: "weekly", interval: 1},
  biweekly: {frequency: "weekly", interval: 2},
  twice_monthly: {frequency: "monthly", interval: 1},
  monthly: {frequency: "monthly", interval: 1},
  quarterly: {frequency: "monthly", interval: 3},
  yearly: {frequency: "yearly", interval: 1},
  // "custom" resolves from the separate unit/interval controls instead.
};
const CUSTOM_UNITS: Frequency[] = ["daily", "weekly", "monthly", "yearly"];
const SECOND_MONTHLY_DAY = 15;

function presetFor(frequency: Frequency, interval: number): Preset {
  if (frequency === "daily" && interval === 1) return "daily";
  if (frequency === "weekly" && interval === 1) return "weekly";
  if (frequency === "weekly" && interval === 2) return "biweekly";
  if (frequency === "monthly" && interval === 1) return "monthly";
  if (frequency === "monthly" && interval === 3) return "quarterly";
  if (frequency === "yearly" && interval === 1) return "yearly";
  return "custom";
}

function emptyDraft(kind: Kind, currency: string, accountId: string): RuleDraft {
  return {
    name: "", kind, amount: "", currency, accountId, toAccountId: null, category: null, tags: [], note: null,
    amountKind: "fixed", recordingMethod: "smart_match", frequency: "monthly", interval: 1,
    startOn: localToday(), endOn: null, occurrencesLimit: null, secondMonthlyDay: null,
  };
}

export function QuickAddRecurring({ open, onClose, onSave, c, accounts, categories, template, editing, saving, error }: {
  open: boolean; onClose: () => void; onSave: (draft: RuleDraft) => void; c: PageMessages;
  editing?: RuleDraft | null; accounts: AccountOption[]; categories: string[]; template: Template | null; saving: boolean; error: string | null;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<RuleDraft>(() => emptyDraft(template?.kind ?? "expense", accounts[0]?.currency ?? "USD", accounts[0]?.id ?? ""));
  const [preset, setPreset] = useState<Preset>("monthly");
  const [customUnit, setCustomUnit] = useState<Frequency>("monthly");
  const [customInterval, setCustomInterval] = useState(1);
  const [tagInput, setTagInput] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (open) {
      const frequency = editing?.frequency ?? template?.frequency ?? "monthly";
      setDraft(editing ?? {
        ...emptyDraft(template?.kind ?? "expense", accounts[0]?.currency ?? "USD", accounts[0]?.id ?? ""),
        name: template?.name ?? "", category: template?.category ?? null, frequency,
      });
      setCustomUnit(frequency);
      setCustomInterval(editing?.interval ?? 1);
      setPreset(presetFor(frequency, editing?.interval ?? 1));
      setTagInput(editing?.tags?.join(", ") ?? "");
      setFieldErrors({});
      dialogRef.current?.showModal();
    } else {
      dialogRef.current?.close();
    }
  }, [open, template, editing]);

  const set = <K extends keyof RuleDraft>(key: K, value: RuleDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const choosePreset = (p: Preset) => {
    setPreset(p);
    const schedule = PRESET_SCHEDULES[p] ?? { frequency: customUnit, interval: customInterval };
    setDraft((d) => ({ ...d, frequency: schedule.frequency, interval: schedule.interval, secondMonthlyDay: p === "twice_monthly" ? SECOND_MONTHLY_DAY : null }));
  };

  const chooseCustom = (unit: Frequency, interval: number) => {
    setCustomUnit(unit);
    setCustomInterval(interval);
    if (preset === "custom") setDraft((d) => ({ ...d, frequency: unit, interval, secondMonthlyDay: null }));
  };

  const validate = (): boolean => {
    const errors: Record<string, string> = {};
    if (!draft.name.trim()) errors.name = c.quickAdd.errors.name;
    if (draft.amountKind !== "unknown" && (!draft.amount || Number.isNaN(Number(draft.amount)))) errors.amount = c.quickAdd.errors.amount;
    if (!draft.accountId) errors.account = c.quickAdd.errors.account;
    if (draft.kind === "transfer" && !draft.toAccountId) errors.toAccount = c.quickAdd.errors.toAccount;
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const submit = () => {
    if (!validate()) return;
    // An "unknown" amount is never sent as 0 — omit it entirely.
    const payload: RuleDraft = { ...draft, tags: tagInput.split(/[,，]/).map(tag => tag.trim()).filter(Boolean), amount: draft.amountKind === "unknown" ? null : draft.amount };
    onSave(payload);
  };

  const kinds: Kind[] = ["expense", "income", "transfer"];

  return (
    <dialog ref={dialogRef} className="bw-modal rb-quick-add" onClose={onClose} onCancel={onClose}>
      <form method="dialog" className="bw-form bw-form-grid" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h2>{editing ? c.detail.edit : c.quickAdd.title}</h2>

        <nav className="bw-segmented rb-kind-segmented" role="tablist" aria-label={c.quickAdd.title}>
          {kinds.map((k) => (
            <button type="button" key={k} role="tab" aria-current={draft.kind === k} className={draft.kind === k ? "is-active" : undefined}
              onClick={() => set("kind", k)}>
              {c.quickAdd.kind[k]}
            </button>
          ))}
        </nav>

        <label className="bw-field">
          {c.quickAdd.name}
          <input value={draft.name} onChange={(e) => set("name", e.target.value)} required />
          {fieldErrors.name && <span className="rb-field-error">{fieldErrors.name}</span>}
        </label>

        <label className="bw-field">
          {c.quickAdd.amount}
          <input inputMode="decimal" value={draft.amount ?? ""} disabled={draft.amountKind === "unknown"}
            onChange={(e) => set("amount", e.target.value)} />
          {fieldErrors.amount && <span className="rb-field-error">{fieldErrors.amount}</span>}
        </label>

        <label className="bw-field">
          {c.quickAdd.currency}
          <output>{accounts.find(a => a.id === draft.accountId)?.currency ?? draft.currency}</output>
        </label>

        <label className="bw-field">
          {c.quickAdd.frequency}
          <select value={preset} onChange={(e) => choosePreset(e.target.value as Preset)}>
            {PRESETS.filter(p => !editing || p !== "twice_monthly").map((p) => <option key={p} value={p}>{c.quickAdd.presets[p]}</option>)}
          </select>
          {preset === "custom" && (
            <span className="bw-field-group rb-custom-frequency">
              {c.quickAdd.customInterval}
              <input type="number" min={1} value={customInterval} onChange={(e) => chooseCustom(customUnit, Math.max(1, Number(e.target.value) || 1))} />
              <select value={customUnit} onChange={(e) => chooseCustom(e.target.value as Frequency, customInterval)}>
                {CUSTOM_UNITS.map((u) => <option key={u} value={u}>{c.quickAdd.frequencyUnitPlural[u]}</option>)}
              </select>
            </span>
          )}
          {preset === "twice_monthly" && (
            <span className="rb-field-hint">{c.quickAdd.secondOccurrenceNote.replace("{a}", "1").replace("{b}", String(SECOND_MONTHLY_DAY))}</span>
          )}
        </label>

        <label className="bw-field">
          {c.quickAdd.nextDate}
          <input type="date" value={draft.startOn} onChange={(e) => set("startOn", e.target.value)} />
        </label>

        <label className="bw-field">
          {draft.kind === "transfer" ? c.quickAdd.fromAccount : c.quickAdd.account}
          <select value={draft.accountId} onChange={(e) => { const id = e.target.value; setDraft(d => ({ ...d, accountId: id, currency: accounts.find(a => a.id === id)?.currency ?? d.currency, toAccountId: id === d.toAccountId ? null : d.toAccountId })); }}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {fieldErrors.account && <span className="rb-field-error">{fieldErrors.account}</span>}
        </label>

        {draft.kind === "transfer" && (
          <label className="bw-field">
            {c.quickAdd.toAccount}
            <select value={draft.toAccountId ?? ""} onChange={(e) => set("toAccountId", e.target.value)}>
              <option value="" disabled>{c.quickAdd.toAccount}</option>
              {accounts.filter((a) => a.id !== draft.accountId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            {fieldErrors.toAccount && <span className="rb-field-error">{fieldErrors.toAccount}</span>}
          </label>
        )}

        {draft.kind !== "transfer" && (
          <label className="bw-field">
            {c.quickAdd.category}
            <input list="rb-category-options" value={draft.category ?? ""} onChange={(e) => set("category", e.target.value)} />
            <datalist id="rb-category-options">{categories.map((cat) => <option key={cat} value={cat} />)}</datalist>
          </label>
        )}

        <details className="bw-asset-fieldset rb-advanced">
          <summary>{c.quickAdd.more}</summary>

          <label className="bw-field">
            {c.quickAdd.amountKind}
            <select value={draft.amountKind} onChange={e => {
              const amountKind = e.target.value as AmountKind;
              setDraft(d => ({ ...d, amountKind, recordingMethod: amountKind === "unknown" && ["auto_record", "smart_match"].includes(d.recordingMethod)
                ? "confirm_before_recording" : d.recordingMethod }));
            }}>
              {(["fixed", "variable", "estimated", "unknown"] as const).map((k) => <option key={k} value={k}>{c.quickAdd.amountKinds[k]}</option>)}
            </select>
          </label>

          {draft.amountKind === "estimated" && (
            <div className="bw-field-group">
              <label className="bw-field">{c.quickAdd.estimatedRange}
                <input inputMode="decimal" placeholder="min" value={draft.estimatedMin ?? ""} onChange={(e) => set("estimatedMin", e.target.value)} />
              </label>
              <label className="bw-field">&nbsp;
                <input inputMode="decimal" placeholder="max" value={draft.estimatedMax ?? ""} onChange={(e) => set("estimatedMax", e.target.value)} />
              </label>
            </div>
          )}

          <label className="bw-field">{c.merchant}
            <input value={draft.merchantName ?? ""} onChange={e => set("merchantName", e.target.value)} />
          </label>
          {draft.kind === "transfer" && <>
            {draft.toAccountId && accounts.find(a => a.id === draft.toAccountId)?.currency !== draft.currency &&
              <label className="bw-field">{c.destinationAmount}<input inputMode="decimal" required value={draft.destinationAmount ?? ""}
                onChange={e => set("destinationAmount", e.target.value)} /></label>}
            <label className="bw-field">{c.transferFee}<input inputMode="decimal" value={draft.fee ?? ""}
              onChange={e => set("fee", e.target.value)} /></label>
          </>}
          <label className="bw-field">{c.quickAdd.endDate}
            <input type="date" value={draft.endOn ?? ""} onChange={(e) => set("endOn", e.target.value || null)} />
          </label>

          <label className="bw-field">{c.quickAdd.occurrencesLimit}
            <input type="number" min={1} value={draft.occurrencesLimit ?? ""} onChange={(e) => set("occurrencesLimit", e.target.value ? Number(e.target.value) : null)} />
          </label>

          <label className="bw-field">{c.quickAdd.recordingMethod}
            <select value={draft.recordingMethod} onChange={(e) => set("recordingMethod", e.target.value as RecordingMethod)}>
              {(["smart_match", "auto_record", "confirm_before_recording", "forecast_only"] as const).map((m) => (
                <option key={m} value={m} disabled={draft.amountKind === "unknown" && (m === "auto_record" || m === "smart_match")}>{c.quickAdd.recordingMethods[m]}</option>
              ))}
            </select>
          </label>

          <label className="bw-field" title={c.quickAdd.remindersSoon}>
            {c.quickAdd.reminders}
            <input disabled placeholder={c.quickAdd.remindersSoon} />
          </label>

          <label className="bw-field">{c.quickAdd.tags}
            <input value={tagInput} onChange={e => setTagInput(e.target.value)} />
          </label>

          <label className="bw-field">{c.quickAdd.notes}
            <textarea value={draft.note ?? ""} onChange={(e) => set("note", e.target.value)} />
          </label>

          <nav className="bw-segmented">
            {(["personal", "business"] as PersonalOrBusiness[]).map((v) => (
              <button type="button" key={v} aria-current={draft.personalOrBusiness === v} className={draft.personalOrBusiness === v ? "is-active" : undefined}
                onClick={() => set("personalOrBusiness", v)}>
                {c.quickAdd[v]}
              </button>
            ))}
          </nav>
        </details>

        {error && <p className="rb-field-error">{error}</p>}

        <div className="bw-form-footer">
          <button type="button" className="bw-button bw-button-outline" onClick={onClose}>{c.quickAdd.cancel}</button>
          <button type="submit" className="bw-button bw-button-dark" disabled={saving}>{saving ? c.quickAdd.saving : c.quickAdd.save}</button>
        </div>
      </form>
    </dialog>
  );
}
