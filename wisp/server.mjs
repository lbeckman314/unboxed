// Unboxed's Wisp relay: gives the in-browser machine internet, for a short list
// of hosts only. Browsers can't open raw TCP connections, so unkernel sends the
// guest's connections over one WebSocket (the Wisp protocol), and this server
// opens the real ones. The guest still does its own TLS, so this server sees
// which host and port each connection goes to, not what's sent.
//
//   node server.mjs            listens on 127.0.0.1:5001 (put Caddy in front for TLS)
//
// Settings (environment):
//   PORT, HOST        where to listen (default 127.0.0.1:5001)
//   ALLOW_ORIGINS     comma-separated pages that may connect (browsers send Origin)
//   EXTRA_HOSTS       comma-separated hostnames to allow on top of HOSTS below
//   MAX_PER_IP        open WebSockets per visitor IP (default 4)
//   LOG_LEVEL         DEBUG, INFO, WARN, ERROR or NONE (default INFO)

import http from "node:http";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";

// Where the guest may connect. "*." also allows subdomains. Everything else is refused.
const HOSTS = [
  "dl-cdn.alpinelinux.org",                          // apk: every Alpine package
  "pypi.org", "files.pythonhosted.org",              // pip
  "registry.npmjs.org",                              // npm
  "github.com", "api.github.com", "codeload.github.com",
  "raw.githubusercontent.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com",
  "pokeapi.co",                                      // pokeductor's data
];

const env = process.env;
const PORT = +env.PORT || 5001;
const HOST = env.HOST || "127.0.0.1";
const ORIGINS = (env.ALLOW_ORIGINS ?? "https://liambeckman.com,https://lbeckman314.github.io").split(",").map((s) => s.trim()).filter(Boolean);
const MAX_PER_IP = +env.MAX_PER_IP || 4;
const allowed = [...HOSTS, ...(env.EXTRA_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean)];

const pattern = (host) => new RegExp(`^${host.startsWith("*.") ? "(?:[a-z0-9-]+\\.)*" : ""}${host.replace(/^\*\./, "").replace(/\./g, "\\.")}$`, "i");
Object.assign(wisp.options, {
  hostname_whitelist: allowed.map(pattern),
  port_whitelist: [80, 443],
  allow_direct_ip: false,      // names only, so the list above can't be dodged with an IP
  allow_private_ips: false,
  allow_loopback_ips: false,
  allow_udp_streams: false,    // unkernel resolves names itself; nothing here needs UDP
  stream_limit_total: 32,      // per WebSocket
  stream_limit_per_host: 12,
});
logging.set_level(logging[env.LOG_LEVEL ?? "INFO"] ?? logging.INFO);

// Behind Caddy every connection comes from 127.0.0.1; the visitor is in X-Forwarded-For.
const visitor = (req) => {
  const direct = req.socket.remoteAddress ?? "";
  const forwarded = req.headers["x-forwarded-for"];
  return /^(::ffff:)?127\.0\.0\.1$|^::1$/.test(direct) && forwarded ? String(forwarded).split(",")[0].trim() : direct;
};
const open = new Map(); // visitor IP -> open WebSockets

const refuse = (socket, status, reason) => {
  socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

const server = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end(`Unboxed's Wisp relay. It allows these hosts, on ports 80 and 443:\n${allowed.join("\n")}\n`);
});

server.on("upgrade", (req, socket, head) => {
  const origin = req.headers.origin;
  if (!origin || !ORIGINS.includes(origin)) return refuse(socket, 403, "Forbidden");
  const ip = visitor(req);
  const n = open.get(ip) ?? 0;
  if (n >= MAX_PER_IP) return refuse(socket, 429, "Too Many Requests");
  open.set(ip, n + 1);
  socket.once("close", () => {
    const left = (open.get(ip) ?? 1) - 1;
    if (left > 0) open.set(ip, left); else open.delete(ip);
  });
  wisp.routeRequest(req, socket, head);
});

server.listen(PORT, HOST, () => {
  console.log(`Unboxed Wisp relay on ${HOST}:${PORT}, for ${ORIGINS.join(", ")}; ${allowed.length} hosts allowed`);
});
