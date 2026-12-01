// Local browser access to the IAM-private synthetic Development service.
import http from "node:http";
import https from "node:https";
import {execFile} from "node:child_process";
import {promisify} from "node:util";

const run = promisify(execFile);
const local = new URL("http://127.0.0.1:8198");
const upstream = new URL("https://billie-dev-rails-575127624994.us-east5.run.app");
let identity;
let refreshAt = 0;
async function token() {
  if (Date.now() >= refreshAt) {
    const result = await run("gcloud", ["auth", "print-identity-token", "--quiet"]);
    identity = result.stdout.trim();
    refreshAt = Date.now() + 45 * 60_000;
  }
  return identity;
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  const safeMethod = ["GET", "HEAD"].includes(req.method);
  if (req.headers.host !== local.host || !req.url.startsWith("/") || req.url.startsWith("//") ||
      req.headers["sec-fetch-site"] === "cross-site" || (origin && origin !== local.origin) ||
      (!safeMethod && origin !== local.origin)) {
    res.writeHead(403).end();
    return;
  }
  try {
    // Forward only browser headers the Rails application needs. Rails validates its own CSRF token.
    const headers = {};
    for (const key of ["accept", "accept-language", "accept-encoding", "cookie", "content-type", "content-length",
      "user-agent", "x-csrf-token", "turbo-frame", "if-none-match", "if-modified-since", "range"]) {
      if (req.headers[key] !== undefined) headers[key] = req.headers[key];
    }
    if (origin) headers.origin = upstream.origin;
    headers["x-serverless-authorization"] = "Bearer " + await token();
    const outgoing = https.request({hostname: upstream.hostname, path: req.url, method: req.method, headers}, response => {
      const result = {...response.headers};
      delete result.connection;
      if (result.location) {
        const next = new URL(result.location, upstream);
        if (next.origin === upstream.origin) result.location = local.origin + next.pathname + next.search + next.hash;
      }
      res.writeHead(response.statusCode, result);
      response.pipe(res);
      res.on("close", () => response.destroy());
    });
    outgoing.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.on("aborted", () => outgoing.destroy());
    req.pipe(outgoing);
  } catch {
    res.writeHead(503, {"content-type": "text/plain"}).end("Google Cloud sign-in is required for the authorized academic account.");
  }
});
server.listen(Number(local.port), local.hostname, () => console.log("Academic WebApp: " + local.href));
