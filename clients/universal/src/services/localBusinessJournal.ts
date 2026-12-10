import { centsToDecimalString, convertFx, countsAs, currencyExponent, decimalToMinor, minorToDecimalString, type FxSnapshot, type TransactionKind } from "@billie/finance-core";
import { FxCache } from "./fxCache";
import type { SqlDriver, SqlStatement } from "./store";

interface Leg { account: string; native: string; currency: string; clearing?: boolean }
export interface LocalJournalLine extends Leg { functional: number; reference?: string }
interface Source { key: string; day: string; memo: string; legs: Leg[]; exchange?: boolean; pending?: boolean }
interface Stored { id: number; source_key: string; version: number; entry_kind: "posting" | "reversal"; recognition_date: string; memo: string; facts: string; lines: string }
interface Account { id: number; uuid: string; name: string; currency: string; opening_balance_cents: number; day: string }
interface Tx { id: number; uuid: string; account_id: number; description: string; category: string; kind: TransactionKind; amount_cents: number; currency: string; booked_on: string; settlement_status: string; downloaded: string | null }
interface Pair { uuid: string; from_transaction_id: number; to_transaction_id: number; transfer_fee_cents: number | null }
interface Allocation { uuid: string; account_id: number; transaction_id: number; settled_amount: string; settled_currency: string; settlement_date: string; fee_amount: string | null; members: number }
interface Category { name: string; parent: string | null; system_key: string | null; kind: string }
interface Book { functional_currency: string; revision: number; checkpoint: string | null; generation: string | null }
const JOURNAL_BOOK = `SELECT functional_currency, revision,
  (SELECT value FROM settings WHERE key='local_journal_checkpoint') AS checkpoint,
  (SELECT value FROM settings WHERE key='local_journal_generation') AS generation
  FROM local_business_book WHERE id=1`;
const invert = (value: string) => value.startsWith("-") ? value.slice(1) : "-" + value.replace(/^\+/, "");
const units = (value: string, code: string) => {
  // Database numerics may contain insignificant trailing zeroes.
  const clean = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  const result = decimalToMinor(clean, currencyExponent(code));
  if (!result.ok) throw new Error("invalid_journal_amount");
  return result.minor;
};
const decimal = (minor: number, code: string) => minorToDecimalString(minor, currencyExponent(code));
const opposite = (leg: Leg, account: string) => ({ ...leg, account, native: invert(leg.native) });

function sources(accounts: Account[], txs: Tx[], pairs: Pair[], allocations: Allocation[], categories: Category[]) {
  const result: Source[] = [];
  const named = new Map(categories.map(c => [c.name, c]));
  const byId = new Map(accounts.map(a => [a.id, a]));
  const entries = new Map(txs.map(t => [t.id, t]));
  const leg = (id: number, native: string, currency: string): Leg => ({account: "bank:" + byId.get(id)!.uuid + ":" + currency, native, currency});
  const counter = (t: Tx) => {
    if (t.kind === "adjustment" || t.kind === "opening_balance") return "opening_balance_equity";
    const side = countsAs(t.kind) === "income" ? "income" : "expense";
    let category = named.get(t.category);
    const seen = new Set<string>();
    while (category?.parent && !seen.has(category.name)) { seen.add(category.name); category = named.get(category.parent); }
    return category?.kind === side ? side + ":" + (category.system_key ?? category.name) : "uncategorized_" + side;
  };
  for (const a of accounts) if (a.opening_balance_cents) {
    const bank = leg(a.id, centsToDecimalString(a.opening_balance_cents), a.currency);
    result.push({key:"opening:" + a.uuid, day:a.day, memo:a.name, legs:[bank, opposite(bank,"opening_balance_equity")]});
  }
  const grouped = new Map<string, Source>();
  const allocated = new Set(allocations.map(a=>a.transaction_id));
  for (const a of allocations) {
    const t = entries.get(a.transaction_id);
    if (!t || !countsAs(t.kind)) continue;
    let source = grouped.get(a.uuid);
    if (!source) { source = {key:"settlement:" + a.uuid, day:a.settlement_date, memo:t.description, legs:[]}; grouped.set(a.uuid,source); }
    const bank = leg(a.account_id,a.settled_amount,a.settled_currency);
    const native = units(bank.native,bank.currency);
    const fee = a.members === 1 && native < 0 && a.fee_amount ? units(a.fee_amount,bank.currency) : 0;
    source.legs.push(bank, {...opposite(bank,counter(t)),native:decimal(-native-fee,bank.currency)});
    if (fee) source.legs.push({...bank,account:"fees",native:decimal(fee,bank.currency)});
  }
  result.push(...grouped.values());
  for (const t of txs) {
    if (["ignored","transfer","card_payment"].includes(t.kind)) continue;
    if (t.settlement_status !== "not_required") {
      if (t.downloaded && !allocated.has(t.id) && countsAs(t.kind)) {
        const allocations: Array<{settled_amount:string;settled_currency:string;settlement_date:string}> = JSON.parse(t.downloaded);
        allocations.forEach((a,i) => {
          const bank = leg(t.account_id,a.settled_amount,a.settled_currency);
          result.push({key:"downloaded:" + t.uuid + ":" + i,day:a.settlement_date,memo:t.description,legs:[bank,opposite(bank,counter(t))]});
        });
      }
      continue;
    }
    if (!t.amount_cents) continue;
    const bank = leg(t.account_id,centsToDecimalString(t.amount_cents),t.currency);
    result.push({key:"txn:" + t.uuid,day:t.booked_on,memo:t.description,legs:[bank,opposite(bank,counter(t))]});
  }
  for (const p of pairs) {
    const from = entries.get(p.from_transaction_id), to = entries.get(p.to_transaction_id);
    if (!from || !to) continue;
    const debit = {...leg(from.account_id,centsToDecimalString(from.amount_cents),from.currency),clearing:true};
    const credit = {...leg(to.account_id,centsToDecimalString(to.amount_cents),to.currency),clearing:true};
    const legs: Leg[] = [debit,credit];
    if (p.transfer_fee_cents) legs.push({account:"fees",currency:from.currency,native:centsToDecimalString(p.transfer_fee_cents)});
    result.push({key:"link:" + p.uuid,day:from.booked_on > to.booked_on ? from.booked_on : to.booked_on,memo:from.description,legs,exchange:from.currency!==to.currency,
      pending: from.settlement_status !== "not_required" || to.settlement_status !== "not_required" ||
        (from.currency===to.currency && from.amount_cents+to.amount_cents+(p.transfer_fee_cents ?? 0)!==0)});
  }
  // An opening or same-day bank receipt establishes carrying value before transfers clear that position.
  const priority = (s: Source) => s.key.startsWith("opening:") ? 0 : s.key.startsWith("link:") ? 2 : 1;
  return result.sort((a,b) => a.day.localeCompare(b.day) || priority(a)-priority(b) || a.key.localeCompare(b.key));
}

function proportional(n: number, v: number, d: number) {
  const numerator = BigInt(n)*BigInt(v), denominator = BigInt(d);
  const sign = (numerator<0n)!==(denominator<0n) ? -1n : 1n;
  const a = numerator<0n ? -numerator : numerator, b = denominator<0n ? -denominator : denominator;
  const q = a/b, r = a%b;
  return Number(sign*(2n*r>b || (2n*r===b && q%2n===1n) ? q+1n:q));
}

function pendingAtRevision(book: Book): string[] | null {
  if (!book.checkpoint) return null;
  try {
    const cached = JSON.parse(book.checkpoint) as { revision?: unknown; currency?: unknown; generation?: unknown; pending?: unknown } | null;
    if (cached && cached.revision === book.revision && cached.currency === book.functional_currency &&
        cached.generation === book.generation && Array.isArray(cached.pending) &&
        cached.pending.every((key) => typeof key === "string")) return cached.pending;
  } catch {
    // The journal remains readable when an old or damaged checkpoint has to be rebuilt.
  }
  return null;
}

async function reconcile(db: SqlDriver) {
  const [current] = await db.select<Book>(JOURNAL_BOOK);
  if (!current) return {currency:null, pending:[] as string[]};
  const cachedPending = pendingAtRevision(current);
  if (cachedPending) return {currency:current.functional_currency, pending:cachedPending};
  const snapshot = await db.snapshot<unknown>([
    {sql:JOURNAL_BOOK},
    {sql:"SELECT id,uuid,name,currency,opening_balance_cents,COALESCE(opening_balance_on,substr(created_at,1,10)) AS day FROM accounts"},
    {sql:`SELECT t.id,t.uuid,t.account_id,t.description,t.category,t.kind,t.amount_cents,t.booked_on,t.settlement_status,e.settlement_allocations AS downloaded,
       CASE WHEN e.transaction_id IS NOT NULL THEN e.currency ELSE COALESCE(NULLIF(t.currency,''),s.currency,a.currency) END AS currency
       FROM transactions t JOIN accounts a ON a.id=t.account_id LEFT JOIN statements s ON s.id=t.statement_id LEFT JOIN fx_transaction_evidence e ON e.transaction_id=t.id
       WHERE t.deleted_at IS NULL AND t.settled_into_id IS NULL AND (t.bank_posting_status IN ('posted','reversed') OR (t.bank_posting_status='pending' AND t.settlement_status IN ('settled','partially_settled'))) ORDER BY t.id`},
    {sql:"SELECT uuid,from_transaction_id,to_transaction_id,transfer_fee_cents FROM transaction_links WHERE status='confirmed' AND link_type IN ('transfer','card_payment')"},
    {sql:`SELECT s.uuid,s.account_id,a.transaction_id,a.settled_amount,s.settled_currency,s.settlement_date,s.fee_amount,
       count(*) OVER (PARTITION BY s.id) AS members FROM settlements s JOIN settlement_allocations a ON a.settlement_id=s.id WHERE s.status='confirmed' ORDER BY s.id,a.id`},
    {sql:"SELECT name,parent,system_key,kind FROM categories"},
    {sql:"SELECT * FROM local_journal_entries WHERE id IN (SELECT MAX(id) FROM local_journal_entries GROUP BY source_key) ORDER BY id"}
  ]);
  const [book] = snapshot[0] as Book[];
  if (!book) return {currency:null,pending:[] as string[]};
  const target = book.functional_currency;
  const items = sources(snapshot[1] as Account[],snapshot[2] as Tx[],snapshot[3] as Pair[],snapshot[4] as Allocation[],snapshot[5] as Category[]);
  const latest = new Map<string, Stored>();
  for (const row of snapshot[6] as Stored[]) latest.set(row.source_key,row);
  const pending: string[] = [], writes: SqlStatement[] = [];
  const sync = new Set<string>();
  const holdings = new Map<string,{native:number;value:number}>();
  const unresolvedHoldings = new Set<string>();
  const cache = new FxCache(db), sheets = new Map<string,FxSnapshot|null>();
  const track = (lines: LocalJournalLine[]) => {
    for (const line of lines) if (line.account.startsWith("bank:")) {
      const held = holdings.get(line.account) ?? {native:0,value:0};
      held.native += units(line.native,line.currency); held.value += line.functional;
      if (!Number.isSafeInteger(held.native) || !Number.isSafeInteger(held.value)) throw new Error("journal_overflow");
      holdings.set(line.account,held);
    }
  };
  const insert = (key:string, version:number, kind:string, day:string, memo:string, facts:string, lines:LocalJournalLine[]) =>
    writes.push({sql:"INSERT INTO local_journal_entries(source_key,version,entry_kind,recognition_date,memo,facts,lines) VALUES (?,?,?,?,?,?,?)",params:[key,version,kind,day,memo,facts,JSON.stringify(lines)]});
  const reverse = (old:Stored) => insert(old.source_key,old.version,"reversal",old.recognition_date,old.memo,old.facts,(JSON.parse(old.lines) as LocalJournalLine[]).map(l=>({...l,native:invert(l.native),functional:-l.functional})));
  for (const s of items) {
    sync.add(s.key);
    const old = latest.get(s.key);
    const existing = old?.entry_kind==="posting" ? old : null;
    const facts = JSON.stringify([s, s.legs.filter(l=>l.clearing && l.currency!==target).map(l=>holdings.get(l.account) ?? null)]);
    const dependsOnMissing = s.legs.some(l=>l.clearing && l.currency!==target && unresolvedHoldings.has(l.account));
    if (!dependsOnMissing && existing?.facts===facts) { track(JSON.parse(existing.lines)); continue; }
    const lines: LocalJournalLine[] = [];
    let unavailable = Boolean(s.pending || dependsOnMissing);
    for (const l of s.legs) {
      if (!l.currency) { unavailable=true; break; }
      let n: number;
      try { n=units(l.native,l.currency); } catch { unavailable=true; break; }
      const held = holdings.get(l.account);
      if (l.clearing && l.currency!==target && held && held.native && Math.sign(n)!==Math.sign(held.native)) {
        const clear = Math.abs(n)>=Math.abs(held.native) ? -held.native : n;
        lines.push({...l,native:decimal(clear,l.currency),functional:proportional(clear,held.value,held.native),reference:"carrying"});
        n-=clear;
        if (!n) continue;
      }
      if (l.currency!==target && !sheets.has(s.day)) sheets.set(s.day, await cache.asOf(s.day));
      const sheet = sheets.get(s.day) ?? null;
      const recent = sheet && Date.parse(s.day)-Date.parse(sheet.effective_on)<=7*86400000 ? sheet:null;
      const converted = convertFx(decimal(n,l.currency),l.currency,target,s.day,recent);
      if (!converted.converted_amount) { unavailable=true; break; }
      lines.push({...l,native:decimal(n,l.currency),functional:units(converted.converted_amount,target),reference:converted.snapshot_id ?? "identity"});
    }
    if (unavailable) {
      pending.push(s.key);
      for (const l of s.legs) if (l.account.startsWith("bank:")) unresolvedHoldings.add(l.account);
      if (existing) track(JSON.parse(existing.lines));
      continue;
    }
    const diff = lines.reduce((sum,l)=>sum+l.functional,0);
    if (diff) {
      // The Rails poster assigns bounded rounding residues and exchange differences to realized FX.
      if (!s.exchange && Math.abs(diff)>lines.length) throw new Error("unbalanced_journal");
      lines.push({account:"realized_fx",currency:target,native:decimal(-diff,target),functional:-diff});
    }
    if (existing) reverse(existing);
    insert(s.key,(old?.version??0)+1,"posting",s.day,s.memo,facts,lines);
    track(lines);
  }
  for (const [key,old] of latest) if (!sync.has(key) && old.entry_kind==="posting") reverse(old);
  // Validate even when there are no postings: an input changed during this pass must
  // not be covered by its checkpoint. Posting triggers update revision before we save it.
  await db.transaction([
    {sql:`INSERT INTO local_business_book(id,functional_currency,revision)
        VALUES (1,?,CASE WHEN EXISTS(SELECT 1 FROM local_business_book WHERE id=1) THEN 0 ELSE -1 END)
        ON CONFLICT(id) DO UPDATE SET revision=CASE
          WHEN revision=? AND functional_currency=? AND
            (SELECT value FROM settings WHERE key='local_journal_generation') IS ?
          THEN revision ELSE -1 END`,params:[target,book.revision,target,book.generation]},
    ...writes,
    {sql:`INSERT INTO settings(key,value)
        SELECT 'local_journal_checkpoint',json_object('revision',revision,'currency',functional_currency,'generation',?,'pending',json(?))
        FROM local_business_book WHERE id=1
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`, params:[book.generation, JSON.stringify(pending)]},
  ]);
  return {currency:target,pending};
}

export async function syncLocalBusinessJournal(db: SqlDriver) {
  for (let retry=0;;retry++) {
    try { return await reconcile(db); }
    catch (e) { if (retry>=2 || !/revision >= 0|UNIQUE constraint failed: local_journal_entries/i.test(String(e))) throw e; }
  }
}

export async function enableLocalBusiness(db: SqlDriver) {
  await db.execute("INSERT OR IGNORE INTO local_business_book(id,functional_currency) SELECT 1,value FROM settings WHERE key='currency' AND length(value)=3");
  const result = await syncLocalBusinessJournal(db);
  if (!result.currency) throw new Error("book_currency_required");
}

export async function localBusinessReport(db: SqlDriver, from: string | null, to: string | null) {
  const {currency,pending} = await syncLocalBusinessJournal(db);
  const rows = await db.select<Stored>("SELECT * FROM local_journal_entries WHERE (? IS NULL OR recognition_date<=?) ORDER BY recognition_date DESC,id DESC",[to,to]);
  const totals = new Map<string,number>();
  const entries = rows.map(row => {
    const lines = JSON.parse(row.lines) as LocalJournalLine[];
    for (const line of lines) {
      const total=(totals.get(line.account)??0)+line.functional;
      if (!Number.isSafeInteger(total)) throw new Error("journal_overflow");
      totals.set(line.account,total);
    }
    return {id:row.id,day:row.recognition_date,memo:row.memo,kind:row.entry_kind,lines};
  });
  return {currency,pending,entries:entries.filter(row=>!from || row.day>=from),totals:[...totals].sort(([a],[b])=>a.localeCompare(b))};
}
