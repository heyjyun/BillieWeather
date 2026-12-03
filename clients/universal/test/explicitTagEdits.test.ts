import { newStore } from "./helpers";

it("preserves explicit tag additions and removals across sync without reserving unchanged downloaded rows",async()=>{
  const {db,store}=await newStore();
  try {
    await store.ledger.setBookCurrency("USD");
    const account=await store.ledger.createAccount({name:"Cash",type:"cash"});
    const input={kind:"expense" as const,amountCents:1000,occurredOn:"2026-03-01",accountId:account.id,category:"Shopping"};
    const [first]=await store.ledger.createEntry(input);
    const [second]=await store.ledger.createEntry(input);
    const state=async()=>await store.sql.select("SELECT locally_modified AS touched FROM transactions ORDER BY id");
    await store.ledger.setTags([first],["Travel"]);
    await store.sql.execute("UPDATE transactions SET locally_modified=0");
    await store.ledger.setTags([first],["Travel"]);
    expect(await state()).toEqual([{touched:0},{touched:0}]);
    expect(await store.ledger.batchUpdate([first,second],{addTags:["Travel"]})).toBe(1);
    expect(await state()).toEqual([{touched:0},{touched:1}]);
    await store.sql.execute("UPDATE transactions SET locally_modified=0");
    expect(await store.ledger.batchUpdate([first],{removeTags:["Travel"]})).toBe(1);
    expect(await state()).toEqual([{touched:1},{touched:0}]);
    await store.ledger.setTags([second],[]);
    expect(await state()).toEqual([{touched:1},{touched:1}]);
  } finally {db.close();}
});
