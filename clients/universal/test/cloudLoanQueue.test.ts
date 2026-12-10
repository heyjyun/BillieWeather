import { afterEach, describe, expect, it, vi } from "vitest";
import { newStore } from "./helpers";
import {
  deliverCloudLoans,
  discardCloudLoan,
  enqueueCloudLoan,
  MAX_SERVER_ATTEMPTS,
  queuedCloudLoans,
  refreshCloudLoans,
  requeueCloudLoan,
  retryDelayMs,
} from "../src/services/loanAllocationQueue";
import { FinanceStore } from "../src/services/store";
const ownerId = "3d2c675b-5acf-4931-b83b-72c780bbadf1",
  owner = "id:" + ownerId;
const card = {
  event_id: 42,
  revision: "b".repeat(64),
  currency: "USD",
  day: "2026-12-01",
  payment: "100.00",
  payer: "Synthetic checking",
  loan: "Test loan",
};
const page = () => Response.json({ owner_id: ownerId, pending: [card] });
afterEach(() => vi.unstubAllGlobals());

it("persists an explicitly reviewed split across sessions and safely replays after a lost receipt", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(page())
    .mockRejectedValueOnce(new Error("lost response"))
    .mockResolvedValueOnce(Response.json({ event_id: 42, replayed: true }));
  vi.stubGlobal("fetch", fetcher);
  const { cards } = await refreshCloudLoans(store, owner, "test");
  await expect(
    enqueueCloudLoan(store, owner, cards[0], "1.001"),
  ).rejects.toThrow();
  await expect(
    enqueueCloudLoan(store, owner, cards[0], "100", "0.01"),
  ).rejects.toThrow();
  await enqueueCloudLoan(store, owner, cards[0], "12.00", "1.00");
  const reopened = new FinanceStore(store.sql);
  await expect(
    deliverCloudLoans(reopened, owner, () => "test"),
  ).rejects.toThrow("lost response");
  const row = (await queuedCloudLoans(reopened, owner)).queue[0];
  expect(row.state).toBe("queued");
  await discardCloudLoan(reopened, owner, 42, row.command.client_key);
  expect((await queuedCloudLoans(reopened, owner)).queue).toHaveLength(1);
  await deliverCloudLoans(reopened, owner, () => "test");
  const payload = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(payload).toEqual({
    event_id: 42,
    revision: card.revision,
    client_key: row.command.client_key,
    interest: "12.00",
    fees: "1.00",
    confirmed: true,
  });
  expect(fetcher.mock.calls[2][1].body).toBe(fetcher.mock.calls[1][1].body);
  expect(await queuedCloudLoans(store, owner)).toEqual({
    cards: [],
    queue: [],
  });
});
it("blocks mismatched cloud and database identities and makes conflicts require fresh review", async () => {
  const { store } = await newStore();
  await store.setOwner(owner);
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ owner_id: "another-user", pending: [card] }),
    )
    .mockResolvedValueOnce(page())
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(refreshCloudLoans(store, owner, "wrong")).rejects.toThrow();
  await expect(refreshCloudLoans(store, "id:other", "other")).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  await expect(enqueueCloudLoan(store, owner, card, "0")).rejects.toThrow();
  await refreshCloudLoans(store, owner, "test");
  await enqueueCloudLoan(store, owner, card, "0");
  await deliverCloudLoans(store, owner, () => "test");
  await deliverCloudLoans(store, owner, () => "test");
  expect(fetcher).toHaveBeenCalledTimes(3);
  const [conflict] = (await queuedCloudLoans(store, owner)).queue;
  expect(conflict.state).toBe("conflict");
  await discardCloudLoan(store, owner, 42, conflict.command.client_key);
  await expect(enqueueCloudLoan(store, owner, card, "0")).rejects.toThrow();
});

describe("one failing command never blocks the rest of the queue", () => {
  const second = { ...card, event_id: 43, revision: "c".repeat(64) };
  const receipt = (id: number) => Response.json({ event_id: id, replayed: false });
  async function twoQueued(...posts: Array<() => Response | Promise<Response>>) {
    const { store } = await newStore();
    await store.setOwner(owner);
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ owner_id: ownerId, pending: [card, second] }));
    for (const post of posts) fetcher.mockImplementationOnce(async () => post());
    vi.stubGlobal("fetch", fetcher);
    await refreshCloudLoans(store, owner, "test");
    await enqueueCloudLoan(store, owner, card, "1.00");
    await enqueueCloudLoan(store, owner, second, "2.00");
    return { store, fetcher };
  }
  const sentIds = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.slice(1).map((call) => JSON.parse(call[1].body).event_id);

  it.each([400, 403, 413])("marks a command the server refuses with %i as a conflict with its reason and delivers the next", async (status) => {
    const { store, fetcher } = await twoQueued(() => new Response(null, { status }), () => receipt(43));
    await deliverCloudLoans(store, owner, () => "test");
    expect(sentIds(fetcher)).toEqual([42, 43]);
    const { queue } = await queuedCloudLoans(store, owner);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ state: "conflict", reason: `http_${status}`, card: { event_id: 42 } });
    await discardCloudLoan(store, owner, 42, queue[0].command.client_key);
    expect((await queuedCloudLoans(store, owner)).queue).toEqual([]);
  });

  it.each([401, 429])("stops on %i and keeps every command queued for the next run", async (status) => {
    const { store, fetcher } = await twoQueued(() => new Response(null, { status }));
    await expect(deliverCloudLoans(store, owner, () => "test")).rejects.toThrow();
    expect(sentIds(fetcher)).toEqual([42]);
    const { queue } = await queuedCloudLoans(store, owner);
    expect(queue.map((row) => [row.state, row.attempts])).toEqual([["queued", undefined], ["queued", undefined]]);
  });

  // Every website reply below is a mocked fetch.
  it("holds a command the server keeps failing (never a discard-only conflict), delivers the rest in the same run, and sends it again on request", async () => {
    const failures = Array.from({ length: MAX_SERVER_ATTEMPTS }, () => () => new Response(null, { status: 503 }));
    // Run 1: 42 fails, 43 is still delivered (no head-of-line blocking).
    const { store, fetcher } = await twoQueued(failures[0], () => receipt(43), ...failures.slice(1), () => Response.json({ event_id: 42, replayed: true }));
    let clock = Date.parse("2026-12-10T00:00:00Z");
    const now = () => clock;
    await expect(deliverCloudLoans(store, owner, () => "test", { now })).rejects.toThrow();
    expect(sentIds(fetcher)).toEqual([42, 43]);
    let { queue } = await queuedCloudLoans(store, owner);
    expect(queue.map((row) => [row.card.event_id, row.state, row.attempts])).toEqual([[42, "queued", 1]]);
    expect(Date.parse(queue[0].retry_at!)).toBe(clock + retryDelayMs(1));
    // Not due yet: an automatic run sends nothing and counts nothing.
    await deliverCloudLoans(store, owner, () => "test", { now });
    expect(sentIds(fetcher)).toEqual([42, 43]);
    for (let run = 2; run <= MAX_SERVER_ATTEMPTS; run += 1) {
      clock += retryDelayMs(run - 1);
      await expect(deliverCloudLoans(store, owner, () => "test", { now })).rejects.toThrow();
    }
    ({ queue } = await queuedCloudLoans(store, owner));
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ state: "held", reason: "server_error", attempts: MAX_SERVER_ATTEMPTS });
    expect(queue[0].retry_at).toBeUndefined();
    // Held: skipped by automatic delivery, survives a reopen, and is not re-enterable as a second command.
    clock += 86_400_000;
    await deliverCloudLoans(new FinanceStore(store.sql), owner, () => "test", { now });
    expect(fetcher).toHaveBeenCalledTimes(2 + MAX_SERVER_ATTEMPTS);
    await expect(enqueueCloudLoan(store, owner, card, "3.00")).rejects.toThrow("cloud_loan_changed");
    // The person sends it again: the same client_key, so a split the website did apply is answered as a replay.
    const sentKey = queue[0].command.client_key;
    await requeueCloudLoan(store, owner, 42, sentKey);
    await deliverCloudLoans(store, owner, () => "test", { now, force: true });
    expect(JSON.parse(fetcher.mock.calls.at(-1)![1].body).client_key).toBe(sentKey);
    expect((await queuedCloudLoans(store, owner)).queue).toEqual([]);
  });

  it("can discard a held command", async () => {
    const failures = Array.from({ length: MAX_SERVER_ATTEMPTS }, () => () => new Response(null, { status: 500 }));
    const { store } = await twoQueued(...failures.flatMap((fail, index) => index === 0 ? [fail, () => receipt(43)] : [fail]));
    for (let run = 0; run < MAX_SERVER_ATTEMPTS; run += 1) await expect(deliverCloudLoans(store, owner, () => "test", { force: true })).rejects.toThrow();
    const [held] = (await queuedCloudLoans(store, owner)).queue;
    expect(held.state).toBe("held");
    await discardCloudLoan(store, owner, 42, held.command.client_key);
    expect((await queuedCloudLoans(store, owner)).queue).toEqual([]);
  });

  it("ends the run after two server failures in a row without spending an attempt on the commands behind them", async () => {
    const third = { ...card, event_id: 44, revision: "d".repeat(64) };
    const { store } = await newStore();
    await store.setOwner(owner);
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ owner_id: ownerId, pending: [card, second, third] }))
      .mockResolvedValue(new Response(null, { status: 502 }));
    vi.stubGlobal("fetch", fetcher);
    await refreshCloudLoans(store, owner, "test");
    for (const [item, interest] of [[card, "1.00"], [second, "2.00"], [third, "3.00"]] as const) await enqueueCloudLoan(store, owner, item, interest);
    await expect(deliverCloudLoans(store, owner, () => "test")).rejects.toThrow();
    expect(sentIds(fetcher)).toEqual([42, 43]);
    expect((await queuedCloudLoans(store, owner)).queue.map((row) => row.attempts ?? 0)).toEqual([1, 1, 0]);
  });

  it("an unreadable receipt is retried with the same key; a second device's command for the same payment is a conflict", async () => {
    // Device A: the website applied the split but the receipt was cut off.
    const { store, fetcher } = await twoQueued(() => new Response("{", { status: 200 }), () => receipt(43), () => Response.json({ event_id: 42, replayed: true }));
    await expect(deliverCloudLoans(store, owner, () => "test")).rejects.toThrow();
    await deliverCloudLoans(store, owner, () => "test", { force: true });
    expect(fetcher.mock.calls[3][1].body).toBe(fetcher.mock.calls[1][1].body);
    expect((await queuedCloudLoans(store, owner)).queue).toEqual([]);
    // Device B reviewed the same payment before A's split arrived: the website answers 409 (no longer pending).
    const b = await newStore();
    await b.store.setOwner(owner);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(page()).mockResolvedValueOnce(new Response(null, { status: 409 })));
    await refreshCloudLoans(b.store, owner, "test");
    await enqueueCloudLoan(b.store, owner, card, "9.00");
    await deliverCloudLoans(b.store, owner, () => "test");
    expect((await queuedCloudLoans(b.store, owner)).queue[0]).toMatchObject({ state: "conflict", reason: "http_409" });
  });
});
