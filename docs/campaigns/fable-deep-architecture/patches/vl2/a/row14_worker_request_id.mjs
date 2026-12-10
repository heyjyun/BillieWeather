// VL2-a adversarial test for NIGHTLY_REVIEW §3 row 14 (edge Worker strips client X-Request-Id, 88bb96b5).
// Usage: node row14_worker_request_id.mjs <export-dir>
// Feeds header spellings to upstreamHeaders() and prints what reaches the origin. Rack/Puma map a header name to
// HTTP_<NAME with - and _ both as _>, so any spelling that survives here and normalises to HTTP_X_REQUEST_ID is what
// ActionDispatch::RequestId adopts (see row14_puma_underscore.rb for the Puma half).
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(process.argv[2]);
const { upstreamHeaders } = await import(pathToFileURL(path.join(root, "ops/cloudflare/worker.mjs")).href);
const cases = [
  ["X-Request-Id", "a"], ["x-request-id", "b"], ["X-REQUEST-ID", "c"], ["X_Request_Id", "d"], ["x-request_id", "e"],
  ["X-Correlation-Id", "f"], ["traceparent", "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"],
  ["X-Cloud-Trace-Context", "105445aa7843bc8bf206b120001000/1;o=1"],
];
let leaks = 0;
for (const [name, value] of cases) {
  const incoming = new Headers();
  incoming.append(name, value);
  const out = upstreamHeaders(incoming, { publicHost: "app.example", clientIp: "203.0.113.9", secret: "s", websocket: false });
  const kept = [...out.keys()].filter(k => k.replaceAll("_", "-") === name.toLowerCase().replaceAll("_", "-"));
  const rackName = "HTTP_" + name.toUpperCase().replaceAll("-", "_");
  const adopts = rackName === "HTTP_X_REQUEST_ID";
  if (kept.length && adopts) leaks++;
  console.log(`${kept.length ? "FORWARDED" : "stripped "} ${name.padEnd(22)} -> rack ${rackName}${kept.length && adopts ? "  <== becomes request_id" : ""}`);
}
// Duplicate header lines are merged by Headers; delete() removes all of them.
const dup = new Headers(); dup.append("X-Request-Id", "1"); dup.append("x-request-id", "2");
console.log(`duplicate X-Request-Id lines after strip: ${upstreamHeaders(dup, { publicHost: "h", clientIp: "", secret: "s" }).get("x-request-id")}`);
console.log(`# ${leaks} spelling(s) forwarded that Rack maps to HTTP_X_REQUEST_ID`);
process.exitCode = leaks ? 1 : 0;
