// Randomised model check of coordinator.mjs with an HONEST Mac model (follows FAILOVER_PROTOCOL.md section 7) and lossy delivery.
// FD08_CF=<dir with coordinator.mjs> node --test coord_fuzz.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
const dir = process.env.FD08_CF;
const { Coordinator, LEASE_MS, FENCE_MARGIN_MS } = await import(`${dir}/coordinator.mjs`);

class MemoryStorage {
  constructor() { this.map = new Map(); }
  async get(k) { const v = this.map.get(k); return v === undefined ? undefined : structuredClone(v); }
  async put(k, v) { this.map.set(k, structuredClone(v)); }
  async delete(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) this.map.delete(k); return true; }
  async list({ prefix = "" } = {}) { return new Map([...this.map.keys()].filter(k => k.startsWith(prefix)).sort().map(k => [k, structuredClone(this.map.get(k))])); }
}
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const lsn = n => `0/${n.toString(16).toUpperCase()}`;

async function run(seed, steps) {
  const r = rng(seed);
  const storage = new MemoryStorage();
  let c = new Coordinator({ storage }, {});
  let t = 1_800_000_000_000, ts = 0;
  c.now = () => t;
  // Mac model
  const mac = { alive: true, tunnel: true, reach: true, svc: true, gate: false, deadline: 0, epoch: 0, maxEpoch: 0,
    commit: 0x1000, neon: 0x1000, sealed: null, lastMode: "normal", lastEpoch: 1, reconciling: false };
  const cloud = { wrote: 0, fence: { epoch: 1, writer: "local" } };
  const log = [];
  let promotions = 0, failbacks = 0, grants = 0;
  const macEnforce = () => { if (mac.gate && t >= mac.deadline) { mac.gate = false; } };
  const check = async (what) => {
    const s = c.state || await c.load();
    if (s.writer === "cloud") {
      assert.equal(mac.gate, false, `seed ${seed}: Mac gate open while writer=cloud after ${what}\n${log.slice(-25).join("\n")}`);
    }
  };
  for (let i = 0; i < steps; i++) {
    const p = r();
    const before = structuredClone(c.state || await c.load());
    let what = "";
    if (p < 0.30) { t += 1000 + Math.floor(r() * 30000); what = "advance"; }
    else if (p < 0.55) {            // heartbeat
      macEnforce();
      if (mac.alive && mac.reach) {
        const sealedNow = !mac.gate;
        const busy = r() < 0.1;
        const body = { renew: true, writable: !sealedNow, standby_schema_ok: true, health: { rails: mac.svc, identity: mac.svc, postgres: true } };
        if (!busy) { body.last_local_commit_lsn = lsn(mac.commit); body.neon_applied_lsn = lsn(mac.neon); }
        if (sealedNow && !busy && mac.sealed === null) mac.sealed = mac.commit;
        const tSend = t; ts = Math.max(ts + 1, t);
        t += Math.floor(r() * 3000);           // network delay before the DO sees it
        const res = await c.heartbeat(body, ts);
        const lost = r() < 0.15;
        what = `hb writable=${!sealedNow} -> ${res.status} ${res.body.mode} grant=${res.body.lease_granted}${lost ? " (answer lost)" : ""}`;
        if (res.status === 200 && res.body.lease_granted) {
          grants++;
          assert.equal(before.mode === "normal" || res.body.mode === "normal", true);
          assert.equal(res.body.writer, "local"); assert.equal(res.body.mode, "normal");
        }
        t += Math.floor(r() * 3000);           // delay of the answer
        if (res.status === 200 && !lost) {
          mac.lastMode = res.body.mode; mac.lastEpoch = res.body.epoch;
          if (res.body.lease_granted && res.body.epoch >= mac.maxEpoch && !mac.reconciling) {
            const dl = tSend + res.body.lease_ms - 10_000;
            if (t < dl - 2000) { mac.gate = true; mac.deadline = dl; mac.sealed = null; mac.epoch = res.body.epoch; }
          } else { mac.gate = false; }
          mac.maxEpoch = Math.max(mac.maxEpoch, res.body.epoch);
        }
        macEnforce();
      } else what = "hb (mac down/unreachable)";
    } else if (p < 0.65) {          // cron probe
      const ok = mac.alive && mac.tunnel && mac.svc;
      await c.recordProbe({ ok }); what = `probe ${ok}`;
    } else if (p < 0.75) {          // local write
      macEnforce();
      if (mac.alive && mac.gate) { mac.commit += 0x10 * (1 + Math.floor(r() * 5)); what = "local write"; }
    } else if (p < 0.85) {          // applier
      macEnforce();
      if (mac.alive && mac.reach) {
        if (mac.gate && mac.lastMode === "normal" && cloud.fence.writer !== "cloud") {
          mac.neon = mac.commit;
          await c.neonReport({ epoch: mac.lastEpoch, applied_lsn: lsn(mac.neon), fence_epoch: cloud.fence.epoch, fence_writer: cloud.fence.writer, applied_epoch: mac.lastEpoch, applied_mode: "normal" });
          what = "sync normal";
        } else if (!mac.gate && mac.lastMode === "failover-readonly" && mac.sealed !== null && cloud.fence.writer !== "cloud" && cloud.fence.epoch <= mac.lastEpoch) {
          mac.neon = Math.max(mac.neon, mac.sealed);
          const rr = await c.neonReport({ epoch: mac.lastEpoch, applied_lsn: lsn(mac.neon), fence_epoch: cloud.fence.epoch, fence_writer: cloud.fence.writer, applied_epoch: mac.lastEpoch, applied_mode: "compensating" });
          what = `sync compensating -> ${rr.status}`;
        }
      }
    } else if (p < 0.90) {          // faults toggle
      const q = r();
      if (q < 0.25) { mac.alive = !mac.alive; if (!mac.alive) { mac.gate = false; mac.reconciling = false; } what = `mac alive=${mac.alive}`; }   // power loss closes nothing remotely, but a dead Mac writes nothing
      else if (q < 0.5) { mac.tunnel = !mac.tunnel; what = `tunnel=${mac.tunnel}`; }
      else if (q < 0.75) { mac.reach = !mac.reach; what = `reach=${mac.reach}`; }
      else { mac.svc = !mac.svc; what = `svc=${mac.svc}`; }
    } else if (p < 0.95) {          // cloud write attempt (via an isolate that read the route)
      const s = c.state;
      if (s.mode === "failover-write" && s.writer === "cloud") {
        if (s.epoch > cloud.fence.epoch) cloud.fence = { epoch: s.epoch, writer: "cloud" };
        if (cloud.fence.epoch === s.epoch && cloud.fence.writer === "cloud") {
          // at the moment Cloud writes: every local commit must already be in Neon and the Mac must be fenced
          assert.equal(mac.gate, false, `seed ${seed}: cloud write while Mac gate open\n${log.slice(-25).join("\n")}`);
          assert.ok(mac.neon >= mac.commit, `seed ${seed}: cloud write while local commits are missing in Neon (${mac.neon} < ${mac.commit})\n${log.slice(-30).join("\n")}`);
          cloud.wrote++; what = "cloud write";
        }
      }
    } else {                        // failback reconciliation by the Mac
      const s = c.state;
      if (mac.alive && mac.reach && s.mode === "failback" && mac.lastMode === "failback") {
        mac.reconciling = true; mac.gate = false;
        if (cloud.fence.epoch < mac.lastEpoch) cloud.fence = { epoch: mac.lastEpoch, writer: "none" };
        if (cloud.fence.writer !== "cloud") {
          mac.commit += 0x100; mac.neon = mac.commit;   // local := Neon copy, new slot
          const rr = await c.reconciled({ epoch: mac.lastEpoch, status: "complete" });
          what = `reconciled -> ${rr.status}`;
          if (rr.status === 200) failbacks++;
        }
        mac.reconciling = false;
      }
    }
    if (r() < 0.02) { c = new Coordinator({ storage }, {}); c.now = () => t; await c.load(); what += " +DO restart"; }
    const s = c.state || await c.load();
    if (before.writer !== "cloud" && s.writer === "cloud") {
      promotions++;
      if (before.mode === "failover-readonly") {
        assert.ok(before.lease_expires === null || t >= before.lease_expires + FENCE_MARGIN_MS, `seed ${seed}: promoted before lease+margin`);
      }
    }
    log.push(`${i} t+${t - 1_800_000_000_000} ${what} => e${s.epoch} ${s.mode}/${s.writer} seal=${s.sealed?.lsn} inc=${s.incident?.kind ?? "-"} macgate=${mac.gate} commit=${mac.commit.toString(16)} neon=${mac.neon.toString(16)}`);
    await check(what);
  }
  return { promotions, failbacks, grants, cloudWrites: cloud.wrote };
}

test("honest Mac + lossy delivery: no double writer, no cloud write with unsynced local commits", async () => {
  const total = { promotions: 0, failbacks: 0, grants: 0, cloudWrites: 0 };
  const N = Number(process.env.FD08_SEEDS || 400);
  for (let seed = 1; seed <= N; seed++) {
    const out = await run(seed, 1500);
    for (const k of Object.keys(total)) total[k] += out[k];
  }
  console.log(JSON.stringify({ seeds: N, ...total }));
  assert.ok(total.promotions > 20 && total.failbacks > 5 && total.cloudWrites > 20, "the model must actually exercise promotion and failback");
});
