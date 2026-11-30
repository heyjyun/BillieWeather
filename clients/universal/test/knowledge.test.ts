import { newStore } from "./helpers";
import { parseKnowledge, type KnowledgeSnapshot } from "../src/services/knowledge";

const owner = "id:62c66cf3-21f5-49c0-8a01-9c56d5874bc2";
const snapshot: KnowledgeSnapshot = { schema: 1, version: 5, owner,
  rules: [{ merchant: "zorblax atelier", key: "shopping", expires: 2_000_000_000 }] };

it("replaces the owner-bound offline cache atomically and rejects stale revisions", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const apply = (knowledge: unknown) => store.applyWebData({ currency: null, transactions: [], statements: [], rules: [], knowledge });
  const classify = async () => (await store.categorizer()).categorize("Zorblax Atelier", -50);
  await apply(snapshot);
  expect(await classify()).toBe("Shopping");
  await apply({ ...snapshot, version: 6, rules: [] });
  expect(await classify()).toBe("Uncategorized");
  await apply(snapshot);
  expect(await classify()).toBe("Uncategorized");
  await apply({ ...snapshot, version: 7, rules: [{ ...snapshot.rules[0], expires: 1 }] });
  expect(await classify()).toBe("Uncategorized");
  await apply({ ...snapshot, owner: "id:someone-else", version: 9 });
  expect(await classify()).toBe("Uncategorized");
  expect(parseKnowledge({ ...snapshot, schema: 99 }, owner)).toBeNull();
  expect(parseKnowledge({ ...snapshot, rules: [{ ...snapshot.rules[0], merchant: "x; eval()" }] }, owner)).toBeNull();
});

it("applies deletions only to the matching base and owner", async () => {
  const { expandKnowledge } = await import("../src/services/knowledge");
  const delta = { schema: 1, owner, version: 6, base: 5, removed: ["zorblax atelier"], rules: [] };
  expect(expandKnowledge(delta, snapshot)).toMatchObject({ version: 6, rules: [] });
  expect(() => expandKnowledge(delta, { ...snapshot, owner: "different" })).toThrow();
  expect(() => expandKnowledge(delta, { ...snapshot, version: 3 })).toThrow();
});
