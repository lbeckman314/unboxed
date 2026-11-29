// Serve Unboxed locally: node serve.mjs [port], then open http://localhost:8080/unboxed/
// A plain static server with HTTP Range support (the Alpine image is read in
// ranges), plus the release proxy at /releases/: the same code as the deployed
// Cloudflare Worker (worker/release-proxy.mjs), which the page uses on localhost.
// No dependencies; needs Node 18 or later.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { handleRelease } from "./worker/release-proxy.mjs";

const root = fileURLToPath(new URL("./public/", import.meta.url));
const port = +process.argv[2] || 8080;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json",
};

// Node's request and response, to and from the fetch API the Worker uses.
async function releases(req, res, path) {
  const ac = new AbortController();
  res.on("close", () => ac.abort());
  const request = new Request(new URL(req.url, "http://localhost"), { method: req.method, headers: req.headers, signal: ac.signal });
  const response = await handleRelease(request, { path });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).on("error", () => res.destroy()).pipe(res);
}

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname.startsWith("/releases/")) return releases(req, res, url.pathname.slice("/releases".length));
  let path = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!path.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (path.endsWith("/")) path += "index.html";
  let st;
  try { st = statSync(path); } catch { res.writeHead(404); return res.end("Not found"); }
  if (st.isDirectory()) { res.writeHead(301, { location: req.url.replace(/\/?$/, "/") }); return res.end(); }
  const headers = { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "accept-ranges": "bytes" };
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = +m[1], end = m[2] ? +m[2] : st.size - 1;
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
    return createReadStream(path, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "content-length": st.size });
  createReadStream(path).pipe(res);
}).listen(port, () => console.log(`Unboxed: http://localhost:${port}/unboxed/  release proxy: /releases/  (Ctrl-C stops)`));
