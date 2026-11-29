// A proxy for GitHub release downloads, which browsers can't read cross-origin
// (github.com and release-assets.githubusercontent.com send no CORS headers).
// The page reaches it from the guest as http://releases.local/, and
// `unboxed-release` in the guest installs a repo's linux-arm64 release binary
// through it.
//
// It forwards exactly three kinds of request, and refuses everything else, so
// it can't be used as an open proxy:
//
//   GET /OWNER/REPO/releases/download/TAG/ASSET        a release asset
//     -> https://github.com/OWNER/REPO/releases/download/TAG/ASSET
//   GET /alpine/v3.24/main/aarch64/NAME-VERSION.apk    an Alpine package the
//     -> https://dl-cdn.alpinelinux.org/alpine/...     page's mirror doesn't host
//   GET /archive/OWNER/REPO/REF                        a repo's files at REF (a
//     -> https://codeload.github.com/OWNER/REPO/tar.gz/REF   commit, branch, tag
//                                                      or HEAD), one download
//
// (Alpine's CDN sends no CORS headers either. apk checks every package against
// Alpine's signed index, so passing them through needs no trust in this proxy.)
//
// Plain fetch API (Request in, Response out) with no dependencies, so the same
// code runs in the Cloudflare Worker (worker/index.mjs) and in Node under
// serve.mjs (at /releases/), which is how it's tested locally.

const ASSET = /^\/([\w.-]+)\/([\w.-]+)\/releases\/download\/([^/]+)\/([^/]+)$/;
const ALPINE_PKG = /^\/alpine\/(v\d+\.\d+|edge)\/(main|community)\/aarch64\/[\w.+-]+\.apk$/;
const ARCHIVE = /^\/archive\/([\w.-]+)\/([\w.-]+)\/([\w.\/-]+)$/;
const PASS = ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"];

// allowOrigins: "*" or a list of page origins that may read the responses.
// path: the request path below the proxy's mount point (defaults to the URL's).
export async function handleRelease(request, { allowOrigins = "*", maxBytes = 200 << 20, path } = {}) {
  const origin = request.headers.get("origin");
  const anyOrigin = allowOrigins === "*" || allowOrigins.includes?.("*");
  if (origin && !anyOrigin && !allowOrigins.includes(origin)) {
    // Readable cross-origin, so a page missing from ALLOW_ORIGINS sees why instead of a bare network error.
    return new Response(`This proxy serves Unboxed's own pages only, and ${origin} isn't in its ALLOW_ORIGINS.\n`,
      { status: 403, headers: { "access-control-allow-origin": origin, vary: "origin" } });
  }
  const cors = {
    "access-control-allow-origin": anyOrigin ? "*" : (origin ?? allowOrigins[0]),
    "access-control-allow-headers": "range",
    "access-control-expose-headers": "content-length, content-range",
    vary: "origin",
  };
  const fail = (status, msg) => new Response(`${msg}\n`, { status, headers: { ...cors, "content-type": "text/plain; charset=utf-8" } });

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "GET, HEAD" } });
  if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "Only GET and HEAD.");
  path ??= new URL(request.url).pathname;
  const m = ASSET.exec(path);
  const apk = ALPINE_PKG.test(path) && !path.includes("..");
  const arc = !path.includes("..") && ARCHIVE.exec(path);
  if (!apk && !arc && (!m || [m[1], m[2]].some((s) => /^\.+$/.test(s)))) {
    return fail(404, "Not a release asset (/OWNER/REPO/releases/download/TAG/ASSET), an Alpine package (/alpine/v3.24/main/aarch64/NAME.apk) or a repo archive (/archive/OWNER/REPO/REF).");
  }
  if (arc && [arc[1], arc[2]].some((s) => /^\.+$/.test(s))) return fail(404, "Not a repository.");

  const upstream = arc ? `https://codeload.github.com/${arc[1]}/${arc[2]}/tar.gz/${arc[3]}`
    : apk ? `https://dl-cdn.alpinelinux.org${path}` : `https://github.com${path}`;
  // A commit's archive never changes; a branch's (or HEAD's) does.
  const immutable = !arc || /^[0-9a-f]{40}$/.test(arc[3]);
  const range = request.headers.get("range");
  let up;
  try {
    up = await fetch(upstream, {
      method: request.method, redirect: "follow", signal: request.signal,
      headers: range ? { range } : {},
      // Cloudflare: keep popular binaries in its cache (ignored elsewhere). A
      // release asset at a given tag doesn't change.
      cf: { cacheEverything: true, cacheTtl: immutable ? 86400 : 300 },
    });
  } catch (err) {
    return fail(502, `GitHub: ${err.message}`);
  }
  if (!up.ok) return fail(up.status === 404 ? 404 : 502, `${new URL(upstream).host} answered ${up.status} for ${upstream}`);
  const size = +(up.headers.get("content-length") ?? 0);
  if (size > maxBytes) {
    up.body?.cancel();
    return fail(413, `${(size / 1048576).toFixed(0)} MB is more than this proxy forwards (${maxBytes / 1048576} MB).`);
  }
  const headers = { ...cors, "cache-control": `public, max-age=${immutable ? 86400 : 300}` };
  for (const h of PASS) if (up.headers.has(h)) headers[h] = up.headers.get(h);
  // The body streams through: nothing is held in memory. GitHub's archives
  // often come without a length, so the cap is also counted as they pass.
  let sent = 0;
  const capped = up.body?.pipeThrough(new TransformStream({
    transform(chunk, ctl) {
      if ((sent += chunk.byteLength) > maxBytes) ctl.error(new Error(`more than ${maxBytes >> 20} MB`));
      else ctl.enqueue(chunk);
    },
  }));
  return new Response(request.method === "HEAD" ? null : capped, { status: up.status, headers });
}
