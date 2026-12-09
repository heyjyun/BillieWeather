// node --test ops/cloudflare/coordinator.test.mjs   (no network: global fetch is replaced; the Durable Object runs
// on an in-memory implementation of its storage API with a controllable clock)
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  Coordinator, LEASE_MS, FENCE_MARGIN_MS, FAILOVER_AFTER_MS, FAILBACK_AFTER_MS, lsnValue,
} from "./coordinator.mjs";
import worker, { resetIsolateState, sign, ROUTE_CACHE_MS, ORIGIN_AUTH_HEADER, STANDBY_HEADER, EPOCH_HEADER } from "./worker.mjs";

// In-memory stand-in for DurableObjectStorage (get/put/delete/list), counting rows written.
class MemoryStorage {
  constructor() { this.map = new Map(); this.writes = 0; }
  async get(key) { const v = this.map.get(key); return v === undefined ? undefined : structuredClone(v); }
  async put(key, value) { this.writes += 1; this.map.set(key, structuredClone(value)); }
  async delete(keys) {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) { if (this.map.delete(k)) this.writes += 1; }
    return Array.isArray(keys) ? list.length : true;
  }
  async list({ prefix = "" } = {}) {
    return new Map([...this.map.keys()].filter(k => k.startsWith(prefix)).sort().map(k => [k, structuredClone(this.map.get(k))]));
  }
}

const T0 = 1_800_000_000_000;
const HEALTHY = { rails: true, identity: true, postgres: true };
const MIN = 60_000;

function setup() {
  const storage = new MemoryStorage();
  const c = new Coordinator({ storage }, {});
  let t = T0;
  let ts = 0;
  c.now = () => t;
  const h = {
    c, storage,
    at: () => t,
    advance(ms) { t += ms; },
    probe(ok) { return c.recordProbe({ ok, rails: ok ? 200 : 530, identity: ok ? 200 : 530 }); },
    heartbeat(extra = {}) {
      ts = Math.max(ts + 1, t);
      return c.heartbeat({ renew: true, writable: true, health: HEALTHY, last_local_commit_lsn: "0/1000",
        neon_applied_lsn: "0/1000", standby_schema_ok: true, ...extra }, ts);
    },
    // Neon's own attestation (neon-report), made under the current epoch.
    report(extra = {}) {
      return c.neonReport({ epoch: c.state.epoch, applied_lsn: "0/2000", fence_epoch: 1, fence_writer: "none",
        applied_epoch: c.state.epoch, applied_mode: "compensating", ...extra });
    },
    async mode() { return (await c.route()).mode; },
  };
  return h;
}

// One simulated minute: heartbeats every 20 s (unless the Mac is down), then the cron probe.
async function minute(h, { probeOk, heartbeats = true, hb = {} }) {
  for (let i = 0; i < 3; i++) {
    h.advance(20_000);
    if (heartbeats) await h.heartbeat(hb);
  }
  return h.probe(probeOk);
}

async function healthyStart(h) {
  await h.heartbeat();
  await h.probe(true);
  assert.equal(await h.mode(), "normal");
}

// ---- failure detection ------------------------------------------------------------------------------------

test("5-minute threshold holds across observations; one healthy observation restarts the window", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 4; i++) await minute(h, { probeOk: false }); // 4 minutes of tunnel failure
  assert.equal(await h.mode(), "normal");
  await minute(h, { probeOk: true }); // intermittent success resets the window
  const s = h.c.state;
  assert.equal(s.first_failure_at, null);
  assert.equal(s.consecutive_failures, 0);
  for (let i = 0; i < 4; i++) await minute(h, { probeOk: false });
  assert.equal(await h.mode(), "normal", "4 more minutes are not 5 continuous minutes");
  const started = h.c.state.first_failure_at;
  while (h.at() - started < FAILOVER_AFTER_MS) await minute(h, { probeOk: false });
  assert.equal(await h.mode(), "failover-readonly");
  const route = await h.c.route();
  assert.equal(route.writer, "none");
  assert.equal(route.epoch, 2);
});

test("transient errors never fail over (alternating failures for an hour)", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 60; i++) await minute(h, { probeOk: i % 2 === 0 ? false : true });
  for (let i = 0; i < 60; i++) await minute(h, { probeOk: i % 5 !== 4 }); // 4 bad minutes, 1 good
  assert.equal(await h.mode(), "normal");
  assert.equal(h.c.state.epoch, 1);
});

test("missing heartbeats alone count as unavailability even when the tunnel probe answers", async () => {
  const h = setup();
  await healthyStart(h);
  // The last heartbeat is still fresh for 75 s, so the window starts at the second probe.
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: true, heartbeats: false });
  assert.equal(await h.mode(), "normal");
  await minute(h, { probeOk: true, heartbeats: false });
  assert.equal(await h.mode(), "failover-readonly");
});

test("unhealthy heartbeat (postgres down) counts as a failure", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: true, hb: { health: { ...HEALTHY, postgres: false } } });
  assert.equal(await h.mode(), "failover-readonly");
});

test("a 5-minute window also needs at least 3 failed observations (no decision across a cron gap)", async () => {
  const h = setup();
  await healthyStart(h);
  await h.probe(false);
  h.advance(FAILOVER_AFTER_MS + MIN); // nothing observed in between
  await h.probe(false);
  assert.equal(await h.mode(), "normal");
  await h.probe(false);
  assert.equal(await h.mode(), "failover-readonly");
});

// ---- failover: read-only vs write -------------------------------------------------------------------------

test("Mac down: read-only failover only; Cloud never gets write ownership without a sealed report", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false, heartbeats: false });
  assert.equal(await h.mode(), "failover-readonly");
  for (let i = 0; i < 120; i++) await minute(h, { probeOk: false, heartbeats: false });
  assert.equal(await h.mode(), "failover-readonly");
  assert.equal(h.c.state.cloud_wrote, false);
  const status = (await h.c.status()).body;
  assert.equal(status.promotion.leaseFenced, true);
  assert.equal(status.promotion.sealed, false);
});

test("tunnel down, Mac alive: renewal denied, local seals, Neon catches up, lease fenced -> failover-write", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false });
  assert.equal(await h.mode(), "failover-readonly");
  const leaseExpires = h.c.state.lease_expires;

  // In failover the lease is never renewed.
  const denied = await h.heartbeat({ renew: true, writable: true });
  assert.equal(denied.body.lease_granted, false);
  assert.equal(denied.body.lease_ms, 0);
  assert.equal(h.c.state.lease_expires, leaseExpires);

  // Local stops writing (its contract) and reports the final commit LSN; Neon is behind.
  await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/1800" });
  assert.equal(h.c.state.sealed.lsn, "0/2000");
  h.advance(LEASE_MS + FENCE_MARGIN_MS);
  await h.probe(false);
  assert.equal(await h.mode(), "failover-readonly", "Neon has not applied the last local commit");

  // Schema mismatch blocks promotion too.
  await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/2000", standby_schema_ok: false });
  assert.equal(await h.mode(), "failover-readonly");

  // Everything the Mac reported is in order, but Neon has not attested its own position yet: no promotion.
  const waiting = await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/2000" });
  assert.equal(waiting.body.mode, "failover-readonly");
  assert.equal((await h.c.status()).body.promotion.neonAttested, false);
  const promoted = await h.report({ applied_lsn: "0/2000" });
  assert.equal(promoted.body.mode, "failover-write");
  assert.equal(promoted.body.writer, "cloud");
  assert.equal(promoted.body.epoch, 3);
  assert.deepEqual(promoted.body.transitions.map(e => e.type), ["failover-write"]);
  const after = await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/2000" });
  assert.equal(after.body.lease_granted, false);
});

test("fenced lease: Cloud may not write before lease_expires + margin, even when everything else is ready", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 10 && (await h.mode()) === "normal"; i++) await minute(h, { probeOk: false });
  assert.equal(await h.mode(), "failover-readonly");
  const expires = h.c.state.lease_expires; // granted by the last heartbeat before failover
  assert.ok(expires - h.at() >= LEASE_MS - 20_000, "the old primary's lease is still running at failover");
  await h.heartbeat({ writable: false, last_local_commit_lsn: "0/3000", neon_applied_lsn: "0/3000" });
  await h.report({ applied_lsn: "0/3000" });
  h.advance(expires + FENCE_MARGIN_MS - 1 - h.at());
  await h.probe(false);
  assert.equal(await h.mode(), "failover-readonly");
  assert.equal((await h.c.status()).body.promotion.leaseFenced, false);
  h.advance(1);
  await h.probe(false);
  assert.equal(await h.mode(), "failover-write");
});

test("a Mac that comes back (seal, then a good probe) fails back instead of promoting Cloud", async () => {
  const h = setup();
  await healthyStart(h);
  for (let i = 0; i < 7; i++) await minute(h, { probeOk: false, heartbeats: false });
  assert.equal(await h.mode(), "failover-readonly");
  await h.heartbeat({ writable: false }); // sealed, Neon caught up, lease long expired
  assert.equal(await h.mode(), "failover-readonly", "no tunnel failure observed after the seal yet");
  await h.probe(true);
  assert.equal(await h.mode(), "failover-readonly");
  assert.equal((await h.c.status()).body.promotion.ok, false);
});

test("a lease granted after a read-only report unseals it; LSN regressions never lower the seal", async () => {
  const h = setup();
  await healthyStart(h);
  await h.heartbeat({ renew: false, writable: false, last_local_commit_lsn: "0/5000" });
  assert.equal(h.c.state.sealed.lsn, "0/5000");
  await h.heartbeat({ renew: true, writable: false, last_local_commit_lsn: "0/5000" });
  assert.equal(h.c.state.sealed, null, "a renewal lets local write again, so the seal is void");
  await h.heartbeat({ renew: false, writable: false, last_local_commit_lsn: "0/6000" });
  await h.heartbeat({ renew: false, writable: false, last_local_commit_lsn: "0/5800" });
  assert.equal(h.c.state.sealed.lsn, "0/6000");
});

// ---- failback ---------------------------------------------------------------------------------------------

async function intoReadonly(h) {
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false, heartbeats: false });
  assert.equal(await h.mode(), "failover-readonly");
}

async function intoWrite(h) {
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false });
  h.advance(LEASE_MS + FENCE_MARGIN_MS);
  await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/2000" });
  await h.report({ applied_lsn: "0/2000" });
  h.advance(20_000);
  await h.probe(false);
  assert.equal(await h.mode(), "failover-write");
}

test("failback after 60 s of continuous health when Cloud never wrote; an interruption restarts the window", async () => {
  const h = setup();
  await intoReadonly(h);
  const epoch = h.c.state.epoch;
  await h.heartbeat({ writable: false });
  await h.probe(true);
  assert.notEqual(h.c.state.local_healthy_since, null);
  h.advance(80_000); // interruption: no heartbeat for 80 s
  await h.probe(true);
  assert.equal(h.c.state.local_healthy_since, null);
  await h.heartbeat({ writable: false });
  const since = h.c.state.local_healthy_since;
  for (let i = 0; i < 2; i++) { h.advance(20_000); await h.heartbeat({ writable: false }); }
  h.advance(20_000 - 1);
  await h.probe(true);
  assert.equal(await h.mode(), "failover-readonly", "59.999 s is not enough");
  h.advance(1);
  const back = await h.heartbeat({ writable: false, renew: true });
  assert.equal(h.at() - since, FAILBACK_AFTER_MS);
  assert.equal(back.body.mode, "normal");
  assert.equal(back.body.writer, "local");
  assert.equal(back.body.epoch, epoch + 1);
  assert.equal(back.body.lease_granted, true, "the lease is granted only once local owns the new epoch");
  assert.equal(back.body.lease_ms, LEASE_MS);
  assert.equal(h.c.state.sealed, null);
});

test("reconciliation gate: after Cloud wrote, failback waits for the Mac's authenticated report", async () => {
  const h = setup();
  await intoWrite(h);
  for (let i = 0; i < 2; i++) await minute(h, { probeOk: true, hb: { writable: false } });
  assert.equal(await h.mode(), "failback");
  const failbackEpoch = h.c.state.epoch;
  assert.equal(h.c.state.writer, "none");
  const hb = await h.heartbeat({ writable: false });
  assert.equal(hb.body.lease_granted, false);
  assert.equal(hb.body.reconcile_required, true);

  // Time alone does not complete failback.
  for (let i = 0; i < 30; i++) await minute(h, { probeOk: true, hb: { writable: false } });
  assert.equal(await h.mode(), "failback");

  let r = await h.c.reconciled({ epoch: failbackEpoch - 1, status: "complete" });
  assert.equal(r.status, 409);
  r = await h.c.reconciled({ epoch: failbackEpoch, status: "partial" });
  assert.equal(r.status, 400);
  r = await h.c.reconciled({ epoch: failbackEpoch, status: "complete", rows_replayed: 12, neon_lsn: "0/9000", extra: "dropped" });
  assert.equal(r.status, 200);
  assert.equal(r.body.mode, "normal");
  assert.equal(r.body.writer, "local");
  assert.equal(r.body.epoch, failbackEpoch + 1);
  assert.equal(r.body.transitions[0].rows_replayed, 12);
  assert.equal(r.body.transitions[0].extra, undefined);
  assert.equal((await h.heartbeat()).body.lease_granted, true);
  r = await h.c.reconciled({ epoch: failbackEpoch + 1, status: "complete" });
  assert.equal(r.status, 409, "not in failback any more");

  const events = (await h.c.status()).body.events.map(e => e.type);
  assert.deepEqual(events, ["failover-readonly", "failover-write", "failback-started", "failback-complete"]);
});

test("reconciliation is refused while local is unhealthy; failback aborts back to Cloud after 5 failed minutes", async () => {
  const h = setup();
  await intoWrite(h);
  for (let i = 0; i < 2; i++) await minute(h, { probeOk: true, hb: { writable: false } });
  assert.equal(await h.mode(), "failback");
  await minute(h, { probeOk: false });
  const r = await h.c.reconciled({ epoch: h.c.state.epoch, status: "complete" });
  assert.equal(r.status, 409);
  for (let i = 0; i < 5; i++) await minute(h, { probeOk: false, heartbeats: false });
  const route = await h.c.route();
  assert.equal(route.mode, "failover-write");
  assert.equal(route.writer, "cloud");
});

// ---- serialization, CAS, replay, budget -------------------------------------------------------------------

test("compare-and-swap on epoch refuses a stale writer; concurrent operations are serialized", async () => {
  const h = setup();
  await healthyStart(h);
  await assert.rejects(h.c.commit(0, { ...h.c.state }), /epoch conflict/);
  await Promise.all(Array.from({ length: 20 }, (_, i) => h.probe(i % 2 === 0)));
  const stored = await h.storage.get("state");
  assert.deepEqual(stored, h.c.state);
});

test("heartbeats are ordered by timestamp and nonces are single-use", async () => {
  const h = setup();
  const first = await h.c.heartbeat({ renew: true, health: HEALTHY }, 5000);
  assert.equal(first.status, 200);
  assert.equal((await h.c.heartbeat({ renew: true, health: HEALTHY }, 5000)).status, 409);
  assert.equal((await h.c.heartbeat({ renew: true, health: HEALTHY }, 4999)).status, 409);
  assert.equal((await h.c.heartbeat({ last_local_commit_lsn: "nope" }, 6000)).status, 400);
  assert.equal(await h.c.useNonce("n".repeat(16)), true);
  assert.equal(await h.c.useNonce("n".repeat(16)), false);
  assert.equal(await h.c.useNonce("short"), false);
  h.advance(11 * MIN);
  await h.c.useNonce("m".repeat(16));
  assert.equal(await h.storage.get(`nonce:${"n".repeat(16)}`), undefined, "expired nonces are pruned");
});

test("a full day of normal operation stays far below the Free-plan write budget", async () => {
  const h = setup();
  const req = (path, body) => new Request(`https://coordinator${path}`, { method: "POST", body: JSON.stringify(body) });
  let n = 0;
  for (let m = 0; m < 24 * 60; m++) {
    for (let i = 0; i < 3; i++) {
      h.advance(20_000);
      const res = await h.c.fetch(req("/heartbeat", { nonce: `nonce-${String(++n).padStart(12, "0")}`, ts: h.at(),
        body: { renew: true, writable: true, health: HEALTHY, last_local_commit_lsn: "0/1", neon_applied_lsn: "0/1", standby_schema_ok: true } }));
      assert.equal(res.status, 200);
    }
    await h.c.fetch(req("/probe", { ok: true }));
  }
  assert.equal(await h.mode(), "normal");
  assert.ok(h.storage.writes < 20_000, `rows written per day: ${h.storage.writes}`);
});

test("lsnValue compares PostgreSQL LSNs numerically", () => {
  assert.ok(lsnValue("1/0") > lsnValue("0/FFFFFFFF"));
  assert.equal(lsnValue("0/10"), 16n);
  assert.equal(lsnValue("x/1"), null);
  assert.equal(lsnValue(5), null);
});

// ---- D2 compensating sync and D3 commit-position protection (FAILOVER_PROTOCOL.md 2a, 2b) -------------------

// Failover-readonly, local sealed at 0/2000, lease fenced, tunnel probe failing after the seal.
async function sealedReadonly(h, { applied = "0/1800" } = {}) {
  await healthyStart(h);
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false });
  assert.equal(await h.mode(), "failover-readonly");
  h.advance(LEASE_MS + FENCE_MARGIN_MS);
  await h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: applied });
  h.advance(1000);
  await h.probe(false);                              // a tunnel probe fails after the seal: local is still down
  assert.equal(await h.mode(), "failover-readonly");
}
const sealedHb = (h, extra = {}) => h.heartbeat({ writable: false, last_local_commit_lsn: "0/2000", neon_applied_lsn: "0/2000", ...extra });
const kinds = async h => (await h.c.status()).body.events.filter(e => e.type === "incident").map(e => e.kind);

test("D2: Neon catching up during failover-readonly is explained; promotion needs Neon's own attestation at the seal", async () => {
  const h = setup();
  await sealedReadonly(h);
  // Compensating batches push Neon up to the seal step by step: no incident, no promotion.
  await h.report({ applied_lsn: "0/1400" });
  await h.report({ applied_lsn: "0/1800" });
  let st = (await h.c.status()).body;
  assert.equal(st.incident, null);
  assert.equal(st.promotion.neonAttested, false, "Neon is behind the seal");
  assert.equal(st.mode, "failover-readonly");
  await sealedHb(h);                                 // the Mac's slot says caught up, but Neon has not said so itself
  assert.equal(await h.mode(), "failover-readonly");
  const r = await h.report({ applied_lsn: "0/2000" });
  assert.equal(r.body.mode, "failover-write");
  assert.equal(r.body.writer, "cloud");
  assert.deepEqual(r.body.transitions.map(e => e.type), ["failover-write"]);
  assert.equal(h.c.state.incident, null);
});

test("D2: a neon-report that predates the seal, or that was made under another epoch, never attests", async () => {
  const h = setup();
  await healthyStart(h);
  await h.report({ epoch: 1, applied_lsn: "0/2000" });           // normal mode, before any seal
  for (let i = 0; i < 6; i++) await minute(h, { probeOk: false });
  h.advance(LEASE_MS + FENCE_MARGIN_MS);
  await sealedHb(h);
  h.advance(1000);
  await h.probe(false);
  assert.equal(await h.mode(), "failover-readonly", "the old report does not cover the seal");
  const stale = await h.report({ epoch: h.c.state.epoch - 1, applied_lsn: "0/2000" });
  assert.equal(stale.status, 409, "a report from an older epoch is refused");
  assert.equal(await h.mode(), "failover-readonly");
  await h.report({ applied_lsn: "0/2000" });
  assert.equal(await h.mode(), "failover-write");
});

test("D2: a sealed heartbeat without an LSN (slot busy) means not caught up; the next one with LSNs promotes", async () => {
  const h = setup();
  await sealedReadonly(h);
  await h.report({ applied_lsn: "0/2000" });                    // Neon is at the seal: promotes unless held back
  // (the report itself already promoted in this ordering, so build the busy case before the report instead)
  const h2 = setup();
  await sealedReadonly(h2, { applied: "0/2000" });
  h2.advance(1000);
  const busy = await h2.heartbeat({ writable: false, last_local_commit_lsn: undefined, neon_applied_lsn: undefined });
  assert.equal(busy.status, 200);
  assert.equal(h2.c.state.last_heartbeat_lsn_missing, true);
  assert.equal(h2.c.state.sealed.lsn, "0/2000", "a busy heartbeat keeps the earlier seal");
  const attest = await h2.report({ applied_lsn: "0/2000" });
  assert.equal(attest.body.mode, "failover-readonly", "attested by Neon, but the newest sealed heartbeat has no LSN");
  const promotion = (await h2.c.status()).body.promotion;
  assert.equal(promotion.caughtUp, false);
  assert.equal(promotion.neonAttested, true);
  h2.advance(1000);
  const next = await sealedHb(h2);
  assert.equal(next.body.mode, "failover-write");
  // Postgres down (honest false) is unhealthy, not a missing position: it does not hold the flag.
  const h3 = setup();
  await sealedReadonly(h3, { applied: "0/2000" });
  h3.advance(1000);
  await h3.heartbeat({ writable: false, last_local_commit_lsn: undefined, neon_applied_lsn: undefined, health: { ...HEALTHY, postgres: false } });
  assert.equal(h3.c.state.last_heartbeat_lsn_missing, false);
});

test("D3: a Neon applied LSN beyond the seal opens an incident, blocks promotion and shows in status", async () => {
  const h = setup();
  await sealedReadonly(h);
  const hb = await sealedHb(h, { neon_applied_lsn: "0/2800" });
  assert.deepEqual(hb.body.transitions.map(e => e.type), ["incident"]);
  assert.equal(hb.body.transitions[0].kind, "neon_lsn_beyond_seal");
  const r = await h.report({ applied_lsn: "0/2000" });           // everything else is in order
  assert.equal(r.body.mode, "failover-readonly");
  const st = (await h.c.status()).body;
  assert.equal(st.incident.kind, "neon_lsn_beyond_seal");
  assert.equal(st.promotion.noIncident, false);
  assert.equal(st.promotion.ok, false);
  assert.deepEqual(await kinds(h), ["neon_lsn_beyond_seal"]);
  assert.equal(h.c.state.sealed.lsn, "0/2000", "the seal never moves");
});

test("D3: a local commit LSN above the seal opens an incident and the seal stays where it was", async () => {
  const h = setup();
  await sealedReadonly(h);
  const hb = await sealedHb(h, { last_local_commit_lsn: "0/2400", neon_applied_lsn: "0/2000" });
  assert.equal(hb.body.transitions[0].kind, "commit_after_seal");
  assert.equal(h.c.state.sealed.lsn, "0/2000");
  await h.report({ applied_lsn: "0/2000" });
  assert.equal(await h.mode(), "failover-readonly");
});

test("D3: LSN regressions (Mac commit LSN, Neon applied LSN in a heartbeat, Neon applied LSN in a report) open incidents", async () => {
  const a = setup();
  await sealedReadonly(a);
  const r1 = await sealedHb(a, { last_local_commit_lsn: "0/1F00", neon_applied_lsn: "0/1800" });
  assert.equal(r1.body.transitions[0].kind, "commit_lsn_regression");

  const b = setup();
  await sealedReadonly(b);                                        // heartbeat applied 0/1800 so far
  const r2 = await sealedHb(b, { neon_applied_lsn: "0/1700" });
  assert.equal(r2.body.transitions[0].kind, "neon_lsn_regression");
  assert.equal(b.c.state.neon_applied_max, "0/1800");

  const c = setup();
  await sealedReadonly(c);
  await c.report({ applied_lsn: "0/1800" });
  const r3 = await c.report({ applied_lsn: "0/1000" });
  assert.equal(r3.status, 200);
  assert.deepEqual(await kinds(c), ["neon_lsn_regression"]);
  await c.report({ applied_lsn: "0/2000" });
  assert.equal(await c.mode(), "failover-readonly");
});

test("D3: reports that Neon was changed by someone other than the applier open incidents (split-brain evidence)", async () => {
  const cases = [
    ["cloud writer while Cloud holds no grant", { fence_writer: "cloud", fence_epoch: 2 }, "neon_cloud_writer_unexpected"],
    ["fence epoch ahead of the coordinator", { fence_epoch: 99 }, "neon_fence_epoch_ahead"],
    ["report from a higher epoch than the coordinator", { epoch: 99 }, "report_epoch_ahead"],
    ["applied LSN moved without an applier mode", { applied_lsn: "0/1900", applied_mode: null }, "unattributed_neon_change"],
    ["applied LSN moved by a normal-mode applier during failover-readonly", { applied_lsn: "0/1900", applied_mode: "normal" }, "unattributed_neon_change"],
    ["applier run reported a commit beyond the seal", { error: "lsn_beyond_seal" }, "commit_after_seal"],
    ["applier found Neon already beyond the seal", { error: "applied_beyond_seal" }, "neon_lsn_beyond_seal"],
  ];
  for (const [label, extra, kind] of cases) {
    const h = setup();
    await sealedReadonly(h);
    await h.report({ applied_lsn: "0/1800" });                    // a baseline so later advances can be judged
    const r = await h.report({ applied_lsn: "0/1800", ...extra });
    assert.equal(r.status, 200, label);
    assert.deepEqual(await kinds(h), [kind], label);
    await h.report({ applied_lsn: "0/2000" });
    assert.equal(await h.mode(), "failover-readonly", `${label}: promotion stays blocked`);
  }
});

test("D3: after promotion the applier must be silent: an advancing Neon applied LSN is an incident", async () => {
  const h = setup();
  await sealedReadonly(h, { applied: "0/2000" });
  await h.report({ applied_lsn: "0/2000" });
  assert.equal(await h.mode(), "failover-write");
  const r = await h.report({ applied_lsn: "0/2800", fence_writer: "cloud", fence_epoch: h.c.state.epoch });
  assert.equal(r.status, 200);
  assert.deepEqual(await kinds(h), ["neon_lsn_beyond_seal", "applier_after_promotion"]);
});

test("split brain: Cloud owns writes, the Mac cannot get a lease; its heartbeats never move the record", async () => {
  const h = setup();
  await sealedReadonly(h, { applied: "0/2000" });
  await h.report({ applied_lsn: "0/2000" });
  assert.equal(await h.mode(), "failover-write");
  const epoch = h.c.state.epoch;
  for (let i = 0; i < 5; i++) {
    h.advance(20_000);
    const hb = await h.heartbeat({ renew: true, writable: true, last_local_commit_lsn: "0/9000", neon_applied_lsn: "0/9000", health: { ...HEALTHY, rails: false } });
    assert.equal(hb.body.lease_granted, false);
    assert.equal(hb.body.writer, "cloud");
  }
  assert.equal(h.c.state.epoch, epoch);
  assert.equal(h.c.state.sealed.lsn, "0/2000");
  assert.equal(h.c.state.incident, null, "local positions are moot while Cloud owns writes");
});

test("stale writes: a stale-epoch report changes nothing and costs no storage write; a stale heartbeat is refused", async () => {
  const h = setup();
  await sealedReadonly(h);
  const before = structuredClone(h.c.state);
  const writes = h.storage.writes;
  const r = await h.c.neonReport({ epoch: 1, applied_lsn: "0/2000", fence_epoch: 99, fence_writer: "cloud" });
  assert.equal(r.status, 409);
  assert.deepEqual(h.c.state, before);
  assert.equal(h.storage.writes, writes);
  for (const bad of [{ epoch: "2", applied_lsn: "0/1" }, { epoch: 2, applied_lsn: "zz" }, { epoch: 2, fence_writer: "mars" },
    { epoch: 2, applied_mode: "other" }, { epoch: 2, fence_epoch: 1.5 }]) {
    assert.equal((await h.c.neonReport(bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(h.c.state, before);
});

test("promotion race: a bad heartbeat and Neon's attestation are serialized; promotion needs the attestation first", async () => {
  // Order 1: the position anomaly is processed first, so the attestation cannot promote.
  const a = setup();
  await sealedReadonly(a, { applied: "0/2000" });
  await Promise.all([sealedHb(a, { neon_applied_lsn: "0/3000" }), a.report({ applied_lsn: "0/2000" })]);
  assert.equal(await a.mode(), "failover-readonly");
  assert.equal(a.c.state.incident.kind, "neon_lsn_beyond_seal");
  // Order 2: the attestation lands first and promotes (epoch +1, once); the late anomaly is moot (Cloud owns writes).
  const b = setup();
  await sealedReadonly(b, { applied: "0/2000" });
  const epoch = b.c.state.epoch;
  await Promise.all([b.report({ applied_lsn: "0/2000" }), sealedHb(b, { neon_applied_lsn: "0/3000" })]);
  assert.equal(await b.mode(), "failover-write");
  assert.equal(b.c.state.epoch, epoch + 1);
  // Two attestations in a row never promote twice.
  await Promise.all([b.report({ applied_lsn: "0/2000" }), b.report({ applied_lsn: "0/2000" })]);
  assert.equal(b.c.state.epoch, epoch + 1);
});

function clearBody(h, extra = {}) {
  return {
    epoch: h.c.state.epoch, incident_id: h.c.state.incident.id,
    verify: { ok: true, tables: 12, rows: 3456, mismatched: [], age_s: 5 },
    neon: { applied_lsn: "0/2800", fence_epoch: 1, fence_writer: "none", applied_epoch: h.c.state.epoch, applied_mode: "compensating" },
    local_commit_lsn: "0/2800", ...extra,
  };
}

test("D3: only an authenticated, passing verify clears the incident; every other attempt is refused and changes nothing", async () => {
  const h = setup();
  await sealedReadonly(h);
  assert.equal((await h.c.incidentClear({ epoch: 2 })).status, 409, "no incident yet");
  await sealedHb(h, { last_local_commit_lsn: "0/2800", neon_applied_lsn: "0/2800" });   // the fence leaked: head 0/2800
  assert.equal(h.c.state.incident.kind, "commit_after_seal");
  const before = structuredClone(h.c.state);
  const refusals = [
    clearBody(h, { epoch: 1 }),
    clearBody(h, { incident_id: 999 }),
    clearBody(h, { verify: { ok: false, tables: 12, rows: 1, mismatched: ["public.accounts"], age_s: 1 } }),
    clearBody(h, { verify: { ok: true, tables: 12, rows: 1, mismatched: ["public.accounts"], age_s: 1 } }),
    clearBody(h, { verify: { ok: true, tables: 0, rows: 0, mismatched: [], age_s: 1 } }),
    clearBody(h, { verify: { ok: true, tables: 12, rows: 1, mismatched: [], age_s: 301 } }),
    clearBody(h, { verify: { ok: true, tables: 12, rows: 1, mismatched: [] } }),
    clearBody(h, { verify: undefined }),
    clearBody(h, { neon: { applied_lsn: "0/2000", fence_epoch: 1, fence_writer: "none" } }),                 // Neon behind the local head
    clearBody(h, { neon: { applied_lsn: "0/2800", fence_epoch: 1, fence_writer: "cloud" } }),
    clearBody(h, { neon: { applied_lsn: "0/2800", fence_epoch: 77, fence_writer: "none" } }),
    clearBody(h, { neon: { applied_lsn: "0/2800", fence_writer: "none" } }),
    clearBody(h, { neon: { applied_lsn: "garbage", fence_epoch: 1, fence_writer: "none" } }),
    clearBody(h, { local_commit_lsn: null }),
  ];
  for (const body of refusals) {
    const r = await h.c.incidentClear(body);
    assert.equal(r.status, 409, JSON.stringify(body));
  }
  assert.deepEqual(h.c.state, before);
  assert.equal(await h.mode(), "failover-readonly");

  // The passing verify clears it, rebases the seal onto the verified head and records the event; promotion then follows
  // Neon's own attestation as usual (the check re-runs, it is not skipped).
  const ok = await h.c.incidentClear(clearBody(h));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.incident, null);
  assert.equal(ok.body.transitions[0].type, "incident-cleared");
  assert.equal(h.c.state.sealed.lsn, "0/2800");
  assert.equal(ok.body.mode, "failover-write", "verified report attests Neon at the new head, so promotion proceeds");
  assert.equal((await h.c.incidentClear(clearBody({ c: { state: { epoch: h.c.state.epoch, incident: { id: 1 } } } }))).status, 409,
    "nothing left to clear");
});

test("D3: an incident can never be cleared once Cloud owns writes; failback reconciliation retires it", async () => {
  const h = setup();
  await sealedReadonly(h, { applied: "0/2000" });
  await h.report({ applied_lsn: "0/2000" });
  assert.equal(await h.mode(), "failover-write");
  h.c.state.incident = { id: 7, kind: "x", detail: {}, at: h.at(), epoch: 3, mode: "failover-readonly", count: 1, kinds: ["x"] };
  const r = await h.c.incidentClear({ epoch: h.c.state.epoch, incident_id: 7, verify: { ok: true, tables: 1, rows: 1, mismatched: [], age_s: 1 },
    neon: { applied_lsn: "0/2800", fence_epoch: 1, fence_writer: "none" }, local_commit_lsn: "0/2800" });
  assert.equal(r.status, 409);
  for (let i = 0; i < 2; i++) await minute(h, { probeOk: true, hb: { writable: false } });
  assert.equal(await h.mode(), "failback");
  const done = await h.c.reconciled({ epoch: h.c.state.epoch, status: "complete" });
  assert.equal(done.status, 200);
  assert.equal(h.c.state.incident, null);
  assert.deepEqual(done.body.transitions.map(e => e.type), ["incident-cleared", "failback-complete"]);
});

test("an open incident does not stop local from coming back; it only blocks Cloud promotion until cleared", async () => {
  const h = setup();
  await sealedReadonly(h);
  await sealedHb(h, { neon_applied_lsn: "0/3000" });
  assert.ok(h.c.state.incident);
  for (let i = 0; i < 3; i++) await minute(h, { probeOk: true, hb: { writable: true } });
  assert.equal(await h.mode(), "normal");
  assert.ok(h.c.state.incident, "still open: only an explicit verify clears it");
  assert.equal(h.c.state.neon_applied_max, "0/1000", "baseline reset when local took ownership again");
});

// ---- Worker integration: routing, control endpoints, cron --------------------------------------------------

const SECRET = "s".repeat(48);
const HMAC = "k".repeat(48);
const LOCAL_RAILS = "https://origin-rails.billieweather.com";
const CLOUD_RAILS = "https://billie-prod-rails-1.us-east5.run.app";

let h;
let env;
let calls;
let routeCalls;
let reply;
let realNow;
let sent;

beforeEach(() => {
  resetIsolateState();
  h = setup();
  routeCalls = 0;
  sent = [];
  env = {
    WEBSITE_HOST: "billieweather.com", RAILS_HOST: "api.billieweather.com", IDENTITY_HOST: "id.billieweather.com",
    RAILS_ORIGIN: CLOUD_RAILS, IDENTITY_ORIGIN: "https://billie-prod-identity-1.us-east5.run.app",
    PRIMARY_ORIGIN_ZONE: "billieweather.com", RAILS_PRIMARY_ORIGIN: LOCAL_RAILS,
    IDENTITY_PRIMARY_ORIGIN: "https://origin-identity.billieweather.com",
    ORIGIN_AUTH_SECRET: SECRET, ACCESS_CLIENT_ID: "client.access", ACCESS_CLIENT_SECRET: "a".repeat(64),
    COORDINATOR_HMAC_KEY: HMAC,
    COORDINATOR: {
      idFromName: name => name,
      get: () => ({ fetch: (url, init) => { if (new URL(url).pathname === "/route") routeCalls += 1; return h.c.fetch(new Request(url, init)); } }),
    },
  };
  calls = [];
  reply = () => new Response("ok", { status: 200 });
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return reply(String(url), init); };
  realNow = Date.now;
});

afterEach(() => { Date.now = realNow; });

const hosts = () => calls.map(c => new URL(c.url).hostname);
const setState = async patch => { Object.assign(h.c.state ?? (await h.c.load()), patch); resetIsolateState(); };

test("normal mode: traffic goes to the tunnel with origin auth and Access token; Cloud Run is never touched", async () => {
  const res = await worker.fetch(new Request("https://api.billieweather.com/dashboard", { headers: {
    "cf-access-client-secret": "forged", [STANDBY_HEADER]: "write", [EPOCH_HEADER]: "999" } }), env);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `${LOCAL_RAILS}/dashboard`);
  assert.equal(init.headers.get(ORIGIN_AUTH_HEADER), SECRET);
  assert.equal(init.headers.get("cf-access-client-id"), "client.access");
  assert.equal(init.headers.get("cf-access-client-secret"), "a".repeat(64));
  assert.equal(init.headers.get(STANDBY_HEADER), null, "client cannot assert standby mode");
  assert.equal(init.headers.get(EPOCH_HEADER), "1");
  assert.equal(init.headers.get("x-billie-writer"), "local");
});

test("routing decision is cached in-isolate; the Coordinator is off the hot path", async () => {
  let now = realNow();
  Date.now = () => now;
  for (let i = 0; i < 10; i++) await worker.fetch(new Request("https://api.billieweather.com/"), env);
  assert.equal(routeCalls, 1);
  now += ROUTE_CACHE_MS;
  await worker.fetch(new Request("https://api.billieweather.com/"), env);
  assert.equal(routeCalls, 2);
  assert.equal(h.storage.writes, 0, "routing never writes storage");
});

test("inside the 5-minute window a failing local origin gets a maintenance page, never Cloud Run and never a retry", async () => {
  reply = () => { throw new TypeError("network"); };
  let res = await worker.fetch(new Request("https://api.billieweather.com/x", { method: "POST", body: "a=1" }), env);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "60");
  assert.equal(calls.length, 1);
  reply = () => new Response("tunnel error", { status: 530 });
  res = await worker.fetch(new Request("https://api.billieweather.com/settings", { headers: { accept: "text/html" } }), env);
  assert.equal(res.status, 503);
  assert.match(await res.text(), /briefly unavailable/);
  res = await worker.fetch(new Request("https://api.billieweather.com/api/client/v1/account"), env);
  assert.equal((await res.json()).reason, "local-unavailable");
  assert.ok(hosts().every(host => host.startsWith("origin-")));
  reply = () => new Response("app 503", { status: 503 });
  res = await worker.fetch(new Request("https://api.billieweather.com/"), env);
  assert.equal(await res.text(), "app 503", "the application's own 503 passes through");
});

test("read-only failover: GET/HEAD go to Cloud Run marked readonly; writes and websockets get 503 + Retry-After", async () => {
  await setState({ mode: "failover-readonly", writer: "none", epoch: 2 });
  let res = await worker.fetch(new Request("https://api.billieweather.com/reports?y=1"), env);
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `${CLOUD_RAILS}/reports?y=1`);
  assert.equal(calls[0].init.headers.get(STANDBY_HEADER), "readonly");
  assert.equal(calls[0].init.headers.get(EPOCH_HEADER), "2");
  assert.equal(calls[0].init.headers.get("cf-access-client-secret"), null, "the Access token never goes to Cloud Run");
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    res = await worker.fetch(new Request("https://api.billieweather.com/api/x", { method, body: "{}" }), env);
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "300");
    assert.equal((await res.json()).reason, "standby-readonly");
  }
  res = await worker.fetch(new Request("https://api.billieweather.com/cable", { headers: { upgrade: "websocket" } }), env);
  assert.equal(res.status, 503);
  assert.equal(calls.length, 1, "rejected requests never reach any origin");
});

test("write failover: one wake-up probe, then the non-idempotent request exactly once; no retry on failure", async () => {
  await setState({ mode: "failover-write", writer: "cloud", epoch: 3 });
  let res = await worker.fetch(new Request("https://api.billieweather.com/api/tx", { method: "POST", body: "{}" }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(calls.map(c => [c.init.method, new URL(c.url).pathname]), [["GET", "/up"], ["POST", "/api/tx"]]);
  assert.equal(calls[1].init.headers.get(STANDBY_HEADER), "write");
  assert.equal(calls[1].init.headers.get("x-billie-writer"), "cloud");
  assert.equal(calls[1].init.signal, undefined, "a POST is never aborted by the edge");

  // Warm now: the next POST is sent directly; a network failure is not retried.
  calls = [];
  reply = () => { throw new TypeError("reset"); };
  res = await worker.fetch(new Request("https://api.billieweather.com/api/tx", { method: "POST", body: "{}" }), env);
  assert.equal(res.status, 503);
  assert.equal(calls.length, 1);

  // A GET is retried once.
  calls = [];
  let n = 0;
  reply = () => { if (n++ === 0) throw new TypeError("cold"); return new Response("ok"); };
  res = await worker.fetch(new Request("https://api.billieweather.com/reports"), env);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
});

test("write failover: a standby that does not wake gets 503 and the write is never sent", async () => {
  await setState({ mode: "failover-write", writer: "cloud", epoch: 3 });
  reply = url => new Response("", { status: new URL(url).pathname === "/up" ? 503 : 200 });
  const res = await worker.fetch(new Request("https://api.billieweather.com/api/tx", { method: "POST", body: "{}" }), env);
  assert.equal(res.status, 503);
  assert.deepEqual(calls.map(c => new URL(c.url).pathname), ["/up"]);
});

test("failback mode: Cloud is fenced; reads stay readonly, writes rejected", async () => {
  await setState({ mode: "failback", writer: "none", epoch: 4 });
  await worker.fetch(new Request("https://api.billieweather.com/"), env);
  assert.equal(calls[0].init.headers.get(STANDBY_HEADER), "readonly");
  const res = await worker.fetch(new Request("https://api.billieweather.com/x", { method: "POST" }), env);
  assert.equal(res.status, 503);
});

async function signed(path, { method = "POST", body = {}, key = HMAC, ts = Date.now(), nonce = crypto.randomUUID().replaceAll("-", ""), host = "api.billieweather.com" } = {}) {
  const text = method === "GET" ? "" : JSON.stringify(body);
  const signature = await sign(key, method, path, String(ts), nonce, text);
  return new Request(`https://${host}${path}`, { method, body: method === "GET" ? undefined : text, headers: {
    "x-billie-timestamp": String(ts), "x-billie-nonce": nonce, "x-billie-signature": signature, "content-type": "application/json" } });
}

const HB = "/__billie/edge/v1/heartbeat";

test("heartbeat endpoint: HMAC auth, timestamp window, replay protection; never forwarded to an origin", async () => {
  const body = { renew: true, writable: true, health: HEALTHY, last_local_commit_lsn: "0/10", neon_applied_lsn: "0/10", standby_schema_ok: true };
  const ok = await worker.fetch(await signed(HB, { body }), env);
  assert.equal(ok.status, 200);
  const answer = await ok.json();
  assert.equal(answer.lease_granted, true);
  assert.equal(answer.writer, "local");

  assert.equal((await worker.fetch(await signed(HB, { body, key: "x".repeat(48) }), env)).status, 401);
  assert.equal((await worker.fetch(await signed(HB, { body, ts: Date.now() - 2 * MIN }), env)).status, 401);
  assert.equal((await worker.fetch(await signed(HB, { body, nonce: "bad" }), env)).status, 401);
  const tampered = await signed(HB, { body });
  const forged = new Request(tampered.url, { method: "POST", headers: tampered.headers, body: JSON.stringify({ ...body, renew: false }) });
  assert.equal((await worker.fetch(forged, env)).status, 401, "the body is covered by the signature");
  assert.equal((await worker.fetch(new Request(`https://api.billieweather.com${HB}`, { method: "POST", body: "{}" }), env)).status, 401);

  // Exact replay of a valid request: the nonce is refused by the Coordinator.
  const nonce = "replay-nonce-0123456789";
  const ts = Date.now() + 5;
  assert.equal((await worker.fetch(await signed(HB, { body, nonce, ts }), env)).status, 200);
  assert.equal((await worker.fetch(await signed(HB, { body, nonce, ts }), env)).status, 401);

  assert.equal((await worker.fetch(await signed(HB, { body, host: "id.billieweather.com" }), env)).status, 404);
  assert.equal((await worker.fetch(await signed(HB, { body: { pad: "x".repeat(9000) } }), env)).status, 413);
  assert.equal(calls.length, 0);
});

test("status and reconciled endpoints are authenticated; status exposes the record and events", async () => {
  assert.equal((await worker.fetch(new Request("https://api.billieweather.com/__billie/edge/v1/status"), env)).status, 401);
  const res = await worker.fetch(await signed("/__billie/edge/v1/status", { method: "GET" }), env);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.mode, "normal");
  assert.ok(Array.isArray(status.events));
  const rec = await worker.fetch(await signed("/__billie/edge/v1/reconciled", { body: { epoch: 1, status: "complete" } }), env);
  assert.equal(rec.status, 409);
  assert.equal((await worker.fetch(await signed("/__billie/edge/v1/other"), env)).status, 404);
});

test("neon-report and incident-clear: HMAC required, POST only, replay-proof, never forwarded; incidents show in status", async () => {
  const NR = "/__billie/edge/v1/neon-report";
  const IC = "/__billie/edge/v1/incident-clear";
  const report = { epoch: 1, applied_lsn: "0/10", fence_epoch: 1, fence_writer: "none", applied_epoch: 1, applied_mode: "normal" };
  for (const path of [NR, IC]) {
    assert.equal((await worker.fetch(new Request(`https://api.billieweather.com${path}`, { method: "POST", body: "{}" }), env)).status, 401);
    assert.equal((await worker.fetch(await signed(path, { body: report, key: "x".repeat(48) }), env)).status, 401);
    assert.equal((await worker.fetch(await signed(path, { method: "GET" }), env)).status, 405);
    assert.equal((await worker.fetch(await signed(path, { body: report, host: "id.billieweather.com" }), env)).status, 404);
  }
  const ok = await worker.fetch(await signed(NR, { body: report }), env);
  assert.equal(ok.status, 200);
  const nonce = "replay-nonce-neon-report-01";
  const ts = Date.now() + 5;
  assert.equal((await worker.fetch(await signed(NR, { body: report, nonce, ts }), env)).status, 200);
  assert.equal((await worker.fetch(await signed(NR, { body: report, nonce, ts }), env)).status, 401);
  // A stale-epoch report is refused by the Coordinator and reaches the caller as 409.
  assert.equal((await worker.fetch(await signed(NR, { body: { ...report, epoch: 0 } }), env)).status, 409);
  // Nothing to clear.
  assert.equal((await worker.fetch(await signed(IC, { body: { epoch: 1, incident_id: 1 } }), env)).status, 409);
  // An incident (cloud writer where Cloud holds no grant) is visible in status and notified.
  env.OWNER_NOTIFY = { send: async message => { sent.push(message); } };
  env.NOTIFY_FROM = "edge@billieweather.com";
  env.NOTIFY_TO = "owner@example.test";
  const waits = [];
  const bad = await worker.fetch(await signed(NR, { body: { ...report, fence_writer: "cloud", fence_epoch: 1 } }), env, { waitUntil: p => waits.push(p) });
  assert.equal(bad.status, 200);
  await Promise.all(waits);
  assert.equal(sent.length, 1, "the owner is notified of the incident");
  assert.match(sent[0].raw, /Subject: .*incident/);
  const status = await (await worker.fetch(await signed("/__billie/edge/v1/status", { method: "GET" }), env)).json();
  assert.equal(status.incident.kind, "neon_cloud_writer_unexpected");
  assert.equal(status.events.at(-1).type, "incident");
  assert.equal(calls.length, 0, "control calls are never forwarded to an origin");
});

test("cron probes only the tunnel origins and fails over without any visitor traffic; wakes standby and notifies once", async () => {
  env.OWNER_NOTIFY = { send: async message => { sent.push(message); } };
  env.NOTIFY_FROM = "edge@billieweather.com";
  env.NOTIFY_TO = "owner@example.test";
  await h.heartbeat();
  reply = url => new Response("", { status: new URL(url).hostname.startsWith("origin-") ? 530 : 200 });
  const waits = [];
  const ctx = { waitUntil: p => waits.push(p) };
  // The heartbeat at T0 was the first failed observation (no successful probe yet).
  for (let i = 0; i < 4; i++) {
    h.advance(MIN);
    const r = await worker.scheduled({}, env, ctx);
    assert.equal(r.mode, "normal");
  }
  assert.ok(hosts().every(host => host.startsWith("origin-")), "no Cloud Run call while local owns Production");
  const probeCall = calls[0];
  assert.equal(probeCall.init.headers["cf-access-client-id"], "client.access");
  assert.deepEqual(calls.slice(0, 2).map(c => new URL(c.url).pathname).sort(), ["/health", "/up"]);
  h.advance(MIN);
  const r = await worker.scheduled({}, env, ctx);
  assert.equal(r.mode, "failover-readonly");
  await Promise.all(waits);
  const cloudCalls = calls.filter(c => c.url.includes(".run.app"));
  assert.deepEqual(cloudCalls.map(c => new URL(c.url).pathname).sort(), ["/health", "/up"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].raw, /Subject: \[BillieWeather edge\] failover-readonly/);
  assert.equal(sent[0].to, "owner@example.test");
});

test("notifications are a no-op when the send_email binding is absent; cron is inert in legacy mode", async () => {
  await h.heartbeat();
  reply = () => new Response("", { status: 530 });
  for (let i = 0; i < 7; i++) { h.advance(MIN); await worker.scheduled({}, env, {}); }
  assert.equal((await h.c.route()).mode, "failover-readonly");
  calls = [];
  const legacy = { ...env, RAILS_PRIMARY_ORIGIN: "", IDENTITY_PRIMARY_ORIGIN: "" };
  assert.equal(await worker.scheduled({}, legacy, {}), null);
  assert.equal(calls.length, 0);
});
