// BillieWeather write-ownership coordinator: one global SQLite-backed Durable Object (name "global").
//
// It holds the authoritative ownership record for local-first Production (protocol and contracts:
// docs/campaigns/local-first-production/FAILOVER_PROTOCOL.md). Every change is serialized inside this object:
// each method runs on a promise chain (on top of the Durable Object input gates) and commits with a
// compare-and-swap on `epoch`, so two observations can never both move the record from the same epoch.
//
// Only probes (cron, once a minute), heartbeats from the Mac and authenticated control calls write. Request
// routing reads the in-memory copy (`/route`), so normal traffic never writes storage.
//
// This module has no Cloudflare-only imports so node:test can drive it with an in-memory storage fake.

export const LEASE_MS = 90_000;              // local write lease granted per renewal
export const FENCE_MARGIN_MS = 30_000;       // extra wait after lease expiry before Cloud may write
export const FAILOVER_AFTER_MS = 5 * 60_000; // continuous local unavailability before failover
export const FAILBACK_AFTER_MS = 60_000;     // continuous local health before failback
export const MIN_FAILED_OBSERVATIONS = 3;    // a 5-minute window must also contain >= 3 failed observations
export const HEARTBEAT_STALE_MS = 75_000;    // the Mac heartbeats every 20 s; 75 s without one is a failure
export const PROBE_STALE_MS = 150_000;       // cron probes every 60 s; a probe older than this does not count
export const NONCE_TTL_MS = 10 * 60_000;     // nonces are remembered well beyond the +-60 s timestamp window
export const MAX_EVENTS = 200;

export const MODES = ["normal", "failover-readonly", "failover-write", "failback"];
export const WRITERS = ["local", "cloud", "none"];

const LSN = /^[0-9A-Fa-f]{1,8}\/[0-9A-Fa-f]{1,8}$/;
const NONCE = /^[A-Za-z0-9_-]{16,64}$/;

// PostgreSQL LSN "XXXXXXXX/YYYYYYYY" -> BigInt (null for anything else).
export function lsnValue(text) {
  if (typeof text !== "string" || !LSN.test(text)) return null;
  const [hi, lo] = text.split("/");
  return (BigInt(`0x${hi}`) << 32n) | BigInt(`0x${lo}`);
}

export function initialState() {
  return {
    epoch: 1, writer: "local", mode: "normal",
    lease_expires: null, lease_granted_at: null,
    last_local_commit_lsn: null, neon_applied_lsn: null, standby_schema_ok: false,
    sealed: null,              // {lsn, at}: local reported writable=false and has received no lease since
    first_failure_at: null, consecutive_failures: 0, last_success_at: null, local_healthy_since: null,
    last_probe_at: null, last_probe_ok: false, last_probe: null,
    last_heartbeat_at: null, last_heartbeat_ts: 0, last_heartbeat_health_ok: false, last_heartbeat_writable: null,
    cloud_wrote: false,        // Cloud held write ownership during the current failover episode
    failback_started_at: null,
    // D2/D3 (FAILOVER_PROTOCOL.md 2a, 2b): the compensating sync and the commit-position guard.
    neon_applied_max: null,    // highest heartbeat neon_applied_lsn since the baseline (regression detection)
    last_heartbeat_lsn_missing: false, // newest heartbeat had postgres:true but no LSNs (slot busy): not caught up
    neon_report: null,         // newest authenticated neon-report {at, epoch, applied_lsn, fence_epoch, fence_writer, ...}
    incident: null,            // {id, kind, detail, at, epoch, mode, count, kinds[]}: blocks promotion until cleared
    event_seq: 0,
  };
}

export class Coordinator {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.storage = ctx.storage;
    this.state = null;
    this.chain = Promise.resolve();
    this.now = () => Date.now();
  }

  // Serialize every operation, including ones that span several storage awaits.
  serialized(fn) {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  async load() {
    if (!this.state) this.state = { ...initialState(), ...((await this.storage.get("state")) || {}) };
    return this.state;
  }

  // Compare-and-swap on epoch: the stored record must still be at `expectedEpoch`.
  async commit(expectedEpoch, next) {
    const stored = (await this.storage.get("state")) || initialState();
    if (stored.epoch !== expectedEpoch) throw new Error(`epoch conflict: expected ${expectedEpoch}, stored ${stored.epoch}`);
    await this.storage.put("state", next);
    this.state = next;
  }

  async record(s, type, detail = {}) {
    s.event_seq += 1;
    const event = { seq: s.event_seq, at: this.now(), type, epoch: s.epoch, writer: s.writer, mode: s.mode, ...detail };
    await this.storage.put(`event:${String(s.event_seq).padStart(12, "0")}`, event);
    if (s.event_seq > MAX_EVENTS) await this.storage.delete(`event:${String(s.event_seq - MAX_EVENTS).padStart(12, "0")}`);
    return event;
  }

  async events(limit = 50) {
    const all = await this.storage.list({ prefix: "event:" });
    return [...all.values()].slice(-limit);
  }

  // Replay protection for authenticated calls: each nonce is accepted once.
  async useNonce(nonce) {
    if (!NONCE.test(nonce || "")) return false;
    const now = this.now();
    const key = `nonce:${nonce}`;
    if (await this.storage.get(key)) return false;
    await this.storage.put(key, now + NONCE_TTL_MS);
    const all = await this.storage.list({ prefix: "nonce:" });
    const expired = [...all].filter(([, expires]) => expires <= now).map(([k]) => k);
    if (expired.length) await this.storage.delete(expired);
    return true;
  }

  healthy(s, now) {
    return s.last_probe_ok && s.last_probe_at !== null && now - s.last_probe_at <= PROBE_STALE_MS &&
      s.last_heartbeat_at !== null && now - s.last_heartbeat_at <= HEARTBEAT_STALE_MS && s.last_heartbeat_health_ok;
  }

  // Cloud may take write ownership only when the old primary is fenced by its own lease, it has reported that it
  // stopped writing (and received no lease since), Neon has applied everything it reported, and the standby
  // schema matches.
  canPromote(s, now) {
    const leaseFenced = s.lease_expires === null || now >= s.lease_expires + FENCE_MARGIN_MS;
    const sealed = s.sealed !== null && lsnValue(s.sealed.lsn) !== null;
    const applied = lsnValue(s.neon_applied_lsn);
    // A sealed heartbeat that carried no LSN (slot busy) says nothing about the commit position: not caught up.
    const caughtUp = sealed && applied !== null && applied >= lsnValue(s.sealed.lsn) && s.last_heartbeat_lsn_missing !== true;
    // Neon must attest its own position after the seal (an authenticated neon-report read from Neon itself): applied
    // LSN covers the seal, nobody but the applier wrote, and the fence is not ahead of this epoch. Unknown = no.
    const r = s.neon_report;
    const neonAttested = sealed && r !== null && r.at >= s.sealed.at && r.epoch === s.epoch &&
      lsnValue(r.applied_lsn) !== null && lsnValue(r.applied_lsn) >= lsnValue(s.sealed.lsn) &&
      r.fence_writer !== "cloud" && (r.fence_epoch === null || r.fence_epoch <= s.epoch);
    const noIncident = s.incident === null;
    // Local must still be unable to serve after it sealed: a tunnel probe failed after the seal, or the Mac itself
    // reports unhealthy services. A Mac that is merely coming back (seal, then a good probe) fails back instead.
    const stillDown = !this.healthy(s, now) && sealed &&
      ((s.last_probe_at !== null && s.last_probe_at > s.sealed.at && !s.last_probe_ok) || !s.last_heartbeat_health_ok);
    const schema = s.standby_schema_ok === true;
    return { ok: leaseFenced && sealed && caughtUp && schema && stillDown && noIncident && neonAttested,
      leaseFenced, sealed, caughtUp, schema, stillDown, noIncident, neonAttested };
  }

  // D3: record (or extend) the incident that blocks Cloud write promotion until an authenticated verify clears it.
  // Returns the event to publish, or null when this kind is already open (the count still goes up).
  async raiseIncident(s, now, kind, detail = {}) {
    if (s.incident === null) {
      const event = await this.record(s, "incident", { kind, ...detail });
      s.incident = { id: event.seq, kind, detail, at: now, epoch: s.epoch, mode: s.mode, count: 1, kinds: [kind] };
      return event;
    }
    s.incident.count += 1;
    if (s.incident.kinds.includes(kind)) return null;
    s.incident.kinds.push(kind);
    return this.record(s, "incident", { kind, incident_id: s.incident.id, ...detail });
  }

  // Heartbeat commit-position checks. `prevSeal` is the seal before this heartbeat; the seal lives in `s.sealed`.
  // Regressions only count once local sealed or left normal mode (before that the Mac legitimately repositions).
  async checkPositions(s, now, { commit, applied, prevSeal, prevApplied }) {
    const events = [];
    const push = async (kind, detail) => { const e = await this.raiseIncident(s, now, kind, detail); if (e) events.push(e); };
    const sealedNow = s.sealed !== null;
    if (prevSeal !== null && commit !== null && lsnValue(commit) > lsnValue(prevSeal.lsn)) {
      await push("commit_after_seal", { sealed_lsn: prevSeal.lsn, reported: commit });
    }
    if (prevSeal !== null && commit !== null && lsnValue(commit) < lsnValue(prevSeal.lsn)) {
      await push("commit_lsn_regression", { sealed_lsn: prevSeal.lsn, reported: commit });
    }
    if (applied !== null) {
      if ((sealedNow || s.mode !== "normal") && prevApplied !== null && lsnValue(applied) < lsnValue(prevApplied)) {
        await push("neon_lsn_regression", { previous: prevApplied, reported: applied });
      }
      if (sealedNow && lsnValue(applied) > lsnValue(s.sealed.lsn)) {
        await push("neon_lsn_beyond_seal", { sealed_lsn: s.sealed.lsn, reported: applied });
      }
    }
    return events;
  }

  // POST neon-report: the Mac's applier session read Neon itself (applied LSN, who applied it, the write fence) and
  // reports it. This is the coordinator's only view of Neon, and the evidence for the D3 incident checks.
  neonReport(body) {
    return this.mutate(async (s, now) => {
      const epoch = body.epoch;
      const applied = body.applied_lsn ?? null;
      const fenceEpoch = body.fence_epoch ?? null;
      const fenceWriter = body.fence_writer ?? null;
      const appliedEpoch = body.applied_epoch ?? null;
      const appliedMode = body.applied_mode ?? null;
      const error = typeof body.error === "string" ? body.error.slice(0, 60) : null;
      if (!Number.isSafeInteger(epoch) || (applied !== null && lsnValue(applied) === null) ||
          (fenceEpoch !== null && !Number.isSafeInteger(fenceEpoch)) ||
          (fenceWriter !== null && !WRITERS.includes(fenceWriter)) ||
          (appliedEpoch !== null && !Number.isSafeInteger(appliedEpoch)) ||
          (appliedMode !== null && !["normal", "compensating"].includes(appliedMode))) {
        return { status: 400, body: { ok: false, error: "invalid neon report" } };
      }
      // A report made under an older epoch is stale: it can neither attest nor accuse.
      if (epoch < s.epoch) return { status: 409, body: { ok: false, error: "stale epoch", epoch: s.epoch } };
      const events = [];
      const push = async (kind, detail) => { const e = await this.raiseIncident(s, now, kind, detail); if (e) events.push(e); };
      const prev = s.neon_report;
      const prevApplied = prev?.applied_lsn ?? null;
      // Only a change since an earlier report can be judged (the first one has no baseline; the seal bounds still apply).
      const advanced = applied !== null && prevApplied !== null && lsnValue(applied) > lsnValue(prevApplied);
      if (epoch > s.epoch) await push("report_epoch_ahead", { reported: epoch });
      if (fenceWriter === "cloud" && !["failover-write", "failback"].includes(s.mode)) {
        await push("neon_cloud_writer_unexpected", { fence_epoch: fenceEpoch, mode: s.mode });
      }
      if (fenceEpoch !== null && fenceEpoch > s.epoch) await push("neon_fence_epoch_ahead", { fence_epoch: fenceEpoch });
      if (applied !== null) {
        if (prevApplied !== null && lsnValue(applied) < lsnValue(prevApplied)) {
          await push("neon_lsn_regression", { previous: prevApplied, reported: applied });
        }
        if (s.sealed !== null && lsnValue(applied) > lsnValue(s.sealed.lsn)) {
          await push("neon_lsn_beyond_seal", { sealed_lsn: s.sealed.lsn, reported: applied });
        }
        if (advanced) {
          // Only the applier moves Neon's applied LSN: it must say so, under this or an earlier epoch, and never once
          // Cloud owns writes.
          if (["failover-write", "failback"].includes(s.mode)) await push("applier_after_promotion", { reported: applied });
          else if (appliedMode === null || (appliedEpoch !== null && appliedEpoch > s.epoch)) {
            await push("unattributed_neon_change", { reported: applied, applied_mode: appliedMode, applied_epoch: appliedEpoch });
          } else if (s.mode === "failover-readonly" && appliedMode !== "compensating") {
            await push("unattributed_neon_change", { reported: applied, applied_mode: appliedMode, mode: s.mode });
          }
        }
      }
      if (error === "lsn_beyond_seal" || error === "applied_beyond_seal") {
        await push(error === "lsn_beyond_seal" ? "commit_after_seal" : "neon_lsn_beyond_seal", { applier_error: error });
      }
      s.neon_report = { at: now, epoch, applied_lsn: applied, fence_epoch: fenceEpoch, fence_writer: fenceWriter,
        applied_epoch: appliedEpoch, applied_mode: appliedMode, error };
      const transitions = await this.evaluate(s, now);
      return { status: 200, body: { ok: true, epoch: s.epoch, writer: s.writer, mode: s.mode, incident: s.incident,
        transitions: [...events, ...transitions] } };
    });
  }

  // POST incident-clear: the explicit, authenticated reconcile step. The Mac ran a verify-style comparison (row counts
  // and content hash of every replicated table, source vs Neon) and reports it with Neon's own position and fence.
  // The coordinator re-checks that report against its record before it lifts the block; it does not promote by itself.
  incidentClear(body) {
    return this.mutate(async (s, now) => {
      if (s.incident === null) return { status: 409, body: { ok: false, error: "no open incident" } };
      if (!Number.isSafeInteger(body.epoch) || body.epoch !== s.epoch) {
        return { status: 409, body: { ok: false, error: "epoch mismatch", epoch: s.epoch } };
      }
      if (body.incident_id !== s.incident.id) return { status: 409, body: { ok: false, error: "incident mismatch", incident_id: s.incident.id } };
      if (["failover-write", "failback"].includes(s.mode)) {
        return { status: 409, body: { ok: false, error: "cloud owns writes; reconcile through failback", mode: s.mode } };
      }
      const v = body.verify || {};
      const n = body.neon || {};
      const applied = lsnValue(n.applied_lsn);
      const head = lsnValue(body.local_commit_lsn);
      if (v.ok !== true || !Array.isArray(v.mismatched) || v.mismatched.length !== 0 ||
          !Number.isSafeInteger(v.tables) || v.tables < 1 || !Number.isSafeInteger(v.rows) || v.rows < 0) {
        return { status: 409, body: { ok: false, error: "verify did not pass" } };
      }
      if (!Number.isFinite(v.age_s) || v.age_s < 0 || v.age_s > 300) return { status: 409, body: { ok: false, error: "verify is not fresh" } };
      if (applied === null || head === null || applied < head) {
        return { status: 409, body: { ok: false, error: "neon is not caught up with the verified local commit position" } };
      }
      if (n.fence_writer === "cloud" || n.fence_writer === undefined || !Number.isSafeInteger(n.fence_epoch) || n.fence_epoch > s.epoch) {
        return { status: 409, body: { ok: false, error: "neon write fence is not consistent with this epoch" } };
      }
      const cleared = s.incident;
      s.incident = null;
      // The verified state becomes the new baseline: no commit position before it is judged again.
      s.neon_applied_max = n.applied_lsn;
      s.neon_applied_lsn = n.applied_lsn;
      s.last_local_commit_lsn = body.local_commit_lsn;
      if (s.sealed !== null) s.sealed = { lsn: body.local_commit_lsn, at: s.sealed.at };
      s.neon_report = { at: now, epoch: s.epoch, applied_lsn: n.applied_lsn, fence_epoch: n.fence_epoch, fence_writer: n.fence_writer,
        applied_epoch: n.applied_epoch ?? null, applied_mode: n.applied_mode ?? null, error: null, via: "verify" };
      const event = await this.record(s, "incident-cleared", { incident_id: cleared.id, kind: cleared.kind, kinds: cleared.kinds,
        verified_tables: v.tables, verified_rows: v.rows, neon_applied_lsn: n.applied_lsn, local_commit_lsn: body.local_commit_lsn });
      const transitions = await this.evaluate(s, now);
      return { status: 200, body: { ok: true, ...publicState(s), transitions: [event, ...transitions] } };
    });
  }

  async transition(s, to, type, detail = {}) {
    s.epoch += 1;
    Object.assign(s, to);
    // A new local primary era: heartbeat positions are compared against a fresh baseline (the slot is re-seeded).
    if (to.mode === "normal") { s.neon_applied_max = null; s.neon_report = null; }
    return this.record(s, type, detail);
  }

  // Fold one observation into the health window and apply at most the transitions it allows.
  async evaluate(s, now) {
    const events = [];
    if (this.healthy(s, now)) {
      s.first_failure_at = null;
      s.consecutive_failures = 0;
      s.last_success_at = now;
      if (s.local_healthy_since === null) s.local_healthy_since = now;
    } else {
      if (s.first_failure_at === null) s.first_failure_at = now;
      s.consecutive_failures += 1;
      s.local_healthy_since = null;
    }
    const failedLongEnough = s.first_failure_at !== null && now - s.first_failure_at >= FAILOVER_AFTER_MS &&
      s.consecutive_failures >= MIN_FAILED_OBSERVATIONS;
    const healthyLongEnough = s.local_healthy_since !== null && now - s.local_healthy_since >= FAILBACK_AFTER_MS;

    if (s.mode === "normal" && failedLongEnough) {
      events.push(await this.transition(s, { mode: "failover-readonly", writer: "none" }, "failover-readonly",
        { reason: "local unavailable", since: s.first_failure_at }));
    }
    if (s.mode === "failover-readonly") {
      if (healthyLongEnough) {
        events.push(await this.transition(s, { mode: "normal", writer: "local", cloud_wrote: false, failback_started_at: null },
          "failback-complete", { reason: "local healthy, cloud never wrote" }));
      } else {
        const check = this.canPromote(s, now);
        if (check.ok) {
          events.push(await this.transition(s, { mode: "failover-write", writer: "cloud", cloud_wrote: true },
            "failover-write", { sealed_lsn: s.sealed.lsn, neon_applied_lsn: s.neon_applied_lsn }));
        }
      }
    } else if (s.mode === "failover-write" && healthyLongEnough) {
      events.push(await this.transition(s, { mode: "failback", writer: "none", failback_started_at: now },
        "failback-started", { reason: "local healthy; reconciliation of cloud writes required" }));
    } else if (s.mode === "failback" && failedLongEnough) {
      // Local never got a lease in failback, so Cloud's data is still authoritative.
      events.push(await this.transition(s, { mode: "failover-write", writer: "cloud", failback_started_at: null },
        "failback-aborted", { reason: "local unavailable during failback" }));
    }
    return events;
  }

  async mutate(fn) {
    return this.serialized(async () => {
      const current = await this.load();
      const s = structuredClone(current);
      const expected = current.epoch;
      const result = await fn(s, this.now());
      // Rejected calls change nothing and write nothing (rows written are a Free-plan budget).
      if (result.status < 400) await this.commit(expected, s);
      return result;
    });
  }

  // ---- operations -------------------------------------------------------------------------------------------

  route() {
    return this.serialized(async () => {
      const s = await this.load();
      return { epoch: s.epoch, writer: s.writer, mode: s.mode };
    });
  }

  recordProbe({ ok, rails = null, identity = null }) {
    return this.mutate(async (s, now) => {
      s.last_probe_at = now;
      s.last_probe_ok = ok === true;
      s.last_probe = { rails, identity };
      const transitions = await this.evaluate(s, now);
      return { status: 200, body: { ok: true, ...publicState(s), transitions } };
    });
  }

  heartbeat(body, ts) {
    return this.mutate(async (s, now) => {
      if (!Number.isSafeInteger(ts) || ts <= s.last_heartbeat_ts) {
        return { status: 409, body: { ok: false, error: "stale or reordered heartbeat" } };
      }
      const commit = body.last_local_commit_lsn ?? null;
      const applied = body.neon_applied_lsn ?? null;
      if ((commit !== null && lsnValue(commit) === null) || (applied !== null && lsnValue(applied) === null)) {
        return { status: 400, body: { ok: false, error: "invalid lsn" } };
      }
      const health = body.health || {};
      s.last_heartbeat_ts = ts;
      s.last_heartbeat_at = now;
      s.last_heartbeat_health_ok = health.rails === true && health.identity === true && health.postgres === true;
      s.last_heartbeat_writable = body.writable === true;
      // postgres:true with no LSNs means the slot was busy (the agent omits both): the position is unknown right now.
      s.last_heartbeat_lsn_missing = health.postgres === true && (commit === null || applied === null);

      // Seal before evaluating: a read-only report while no lease is granted fences local writes at `commit`.
      const willGrant = () => body.renew === true && s.mode === "normal" && s.writer === "local";
      const prevSeal = s.sealed;
      const prevApplied = s.neon_applied_max;
      if (body.writable === false && commit !== null && !willGrant()) {
        const prior = prevSeal ? lsnValue(prevSeal.lsn) : null;
        // The seal never moves once set (a later, higher commit is an incident, a lower one a regression).
        const lsn = prior !== null ? prevSeal.lsn : commit;
        s.sealed = { lsn, at: s.sealed?.at ?? now };
      }
      const events = [];
      // While Cloud owns writes (or failback reconciles) local positions are moot: reconciliation replaces them.
      if (!willGrant() && !["failover-write", "failback"].includes(s.mode)) {
        events.push(...await this.checkPositions(s, now, { commit, applied, prevSeal, prevApplied }));
      }
      if (commit !== null) s.last_local_commit_lsn = commit;
      if (applied !== null) {
        s.neon_applied_lsn = applied;
        if (s.neon_applied_max === null || lsnValue(applied) > lsnValue(s.neon_applied_max)) s.neon_applied_max = applied;
      }
      s.standby_schema_ok = body.standby_schema_ok === true;
      const transitions = [...events, ...await this.evaluate(s, now)];

      let granted = false;
      if (willGrant()) {
        s.lease_expires = now + LEASE_MS;
        s.lease_granted_at = now;
        s.sealed = null;
        granted = true;
      }
      return { status: 200, body: {
        ok: true, epoch: s.epoch, writer: s.writer, mode: s.mode, lease_granted: granted,
        lease_ms: granted ? LEASE_MS : 0, lease_expires: s.lease_expires, server_time: now,
        reconcile_required: s.mode === "failback", transitions,
      } };
    });
  }

  reconciled(body) {
    return this.mutate(async (s, now) => {
      if (s.mode !== "failback") return { status: 409, body: { ok: false, error: "not in failback", mode: s.mode } };
      if (body.epoch !== s.epoch) return { status: 409, body: { ok: false, error: "epoch mismatch", epoch: s.epoch } };
      if (body.status !== "complete") return { status: 400, body: { ok: false, error: "status must be complete" } };
      if (!this.healthy(s, now)) return { status: 409, body: { ok: false, error: "local not healthy" } };
      const detail = {};
      for (const key of ["neon_lsn", "rows_replayed", "checks_passed"]) if (key in body) detail[key] = body[key];
      const events = [];
      if (s.incident !== null) {   // the reconciliation replaced local state from Neon and verified it: the incident is moot
        events.push(await this.record(s, "incident-cleared", { incident_id: s.incident.id, kind: s.incident.kind, via: "failback-reconciliation" }));
        s.incident = null;
      }
      events.push(await this.transition(s, { mode: "normal", writer: "local", cloud_wrote: false, failback_started_at: null },
        "failback-complete", { reason: "reconciliation complete", ...detail }));
      return { status: 200, body: { ok: true, ...publicState(s), transitions: events } };
    });
  }

  status() {
    return this.serialized(async () => {
      const s = await this.load();
      const now = this.now();
      return { status: 200, body: { ok: true, server_time: now, healthy: this.healthy(s, now),
        promotion: this.canPromote(s, now), ...publicState(s), events: await this.events() } };
    });
  }

  // ---- Durable Object fetch interface (the Worker is the only caller; it authenticates first) ---------------

  async fetch(request) {
    const url = new URL(request.url);
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    try {
      if (url.pathname === "/route") return json(200, await this.route());
      if (request.method !== "POST") return json(405, { ok: false });
      const input = await request.json();
      if (url.pathname === "/probe") {
        const r = await this.recordProbe(input);
        return json(r.status, r.body);
      }
      // Authenticated calls: the Worker verified the HMAC; the nonce is checked here, where it is consistent.
      if (!(await this.serialized(() => this.useNonce(input.nonce)))) return json(401, { ok: false, error: "replayed nonce" });
      let r;
      if (url.pathname === "/heartbeat") r = await this.heartbeat(input.body || {}, input.ts);
      else if (url.pathname === "/reconciled") r = await this.reconciled(input.body || {});
      else if (url.pathname === "/neon-report") r = await this.neonReport(input.body || {});
      else if (url.pathname === "/incident-clear") r = await this.incidentClear(input.body || {});
      else if (url.pathname === "/status") r = await this.status();
      else return json(404, { ok: false });
      return json(r.status, r.body);
    } catch (error) {
      return json(500, { ok: false, error: String(error?.message || error).slice(0, 200) });
    }
  }
}

export function publicState(s) {
  const keys = ["epoch", "writer", "mode", "lease_expires", "last_local_commit_lsn", "neon_applied_lsn", "standby_schema_ok",
    "sealed", "first_failure_at", "consecutive_failures", "last_success_at", "local_healthy_since", "last_probe_at",
    "last_probe_ok", "last_probe", "last_heartbeat_at", "last_heartbeat_health_ok", "last_heartbeat_writable",
    "cloud_wrote", "failback_started_at", "incident", "neon_report", "neon_applied_max", "last_heartbeat_lsn_missing"];
  return Object.fromEntries(keys.map(k => [k, s[k]]));
}
