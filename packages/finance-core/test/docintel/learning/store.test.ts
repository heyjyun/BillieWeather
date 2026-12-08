import { emptyState, exportState, hintsFor, importState, InMemoryStorage, record, reset, revoke } from "../../../src/docintel/learning/store";
import { LearningError, type AdaptiveState, type CorrectionEvent } from "../../../src/docintel/learning/types";
import { ev } from "./helpers";

const A = { userId: "alice", accountId: "acc1" };
const build = (userId: string, events: CorrectionEvent[]): AdaptiveState => events.reduce(record, emptyState(userId));
const code = (fn: () => unknown) => { try { fn(); } catch (error) { return (error as LearningError).code; } return null; };

describe("isolation", () => {
  it("never produces hints for another user", () => {
    const state = build("alice", [ev("alice", "S", "date_order", "dmy"), ev("alice", "S", "date_order", "dmy")]);
    expect(hintsFor(state, A, "S")).toHaveLength(1);
    expect(hintsFor(state, { userId: "bob", accountId: "acc1" }, "S")).toEqual([]);
  });
  it("refuses a foreign event and a foreign export", () => {
    expect(code(() => record(emptyState("alice"), ev("bob", "S", "date_order", "dmy")))).toBe("user_mismatch");
    const bob = exportState(build("bob", [ev("bob", "S", "date_order", "dmy")]));
    expect(code(() => importState(bob, "alice"))).toBe("user_mismatch");
    const tampered = JSON.stringify({ version: 1, userId: "alice", events: [ev("bob", "S", "date_order", "dmy")], revoked: [] });
    expect(code(() => importState(tampered, "alice"))).toBe("user_mismatch");
  });
  it("keeps users apart in the storage adapter", () => {
    const storage = new InMemoryStorage();
    storage.save("alice", build("alice", [ev("alice", "S", "date_order", "dmy")]));
    expect(storage.load("bob")).toBeNull();
    expect(code(() => storage.save("bob", build("alice", [])))).toBe("user_mismatch");
    storage.save("bob", emptyState("bob"));
    storage.delete("bob");
    expect(storage.load("alice")?.events).toHaveLength(1);
    const loaded = storage.load("alice")!;
    loaded.events.pop();
    expect(storage.load("alice")?.events).toHaveLength(1);
  });
  it("rejects malformed import", () => {
    expect(code(() => importState("{", "alice"))).toBe("invalid_state");
    expect(code(() => importState(JSON.stringify({ version: 2, userId: "alice", events: [], revoked: [] }), "alice"))).toBe("unsupported_version");
    expect(code(() => importState(JSON.stringify({ version: 1, userId: "alice", events: [], revoked: ["x"] }), "alice"))).toBe("invalid_state");
    expect(code(() => importState(JSON.stringify({ version: 1, userId: "alice", events: [{ id: 1 }], revoked: [] }), "alice"))).toBe("invalid_event");
  });
});

describe("activation", () => {
  it("one correction never activates; two agreeing ones do, with their ids", () => {
    const one = ev("alice", "S", "date_order", "mdy", { accountId: "acc1" });
    expect(hintsFor(build("alice", [one]), A, "S")).toEqual([]);
    const two = ev("alice", "S", "date_order", "mdy", { accountId: "acc1" });
    const [hint] = hintsFor(build("alice", [one, two]), A, "S");
    expect(hint).toMatchObject({ kind: "date_order", value: "mdy", scope: "account", support: 2, contradictions: 0, eventIds: [one.id, two.id] });
  });
  it("needs the same signature, kind and value", () => {
    const state = build("alice", [ev("alice", "S", "date_order", "dmy"), ev("alice", "T", "date_order", "dmy"), ev("alice", "S", "book_currency", "EUR")]);
    expect(hintsFor(state, A, "S")).toEqual([]);
  });
  it("a contradiction deactivates until support exceeds it by two", () => {
    const events = [ev("alice", "S", "date_order", "dmy"), ev("alice", "S", "date_order", "dmy")];
    expect(hintsFor(build("alice", events), A, "S")).toHaveLength(1);
    events.push(ev("alice", "S", "date_order", "mdy"));
    expect(hintsFor(build("alice", events), A, "S")).toEqual([]);
    events.push(ev("alice", "S", "date_order", "dmy"));
    const [hint] = hintsFor(build("alice", events), A, "S"); // support 3 against 1 contradiction: net 2, active again
    expect(hint).toMatchObject({ value: "dmy", support: 3, contradictions: 1 });
  });
  it("account knowledge outranks user knowledge, and is not overridden by a fallback", () => {
    const user = [ev("alice", "S", "date_order", "dmy", { accountId: "acc2" }), ev("alice", "S", "date_order", "dmy", { accountId: "acc2" })];
    expect(hintsFor(build("alice", user), { userId: "alice" }, "S")[0]).toMatchObject({ value: "dmy", scope: "user" });
    expect(hintsFor(build("alice", user), A, "S")[0]).toMatchObject({ value: "dmy", scope: "user" });
    const own = [ev("alice", "S", "date_order", "mdy", { accountId: "acc1" }), ev("alice", "S", "date_order", "mdy", { accountId: "acc1" })];
    expect(hintsFor(build("alice", [...user, ...own]), A, "S")[0]).toMatchObject({ value: "mdy", scope: "account" });
    const one = [ev("alice", "S", "date_order", "ymd", { accountId: "acc1" })];
    expect(hintsFor(build("alice", [...user, ...one]), A, "S")).toEqual([]); // the account has an opinion that is not yet active
  });
});

describe("rollback, reset, export", () => {
  it("revoke removes a correction's effect and keeps the audit trail", () => {
    const [a, b] = [ev("alice", "S", "date_order", "dmy"), ev("alice", "S", "date_order", "dmy")];
    const state = revoke(build("alice", [a, b]), a.id);
    expect(hintsFor(state, A, "S")).toEqual([]);
    expect(state.events).toHaveLength(2);
    expect(code(() => revoke(state, "nope"))).toBe("unknown_event");
  });
  it("reset filters by account, signature and kind", () => {
    const state = build("alice", [
      ev("alice", "S", "date_order", "dmy", { accountId: "acc1" }), ev("alice", "T", "date_order", "dmy", { accountId: "acc1" }),
      ev("alice", "S", "book_currency", "EUR", { accountId: "acc2" }),
    ]);
    expect(reset(state, { signature: "S" }).events.map((e) => e.signature)).toEqual(["T"]);
    expect(reset(state, { accountId: "acc1" }).events).toHaveLength(1);
    expect(reset(state, { kind: "book_currency" }).events).toHaveLength(2);
    expect(reset(state).events).toEqual([]);
    expect(reset(state).userId).toBe("alice");
  });
  it("round-trips through export and import", () => {
    const [a, b, c] = [ev("alice", "S", "date_order", "dmy", { accountId: "acc1" }), ev("alice", "S", "date_order", "dmy"), ev("alice", "S", "book_currency", "EUR")];
    const state = revoke(build("alice", [a, b, c]), c.id);
    const json = exportState(state);
    const back = importState(json, "alice");
    expect(back).toEqual(state);
    expect(exportState(back)).toBe(json);
  });
});

describe("determinism", () => {
  it("same events in the same order give identical state, hints and bytes", () => {
    const make = () => {
      let n = 0;
      const e = (kind: "date_order" | "book_currency", value: string): CorrectionEvent => ({ id: `d${++n}`, userId: "alice", signature: "S", kind, value, previous: null, source: "user_confirmed", at: "2026-02-01T00:00:00Z" });
      return build("alice", [e("date_order", "dmy"), e("book_currency", "EUR"), e("date_order", "dmy"), e("book_currency", "EUR")]);
    };
    const [x, y] = [make(), make()];
    expect(x).toEqual(y);
    expect(exportState(x)).toBe(exportState(y));
    expect(hintsFor(x, A, "S")).toEqual(hintsFor(y, A, "S"));
    expect(hintsFor(x, A, "S")).toHaveLength(2);
  });
});

describe("harmful corrections", () => {
  it("one wrong correction alone never activates", () => {
    expect(hintsFor(build("alice", [ev("alice", "S", "book_currency", "XXX")]), A, "S")).toEqual([]);
  });
  it("a wrong pair is deactivated by a later contradiction and removed by revoke", () => {
    const wrong = [ev("alice", "S", "date_order", "mdy"), ev("alice", "S", "date_order", "mdy")];
    expect(hintsFor(build("alice", wrong), A, "S")).toHaveLength(1);
    const contra = ev("alice", "S", "date_order", "dmy");
    const state = build("alice", [...wrong, contra]);
    expect(hintsFor(state, A, "S")).toEqual([]);
    const fixed = revoke(revoke(state, wrong[0].id), wrong[1].id);
    expect(hintsFor(fixed, A, "S")).toEqual([]); // the lone contradiction does not activate either
    // Two later confirmations of the right value take over: dmy has support 2 and no newer contradiction; mdy nets 0.
    expect(hintsFor(build("alice", [...wrong, contra, ev("alice", "S", "date_order", "dmy")]), A, "S")[0]).toMatchObject({ value: "dmy", support: 2, contradictions: 0 });
  });
});
