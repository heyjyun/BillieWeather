// Test double for the Worker control API: the real Coordinator (ops/cloudflare/coordinator.mjs) behind a plain HTTP
// server, without HMAC (the Python tests check signing separately). It lets the Mac-side tests exercise the real
// field names and promotion rules across the Python/JavaScript boundary. Synthetic state only.
//   node coordinator_stub.mjs        prints "PORT <n>" once listening
//   POST /__test/set  {field: value, ...}   merge fields into the ownership record
//   GET  /__test/state                      the record
import http from "node:http";
import { randomBytes } from "node:crypto";
import { Coordinator } from "../../cloudflare/coordinator.mjs";

class MemoryStorage {
  constructor() { this.map = new Map(); }
  async get(k) { const v = this.map.get(k); return v === undefined ? undefined : structuredClone(v); }
  async put(k, v) { this.map.set(k, structuredClone(v)); }
  async delete(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) this.map.delete(k); return true; }
  async list({ prefix = "" } = {}) {
    return new Map([...this.map.keys()].filter(k => k.startsWith(prefix)).sort().map(k => [k, structuredClone(this.map.get(k))]));
  }
}

const storage = new MemoryStorage();
const c = new Coordinator({ storage }, {});
const PREFIX = "/__billie/edge/v1/";
let ts = Date.now();

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  try {
    if (req.url === "/__test/state") return send(200, await c.load());
    if (req.url === "/__test/set") {
      const s = await c.load();
      Object.assign(s, JSON.parse(text));
      await storage.put("state", s);
      c.state = s;
      return send(200, { ok: true });
    }
    if (!req.url.startsWith(PREFIX)) return send(404, { ok: false });
    const name = req.url.slice(PREFIX.length);
    const body = text ? JSON.parse(text) : {};
    const nonce = randomBytes(16).toString("hex");
    const r = await c.fetch(new Request(`https://coordinator/${name}`, { method: "POST", body: JSON.stringify({ nonce, ts: ++ts, body }) }));
    return send(r.status, await r.json());
  } catch (e) {
    return send(500, { ok: false, error: String(e?.message || e) });
  }
});
server.listen(0, "127.0.0.1", () => console.log(`PORT ${server.address().port}`));
