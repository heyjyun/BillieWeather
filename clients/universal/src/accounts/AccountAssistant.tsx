// "Let Billie organize your accounts": the Accounts & Assets contextual assistant. It shares the
// command engine with the global command bar (same @nlae/core engine, same @billie/commands
// definitions, same trusted executor) but renders everything inline in its own card: progress,
// clarifications, structured previews, confirmations and results. No dropdown, popover or modal.
//
// Execution states: idle → working (real steps, appended as they start) → clarify | review |
// ai-offer → executing → done | partial | failed | cancelled. Steps are shown only when they actually
// run; there are no percentages or simulated streaming. A pending request can be stopped (nothing has
// been written yet); a completed change is reversed only through a real Undo when the trusted side
// returned one.
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ActionPlan, ArgumentValue } from "@nlae/core";
import { AccountBatchEditor, CardView, PANEL_STRINGS, PlanInvalid, commandProposalClient, followUp, isCommandProposal, type ActionPlan as ActionLanguagePlan, type CaptureRow, type CommandProposal, type FollowUp } from "@billie/commands";
import { createEngine, reviewedPlan, finalRows, interpret, LearningStore, newProposal, parseContext, proposalsFromPlan, selectProposal, typeIn, utilizedCredit, type AssistantEnv, type CashUpdate, type Proposal } from "./assistantModel";
import { BackendError, newKey, toNewAccount, type AccountBackend, type AiProposal, type ExecResult, type Msg, type NewAccount, type Operation, type PreviewResult, type RecognizeProgress } from "./backend";
import { CurrencySelect, Field, TextInput, TypeSelect, normalizeAmount } from "./fields";
import { fill } from "./messages";
import type { PageMessages } from "./pageMessages";
import { BankIcon } from "./QuickAdd";
import { screenshotProposals } from "../services/accountScreenshot";
import { groupOf, type AccountRow, type Group } from "./model";

type StepKey = keyof PageMessages["assistant"]["steps"];
type Step = { key: StepKey; state: "active" | "done" | "failed" };
type Source = "text" | "screenshot" | "ai" | "learned";
type Change = { plan: PreviewResult["plan"]; operations: Operation[]; actionId: string; label: string };

type View =
  | { kind: "idle" }
  | { kind: "working" }
  | { kind: "clarify"; plan: ActionPlan; source: Source }
  | { kind: "review-create"; proposals: Proposal[]; source: Source; updates: Change[]; note?: string; plan?: ActionLanguagePlan; answer?: { summary: Msg; data: unknown }; ocr?: ScreenshotReading }
  | { kind: "intent"; text: string }
  | { kind: "review-change"; changes: Change[]; source: Source; note?: string }
  /** Ask Billie proposed Billie Command changes: confirmed (with edits/selection) through the command bar's own pipeline. */
  | { kind: "review-command"; proposals: CommandProposal[]; note?: string }
  | { kind: "group"; type: string; group: Group; rows: AccountRow[]; targetTypes: string[] }
  | { kind: "read"; summary: Msg; data: unknown; source: Source; note?: string }
  | { kind: "ai-offer" }
  | { kind: "message"; tone: "info" | "error"; text: string; retry?: () => void; data?: unknown }
  | { kind: "done"; tone: "completed" | "partial"; lines: string[]; undo?: () => Promise<void> };

export interface AssistantProps {
  copy: PageMessages;
  env: Omit<AssistantEnv, "newKey">;
  backend: AccountBackend;
  groupNames: Record<string, string>;
  groups: Record<string, readonly string[]>;
  currencies: readonly string[];
  /** Per-person storage key for learned command shapes. */
  learningKey: string;
  empty: boolean;
  /** Alternative methods under the input. */
  methods: { statement(): void; manual(): void };
  /** Opens the file picker from outside (Quick Add's "Upload Screenshot"). */
  registerScreenshot?(open: () => void): void;
  registerFocus?(focus: () => void): void;
  money(minor: number, currency: string): string;
  initialText?: string;
}

const LIABILITY = new Set(["credit_card", "loan", "mortgage", "auto_loan", "personal_loan"]);

/** How a screenshot was read on this device: the proposals as first read, and what the OCR layer reported. */
type ScreenshotReading = { initial: Proposal[]; fallback: boolean; unverified: boolean };
type OcrProgress = { page: number | null; total: number | null; fallback: boolean; unverified: boolean };
const NO_OCR: OcrProgress = { page: null, total: null, fallback: false, unverified: false };
/** The review fields a screenshot fills in; a confirmed review reports how many of them the person changed. */
const SCREENSHOT_FIELDS = ["name", "institution", "type", "currency", "amount", "last4"] as const;

/** Values the screenshot filled in (non-empty when first read) among the saved proposals, and how many were changed. */
export function screenshotCorrections(initial: readonly Proposal[], confirmed: readonly Proposal[]): { fields: number; changed: number } {
  const first = new Map(initial.map((p) => [p.key, p]));
  let fields = 0;
  let changed = 0;
  for (const proposal of confirmed) {
    const read = first.get(proposal.key);
    if (!read || !proposal.include) continue;
    for (const key of SCREENSHOT_FIELDS) {
      const before = String(read[key] ?? "").trim();
      if (!before) continue;
      fields += 1;
      if (before !== String(proposal[key] ?? "").trim()) changed += 1;
    }
  }
  return { fields, changed };
}
const READS = new Set(["accounts.find", "accounts.liabilities", "accounts.stale", "accounts.duplicates", "finance.balance"]);

export function AccountAssistant({ copy, env: baseEnv, backend, groupNames, groups, currencies, learningKey, empty, methods, registerScreenshot, registerFocus, money, initialText = "" }: AssistantProps) {
  const a = copy.assistant;
  const env: AssistantEnv = useMemo(() => ({ ...baseEnv, newKey }), [baseEnv]);
  const engine = useMemo(() => createEngine(env), [env]);
  const learning = useMemo(() => new LearningStore(learningKey), [learningKey]);
  const [text, setText] = useState(initialText);
  const [view, setView] = useState<View>({ kind: "idle" });
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState<"interpreting" | "executing" | null>(null);
  // A local screenshot read in progress (page counts only when the reader knows them).
  const [ocr, setOcr] = useState<OcrProgress | null>(null);
  const [announce, setAnnounce] = useState("");
  const [aiConsented, setAiConsented] = useState(backend.ai?.consented ?? false);
  const lock = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const lastInput = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const tr = (msg: Msg | undefined, table: Record<string, string> = a.results) => {
    if (!msg) return "";
    const template = table[msg.code] ?? a.problems[msg.code] ?? msg.message;
    const vars = { ...(msg.vars ?? {}) } as Record<string, string | number>;
    if (typeof vars.type === "string") vars.type = baseEnv.typeNames[vars.type] ?? vars.type;
    return fill(template, vars);
  };
  const problem = (msg: Msg | undefined) => tr(msg, a.problems);

  useEffect(() => { registerScreenshot?.(() => file.current?.click()); registerFocus?.(() => { input.current?.focus(); input.current?.scrollIntoView?.({ block: "center" }); }); }, [registerScreenshot, registerFocus]);
  // Grow with the text, from one line, up to a few lines.
  useEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 168)}px`;
  }, [text]);

  function step(key: StepKey) {
    setSteps((old) => [...old.map((s) => (s.state === "active" ? { ...s, state: "done" as const } : s)), { key, state: "active" }]);
    setAnnounce(a.steps[key]);
  }
  function finishSteps(failed = false) {
    setSteps((old) => old.map((s) => (s.state === "active" ? { ...s, state: failed ? "failed" : "done" } : s)));
  }
  function begin(kind: "interpreting" | "executing") {
    if (lock.current) return null;
    lock.current = true;
    setBusy(kind);
    const controller = new AbortController();
    abort.current = controller;
    return controller;
  }
  function end() { lock.current = false; setBusy(null); abort.current = null; }
  function fail(error: unknown, retry?: () => void) {
    finishSteps(true);
    if (error instanceof BackendError && error.kind === "aborted") { setView({ kind: "message", tone: "info", text: a.state.cancelled }); setAnnounce(a.state.cancelled); return; }
    const text = error instanceof BackendError ? (error.kind === "timeout" ? a.timeout : error.kind === "rate" ? a.rateLimited : error.kind === "duplicate" ? a.problems.duplicate : error.kind === "network" ? a.network : a.failed) : a.failed;
    setView({ kind: "message", tone: "error", text, retry });
    setAnnounce(text);
  }

  // ---------- interpret ----------

  async function run(raw = text, source: Source = "text") {
    const sentence = raw.trim();
    if (!sentence) { input.current?.focus(); return; }
    // Conversation: while account proposals are open, "可用额度改成10万" / "不要美元卡" / "再加一张工商银行储蓄卡" edit
    // that same preview instead of starting over (the same rules as the command bar's server-side follow-ups).
    if (view.kind === "review-create" && view.plan && !busy) {
      const open = view;
      let edited: FollowUp | null = null;
      try {
        edited = followUp(sentence, reviewedPlan(open.plan!, open.proposals), { bookCurrency: env.currency, locale: env.locale, today: env.today, typeNames: env.typeNames });
      } catch {
        setAnnounce(copy.intelligence.invalidPlan);
        setView({ ...open, note: copy.intelligence.invalidPlan });
        return;
      }
      if (edited) {
        setView({ ...open, plan: edited.plan, proposals: proposalsFromPlan(edited.plan, env), note: undefined });
        setAnnounce(a.state.awaiting);
        setText("");
        return;
      }
    }
    const controller = begin("interpreting");
    if (!controller) return;
    lastInput.current = sentence;
    setSteps([]);
    setView({ kind: "working" });
    try {
      step("understand");
      const result = await interpret(sentence, env, engine, learning);
      if (controller.signal.aborted) throw new BackendError("aborted");
      if (result.kind === "merge") {
        step("check");
        const read = await backend.execute(readPlan("accounts.duplicates"), controller.signal);
        finishSteps();
        setView({ kind: "message", tone: "info", text: a.unsupportedMerge, data: read.status === "succeeded" ? read.data : undefined });
        setAnnounce(a.unsupportedMerge);
      } else if (result.kind === "show") {
        await settlePlan(readPlan("accounts.find", result.type ? { type: result.type } : {}), "text", controller);
      } else if (result.kind === "clarify-intent") {
        finishSteps();
        setView({ kind: "intent", text: sentence });
        setAnnounce(copy.intelligence.intentQuestion);
      } else if (result.kind === "create" || result.kind === "cash") {
        step("identify");
        // HYBRID: answer the question part first (read-only), then show the proposed changes.
        let answer: { summary: Msg; data: unknown } | undefined;
        if (result.kind === "create" && result.question) {
          step("read");
          const read = await backend.execute(result.question, controller.signal);
          if (read.status === "succeeded") answer = { summary: read.summary, data: read.data };
        }
        step("check");
        const updates: Change[] = [];
        if (result.kind === "cash" && result.updates.length) {
          step("validate");
          for (const update of result.updates) {
            const preview = await backend.preview(balancePlan(update), controller.signal);
            if (preview.ok) updates.push(change(preview));
          }
        }
        finishSteps();
        setView({ kind: "review-create", proposals: result.proposals, source: source === "screenshot" ? "screenshot" : "text", updates,
          plan: result.kind === "create" ? result.plan : undefined, answer });
        setAnnounce(a.state.awaiting);
      } else if (result.kind === "group") {
        step("check");
        finishSteps();
        setView(result);
      } else if (result.kind === "plan") {
        await settlePlan(result.plan, result.source, controller);
      } else {
        finishSteps();
        await offerAi(sentence, controller);
      }
    } catch (error) {
      fail(error, () => void run(sentence, source));
    } finally { end(); }
  }

  const readPlan = (actionId: string, args: Record<string, ArgumentValue> = {}): ActionPlan => ({
    protocol: "nlae/1", planId: `acc-${newKey().replace(/-/g, "")}`.slice(0, 40), input: lastInput.current.slice(0, 2000), status: "ready",
    scope: { product: env.product, tenant: env.tenant }, intent: { actionId, confidence: 1 } as unknown as ActionPlan["intent"],
    arguments: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, { value: v, source: "input" as const }])), notes: [], operations: [], ambiguity: { ambiguous: false, reasons: [] }, clarification: null,
  } as unknown as ActionPlan);
  const balancePlan = (u: CashUpdate) => readPlan("accounts.update_balance", { account: u.row.id, balance: { amountMinor: u.amountMinor, currency: u.currency, comparator: "eq" as const } });
  const change = (preview: PreviewResult): Change => {
    const operations = (preview.plan.operations ?? []) as Operation[];
    return { plan: preview.plan, operations, actionId: preview.plan.intent?.actionId ?? "", label: operations[0]?.target.label ?? "" };
  };

  async function settlePlan(plan: ActionPlan, source: Source, controller: AbortController) {
    if (plan.status === "needs_clarification" && plan.clarification) {
      finishSteps();
      setView({ kind: "clarify", plan, source });
      setAnnounce(plan.clarification.kind === "missing" ? a.enterAmount : a.chooseAccount);
      return;
    }
    if (plan.status !== "ready" || !plan.intent) { finishSteps(); await offerAi(lastInput.current, controller); return; }
    const actionId = plan.intent.actionId;
    // "$" also means CAD, AUD, …: an amount typed with "$" follows the account's own dollar currency.
    const account = plan.arguments.account?.value;
    const row = env.rows.find((r) => r.id === account);
    const balance = plan.arguments.balance?.value as { amountMinor: number; currency: string | null; comparator: "lt" | "gt" | "eq" | "gte" | "lte" } | undefined;
    if (row && balance && balance.currency !== row.currency && /\$/.test(plan.arguments.balance?.raw ?? "") && /D$/.test(row.currency)) {
      plan = { ...plan, arguments: { ...plan.arguments, balance: { ...plan.arguments.balance!, value: { ...balance, currency: row.currency } } } };
    }
    if (READS.has(actionId)) {
      step("read");
      const result = await backend.execute(plan, controller.signal);
      finishSteps(result.status !== "succeeded");
      if (result.status === "succeeded") { setView({ kind: "read", summary: result.summary, data: result.data, source }); setAnnounce(tr(result.summary)); }
      else setView({ kind: "message", tone: "error", text: problem(result.summary) });
      return;
    }
    if (plan.arguments.account) step("resolve");
    step("validate");
    const preview = await backend.preview(plan, controller.signal);
    if (!preview.ok) {
      finishSteps(true);
      const text = problem(preview.rejection?.summary);
      setView({ kind: "message", tone: "error", text });
      setAnnounce(text);
      return;
    }
    step("prepare");
    finishSteps();
    setView({ kind: "review-change", changes: [change(preview)], source });
    setAnnounce(a.state.awaiting);
  }

  async function offerAi(sentence: string, controller: AbortController) {
    if (!backend.ai?.available) { setView({ kind: "message", tone: "info", text: `${a.notUnderstood} ${a.aiUnavailable}` }); setAnnounce(a.notUnderstood); return; }
    if (!aiConsented) { setView({ kind: "ai-offer" }); setAnnounce(a.notUnderstood); return; }
    await askAi(sentence, controller);
  }

  async function askAi(sentence: string, controller: AbortController) {
    step("ai");
    const answer = await backend.ai!.interpret(sentence, controller.signal);
    if (controller.signal.aborted) throw new BackendError("aborted");
    // Billie Command previews (since 2026-12-02 every Ask Billie write is one): the same confirmation, audit and undo
    // as the command bar; a SmartCommand plan below is only a compatibility path for previews issued before.
    const commands = (answer.proposals as unknown[]).filter(isCommandProposal);
    if (commands.length) {
      finishSteps();
      setView({ kind: "review-command", proposals: commands, note: answer.answer });
      setAnnounce(a.state.awaiting);
      return;
    }
    const creates = answer.proposals.filter((p) => p.action === "accounts.create");
    const writes = answer.proposals.filter((p) => p.action !== "accounts.create" && p.plan?.operations?.length);
    finishSteps();
    if (creates.length) {
      setView({ kind: "review-create", proposals: creates.map((p) => proposalFromAi(p)), source: "ai", updates: writes.map((p) => change({ ok: true, plan: p.plan })), note: answer.answer });
    } else if (writes.length) {
      setView({ kind: "review-change", changes: writes.map((p) => change({ ok: true, plan: p.plan })), source: "ai", note: answer.answer });
    } else {
      setView({ kind: "read", summary: { code: "ai_answer", message: answer.answer || a.aiNothing }, data: null, source: "ai" });
    }
    setAnnounce(writes.length || creates.length ? a.state.awaiting : answer.answer || a.aiNothing);
  }

  function proposalFromAi(p: AiProposal): Proposal {
    const v = (name: string) => p.plan.arguments?.[name]?.value as unknown;
    const balance = v("balance") as { amountMinor?: number; currency?: string } | undefined;
    const type = String(v("type") ?? "");
    const currency = String(balance?.currency ?? v("currency") ?? env.currency);
    const row = { key: newKey(), name: String(v("name") ?? "").slice(0, 60), institution: String(v("institution") ?? ""), type, currency,
      amount: typeof balance?.amountMinor === "number" ? (balance.amountMinor / 100).toFixed(2).replace(/\.00$/, "") : "", last4: String(v("last4") ?? "").replace(/\D/g, "").slice(0, 4),
      date: typeof balance?.amountMinor === "number" ? env.today : "", duplicateOf: null as string | null, include: true };
    if (!row.name) row.name = [row.institution, env.typeNames[type]].filter(Boolean).join(" ").slice(0, 60);
    const same = env.rows.find((r) => !r.readonly && r.name.toLocaleLowerCase() === row.name.toLocaleLowerCase());
    row.duplicateOf = same?.name ?? null;
    row.include = !row.duplicateOf;
    return row;
  }

  // ---------- clarifications ----------

  async function answer(plan: ActionPlan, source: Source, param: string, value: ArgumentValue) {
    const controller = begin("interpreting");
    if (!controller) return;
    setView({ kind: "working" });
    try {
      step("understand");
      const revised = await engine.revise(plan, { [param]: value }, parseContext(env));
      await settlePlan(revised, source, controller);
    } catch (error) { fail(error); } finally { end(); }
  }

  // ---------- execute ----------

  async function confirmCreate(proposals: Proposal[], updates: Change[], source: Source, plan?: ActionLanguagePlan, reading?: ScreenshotReading) {
    // A plan from the Intent Router: the person's edits are applied to it (no model call), it is validated
    // again, and only its selected operations are saved. Otherwise the proposals are the rows.
    let chosen: NewAccount[];
    try {
      chosen = plan ? finalRows(plan, proposals, env.locale).map(fromCaptureRow) : proposals.filter((p) => p.include).map(toNewAccount);
    } catch (error) {
      if (!(error instanceof PlanInvalid)) throw error;
      setView({ kind: "message", tone: "error", text: copy.intelligence.invalidPlan });
      setAnnounce(copy.intelligence.invalidPlan);
      return;
    }
    const controller = begin("executing");
    if (!controller) return;
    const key = newKey();
    let createdIds: string[] = [];
    const settled = new Set<Change>(); // balance updates already applied by an earlier attempt are not repeated
    const attempt = async () => {
      const lines: string[] = [];
      let failures = 0;
      setSteps([]);
      try {
        step("validate");
        if (chosen.length) {
          step("save");
          const created = await backend.createAccounts(chosen, source === "screenshot" ? "screenshot" : source === "ai" ? "ai" : "text", key);
          createdIds = created.ids;
          // Apps only (local OCR statistics): counts of screenshot values shown and corrected, never the values.
          if (reading && source === "screenshot") { const counts = screenshotCorrections(reading.initial, proposals); backend.recordCorrection?.(counts.fields, counts.changed); }
          lines.push(fill(a.createdN, { count: created.ids.length }));
          if (created.creditProfileFailed?.length) { failures += 1; lines.push(fill(a.creditProfileFailed, { names: created.creditProfileFailed.join(", ") })); }
        }
        if (updates.length) {
          step("balances");
          for (const u of updates) {
            if (settled.has(u)) continue;
            const result = await backend.execute(u.plan);
            if (result.status === "succeeded") { settled.add(u); lines.push(tr(result.summary)); } else { failures += 1; lines.push(`${u.label}: ${problem(result.summary)}`); }
          }
        }
        step("refresh");
        await backend.refresh();
        finishSteps();
        if (source === "ai" && failures === 0) learnFromAi("accounts.create");
        const undo = chosen.length && backend.undoCreate && !updates.length ? async () => {
          const ok = await backend.undoCreate!(key, createdIds);
          await backend.refresh();
          setView({ kind: "message", tone: ok ? "info" : "error", text: ok ? a.undone : a.problems.undo_conflict });
        } : undefined;
        setView({ kind: "done", tone: failures ? "partial" : "completed", lines, undo });
        setAnnounce(lines.join(" "));
        setText("");
      } catch (error) {
        // The batch is keyed: retrying with the same key creates the accounts at most once.
        fail(error, () => { void retryExecute(attempt); });
      }
    };
    try { await attempt(); } finally { end(); }
  }

  async function retryExecute(attempt: () => Promise<void>) {
    const controller = begin("executing");
    if (!controller) return;
    try { await attempt(); } finally { end(); }
  }

  async function confirmChanges(changes: Change[], source: Source) {
    const controller = begin("executing");
    if (!controller) return;
    const attempt = async () => {
      setSteps([]);
      const lines: string[] = [];
      const undos: string[] = [];
      let failures = 0;
      try {
        step("save");
        for (const c of changes) {
          if (c.actionId === "accounts.update_balance") step("balances");
          // The plan id is the idempotency key: a retry after a lost response replays, never repeats.
          const result: ExecResult = await backend.execute(c.plan);
          if (result.status === "succeeded") { lines.push(tr(result.summary)); if (result.undo?.token) undos.push(result.undo.token); }
          else { failures += 1; lines.push(`${c.label}: ${problem(result.summary)}`); }
        }
        step("refresh");
        await backend.refresh();
        finishSteps(failures === changes.length);
        if (source === "ai" && failures === 0 && changes.length === 1) learnFromAi(changes[0].actionId);
        const undo = backend.undo && undos.length === changes.length - failures && undos.length ? async () => {
          let ok = true;
          for (const token of [...undos].reverse()) { const r = await backend.undo!(token); ok = ok && r.status === "succeeded"; }
          await backend.refresh();
          setView({ kind: "message", tone: ok ? "info" : "error", text: ok ? a.undone : a.problems.undo_conflict });
        } : undefined;
        if (failures === changes.length) setView({ kind: "message", tone: "error", text: lines.join(" ") });
        else setView({ kind: "done", tone: failures ? "partial" : "completed", lines, undo });
        setAnnounce(lines.join(" "));
        if (!failures) setText("");
      } catch (error) {
        fail(error, () => { void retryExecute(attempt); });
      }
    };
    try { await attempt(); } finally { end(); }
  }

  function learnFromAi(actionId: string) {
    learning.learn(lastInput.current, actionId, env);
  }

  async function chooseGroupType(rows: AccountRow[], type: string) {
    const controller = begin("interpreting");
    if (!controller) return;
    setSteps([]);
    setView({ kind: "working" });
    try {
      step("validate");
      const changes: Change[] = [];
      for (const row of rows) {
        const preview = await backend.preview(readPlan("accounts.set_type", { account: row.id, type }), controller.signal);
        if (preview.ok) changes.push(change(preview));
      }
      step("prepare");
      finishSteps();
      setView(changes.length ? { kind: "review-change", changes, source: "text" } : { kind: "message", tone: "info", text: a.problems.no_effect });
    } catch (error) { fail(error); } finally { end(); }
  }

  async function screenshot(selected: File | undefined) {
    if (!selected || !backend.recognize) return;
    const controller = begin("interpreting");
    if (!controller) return;
    setSteps([]);
    setView({ kind: "working" });
    let seen = NO_OCR;
    const onProgress = (event: RecognizeProgress) => {
      if (controller.signal.aborted) return;
      seen = event.type === "page" ? { ...seen, page: event.page, total: event.total } : event.type === "fallback" ? { ...seen, fallback: true } : { ...seen, unverified: true };
      setOcr(seen);
    };
    try {
      step("ocr");
      setOcr(NO_OCR);
      const lines = await backend.recognize(selected, controller.signal, onProgress);
      setOcr(null);
      step("identify");
      // The balance is chosen by the financial reader: never a credit limit or available credit.
      const found = screenshotProposals(lines).proposals;
      finishSteps();
      if (!found.length) { setView({ kind: "message", tone: "info", text: a.notUnderstood }); return; }
      const proposals = (await interpret(found.map((f) => [f.institution, f.type.replace("_", " "), f.last4 ? `ending in ${f.last4}` : "", f.amount].filter(Boolean).join(" ")).join("; "), env, engine));
      const read = proposals.kind === "create" ? proposals.proposals.map((p, i) => ({ ...p, amount: found[i]?.amount.replace(/^-/, "") ?? p.amount, currency: found[i]?.currency || p.currency })) : [];
      setView({ kind: "review-create", proposals: read, source: "screenshot", updates: [], ocr: { initial: read, fallback: seen.fallback, unverified: seen.unverified } });
    } catch (error) { fail(error, () => void screenshot(selected)); } finally { setOcr(null); end(); if (file.current) file.current.value = ""; }
  }

  async function showAccounts(type: string | null) {
    const controller = begin("interpreting");
    if (!controller) return;
    setSteps([]);
    setView({ kind: "working" });
    try { await settlePlan(readPlan("accounts.find", type ? { type } : {}), "text", controller); } catch (error) { fail(error); } finally { end(); }
  }

  function cancelPending() {
    abort.current?.abort();
  }
  function reset() {
    if (busy) return;
    setView({ kind: "idle" });
    setSteps([]);
    input.current?.focus();
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void run(); }
    if (event.key === "Escape" && view.kind !== "idle" && !busy) { event.preventDefault(); reset(); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void run(); }

  const expanded = view.kind !== "idle";
  const sourceLabel = (source: Source) => <p className={"ba-source ba-source-" + source}>{a.source[source]}</p>;

  return (
    <section className={"ba-card" + (expanded ? " ba-expanded" : "") + (empty ? " ba-empty" : "")} aria-labelledby={titleId} data-state={busy ?? view.kind}>
      <header className="ba-head">
        <span className="ba-mark" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M10 2.5l1.6 4.2 4.4 1.6-4.4 1.6L10 14.1 8.4 9.9 4 8.3l4.4-1.6L10 2.5Z" /><path d="M15.5 13l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" /></svg></span>
        <div>
          <h2 id={titleId}>{a.title}</h2>
          <p>{empty ? a.introEmpty : a.intro}</p>
        </div>
      </header>
      <form className="ba-input-row" onSubmit={submit}>
        <label className="ba-sr" htmlFor={`${titleId}-input`}>{a.label}</label>
        <textarea id={`${titleId}-input`} ref={input} className="ba-input" rows={1} maxLength={2000} value={text} placeholder={a.placeholder}
          onChange={(event) => setText(event.target.value)} onKeyDown={onKey} disabled={busy === "executing"} />
        {backend.recognize && (
          <button type="button" className="ba-attach" aria-label={a.attach} title={a.attach} disabled={!!busy} onClick={() => file.current?.click()}>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M13.5 6.5 7.8 12.2a1.6 1.6 0 0 0 2.3 2.3l6-6a3 3 0 0 0-4.3-4.3l-6.2 6.2a4.4 4.4 0 0 0 6.2 6.2l4.7-4.7" /></svg>
          </button>
        )}
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/heic" hidden onChange={(event) => void screenshot(event.target.files?.[0])} />
        <button type="submit" className="ba-run bw-button bw-button-dark" disabled={!!busy || !text.trim()} aria-busy={busy === "interpreting"}>
          {busy ? <><span className="ba-spinner" aria-hidden="true" />{a.executing}</> : a.execute}
        </button>
      </form>
      <div className="ba-methods">
        <button type="button" className="ba-method" onClick={methods.statement}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 2.5h6l3.5 3.5v11.5h-9.5Z" /><path d="M11.5 2.5V6H15M7.5 10h5M7.5 13h5" /></svg>{a.importStatement}</button>
        {backend.recognize && <button type="button" className="ba-method" onClick={() => file.current?.click()} disabled={!!busy}><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="4.5" width="15" height="11" rx="2" /><circle cx="7" cy="8.5" r="1.4" /><path d="m4 14.5 4-4 3 3 2-2 3.5 3" /></svg>{a.uploadScreenshot}</button>}
        <button type="button" className="ba-method" onClick={methods.manual}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 4.5v11M4.5 10h11" /></svg>{a.addManually}</button>
        <span className="ba-method ba-soon" role="button" aria-disabled="true" tabIndex={0} title={a.connectBankNote} aria-describedby={`${titleId}-bank`}>
          <BankIcon />{a.connectBank}<em>{a.comingSoon}</em>
        </span>
        <span id={`${titleId}-bank`} className="ba-sr">{a.connectBankNote}</span>
      </div>

      <p className="ba-sr" role="status" aria-live="polite">{announce}</p>

      {expanded && (
        <div className="ba-panel">
          {steps.length > 0 && (
            <ol className="ba-steps" aria-label={a.executing}>
              {steps.map((s, i) => (
                <li key={s.key + i} data-state={s.state}>
                  <span className="ba-step-icon" aria-hidden="true">{s.state === "active" ? <span className="ba-spinner" /> : s.state === "done" ? "✓" : "!"}</span>
                  {a.steps[s.key]}
                  {s.key === "ocr" && s.state === "active" && ocr?.page && ocr.total && ocr.total > 1 ? ` · ${fill(a.ocrPage, { page: ocr.page, total: ocr.total })}` : null}
                </li>
              ))}
            </ol>
          )}
          {busy && (
            <div className="ba-busy">
              <span className="ba-status"><span className="ba-dots" aria-hidden="true"><i /><i /><i /></span>{a.executing}</span>
              {busy === "interpreting" && <button type="button" className="ba-link" onClick={cancelPending}>{a.cancelPending}</button>}
            </div>
          )}
          {!busy && renderView()}
        </div>
      )}
    </section>
  );

  function renderView(): ReactNode {
    switch (view.kind) {
      case "clarify": return <Clarify plan={view.plan} copy={copy} rows={env.rows} typeNames={env.typeNames} onAnswer={(param, value) => void answer(view.plan, view.source, param, value)} onCancel={reset} currency={env.currency} />;
      case "review-create": return (
        <>
        {view.ocr && (view.ocr.fallback || view.ocr.unverified) && (
          <div className="bw-message bw-message-warn ba-ocr-notice" role="status" data-recognition-notice={[view.ocr.fallback && "fallback", view.ocr.unverified && "unverified"].filter(Boolean).join(" ")}>
            {view.ocr.fallback && <p>{a.ocrFallback}</p>}
            {view.ocr.unverified && <p>{a.ocrUnverified}</p>}
          </div>
        )}
        <CreateReview key={view.proposals.map((p) => p.key).join()} {...view} copy={copy} env={env} groups={groups} groupNames={groupNames} currencies={currencies} money={money}
          sourceLabel={sourceLabel(view.source)} onCancel={() => { setView({ kind: "message", tone: "info", text: a.state.cancelled }); setAnnounce(a.state.cancelled); }}
          onEdit={(proposals) => setView({ ...view, proposals })}
          answerText={view.answer ? tr(view.answer.summary) : undefined} answerData={view.answer?.data}
          onConfirm={(proposals) => void confirmCreate(proposals, view.updates, view.source, view.plan, view.ocr)} />
        </>
      );
      case "review-command": return (
        <CommandReview key={view.proposals.map((p) => p.execution_id).join()} proposals={view.proposals} note={view.note} copy={copy} locale={env.locale}
          onDone={async (lines, undo) => {
            await backend.refresh();
            setView({ kind: "done", tone: "completed", lines, undo: undo ? async () => { const ok = await undo(); await backend.refresh(); setView({ kind: "message", tone: ok ? "info" : "error", text: ok ? a.undone : a.problems.undo_conflict }); } : undefined });
            setAnnounce(lines.join(" "));
            setText("");
          }}
          onCancel={() => { setView({ kind: "message", tone: "info", text: a.state.cancelled }); setAnnounce(a.state.cancelled); }} />
      );
      case "review-change": return (
        <div className="ba-review">
          {sourceLabel(view.source)}
          {view.note && <p className="ba-ai-note"><b>{a.aiSaid}:</b> {view.note}</p>}
          <h3>{a.changes}</h3>
          <ul className="ba-changes">{view.changes.map((c) => <ChangeRow key={c.plan.planId} change={c} copy={copy} typeNames={env.typeNames} money={money} />)}</ul>
          <div className="ba-actions">
            <button type="button" className="bw-button bw-button-dark" onClick={() => void confirmChanges(view.changes, view.source)}>
              {view.changes.every((c) => c.actionId === "accounts.archive") ? a.confirmArchive : a.confirm}
            </button>
            <button type="button" className="bw-button bw-button-outline" onClick={() => { setView({ kind: "message", tone: "info", text: a.state.cancelled }); setAnnounce(a.state.cancelled); }}>{a.cancel}</button>
          </div>
        </div>
      );
      case "intent": {
        const i = copy.intelligence;
        const type = typeIn(view.text);
        return (
          <div className="ba-clarify">
            <p>{i.intentQuestion}</p>
            <div className="ba-chips">
              <button type="button" className="ba-chip" onClick={() => setView({ kind: "review-create", proposals: [newProposal(env, { type: type ?? "other" })], source: "text", updates: [] })}>{i.intentCreate}</button>
              <button type="button" className="ba-chip" onClick={() => void showAccounts(type)}>{i.intentShow}</button>
            </div>
            <button type="button" className="ba-link" onClick={reset}>{a.cancel}</button>
          </div>
        );
      }
      case "group": {
        const typeName = env.typeNames[view.type] ?? view.type;
        const groupName = groupNames[view.group];
        if (!view.rows.length) return <Message tone="info" text={fill(a.groupNone, { type: typeName })} onClose={reset} close={a.close} />;
        if (view.rows.every((r) => groupOf(r) === view.group)) return <Message tone="info" text={fill(a.groupAlready, { type: typeName, group: groupName })} onClose={reset} close={a.close} />;
        return (
          <div className="ba-review">
            <p>{fill(a.groupMove, { group: groupName })}</p>
            <ul className="ba-mini-list">{view.rows.map((r) => <li key={r.id}>{r.name}</li>)}</ul>
            <div className="ba-chips">{view.targetTypes.map((t) => <button key={t} type="button" className="ba-chip" onClick={() => void chooseGroupType(view.rows, t)}>{env.typeNames[t] ?? t}</button>)}</div>
            <button type="button" className="ba-link" onClick={reset}>{a.cancel}</button>
          </div>
        );
      }
      case "read": return (
        <div className="ba-result">
          {view.source === "ai" ? <p className="ba-ai-note"><b>{a.aiSaid}:</b> {view.summary.message}</p> : <p className="ba-result-summary">{tr(view.summary)}</p>}
          <ReadData data={view.data} copy={copy} typeNames={env.typeNames} money={money} />
          <button type="button" className="ba-link" onClick={reset}>{a.close}</button>
        </div>
      );
      case "ai-offer": return (
        <div className="ba-ai-offer">
          <p>{a.notUnderstood}</p>
          <p className="ba-caption">{a.aiNotice}</p>
          <div className="ba-actions">
            <button type="button" className="bw-button bw-button-dark" onClick={() => {
              setAiConsented(true);
              const controller = begin("interpreting");
              if (!controller) return;
              setSteps([]);
              setView({ kind: "working" });
              void askAi(lastInput.current, controller).catch((error) => fail(error, () => void run(lastInput.current))).finally(end);
            }}>{a.aiOffer}</button>
            <button type="button" className="bw-button bw-button-outline" onClick={reset}>{a.cancel}</button>
          </div>
        </div>
      );
      case "message": return (
        <div className={"ba-message ba-message-" + view.tone} role={view.tone === "error" ? "alert" : undefined}>
          <p>{view.text}</p>
          {view.data ? <ReadData data={view.data} copy={copy} typeNames={env.typeNames} money={money} /> : null}
          <div className="ba-actions">
            {view.retry && <button type="button" className="bw-button bw-button-dark" onClick={view.retry}>{a.retry}</button>}
            <button type="button" className="ba-link" onClick={reset}>{a.close}</button>
          </div>
        </div>
      );
      case "done": return (
        <div className={"ba-done ba-done-" + view.tone} role="status">
          <p className="ba-done-title"><span aria-hidden="true">✓</span> {view.tone === "partial" ? a.state.partial : a.state.completed}</p>
          <ul>{view.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
          <div className="ba-actions">
            {view.undo && <button type="button" className="bw-button bw-button-outline" onClick={() => { const undo = view.undo!; const c = begin("executing"); if (!c) return; setSteps([]); void undo().catch((e) => fail(e)).finally(end); }}>{a.undo}</button>}
            <button type="button" className="ba-link" onClick={reset}>{a.close}</button>
          </div>
        </div>
      );
      default: return null;
    }
  }
}

function Message({ tone, text, onClose, close }: { tone: "info" | "error"; text: string; onClose(): void; close: string }) {
  return <div className={"ba-message ba-message-" + tone}><p>{text}</p><button type="button" className="ba-link" onClick={onClose}>{close}</button></div>;
}

function Clarify({ plan, copy, rows, typeNames, onAnswer, onCancel, currency }: { plan: ActionPlan; copy: PageMessages; rows: AccountRow[]; typeNames: Record<string, string>; currency: string;
  onAnswer(param: string, value: ArgumentValue): void; onCancel(): void }) {
  const a = copy.assistant;
  const c = plan.clarification!;
  const [amount, setAmount] = useState("");
  const param = c.param ?? "";
  const options = c.options?.length ? c.options : param === "account" ? rows.filter((r) => !r.archived && !r.readonly).map((r) => ({ value: r.id, label: r.name })) : [];
  if (param === "balance") {
    const account = rows.find((r) => r.id === plan.arguments.account?.value);
    return (
      <form className="ba-clarify" onSubmit={(e) => { e.preventDefault(); const value = normalizeAmount(amount); if (value) onAnswer("balance", { amountMinor: Math.round(Number(value) * 100), currency: account?.currency ?? currency, comparator: "eq" }); }}>
        <label>{a.enterAmount}{account ? ` · ${account.name} (${account.currency})` : ""}<input className="qa-input" inputMode="decimal" value={amount} placeholder={copy.quick.balancePh} onChange={(e) => setAmount(e.target.value)} autoFocus /></label>
        <div className="ba-actions"><button type="submit" className="bw-button bw-button-dark" disabled={!normalizeAmount(amount)}>{a.answer}</button><button type="button" className="ba-link" onClick={onCancel}>{a.cancel}</button></div>
      </form>
    );
  }
  return (
    <div className="ba-clarify">
      <p>{param === "account" ? a.chooseAccount : param === "type" ? a.chooseType : c.message}</p>
      <div className="ba-chips">
        {options.slice(0, 12).map((o) => {
          const row = rows.find((r) => r.id === o.value);
          return <button key={o.value} type="button" className="ba-chip" onClick={() => onAnswer(param, o.value)}>{row ? `${row.name}${row.last4 ? ` ••${row.last4}` : ""}` : typeNames[o.value] ?? o.label}</button>;
        })}
      </div>
      <button type="button" className="ba-link" onClick={onCancel}>{a.cancel}</button>
    </div>
  );
}

function ChangeRow({ change, copy, typeNames, money }: { change: Change; copy: PageMessages; typeNames: Record<string, string>; money(minor: number, currency: string): string }) {
  const a = copy.assistant;
  const op = change.operations[0];
  const before = (op?.before ?? {}) as Record<string, unknown>;
  const after = (op?.after ?? {}) as Record<string, unknown>;
  const value = (record: Record<string, unknown>) => {
    if ("balance" in record) return record.balance === null || record.balance === undefined ? "—" : money(Math.round(Number(record.balance) * 100), String(record.currency ?? ""));
    if ("type" in record) return typeNames[String(record.type)] ?? String(record.type);
    if ("archived" in record) return record.archived ? copy.drawer.archive : "—";
    if ("name" in record) return String(record.name);
    return "";
  };
  return (
    <li className="ba-change">
      <strong>{op?.target.label ?? change.label}</strong>
      <span className="ba-diff"><span><small>{a.previous}</small>{value(before)}</span><span aria-hidden="true">→</span><span><small>{a.next}</small><b>{value(after)}</b></span></span>
    </li>
  );
}

/** A row the trusted side persists (from the edited billie-actions/1 plan) → the backend's NewAccount. */
function fromCaptureRow(row: CaptureRow): NewAccount {
  return { name: row.name, type: row.type, currency: row.currency, institution: row.institution, last4: row.last4, amount: row.amount, date: row.date,
    ...(row.credit_limit ? { creditLimit: row.credit_limit } : {}), ...(row.available_credit ? { availableCredit: row.available_credit } : {}),
    ...(row.shared_credit ? { sharedCredit: true } : {}), ...(row.installments ? { installments: true } : {}), ...(row.cards ? { cards: row.cards } : {}), ...(row.note ? { note: row.note } : {}),
    ...(row.origins ? { origins: row.origins } : {}) };
}

// Billie Command previews proposed by Ask Billie, rendered with the command bar's own cards (account batches are
// editable: include/exclude and field edits are sent with the confirmation and applied by the server).
function CommandReview({ proposals, note, copy, locale, onDone, onCancel }: {
  proposals: CommandProposal[]; note?: string; copy: PageMessages; locale: string;
  onDone(lines: string[], undo?: () => Promise<boolean>): void | Promise<void>; onCancel(): void;
}) {
  const a = copy.assistant;
  const p = PANEL_STRINGS[locale] ?? PANEL_STRINGS.en;
  const client = useMemo(() => commandProposalClient(), []);
  const [edits, setEdits] = useState<Record<string, unknown[]>>({});
  const [current, setCurrent] = useState(proposals);
  const [state, setState] = useState<"review" | "saving" | "stale" | "failed">("review");
  const [acknowledged, setAcknowledged] = useState(false);
  // Same risk presentation as ContextualCommandAssistant's CommandTurnView (src/components/
  // ContextualCommandAssistant.tsx): a high-risk or explicit-confirmation proposal must look and behave
  // the same way here as everywhere else Billie Command previews confirmation, not auto-acknowledge
  // silently just because this review happens to be inside the Accounts assistant.
  const requiresExplicit = current.some((proposal) => proposal.preview.confirmation === "explicit");
  const highRisk = current.some((proposal) => proposal.preview.risk === "high");
  async function confirm() {
    setState("saving");
    const lines: string[] = [];
    const undoTokens: string[] = [];
    for (const proposal of current) {
      const events = await client.confirm(proposal.execution_id, proposal.token, proposal.preview.confirmation === "explicit" ? acknowledged : false, edits[proposal.execution_id]).catch(() => []);
      const last = events[events.length - 1];
      if (last?.event === "command.confirmation_required") {
        // The data changed since the preview: show the fresh preview and ask again.
        setCurrent((list) => list.map((item) => (item.execution_id === proposal.execution_id ? { ...item, token: String(last.payload?.token ?? ""), preview: { ...item.preview, cards: (last.payload?.cards as Array<Record<string, unknown>> | undefined) ?? item.preview.cards } } : item)));
        setState("stale");
        return;
      }
      if (last?.event !== "command.completed") { setState("failed"); return; }
      lines.push(p.done.saved);
      const undo = (last.payload?.undo as { token?: string } | undefined)?.token;
      if (undo) undoTokens.push(undo);
    }
    await onDone(lines, undoTokens.length === current.length && undoTokens.length ? async () => {
      for (const token of [...undoTokens].reverse()) {
        const events = await client.undo(token).catch(() => []);
        if (events[events.length - 1]?.event !== "command.undone") return false;
      }
      return true;
    } : undefined);
  }
  function cancel() {
    for (const proposal of current) void client.cancel(proposal.execution_id).catch(() => undefined);
    onCancel();
  }
  return (
    <div className="ba-review" data-command-review="">
      {note && <p className="ba-ai-note"><b>{a.aiSaid}:</b> {note}</p>}
      <div className="bwc-cards">
        {current.map((proposal) => (proposal.preview.cards ?? []).map((card, index) => (card.type === "account_batch"
          ? <AccountBatchEditor key={`${proposal.token}-${index}`} card={card} p={p} locale={locale} onChange={(list) => setEdits((all) => ({ ...all, [proposal.execution_id]: list }))} />
          : <CardView key={`${proposal.token}-${index}`} card={card} p={p} locale={locale} />)))}
      </div>
      {state === "stale" && <p role="status">{p.confirm.stale}</p>}
      {state === "failed" && <p role="alert">{p.failed.committedNo}</p>}
      {highRisk && <p className="bwc-danger-text">{p.confirm.high}</p>}
      {requiresExplicit && (
        <label className="bwc-ack"><input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} /> {p.confirm.acknowledge}</label>
      )}
      <div className="ba-actions">
        <button type="button" className={`bw-button ${highRisk ? "bw-button-danger" : "bw-button-dark"}`}
          disabled={state === "saving" || (requiresExplicit && !acknowledged)} onClick={() => void confirm()}>
          {state === "saving" ? p.confirm.saving : a.confirm}
        </button>
        <button type="button" className="bw-button bw-button-outline" disabled={state === "saving"} onClick={cancel}>{a.cancel}</button>
      </div>
    </div>
  );
}

function CreateReview({ proposals: rows, onEdit, updates, note, copy, env, groups, groupNames, currencies, money, sourceLabel, onCancel, onConfirm, answerText, answerData }: {
  proposals: Proposal[]; onEdit(rows: Proposal[]): void; updates: Change[]; source: Source; note?: string; copy: PageMessages; env: AssistantEnv; groups: Record<string, readonly string[]>; groupNames: Record<string, string>;
  currencies: readonly string[]; money(minor: number, currency: string): string; sourceLabel: ReactNode; onCancel(): void; onConfirm(proposals: Proposal[]): void;
  answerText?: string; answerData?: unknown;
}) {
  const a = copy.assistant;
  const q = copy.quick;
  const i = copy.intelligence;
  const edit = (key: string, patch: Partial<Proposal>) => onEdit(("include" in patch ? selectProposal(rows, key, patch.include!) : rows).map((p) => (p.key === key ? { ...p, ...patch, include: "include" in patch ? patch.include! : p.include } : p)));
  const chosen = rows.filter((p) => p.include && p.role !== "card");
  const overLimit = (p: Proposal) => p.role === "facility" && Boolean(p.creditLimit && p.availableCredit) && utilizedCredit(normalizeAmount(p.creditLimit!) ?? "", normalizeAmount(p.availableCredit!) ?? "") === null;
  const invalid = chosen.some((p) => !p.type || !p.name.trim() || normalizeAmount(p.amount) === null || (p.last4 && !/^\d{4}$/.test(p.last4)) ||
    (p.role === "facility" && (normalizeAmount(p.creditLimit ?? "") === null || normalizeAmount(p.availableCredit ?? "") === null || overLimit(p))));
  const unknownList = (p: Proposal) => (p.unknowns ?? []).filter((u) => u !== "last4" && u !== "account_type" && !(u === "balance" && p.amount)).map((u) => i.unknownNames[u as keyof typeof i.unknownNames] ?? u);
  return (
    <div className="ba-review">
      {sourceLabel}
      {note && <p className="ba-ai-note"><b>{a.aiSaid}:</b> {note}</p>}
      {answerText && (
        <div className="ba-result" role="status">
          <p className="ba-result-summary"><b>{i.answerTitle}:</b> {answerText}</p>
          <ReadData data={answerData} copy={copy} typeNames={env.typeNames} money={money} />
        </div>
      )}
      {rows.length > 0 && <h3>{fill(a.proposals, { count: rows.filter((p) => p.role !== "card").length })}</h3>}
      <div className="ba-proposals">
        {rows.filter((p) => p.role !== "card").map((p) => {
          const liability = LIABILITY.has(p.type);
          const cards = rows.filter((c) => c.role === "card" && c.parent === p.key);
          const utilized = p.role === "facility" ? utilizedCredit(normalizeAmount(p.creditLimit ?? "") ?? "", normalizeAmount(p.availableCredit ?? "") ?? "") : null;
          const unknowns = unknownList(p);
          const missing = [!p.amount ? (liability ? q.owed : q.balance) : null, !p.last4 ? q.last4 : null, !p.institution ? q.institution : null].filter(Boolean);
          return (
            <fieldset key={p.key} className={"ba-proposal" + (p.include ? "" : " ba-off")}>
              <legend><label><input type="checkbox" checked={p.include} onChange={(e) => edit(p.key, { include: e.target.checked })} /> {a.include}: <b>{p.name || q.previewName}</b></label></legend>
              {p.duplicateOf && <p className="ba-warn">{fill(a.duplicate, { name: p.duplicateOf })}</p>}
              <div className="ba-proposal-grid">
                <Field label={q.name}>{(id) => <TextInput id={id} value={p.name} maxLength={60} placeholder={q.namePh} disabled={!p.include} onChange={(e) => edit(p.key, { name: e.target.value })} />}</Field>
                <Field label={q.institution}>{(id) => <TextInput id={id} value={p.institution} maxLength={60} placeholder={q.institutionPh} disabled={!p.include} onChange={(e) => edit(p.key, { institution: e.target.value })} />}</Field>
                <Field label={q.type}>{(id) => <TypeSelect id={id} value={p.type} onChange={(type) => edit(p.key, { type })} typeNames={env.typeNames} groups={groups} groupNames={groupNames} placeholder={q.typePh} />}</Field>
                <Field label={p.role === "facility" ? i.owed : liability ? q.owed : q.balance} hint={!p.amount ? (p.role === "facility" ? i.owedUnknown : a.unknownBalance) : undefined} error={normalizeAmount(p.amount) === null ? q.errors.amount : undefined}>
                  {(id, d) => <TextInput id={id} describedBy={d} value={p.amount} inputMode="decimal" placeholder={q.balancePh} disabled={!p.include}
                    onChange={(e) => edit(p.key, { amount: e.target.value, date: e.target.value.trim() ? p.date || env.today : "" })} />}
                </Field>
                <Field label={q.currency}>{(id) => <CurrencySelect id={id} value={p.currency} onChange={(currency) => edit(p.key, { currency })} currencies={currencies} label={q.currency} search={q.currencySearch} noMatch={q.currencyNoMatch} />}</Field>
                <Field label={q.last4}>{(id) => <TextInput id={id} value={p.last4} inputMode="numeric" maxLength={4} placeholder={q.last4Ph} disabled={!p.include} onChange={(e) => edit(p.key, { last4: e.target.value.replace(/\D/g, "").slice(0, 4) })} />}</Field>
                {p.role === "facility" && (
                  <>
                    <Field label={i.creditLimit} error={normalizeAmount(p.creditLimit ?? "") === null ? q.errors.amount : undefined}>{(id, d) => <TextInput id={id} describedBy={d} value={p.creditLimit ?? ""} inputMode="decimal" placeholder={q.balancePh} disabled={!p.include} onChange={(e) => edit(p.key, { creditLimit: e.target.value })} />}</Field>
                    <Field label={i.availableCredit} error={overLimit(p) ? i.invalidPlan : normalizeAmount(p.availableCredit ?? "") === null ? q.errors.amount : undefined}>{(id, d) => <TextInput id={id} describedBy={d} value={p.availableCredit ?? ""} inputMode="decimal" placeholder={q.balancePh} disabled={!p.include} onChange={(e) => edit(p.key, { availableCredit: e.target.value })} />}</Field>
                    <Field label={i.utilized} hint={i.utilizedNote}>{(id, d) => <output id={id} aria-describedby={d} className="ba-derived">{utilized === null ? "—" : money(Math.round(Number(utilized) * 100), p.currency)}</output>}</Field>
                  </>
                )}
              </div>
              {p.role === "facility" && (p.shared || p.installments) && (
                <ul className="ba-facts">
                  {p.shared && <li>{fill(i.sharedBy, { count: cards.length })}</li>}
                  {p.installments && <li>{i.installments}</li>}
                </ul>
              )}
              {cards.length > 0 && (
                <div className="ba-cards">
                  <h4>{i.linkedCards}</h4>
                  <p className="ba-caption">{i.cardNeedsLine}</p>
                  <ul>
                    {cards.map((c) => (
                      <li key={c.key} className={"ba-card-row" + (c.include ? "" : " ba-off")}>
                        <label><input type="checkbox" checked={c.include} onChange={(e) => edit(c.key, { include: e.target.checked })} /> {i.card}</label>
                        <TextInput id={`${c.key}-label`} value={c.name} maxLength={60} placeholder={q.namePh} disabled={!c.include} onChange={(e) => edit(c.key, { name: e.target.value })} />
                        <CurrencySelect id={`${c.key}-currency`} value={c.currency} onChange={(currency) => edit(c.key, { currency })} currencies={currencies} label={q.currency} search={q.currencySearch} noMatch={q.currencyNoMatch} />
                        {c.settlesInto && <small>{fill(c.settlementMode === "partial" ? i.settlesPartly : i.settles, { currency: c.settlesInto })}</small>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {unknowns.length > 0 && <p className="ba-caption">{fill(i.notInvented, { fields: unknowns.join(", ") })}</p>}
              {!p.ref && missing.length > 0 && <p className="ba-caption">{fill(a.missing, { fields: missing.join(", ") })}</p>}
            </fieldset>
          );
        })}
      </div>
      {updates.length > 0 && (
        <>
          <h3>{a.cashUpdate}</h3>
          <ul className="ba-changes">{updates.map((c) => <ChangeRow key={c.plan.planId} change={c} copy={copy} typeNames={env.typeNames} money={money} />)}</ul>
        </>
      )}
      <div className="ba-actions">
        <button type="button" className="bw-button bw-button-dark" disabled={(chosen.length === 0 && updates.length === 0) || invalid}
          onClick={() => onConfirm(rows.map((p) => ({ ...p, amount: normalizeAmount(p.amount) ?? p.amount })))}>
          {chosen.length ? fill(a.createN, { count: chosen.length }) : a.confirm}
        </button>
        <button type="button" className="bw-button bw-button-outline" onClick={onCancel}>{a.cancel}</button>
      </div>
    </div>
  );
}

type ReadAccount = { id: string; name: string; institution: string | null; last4: string | null; type: string; currency: string; balance?: string | null; liability?: boolean; reason?: string; days?: number | null };

function ReadData({ data, copy, typeNames, money }: { data: unknown; copy: PageMessages; typeNames: Record<string, string>; money(minor: number, currency: string): string }) {
  const a = copy.assistant;
  if (!data || typeof data !== "object") return null;
  const d = data as { kind?: string; accounts?: ReadAccount[]; totals?: Array<{ currency: string; amount: string | null; unknown: number }>; groups?: Array<{ reason: string; accounts: ReadAccount[] }> };
  const amount = (value: string | null | undefined, currency: string) => (value === null || value === undefined ? "—" : money(Math.round(Number(value) * 100), currency));
  const line = (r: ReadAccount, extra?: ReactNode) => (
    <li key={r.id}><span className="ba-read-name">{r.name}<small>{[r.institution, r.last4 ? `•••• ${r.last4}` : null, typeNames[r.type] ?? r.type].filter(Boolean).join(" · ")}</small></span>
      {extra ?? <span className="ba-read-amount">{amount(r.balance, r.currency)}</span>}</li>
  );
  if (d.kind === "duplicates") {
    return <div className="ba-read">{(d.groups ?? []).map((g, i) => <div key={i} className="ba-read-group"><p className="ba-caption">{a.reasons[g.reason as keyof typeof a.reasons] ?? g.reason}</p><ul>{g.accounts.map((r) => line(r))}</ul></div>)}</div>;
  }
  if (d.kind === "stale") {
    return <ul className="ba-read">{(d.accounts ?? []).map((r) => line(r, <span className="ba-read-amount ba-muted">{fill(a.reasons[(r.reason ?? "stale") as keyof typeof a.reasons] ?? "", { days: r.days ?? "" })}</span>))}</ul>;
  }
  if (d.kind === "accounts") {
    return (
      <div className="ba-read">
        <ul>{(d.accounts ?? []).map((r) => line(r))}</ul>
        {(d.totals ?? []).length > 0 && <p className="ba-read-totals">{(d.totals ?? []).map((t) => `${amount(t.amount, t.currency)}${t.unknown ? ` (+${t.unknown} —)` : ""}`).join(" · ")}</p>}
      </div>
    );
  }
  return null;
}
