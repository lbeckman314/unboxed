// Boot every tool on the Unboxed shelf in a headless browser and check its demo.
//
//   node scripts/unboxed/smoke.mjs                 every entry in catalog.js
//   node scripts/unboxed/smoke.mjs jq sd htop      just these
//   node scripts/unboxed/smoke.mjs unkernel.sh     a repo's .unkernel.sh (simulated)
//   node scripts/unboxed/smoke.mjs archive         a repo fetched as one archive (simulated)
//   node scripts/unboxed/smoke.mjs rules-python    a repo set up by the standard rules (also rules-node)
//
// Serves public/ itself (with HTTP Range, which the distro image needs), opens
// /unboxed/?app=<id> (which starts the entry) and waits for its `check` text in
// the terminal. Exits non-zero if any entry fails. Needs Playwright with
// Chromium (npm i --no-save playwright && npx playwright install chromium).
// Set CONCURRENCY to run more entries at once (default 3).

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = fileURLToPath(new URL("../../public/", import.meta.url));
const { CATALOG } = await import(pathToFileURL(join(root, "unboxed/play/catalog.js")).href);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let path = normalize(join(root, decodeURIComponent(url.pathname)));
  if (!path.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (path.endsWith("/")) path += "index.html";
  let st;
  try { st = statSync(path); } catch { res.writeHead(404); return res.end(); }
  const headers = { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "accept-ranges": "bytes" };
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  if (m) {
    const start = +m[1], end = m[2] ? +m[2] : st.size - 1;
    res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
    return createReadStream(path, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, "content-length": st.size });
  createReadStream(path).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/unboxed/`;

// Besides the shelf: simulated repos, served by intercepting the GitHub API,
// jsDelivr and the release proxy, since no real repo should have to exist for
// this.
const SHA = "0123456789abcdef0123456789abcdef01234567";
const cors = { "access-control-allow-origin": "*" };
// A gzipped tarball of files the way GitHub's codeload serves one: pax format,
// everything under a top folder, bin/* executable.
function tarball(owner, name, files) {
  const dir = mkdtempSync(join(tmpdir(), "unboxed-archive-"));
  const top = `${owner}-${name}-0123456`;
  for (const [path, body] of Object.entries(files)) {
    const f = join(dir, top, path);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, body, { mode: path.startsWith("bin/") ? 0o755 : 0o644 });
  }
  execFileSync("tar", ["--format=pax", "-czf", join(dir, "a.tgz"), "-C", dir, top]);
  const out = readFileSync(join(dir, "a.tgz"));
  rmSync(dir, { recursive: true, force: true });
  return out;
}

// files: { path: body }; release: { tag, assets: [{ name, body }] } (optional);
// archiveOnly: answer only the release proxy's /archive/ (and the .unkernel.sh
// check), so a test fails unless the page takes the one-download path.
async function fakeRepo(page, owner, name, files, release, { archiveOnly = false } = {}) {
  await page.route(`**/releases/archive/${owner}/${name}/**`, (r) =>
    r.fulfill({ body: tarball(owner, name, files), headers: { ...cors, "content-type": "application/x-gzip" } }));
  if (archiveOnly) {
    await page.route("https://api.github.com/**", (r) => r.fulfill({ status: 404, headers: cors }));
    await page.route(`https://cdn.jsdelivr.net/gh/${owner}/${name}@**`, (r) => r.fulfill({ status: 404, headers: cors }));
    // Single files only for the page's checks (.unkernel.sh, pyproject.toml...).
    await page.route(`https://raw.githubusercontent.com/${owner}/${name}/**`, (r) => {
      const path = decodeURIComponent(new URL(r.request().url()).pathname.split("/").slice(4).join("/"));
      return files[path] !== undefined ? r.fulfill({ body: files[path], headers: cors }) : r.fulfill({ status: 404, headers: cors });
    });
    return;
  }
  await page.route("https://api.github.com/**", (r) => {
    const u = new URL(r.request().url()).pathname;
    const json = (o) => r.fulfill({ contentType: "application/json", headers: cors, body: JSON.stringify(o) });
    if (u === `/repos/${owner}/${name}`) return json({ default_branch: "main" });
    if (u.startsWith(`/repos/${owner}/${name}/commits/`)) return json({ sha: SHA });
    if (u.startsWith(`/repos/${owner}/${name}/git/trees/`)) {
      return json({ truncated: false, tree: Object.entries(files).map(([path, body]) =>
        ({ path, type: "blob", mode: path.startsWith("bin/") ? "100755" : "100644", size: body.length })) });
    }
    if (u === `/repos/${owner}/${name}/releases/latest` && release) {
      return json({ tag_name: release.tag, assets: release.assets.map((a) => ({
        name: a.name, size: a.body.length,
        digest: `sha256:${createHash("sha256").update(a.body).digest("hex")}`,
        browser_download_url: `https://github.com/${owner}/${name}/releases/download/${release.tag}/${a.name}`,
      })) });
    }
    return r.fulfill({ status: 404, headers: cors });
  });
  const serve = (r, path) => files[path] ? r.fulfill({ body: files[path], headers: cors }) : r.fulfill({ status: 404, headers: cors });
  await page.route(`https://cdn.jsdelivr.net/gh/${owner}/${name}@**`, (r) =>
    serve(r, decodeURIComponent(new URL(r.request().url()).pathname.replace(/^[^@]*@[^/]*\//, ""))));
  // The page asks raw.githubusercontent.com whether there is a .unkernel.sh before downloading anything.
  await page.route(`https://raw.githubusercontent.com/${owner}/${name}/**`, (r) =>
    serve(r, decodeURIComponent(new URL(r.request().url()).pathname.split("/").slice(4).join("/"))));
  // The page reaches the release proxy at /releases/ on localhost (serve.mjs has it; this server doesn't).
  await page.route(`**/releases/${owner}/${name}/releases/download/**`, (r) => {
    const asset = release?.assets.find((a) => r.request().url().endsWith(`/${a.name}`));
    return asset ? r.fulfill({ body: asset.body, headers: cors }) : r.fulfill({ status: 404, headers: cors });
  });
}

// A repo whose .unkernel.sh installs jq from the hosted mirror, a prebuilt
// binary with unboxed-get (after checking it refuses an unknown name), and
// runs a file that needs its executable bit.
const FAKE = {
  ".unkernel.sh": `#!/bin/sh\nsudo apk add -q jq\nprintf '{"greeting":"hello from .unkernel.sh"}' | jq -r .greeting\nunboxed-get nope 2>&1 | grep -q "not in the mirror" && sudo unboxed-get duf >/dev/null && duf --version && ./bin/hello\n`,
  "bin/hello": `#!/bin/sh\necho "bin/hello ran"\n`,
  "README.md": "# hello\n",
};
const UNKERNEL_SH = {
  id: "unkernel.sh", path: "?repo=demo/hello", check: "bin/hello ran",
  routes: (page) => fakeRepo(page, "demo", "hello", FAKE),
};

// A repo whose latest release has a linux-arm64 build (the mirror's static duf,
// published raw), which its .unkernel.sh installs with unboxed-release. The
// other assets are the ones the picker has to pass over.
const RELEASE = {
  id: "release", path: "?repo=demo/duf", check: "release binary ran",
  routes: (page) => {
    const duf = readFileSync(join(root, "unboxed/play/apk/bin/duf"));
    return fakeRepo(page, "demo", "duf", {
      ".unkernel.sh": `#!/bin/sh\nsudo unboxed-release && duf --version >/dev/null && echo "release binary ran"\n`,
    }, { tag: "v1.0.0", assets: [
      { name: "duf-linux-amd64", body: "not this one" },
      { name: "duf-linux-arm64.deb", body: "nor this" },
      { name: "duf-linux-arm64.sha256", body: "nor this" },
      { name: "duf-linux-arm64", body: duf },
    ] });
  },
};

// The same repo without a .unkernel.sh: its small release binary installs on
// its own, the source isn't downloaded, and unboxed-clone fetches it on request.
const RELEASE_AUTO = {
  id: "release-auto", path: "?repo=demo/duf", check: "1 files in /home/user/duf",
  type: { after: "Try it: duf --help", text: "unboxed-clone\n" },
  routes: (page) => fakeRepo(page, "demo", "duf", { "README.md": "# duf\n" }, { tag: "v1.0.0", assets: [
    { name: "duf-linux-arm64", body: readFileSync(join(root, "unboxed/play/apk/bin/duf")) },
  ] }),
};

// A repo that arrives as one archive: a path longer than tar's 100-character
// name field (pax records it), an executable, and a .unkernel.sh that reads both.
const LONG = "docs/a-folder-name-long-enough/to-need-a-pax-header-in-the-archive/because-ustar-names-stop-at-100/deep.txt";
const ARCHIVE = {
  id: "archive", path: "?repo=demo/big", check: "deep file ok, bin/run ran",
  routes: (page) => fakeRepo(page, "demo", "big", {
    ".unkernel.sh": `#!/bin/sh\ngrep -q deep ${LONG} && printf 'deep file ok, ' && ./bin/run\n`,
    [LONG]: "deep\n",
    "bin/run": "#!/bin/sh\necho bin/run ran\n",
  }, undefined, { archiveOnly: true }),
};

// Repos with no .unkernel.sh, set up by the standard rules (rules.js): the
// runtime installs from the mirror, and the suggested command runs the project.
const RULES_PYTHON = {
  id: "rules-python", path: "?repo=demo/pyhello", check: "hello from python ['--help']",
  type: { after: "Try: PYTHONPATH=src python3 -m hello --help", text: "PYTHONPATH=src python3 -m hello --help\n" },
  routes: (page) => fakeRepo(page, "demo", "pyhello", {
    "pyproject.toml": `[project]\nname = "hello"\n[project.scripts]\nhello = "hello.cli:main"\n`,
    "src/hello/__init__.py": "",
    "src/hello/__main__.py": "import sys\nprint('hello from python', sys.argv[1:])\n",
  }, undefined, { archiveOnly: true }),
};
const RULES_NODE = {
  id: "rules-node", path: "?repo=demo/nodehello", check: "hello from node --help",
  type: { after: "Try: node bin/hi.js --help", text: "node bin/hi.js --help\n" },
  routes: (page) => fakeRepo(page, "demo", "nodehello", {
    "package.json": JSON.stringify({ name: "hi", bin: { hi: "./bin/hi.js" } }),
    "bin/hi.js": "console.log('hello from node', process.argv.slice(2).join(' '))\n",
  }, undefined, { archiveOnly: true }),
};

// The page with nothing picked: it boots a plain shell, zsh with Oh My Zsh
// (robbyrussell's prompt is the check).
const SHELL = { id: "shell", path: "", check: "➜" };

const wanted = process.argv.slice(2);
const ALL = [SHELL, ...CATALOG, UNKERNEL_SH, RELEASE, RELEASE_AUTO, ARCHIVE, RULES_PYTHON, RULES_NODE];
const entries = wanted.length ? ALL.filter((a) => wanted.includes(a.id)) : ALL;
if (wanted.length && entries.length !== wanted.length) {
  console.error(`Unknown ids: ${wanted.filter((w) => !ALL.some((a) => a.id === w)).join(", ")}`);
  process.exit(2);
}

// The page echoes each demo's command and tip before running it, so a
// check made of their text would pass before the demo does anything.
const echoes = entries.filter((a) => a.check && a.run && `${a.tip ?? ""} $ ${a.run}`.includes(a.check));
if (echoes.length) {
  for (const a of echoes) console.error(`${a.id}: check ${JSON.stringify(a.check)} is part of its own command or tip; pick text only the demo's output shows`);
  process.exit(2);
}

const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1,localhost" } : undefined;
const browser = await chromium.launch({ proxy });

async function run(app) {
  const t0 = Date.now();
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const screen = () => page.evaluate(() =>
    [...document.querySelectorAll(".xterm-rows > div")].map((d) => d.textContent.trimEnd()).join("\n"));
  try {
    await app.routes?.(page);
    await page.goto(base + (app.path ?? `?app=${encodeURIComponent(app.id)}`)); // starts it
    await page.waitForFunction(() => {
      const s = document.querySelector("#status");
      return s.classList.contains("error") || /^Running|exited/.test(s.textContent);
    }, null, { timeout: 180_000 });
    const status = await page.textContent("#status");
    if (!/^Running/.test(status)) throw new Error(`status: ${status}`);
    if (app.type) { // type into the terminal once some text shows
      await page.waitForFunction((want) => [...document.querySelectorAll(".xterm-rows > div")]
        .some((d) => d.textContent.includes(want)), app.type.after, { timeout: 90_000 })
        .catch(() => { throw new Error(`never showed ${JSON.stringify(app.type.after)}`); });
      await page.click("#term");
      await page.keyboard.type(app.type.text);
    }
    if (app.check) {
      await page.waitForFunction((want) => [...document.querySelectorAll(".xterm-rows > div")]
        .some((d) => d.textContent.includes(want)), app.check, { timeout: 90_000 })
        .catch(() => { throw new Error(`never showed ${JSON.stringify(app.check)}`); });
    } else {
      await page.waitForTimeout(8000);
    }
    const text = await screen();
    const bad = text.split("\n").find((l) => /not found|ERROR:|Traceback|command not found/.test(l));
    if (bad) throw new Error(`terminal: ${bad.trim()}`);
    if (errors.length) throw new Error(`page error: ${errors[0]}`);
    return { app, ok: true, secs: (Date.now() - t0) / 1000 };
  } catch (err) {
    const text = await screen().catch(() => "");
    return { app, ok: false, secs: (Date.now() - t0) / 1000, why: err.message.split("\n")[0], tail: text.trim().split("\n").slice(-8).join("\n") };
  } finally {
    await page.close();
  }
}

const results = [];
const queue = [...entries];
const workers = Array.from({ length: Math.min(+process.env.CONCURRENCY || 3, queue.length) }, async () => {
  while (queue.length) {
    const r = await run(queue.shift());
    results.push(r);
    console.log(`${r.ok ? "ok  " : "FAIL"} ${r.app.id.padEnd(16)} ${r.secs.toFixed(1).padStart(6)} s${r.ok ? "" : `  ${r.why}`}`);
    if (!r.ok && r.tail) console.log(r.tail.replace(/^/gm, "       | "));
  }
});
await Promise.all(workers);
await browser.close();
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
