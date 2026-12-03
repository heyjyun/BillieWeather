import { afterEach, expect, it, vi } from "vitest";
import { newStore } from "./helpers";
import {
  deliverCloudLoans,
  discardCloudLoan,
  enqueueCloudLoan,
  queuedCloudLoans,
  refreshCloudLoans,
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
