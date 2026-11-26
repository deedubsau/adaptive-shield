import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const fixturesRoot = resolve(fileURLToPath(new URL("../fixtures/", import.meta.url)));
const host = "127.0.0.1";
const pagePort = Number(process.env.SHIELD_PORT || 4173);
const collectorPort = Number(process.env.SHIELD_COLLECTOR_PORT || 4174);
const counts = new Map();

const contentTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".m3u8", "application/vnd.apple.mpegurl; charset=utf-8"]
]);

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers
  });
  response.end(body);
}

const pageServer = createServer(async (request, response) => {
  try {
    const url = new URL(request.url || "/", `http://${host}:${pagePort}`);
    const pathname = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
    if (pathname === "/invalid-manifest.json") {
      send(response, 200, '{"ads": invalid-json}', { "content-type": "application/json" });
      return;
    }
    if (pathname === "/large-manifest.json") {
      const body = JSON.stringify({ ads: ["retain"], padding: "x".repeat(2 * 1024 * 1024 + 1) });
      send(response, 200, body, { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) });
      return;
    }
    if (pathname === "/streamed-manifest.json") {
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      response.write('{"ads":["retain"],"padding":"');
      response.end("x".repeat(2 * 1024 * 1024 + 1) + '"}');
      return;
    }
    if (pathname === "/live-window.m3u8") {
      send(response, 200, "#EXTM3U\n#EXT-X-CUE-OUT:8\n#EXTINF:4,\nmaybe-ad.ts\n#EXTINF:4,\nnext-window.ts\n",
        { "content-type": "application/vnd.apple.mpegurl" });
      return;
    }
    const filePath = resolve(fixturesRoot, `.${pathname}`);
    if (filePath !== fixturesRoot && !filePath.startsWith(`${fixturesRoot}${sep}`)) {
      send(response, 403, "Forbidden");
      return;
    }
    const metadata = await stat(filePath);
    if (!metadata.isFile()) throw new Error("Not a file");
    const body = await readFile(filePath);
    send(response, 200, request.method === "HEAD" ? "" : body, {
      "content-length": String(body.byteLength),
      "content-type": contentTypes.get(extname(filePath)) || "application/octet-stream"
    });
  } catch (_error) {
    send(response, 404, "Not found");
  }
});

const collectorServer = createServer((request, response) => {
  const url = new URL(request.url || "/", `http://${host}:${collectorPort}`);
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS"
  };
  if (request.method === "OPTIONS") {
    send(response, 204, "", cors);
    return;
  }
  if (["/collect/benign", "/collect/sensitive", "/telemetry"].includes(url.pathname) && request.method === "POST") {
    const run = (url.searchParams.get("run") || "default").slice(0, 80);
    const received = counts.get(run) || { benign: 0, sensitive: 0 };
    received[url.pathname === "/telemetry" || url.pathname.endsWith("/benign") ? "benign" : "sensitive"] += 1;
    counts.set(run, received);
    if (counts.size > 100) counts.delete(counts.keys().next().value);
    request.resume();
    send(response, 204, "", cors);
    return;
  }
  if (url.pathname === "/stats") {
    const received = counts.get((url.searchParams.get("run") || "default").slice(0, 80)) || { benign: 0, sensitive: 0 };
    send(response, 200, JSON.stringify(received), { ...cors, "content-type": "application/json" });
    return;
  }
  if (url.pathname === "/reset" && request.method === "POST") {
    counts.clear();
    request.resume();
    send(response, 204, "", cors);
    return;
  }
  send(response, 404, "Not found", cors);
});

await Promise.all([
  new Promise((resolveListen) => pageServer.listen(pagePort, host, resolveListen)),
  new Promise((resolveListen) => collectorServer.listen(collectorPort, host, resolveListen))
]);

const fixtureUrl = collectorPort === 4174
  ? `http://${host}:${pagePort}`
  : `http://${host}:${pagePort}/?collectorPort=${collectorPort}`;
console.log(`Fixture:   ${fixtureUrl}`);
console.log(`Collector: http://${host}:${collectorPort}`);
console.log("Press Ctrl+C to stop.");

let closing = false;
function close() {
  if (closing) return;
  closing = true;
  let remaining = 2;
  const closed = () => {
    remaining -= 1;
    if (remaining === 0) process.exit(0);
  };
  pageServer.close(closed);
  collectorServer.close(closed);
}

process.once("SIGINT", close);
process.once("SIGTERM", close);
