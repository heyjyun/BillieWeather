import { expect, it } from "vitest";
import type { FxSnapshot } from "@billie/finance-core";
import { FxCache, fxSnapshotId } from "../src/services/fxCache";
import { enableLocalBusiness, localBusinessReport, syncLocalBusinessJournal } from "../src/services/localBusinessJournal";
import { awaitBankSettlement, confirmLocalSettlement, reverseLocalSettlement, settlementReview } from "../src/services/localSettlements";
import { createBackup, restoreInto } from "../src/services/backup";
import { newStore } from "./helpers";

it("keeps personal books private, posts once, corrects financial edits with a reversal, and reverses deletions", async () => {
  const {db,store}=await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const a=await store.ledger.createAccount({name:"Cash",type:"cash",openingBalanceCents:10000,openingBalanceOn:"2026-01-01"});
    const input={accountId:a.id,kind:"expense" as const,amountCents:900,occurredOn:"2026-01-03",description:"Paper",category:"Uncategorized"};
    const [id]=await store.ledger.createEntry(input);
    expect((await localBusinessReport(store.sql,null,null)).currency).toBeNull();
    await enableLocalBusiness(store.sql);
    await Promise.all([syncLocalBusinessJournal(store.sql),syncLocalBusinessJournal(store.sql)]);
    let report=await localBusinessReport(store.sql,null,null);
    expect(report.entries).toHaveLength(2);
    expect(Object.fromEntries(report.totals)).toMatchObject({uncategorized_expense:900,opening_balance_equity:-10000});
    await store.ledger.updateEntry(id,{...input,amountCents:1200});
    await Promise.all([syncLocalBusinessJournal(store.sql),syncLocalBusinessJournal(store.sql)]);
    report=await localBusinessReport(store.sql,null,null);
    expect(report.entries).toHaveLength(4);
    expect(report.entries.filter(e=>e.kind==="reversal")).toHaveLength(1);
    expect(Object.fromEntries(report.totals).uncategorized_expense).toBe(1200);
    await store.ledger.deleteEntries([id]);
    report=await localBusinessReport(store.sql,null,null);
    expect(Object.fromEntries(report.totals).uncategorized_expense).toBe(0);
    for (const entry of report.entries) expect(entry.lines.reduce((sum,l)=>sum+l.functional,0)).toBe(0);
    await expect(store.sql.execute("UPDATE local_journal_entries SET memo='rewritten'")).rejects.toThrow();
  } finally {db.close();}
});

it("defers a cross-currency exchange without dated rates, retries exactly once, and realizes the difference at carrying value",async()=>{
  const {db,store}=await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const usd=await store.ledger.createAccount({name:"Checking",type:"checking",currency:"USD"});
    const eur=(await store.sql.execute("INSERT INTO accounts(uuid,name,account_type,currency,opening_balance_cents,opening_balance_on,created_at,updated_at) VALUES ('eur-stock','EUR','checking','EUR',10000,'2026-03-01','2026-03-01','2026-03-01')")).lastInsertId!;
    const sheet=async (on:string, rate:string)=>{
      const data:FxSnapshot={id:"",base:"USD",provider:"Fixture",effective_on:on,rates:{USD:"1",EUR:rate},observed_on:{},fetched_at:on+"T18:00:00Z",published_at:null,rate_type:"daily_reference"};
      data.id=await fxSnapshotId(data);await new FxCache(store.sql).save(data,data.fetched_at);
    };
    await store.ledger.createEntry({kind:"transfer",accountId:eur,toAccountId:usd.id,amountCents:10000,destinationAmountCents:14000,occurredOn:"2026-03-12"});
    await enableLocalBusiness(store.sql);
    expect((await localBusinessReport(store.sql,null,null)).pending).toHaveLength(2);
    await sheet("2026-03-01","0.8");
    const report=await localBusinessReport(store.sql,null,null);
    expect(report.pending).toEqual([]);
    expect(report.entries).toHaveLength(2);
    expect(Object.fromEntries(report.totals)).toMatchObject({"bank:eur-stock:EUR":0,realized_fx:-1500,opening_balance_equity:-12500});
    await sheet("2026-03-01","0.9");
    expect((await localBusinessReport(store.sql,null,null)).entries).toHaveLength(2);
  } finally {db.close();}
});

it("recognizes a private settlement once, books its disclosed fee, carries prior periods, and restores the journal",async()=>{
  const {db,store}=await newStore();
  const restored=await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const a=await store.ledger.createAccount({name:"Card",type:"credit_card"});
    const [id]=await store.ledger.createEntry({kind:"expense",amountCents:1000,occurredOn:"2026-03-01",accountId:a.id,category:"Shopping",description:"Receipt"});
    await awaitBankSettlement(store.sql,id);
    await store.sql.execute("UPDATE transactions SET original_amount='-10.00',original_currency='EUR' WHERE id=?",[id]);
    await enableLocalBusiness(store.sql);
    expect((await localBusinessReport(store.sql,null,null)).entries).toHaveLength(0);
    await confirmLocalSettlement(store.sql,id,{amount:"-12",currency:"USD",on:"2026-03-03",fee:"1"});
    // A restored historical file can contain a projection alongside a confirmed local receipt.
    // The receipt owns cash recognition; do not book its downloaded copy again.
    await store.sql.execute("INSERT INTO fx_transaction_evidence(transaction_id,currency,settlement_allocations) VALUES (?,?,?)",
      [id,"EUR",JSON.stringify([{settled_amount:"-12",settled_currency:"USD",settlement_date:"2026-03-03"}])]);
    const report=await localBusinessReport(store.sql,null,null);
    expect(report.entries).toHaveLength(1);
    expect(Object.fromEntries(report.totals)).toMatchObject({fees:100,"expense:shopping":1100});
    const later=await localBusinessReport(store.sql,"2026-04-01","2026-04-30");
    expect(later.entries).toHaveLength(0);
    expect(later.totals).toEqual(report.totals);
    await restoreInto(restored.store.sql,await createBackup(store.sql));
    expect(await localBusinessReport(restored.store.sql,null,null)).toEqual(report);
    await store.sql.execute("DELETE FROM fx_transaction_evidence WHERE transaction_id=?",[id]);
    const sid=(await settlementReview(store.sql,id)).settlementId!;
    await reverseLocalSettlement(store.sql,id,sid);
    const reversed=await localBusinessReport(store.sql,null,null);
    expect(reversed.entries).toHaveLength(2);
    expect(reversed.totals.every(([,v])=>v===0)).toBe(true);
    await restored.store.deleteAllData();
    const erased=await localBusinessReport(restored.store.sql,null,null);
    expect(erased).toMatchObject({currency:null,entries:[],totals:[]});
  } finally {db.close();restored.db.close();}
});
