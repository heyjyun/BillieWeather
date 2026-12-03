import { newStore } from "./helpers";
import { currencyLookup } from "../src/overview/local";

it("keeps book currency fixed while native manual accounts, transfers, refunds and balances use each account currency", async()=>{
  const {db,store}=await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const usd=await store.ledger.createAccount({name:"Dollars",type:"cash"});
    const eur=await store.ledger.createAccount({name:"Euros",type:"checking",currency:"EUR",openingBalanceCents:10000});
    const jpy=await store.ledger.createAccount({name:"Yen",type:"cash",currency:"JPY"});
    expect(await store.ledger.bookCurrency()).toBe("USD");
    expect(eur.currency).toBe("EUR");
    await expect(store.ledger.updateAccount(jpy.id,{openingBalanceCents:101})).rejects.toThrow("precision");
    const sale={kind:"expense" as const,accountId:eur.id,occurredOn:"2026-04-01",amountCents:1000,category:"Shopping"};
    const [e]=await store.ledger.createEntry(sale);
    await expect(store.ledger.createEntry({...sale,accountId:jpy.id,amountCents:123})).rejects.toThrow("amount_precision");
    const [d]=await store.ledger.createEntry({...sale,accountId:usd.id});
    await expect(store.ledger.createEntry({...sale,kind:"refund",accountId:eur.id,refundOf:d})).rejects.toThrow();
    await expect(store.ledger.batchUpdate([e],{accountId:usd.id})).rejects.toThrow();
    await store.ledger.createEntry({...sale,kind:"transfer",toAccountId:usd.id,amountCents:1000,destinationAmountCents:1112});
    expect((await store.ledger.account(eur.id)).balanceCents).toBe(8000);
    expect((await store.ledger.account(usd.id)).balanceCents).toBe(112);
    expect((await store.ledger.refundCandidates({currency:"EUR"})).map(x=>x.id)).toEqual([e]);
    const accounts=await store.ledger.accounts(), statements=await store.statements(), txs=await store.transactions();
    const code=currencyLookup(accounts,statements,"USD");
    expect(code(txs.find(t=>t.id===e)!)).toBe("EUR");
    expect(code(txs.find(t=>t.id===d)!)).toBe("USD");
    await expect(store.ledger.netWorth("2026-04-01")).rejects.toThrow("conversion");
  } finally {db.close();}
});
