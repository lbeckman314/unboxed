// The live terminal on the Unboxed page: the shelf, any public repo, embed
// mode (?embed=1). Linux boots on load, into a plain shell, or straight into
// the tool (?app=) or repo (?repo=) a link names; embedded, it waits for a click.
import { CATALOG } from "./play/catalog.js";
import { planFor, filesOf, MARKERS } from "./rules.js";

// The kernel, the distro image and the packages must all match: unkernel
// 0.2.0-261127 boots Alpine 3.24.
const UNKERNEL = "https://cdn.jsdelivr.net/npm/unkernel@0.2.0-261127-3b71fa5/dist/web.mjs";
// The image and the package mirror live in play/ (scripts/unboxed/fetch.sh puts them there).
const DISTRO = new URL("play/alpine.erofs", import.meta.url).href;
// The guest reaches the hosted packages as http://pkgs.local/, which the page
// answers with fetch() (same origin, so no CORS and no proxy needed).
const PKG_HOST = "pkgs.local";
const PKG_BASE = new URL("play/apk/", import.meta.url).href;
const ALPINE = "v3.24";

const LIMITS = { files: 3000, bytes: 64 << 20, file: 16 << 20 };

// Everyone lands in zsh with Oh My Zsh (Alpine's zsh and oh-my-zsh packages,
// from the mirror). A tool's demo or a repo's .unkernel.sh still runs in sh.
const ZSHRC = `export ZSH=/usr/share/oh-my-zsh
ZSH_THEME=robbyrussell
DISABLE_AUTO_UPDATE=true
ZSH_DISABLE_COMPFIX=true
zstyle ':omz:update' mode disabled
plugins=(git)
source $ZSH/oh-my-zsh.sh
`;

// Installed in the guest as /usr/local/bin/unboxed-get: prebuilt binaries
// (tools Alpine doesn't package) from the page's mirror, each checked against
// the mirror's SHA256SUMS. `sudo unboxed-get glow`, or `unboxed-get -o FILE NAME`
// to save a data file somewhere instead. scripts/unboxed/binaries.lock lists them.
const UNBOXED_GET = `#!/bin/sh
set -e
base=http://${"pkgs.local"}/bin
dest=
if [ "$1" = -o ]; then dest=$2; shift 2; fi
[ $# -gt 0 ] || { echo "usage: unboxed-get [-o FILE] NAME..." >&2; exit 2; }
sums=$(mktemp)
wget -q -O "$sums" "$base/SHA256SUMS"
for name; do
  sum=$(awk -v n="$name" '$2 == n { print $1 }' "$sums")
  [ -n "$sum" ] || { echo "unboxed-get: $name is not in the mirror" >&2; exit 1; }
  tmp=$(mktemp)
  wget -q -O "$tmp" "$base/$name"
  echo "$sum  $tmp" | sha256sum -c -s - || { echo "unboxed-get: checksum mismatch for $name" >&2; exit 1; }
  if [ -n "$dest" ]; then mv "$tmp" "$dest"; else chmod 755 "$tmp"; mv "$tmp" "/usr/local/bin/$name"; fi
  echo "installed $name"
done
rm -f "$sums"
`;

// Installed in the guest as /usr/local/sbin/apk, ahead of the real one on
// every PATH (sudo's too). `apk add NAME...` for packages the mirror carries
// installs them straight from their files, listed with their dependencies in
// the mirror's closures.txt (scripts/unboxed/resolve.py --closures). Reading
// Alpine's 20,000-package index takes the emulated CPU about 4 s; this skips
// it. The files are still Alpine's, signed, and apk checks them. Anything else
// (other packages, versions, options, del, search...) goes to the real apk.
const APK_WRAPPER = `#!/bin/sh
real=/sbin/apk
[ "$1" = add ] && [ "$(id -u)" = 0 ] || exec "$real" "$@"
shift
names= opts=
for a; do
  case "$a" in
    -q|--quiet|-v|--verbose|--no-progress|--progress|--no-cache) opts="$opts $a" ;;
    -*|*/*|*=*|*'<'*|*'>'*|*'~'*) exec "$real" add "$@" ;;
    *) names="$names $a" ;;
  esac
done
[ -n "$names" ] || exec "$real" add "$@"
list=/run/unboxed/closures.txt
if [ ! -s "$list" ]; then
  mkdir -p /run/unboxed
  wget -q -O "$list.part" http://${"pkgs.local"}/${"v3.24"}/closures.txt && mv "$list.part" "$list" || exec "$real" add "$@"
fi
have=" $(awk '/^P:/ { p = substr($0, 3) } /^V:/ { printf "%s-%s.apk ", p, substr($0, 3) }' /lib/apk/db/installed) "
files=
for n in $names; do
  line=$(grep "^$n " "$list") || exec "$real" add "$@"
  for f in \${line#* * }; do
    case "$have" in *" \${f##*/} "*) ;; *) files="$files $f" ;; esac
  done
done
world=$(cat /etc/apk/world)
if [ -n "$files" ]; then
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  for f in $(printf '%s\\n' $files | sort -u); do echo "http://${"pkgs.local"}/${"v3.24"}/$f"; done > "$dir/urls"
  (cd "$dir" && xargs wget -q < urls) || exec "$real" add "$@"
  # --force-broken-world: an earlier failed install can leave a name in world
  # that only Alpine's index knows; that mustn't block these files.
  "$real" add $opts --repositories-file /dev/null --force-broken-world "$dir"/*.apk || exit
fi
# apk records file installs pinned, dependencies too; keep its world as
# "apk add NAME" would leave it: what was asked for, by name.
{ printf '%s\\n' "$world"; printf '%s\\n' $names; } | grep -v '^$' | sort -u > /etc/apk/world
`;

// A repository's own linux-arm64 release binary. GitHub's release downloads
// send no CORS headers, so the guest's http://releases.local/ goes through a
// small proxy that adds them (worker/: a Cloudflare Worker). On localhost,
// serve.mjs runs the same code at /releases/; ?releases=URL picks another.
// Without one, repos get no release binaries.
// The deployed Worker: set this to its URL after `npx wrangler deploy` in worker/.
const RELEASES_DEPLOYED = "https://unboxed-releases.lbeckman314.workers.dev";
const REL_HOST = "releases.local";
// The guest's internet: Unboxed's Wisp relay (wisp/, on the droplet), which
// allows a short list of hosts. Set this to its wss:// URL once it's running.
// The Options field (or ?wisp=URL) picks another relay; "off" turns it off.
const WISP_DEPLOYED = "";
const wispUrl = () => {
  const typed = $("wisp").value.trim();
  return typed === "off" ? "" : typed || WISP_DEPLOYED;
};
// A repo with no .unkernel.sh installs its release binary on its own when it's
// at most this big; a bigger one waits for someone to run unboxed-release.
const AUTO_RELEASE_BYTES = 20 << 20;
const RELEASES = (new URLSearchParams(location.search).get("releases")
  ?? (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) ? new URL("/releases/", location.origin).href : RELEASES_DEPLOYED)
).trim().replace(/\/+$/, "");

// Installed in the guest as /usr/local/bin/unboxed-release. The page picks the
// asset and writes /etc/unboxed/release; nothing downloads until someone runs
// it (or the repo's .unkernel.sh does), since release binaries can be large.
const UNBOXED_RELEASE = `#!/bin/sh
set -e
conf=/etc/unboxed/release
[ -f "$conf" ] || { echo "unboxed-release: no linux-arm64 release binary was found for this repository" >&2; exit 1; }
. "$conf"
[ "$(id -u)" = 0 ] || exec sudo "$0" "$@"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "Downloading $ASSET ($TAG, $SIZE_MB MB)"
wget -O "$work/$ASSET" "$URL"
if [ -n "$SHA256" ]; then
  echo "$SHA256  $work/$ASSET" | sha256sum -c -s - || { echo "unboxed-release: checksum mismatch for $ASSET" >&2; exit 1; }
else
  echo "unboxed-release: the release publishes no checksum for $ASSET, so it is not verified" >&2
fi
mkdir "$work/x"
cd "$work/x"
case "$ASSET" in
  *.tar.gz|*.tgz) tar xzf "../$ASSET" ;;
  *.tar.xz|*.txz) tar xJf "../$ASSET" ;;
  *.tar.bz2|*.tbz|*.tbz2) tar xjf "../$ASSET" ;;
  *.tar) tar xf "../$ASSET" ;;
  *.zip) unzip -q "../$ASSET" ;;
  *.gz) gunzip -c "../$ASSET" > "$NAME" ;;
  *) mv "../$ASSET" "$NAME" ;;
esac
rm -f "../$ASSET"
found= glibc=
for f in $(find . -type f); do
  [ "$(head -c 4 "$f" | tail -c 3)" = ELF ] || continue
  if grep -q ld-linux-aarch64 "$f"; then glibc=1; fi
  chmod 755 "$f"
  mv "$f" "/usr/local/bin/$(basename "$f")"
  found="$found $(basename "$f")"
done
[ -n "$found" ] || { echo "unboxed-release: no program found in $ASSET" >&2; exit 1; }
if [ -n "$glibc" ]; then apk add -q gcompat; fi
printf '%s\\n' $found > /etc/unboxed/installed
echo "installed$found"
`;

// Installed in the guest as /usr/local/bin/unboxed-clone. A repo opened for its
// release binary isn't downloaded; this copies its files in when someone wants
// them, from http://repo.local/repo.tar, which the page builds on request.
const REPO_HOST = "repo.local";
const UNBOXED_CLONE = `#!/bin/sh
set -e
. /etc/unboxed/repo 2>/dev/null || { echo "unboxed-clone: no repository is open here" >&2; exit 1; }
dest=\${1:-$HOME/$NAME}
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
echo "Fetching $OWNER/$NAME"
wget -q -O "$tmp" http://${"repo.local"}/repo.tar || { echo "unboxed-clone: could not fetch $OWNER/$NAME" >&2; exit 1; }
mkdir -p "$dest"
tar xf "$tmp" -C "$dest"
echo "$(find "$dest" -type f | wc -l) files in $dest"
`;

// eget-style: the linux arm64 asset, preferring static or musl builds and
// tarballs; packages, signatures and checksum files never match.
function pickAsset(assets) {
  const best = assets
    .filter((a) => /linux/i.test(a.name) && /(?:^|[^a-z0-9])(arm64|aarch64|armv8)(?:[^a-z0-9]|$)/i.test(a.name))
    .filter((a) => /\.(tar\.gz|tgz|tar\.xz|txz|tar\.bz2|tbz2?|tar|zip|gz)$/i.test(a.name) || !/\.[a-z][a-z0-9]{0,7}$/i.test(a.name))
    .filter((a) => !/sha\d+|checksum|sbom|\.sig$|\.pem$/i.test(a.name))
    .map((a) => ({ a, score: 4 * /musl/i.test(a.name) + 3 * /static/i.test(a.name) - /gnu|glibc/i.test(a.name) + /\.(tar\.gz|tgz)$/i.test(a.name) }))
    .sort((x, y) => y.score - x.score || x.a.size - y.a.size)[0];
  return best?.a;
}

// The asset's SHA-256: GitHub's own digest, else the release's checksum file.
async function assetSha256(asset, assets) {
  const digest = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "");
  if (digest) return digest[1];
  const file = assets.find((a) => a.name === `${asset.name}.sha256`) ?? assets.find((a) => /(checksums?|sha256sums?)(\.txt)?$/i.test(a.name));
  if (!file) return "";
  try {
    const res = await fetch(RELEASES + new URL(file.browser_download_url).pathname);
    if (!res.ok) return "";
    for (const line of (await res.text()).split("\n")) {
      const m = /^([0-9a-f]{64})(?:\s+\*?(\S+))?\s*$/i.exec(line.trim());
      if (m && (!m[2] || m[2].split("/").pop() === asset.name)) return m[1].toLowerCase();
    }
  } catch {}
  return "";
}

async function findRelease({ owner, name }) {
  if (!RELEASES) return null;
  try {
    const rel = await cached(`release:${owner}/${name}`, 10, () => getJson(`https://api.github.com/repos/${owner}/${name}/releases/latest`));
    const asset = pickAsset(rel.assets ?? []);
    if (!asset) return null;
    const url = new URL(asset.browser_download_url);
    if (url.host !== "github.com") return null;
    return {
      name, tag: rel.tag_name, asset: asset.name, size: asset.size,
      sha256: await assetSha256(asset, rel.assets), url: `http://${REL_HOST}${url.pathname}`,
    };
  } catch (err) {
    console.warn("No release binary:", err.message);
    return null;
  }
}

const $ = (id) => document.getElementById(id);
const EMBED = new URLSearchParams(location.search).get("embed") === "1";
if (EMBED) {
  document.documentElement.classList.add("embed");
  const full = new URL(location.href);
  full.searchParams.delete("embed");
  $("embed-open").href = full.href;
}
const status = (msg, isError = false) => {
  $("status").textContent = msg;
  $("status").classList.toggle("error", isError);
};
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

let machine = null; // the running machine: { vm, wisp, pty, disposers } (see bootMachine)
let busy = false;

// Typing goes through here so the key bar's sticky Ctrl and Alt can change the
// next key: Ctrl then b is tmux's prefix (^B), Alt then x is Esc x.
const mods = { ctrl: false, alt: false };
function send(d) {
  if (!machine?.pty) return;
  if (mods.ctrl && d.length === 1 && /[@-_a-z]/i.test(d)) d = String.fromCharCode(d.toUpperCase().charCodeAt(0) & 31);
  if (mods.alt) d = `\x1b${d}`;
  if (mods.ctrl || mods.alt) setMod("ctrl", false), setMod("alt", false);
  machine.pty.write(d);
}
function setMod(name, on) {
  mods[name] = on;
  document.querySelector(`[data-mod="${name}"]`).setAttribute("aria-pressed", String(on));
}
for (const b of document.querySelectorAll("#keys button")) {
  // pointerdown + preventDefault keeps focus (and the phone's keyboard) on the terminal
  b.addEventListener("pointerdown", (e) => e.preventDefault());
  b.addEventListener("click", () => {
    if (b.dataset.mod) setMod(b.dataset.mod, !mods[b.dataset.mod]);
    else send(JSON.parse(`"${b.dataset.seq.replace(/\\x/g, "\\u00")}"`));
    term.focus();
  });
}

const term = new Terminal({
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontSize: 14, cursorBlink: true,
  theme: { background: getComputedStyle(document.documentElement).getPropertyValue("--term").trim() || "#1e1e2e" },
});
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.open($("term"));
fit.fit();
// The terminal reads keys from a hidden text field; a phone's keyboard would
// otherwise capitalize and autocorrect what goes into it.
for (const [k, v] of Object.entries({ autocapitalize: "off", autocorrect: "off", autocomplete: "off", spellcheck: "false", enterkeyhint: "send" })) {
  term.textarea?.setAttribute(k, v);
}
const TOUCH = matchMedia("(pointer: coarse)").matches;

// ---- Terminal size, text size and keys -------------------------------------

const root = document.documentElement;
// The guest's terminal follows the box, whatever resized it: the window, full
// screen, the key bar, a phone's keyboard, or the text size.
const refit = () => {
  try { fit.fit(); } catch { return; }
  machine?.pty?.resize(term.cols, term.rows);
};
new ResizeObserver(() => requestAnimationFrame(refit)).observe($("term-box"));

const FONT_KEY = "unboxed-font-size";
function setFont(n) {
  n = Math.min(24, Math.max(9, Math.round(n)));
  term.options.fontSize = n;
  try { localStorage.setItem(FONT_KEY, n); } catch {}
  refit();
}
let savedFont = 0;
try { savedFont = +localStorage.getItem(FONT_KEY); } catch {}
setFont(savedFont || (matchMedia("(max-width: 560px)").matches ? 12 : 14));
for (const b of document.querySelectorAll("[data-font]")) {
  b.addEventListener("pointerdown", (e) => e.preventDefault());
  b.addEventListener("click", () => setFont(term.options.fontSize + +b.dataset.font));
}

// On-screen keys: on by default on touch screens, a toggle anywhere.
function showKeys(on) {
  root.classList.toggle("show-keys", on);
  $("keys-toggle").setAttribute("aria-pressed", String(on));
}
showKeys(matchMedia("(pointer: coarse)").matches);
$("keys-toggle").addEventListener("click", () => { showKeys(!root.classList.contains("show-keys")); term.focus(); });

// Expanded: the terminal takes the whole hero section (the headline steps
// aside), sized to fill the first screen under the top bar.
const topbar = document.querySelector(".topbar");
const measureTopbar = () => root.style.setProperty("--topbar-h", `${topbar?.offsetHeight ?? 0}px`);
window.addEventListener("resize", measureTopbar);
function setFull(on) {
  root.classList.toggle("term-full", on);
  const label = on ? "Shrink the terminal" : "Expand the terminal";
  $("full").setAttribute("aria-pressed", String(on));
  $("full").setAttribute("aria-label", label);
  $("full").title = label;
  measureTopbar();
  if (on) window.scrollTo({ top: 0 }); // the hero sits right under the top bar
  refit();
  term.focus();
}
$("full").addEventListener("click", () => setFull(!root.classList.contains("term-full")));

// Browser fullscreen (⤢), where the browser offers it for page elements
// (iPhones don't; ⛶ covers them). Esc leaves it too.
if (document.fullscreenEnabled && !EMBED) $("fs").hidden = false;
$("fs").addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await $("run").requestFullscreen({ navigationUI: "hide" });
  } catch (err) { status(`Fullscreen isn't available here: ${err.message}`, true); }
});
document.addEventListener("fullscreenchange", () => {
  const on = document.fullscreenElement === $("run");
  $("fs").setAttribute("aria-pressed", String(on));
  $("fs").setAttribute("aria-label", on ? "Leave fullscreen" : "Fullscreen");
  $("fs").title = on ? "Leave fullscreen (Esc)" : "Fullscreen";
  requestAnimationFrame(refit);
  term.focus();
});

// The terminal's height: drag the grip under it, or focus it and use the
// arrow keys (Home and End for the smallest and largest). Double-click goes
// back to the default. Remembered in this browser.
const TERM_H = "unboxed-term-height";
const termMin = 200, termMax = () => Math.max(termMin, Math.round(innerHeight * 0.9));
function setTermHeight(px, save = true) {
  const grip = $("grip");
  if (px == null) {
    root.style.removeProperty("--term-h");
    if (save) try { localStorage.removeItem(TERM_H); } catch {}
  } else {
    px = Math.round(Math.min(termMax(), Math.max(termMin, px)));
    root.style.setProperty("--term-h", `${px}px`);
    if (save) try { localStorage.setItem(TERM_H, px); } catch {}
  }
  const now = $("term").getBoundingClientRect().height;
  grip.setAttribute("aria-valuemin", termMin);
  grip.setAttribute("aria-valuemax", termMax());
  grip.setAttribute("aria-valuenow", Math.round(now));
  refit();
}
{
  const grip = $("grip");
  let startY = 0, startH = 0;
  grip.addEventListener("pointerdown", (e) => {
    startY = e.clientY;
    startH = $("term").getBoundingClientRect().height;
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("dragging");
    e.preventDefault();
  });
  grip.addEventListener("pointermove", (e) => {
    if (grip.hasPointerCapture(e.pointerId)) setTermHeight(startH + e.clientY - startY);
  });
  const end = (e) => { if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId); grip.classList.remove("dragging"); };
  grip.addEventListener("pointerup", end);
  grip.addEventListener("pointercancel", end);
  grip.addEventListener("dblclick", () => setTermHeight(null));
  grip.addEventListener("keydown", (e) => {
    const h = $("term").getBoundingClientRect().height;
    const next = { ArrowUp: h - 32, ArrowDown: h + 32, Home: termMin, End: termMax() }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setTermHeight(next);
  });
  setTermHeight(null, false); // fills in its aria values
  try { const h = +localStorage.getItem(TERM_H); if (h) setTermHeight(h, false); } catch {}
}

// ---- Typing on a phone -----------------------------------------------------
// A native command line under the terminal (on touch screens, or with Keys on):
// the phone's own editing, paste and dictation, then Send. Suggested commands
// above it fill it in, to edit or send.

$("line").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!machine?.pty) return;
  const input = $("line-input");
  machine.pty.write(`${input.value}\r`);
  input.value = "";
  input.focus();
});

function setQuick(spec) {
  const cmds = [...(spec.quick ?? [])];
  for (const m of (spec.tip ?? "").matchAll(/Try(?: [a-z ]+)?: (.+?)(?:\.\s*$|$)/g)) cmds.push(m[1].trim());
  if (spec.run) cmds.push(spec.run);
  cmds.push("ls -la", "clear");
  const box = $("quick");
  box.replaceChildren(...[...new Set(cmds)].map((c) => {
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: c, title: `Put "${c}" on the command line` });
    b.addEventListener("click", () => {
      const input = $("line-input");
      input.value = c;
      input.focus();
      input.setSelectionRange(c.length, c.length);
    });
    return b;
  }));
}

// The visible part of the window, which shrinks when a phone's keyboard opens:
// the expanded terminal fits it, so the prompt stays above the keyboard.
if (window.visualViewport) {
  const vv = () => root.style.setProperty("--vvh", `${Math.round(visualViewport.height)}px`);
  visualViewport.addEventListener("resize", vv);
  vv();
}

// ---- Repository fetching -------------------------------------------------

function parseRepo(input) {
  const s = input.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com\/)?([\w.-]+)\/([\w.-]+)(?:\/tree\/([^?#]+))?$/);
  if (!m) throw new Error("Enter a repository as owner/repo or a github.com URL.");
  return { owner: m[1], name: m[2], ref: m[3] ? decodeURIComponent(m[3]) : "" };
}

// GitHub's API allows 60 requests an hour per network without a token. When
// it refuses, this says until when, so the error can too.
let apiLimitedUntil = 0;

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    if ((res.status === 403 || res.status === 429) && res.headers.get("x-ratelimit-remaining") === "0") {
      apiLimitedUntil = +res.headers.get("x-ratelimit-reset") * 1000 || Date.now() + 3600e3;
    }
    throw new Error(`${res.status} ${res.statusText} from ${new URL(url).host}`);
  }
  return res.json();
}

// Answers kept for a while in this tab, so opening the same repo again (or
// reloading) doesn't spend the API's hourly allowance.
async function cached(key, minutes, fn) {
  const k = `unboxed:${key}`;
  try {
    const hit = JSON.parse(sessionStorage.getItem(k));
    if (hit && Date.now() - hit.at < minutes * 60e3) return hit.value;
  } catch {}
  const value = await fn();
  try { sessionStorage.setItem(k, JSON.stringify({ at: Date.now(), value })); } catch {}
  return value;
}

// The file list, with executable bits. GitHub's API first (it knows file
// modes; two requests); jsDelivr's when the API refuses.
function listFiles(repo) {
  return cached(`files:${repo.owner}/${repo.name}@${repo.ref || "HEAD"}`, 10, () => listFilesNow(repo));
}

async function listFilesNow({ owner, name, ref }) {
  try {
    // HEAD is the default branch, so no separate request to look it up.
    const commit = await getJson(`https://api.github.com/repos/${owner}/${name}/commits/${encodeURIComponent(ref || "HEAD")}`);
    const sha = commit.sha;
    const tree = await getJson(`https://api.github.com/repos/${owner}/${name}/git/trees/${sha}?recursive=1`);
    if (tree.truncated) throw new Error("This repository is too large to open here.");
    const files = tree.tree
      .filter((e) => e.type === "blob" && e.mode !== "120000") // skip symlinks
      .map((e) => ({ path: e.path, size: e.size, exec: e.mode === "100755" }));
    return { sha, files };
  } catch (err) {
    if (/too large/.test(err.message)) throw err;
    console.warn("GitHub API failed, trying jsDelivr:", err);
  }
  // jsDelivr's HEAD is the default branch too, whatever it is called.
  const at = ref || "HEAD";
  try {
    const data = await getJson(`https://data.jsdelivr.com/v1/packages/gh/${owner}/${name}@${encodeURIComponent(at)}?structure=flat`);
    if (data.files?.length) {
      return { sha: at, files: data.files.map((f) => ({ path: f.name.replace(/^\//, ""), size: f.size, exec: null })) };
    }
  } catch (err) {
    console.warn(`jsDelivr ${at}:`, err);
  }
  if (apiLimitedUntil > Date.now()) {
    const when = new Date(apiLimitedUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    throw new Error(`GitHub's API allows 60 requests an hour from your network without signing in, and they're used up until ${when}; jsDelivr couldn't list ${owner}/${name}${ref ? ` at ${ref}` : ""} either. Try again after ${when}.`);
  }
  throw new Error(`Could not read ${owner}/${name}${ref ? ` at ${ref}` : ""}. Is it a public repository?`);
}

async function fetchFile({ owner, name }, sha, path) {
  const enc = path.split("/").map(encodeURIComponent).join("/");
  const urls = [
    `https://cdn.jsdelivr.net/gh/${owner}/${name}@${sha}/${enc}`,
    `https://raw.githubusercontent.com/${owner}/${name}/${sha}/${enc}`,
  ];
  let last;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      last = new Error(`${res.status} for ${path}`);
    } catch (err) { last = err; }
  }
  throw last;
}

// A whole repo as one download: GitHub's tarball of the commit, through the
// release proxy (codeload.github.com sends no CORS headers), unpacked here.
// One request instead of one per file, and no GitHub API calls: the archive
// carries the commit (its pax comment) and each file's mode.
async function downloadArchive({ owner, name, ref }) {
  const label = `${owner}/${name}`;
  status(`Downloading ${label}…`);
  const at = (ref || "HEAD").split("/").map(encodeURIComponent).join("/");
  const res = await fetch(`${RELEASES}/archive/${owner}/${name}/${at}`);
  if (!res.ok) throw new Error(`${res.status} for ${label}'s archive`);
  const reader = res.body.pipeThrough(new DecompressionStream("gzip")).getReader();
  const cap = LIMITS.bytes * 2; // the archive holds files the limits below then skip
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    size += value.length;
    if (size > cap) { reader.cancel(); throw new Error(`${label} is more than ${cap >> 20} MB unpacked`); }
    status(`Downloading ${label}: ${(size / 1048576).toFixed(1)} MB…`);
  }
  const tar = new Uint8Array(size);
  let at0 = 0;
  for (const p of parts) { tar.set(p, at0); at0 += p.length; }

  const dec = new TextDecoder();
  const str = (o, n) => dec.decode(tar.subarray(o, o + n)).replace(/\0.*$/s, "");
  const num = (o, n) => parseInt(str(o, n).trim() || "0", 8);
  const pax = (o, n) => {
    const out = {};
    let i = o;
    while (i < o + n) {
      const sp = tar.indexOf(0x20, i);
      const len = parseInt(dec.decode(tar.subarray(i, sp)), 10);
      if (!len) break;
      const rec = dec.decode(tar.subarray(sp + 1, i + len - 1));
      const eq = rec.indexOf("=");
      out[rec.slice(0, eq)] = rec.slice(eq + 1);
      i += len;
    }
    return out;
  };
  const tree = {}, execs = [];
  let sha = ref || "HEAD", count = 0, skipped = 0, total = 0, next = {};
  for (let o = 0; o + 512 <= tar.length;) {
    if (tar[o] === 0) break; // the two empty blocks at the end
    const type = String.fromCharCode(tar[o + 156] || 0x30);
    const len = num(o + 124, 12);
    const body = o + 512;
    const end = body + Math.ceil(len / 512) * 512;
    if (type === "g") {
      const g = pax(body, len);
      if (/^[0-9a-f]{40}$/.test(g.comment ?? "")) sha = g.comment;
    } else if (type === "x") {
      next = pax(body, len);
    } else {
      const prefix = str(o + 345, 155);
      const full = next.path ?? (prefix ? `${prefix}/${str(o, 100)}` : str(o, 100));
      next = {};
      const path = full.split("/").slice(1).join("/"); // drop the archive's top folder
      if (type === "0" && path) {
        if (len > LIMITS.file) skipped++;
        else {
          if (++count > LIMITS.files) throw new Error(`${label} has more files than Unboxed takes (${LIMITS.files}).`);
          if ((total += len) > LIMITS.bytes) throw new Error(`${label} is more than Unboxed takes (${LIMITS.bytes / 1048576} MB).`);
          const parts = path.split("/");
          let dir = tree;
          for (const q of parts.slice(0, -1)) dir = dir[q] ??= {};
          dir[parts.at(-1)] = tar.slice(body, body + len);
          if (num(o + 100, 8) & 0o111) execs.push(path);
        }
      }
    }
    o = end;
  }
  if (!count) throw new Error(`${label}'s archive has no files`);
  return { sha, tree, execs, count, skipped };
}

async function downloadRepo(repo, paths) {
  const label = `${repo.owner}/${repo.name}`;
  // Whole repos come as one archive when there's a proxy for it; a few paths
  // (or no proxy, or a failure) come file by file.
  if (RELEASES && !paths) {
    try { return await downloadArchive(repo); } catch (err) { console.warn("Archive download failed; fetching files one by one:", err); }
  }
  status(`Listing ${label}…`);
  const { sha, files } = await listFiles(repo);
  const inPaths = (p) => !paths || paths.some((x) => x.endsWith("/") ? p.startsWith(x) : p === x);
  const wanted = files.filter((f) => inPaths(f.path) && f.size <= LIMITS.file);
  const skipped = files.filter((f) => inPaths(f.path)).length - wanted.length;
  if (wanted.length > LIMITS.files) throw new Error(`${wanted.length} files is more than Unboxed takes (${LIMITS.files}).`);
  const total = wanted.reduce((n, f) => n + f.size, 0);
  if (total > LIMITS.bytes) throw new Error(`${(total / 1048576).toFixed(0)} MB is more than Unboxed takes (${LIMITS.bytes / 1048576} MB).`);

  const tree = {};
  const execs = [];
  let done = 0, i = 0;
  const worker = async () => {
    while (i < wanted.length) {
      const f = wanted[i++];
      const bytes = await fetchFile(repo, sha, f.path);
      if (f.exec ?? (bytes[0] === 0x23 && bytes[1] === 0x21)) execs.push(f.path); // mode, else "#!"
      const parts = f.path.split("/");
      let dir = tree;
      for (const p of parts.slice(0, -1)) dir = dir[p] ??= {};
      dir[parts.at(-1)] = bytes;
      status(`Downloading ${label}: ${++done} of ${wanted.length} files…`);
    }
  };
  await Promise.all(Array.from({ length: 24 }, worker));
  return { sha, tree, execs, count: wanted.length, skipped };
}

// Does the repo have this file? One plain request each, not a listing. When it
// can't tell, it says yes: the download that follows finds out for sure.
async function hasFile({ owner, name, ref }, file) {
  const at = (ref || "HEAD").split("/").map(encodeURIComponent).join("/");
  for (const url of [`https://raw.githubusercontent.com/${owner}/${name}/${at}/${file}`,
                     `https://cdn.jsdelivr.net/gh/${owner}/${name}@${at}/${file}`]) {
    try {
      const res = await fetch(url, { method: "HEAD" });
      if (res.ok) return true;
      if (res.status === 404) return false;
    } catch {}
  }
  return true;
}

// Should a repo's files come down, rather than only its release binary? Yes for
// a .unkernel.sh, and for a project that runs from its files (Python, Node.js,
// Ruby: rules.js's markers). A compiled project with a release uses the binary.
async function wantsFiles(repo) {
  const found = await Promise.all([".unkernel.sh", ...MARKERS].map((f) => hasFile(repo, f)));
  return found.some(Boolean);
}

// A ustar archive of a downloaded repo (directories, files, executable bits),
// for unboxed-clone.
function tarball(tree, execs) {
  const enc = new TextEncoder(), exec = new Set(execs), out = [];
  const field = (h, at, len, text) => h.set(enc.encode(text).slice(0, len), at);
  const oct = (n, len) => n.toString(8).padStart(len - 1, "0") + "\0";
  const add = (path, data, dir) => {
    let name = path, prefix = "";
    if (enc.encode(name).length > 100) {
      const cut = path.lastIndexOf("/", 155);
      if (cut < 0 || enc.encode(path.slice(cut + 1)).length > 100) return; // too long for ustar: skip it
      prefix = path.slice(0, cut); name = path.slice(cut + 1);
    }
    const h = new Uint8Array(512);
    field(h, 0, 100, name);
    field(h, 100, 8, oct(dir || exec.has(path) ? 0o755 : 0o644, 8));
    field(h, 108, 8, oct(0, 8)); field(h, 116, 8, oct(0, 8));
    field(h, 124, 12, oct(dir ? 0 : data.length, 12));
    field(h, 136, 12, oct(Math.floor(Date.now() / 1000), 12));
    field(h, 148, 8, "        ");
    h[156] = dir ? 0x35 : 0x30; // '5' directory, '0' file
    field(h, 257, 8, "ustar\x0000");
    field(h, 345, 155, prefix);
    field(h, 148, 8, oct(h.reduce((a, b) => a + b, 0), 7) + " ");
    out.push(h);
    if (!dir) out.push(data, new Uint8Array((512 - (data.length % 512)) % 512));
  };
  const walk = (node, at) => {
    for (const [k, v] of Object.entries(node)) {
      const path = at ? `${at}/${k}` : k;
      if (v instanceof Uint8Array) add(path, v, false);
      else { add(`${path}/`, null, true); walk(v, path); }
    }
  };
  walk(tree, "");
  out.push(new Uint8Array(1024));
  return new Blob(out);
}

// http://repo.local/repo.tar, for unboxed-clone: the files already downloaded,
// or a download now.
async function repoTar(repo, have, req) {
  if (new URL(req.url).pathname !== "/repo.tar") return new Response("Not found\n", { status: 404 });
  try {
    const f = have ?? await downloadRepo(repo);
    status(`Copied ${f.count} files of ${repo.owner}/${repo.name} into the machine.`);
    return new Response(tarball(f.tree, f.execs), { headers: { "content-type": "application/x-tar" } });
  } catch (err) {
    status(err.message, true);
    return new Response(`${err.message}\n`, { status: 502 });
  }
}

// http://pkgs.local/: the hosted mirror. It carries Alpine's whole (signed)
// index but only some of the packages, and apk doesn't fall back to another
// repository when one 404s. So a package the mirror lacks comes from Alpine's
// CDN through the proxy (worker/), and every Alpine package installs, network
// or not. apk checks each one against the signed index either way.
async function mirror(req) {
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && !req.headers.has("range") && prefetched.has(path)) {
    const body = await prefetched.get(path);
    if (body) return new Response(body.slice(0), { headers: { "content-type": "application/octet-stream" } });
  }
  const headers = {};
  for (const h of ["range", "if-range", "if-modified-since", "if-none-match"]) if (req.headers.has(h)) headers[h] = req.headers.get(h);
  const res = await fetch(PKG_BASE.replace(/\/+$/, "") + path, { method: req.method, headers });
  if (res.status === 404 && RELEASES && /\.apk$/.test(path) && path.startsWith(`/${ALPINE}/`)) {
    return fetch(`${RELEASES}/alpine${path}`, { method: req.method, headers });
  }
  return res;
}

// What each mirrored package needs (closures.txt), read once. While Linux
// boots, the page downloads the files a launch will install, and mirror()
// hands them to the guest from memory: the downloads overlap the boot instead
// of following it.
let closuresP = null;
const fileBytes = new Map(); // "main/aarch64/x.apk" -> its size, from the "#size" lines
const closures = () => closuresP ??= fetch(`${PKG_BASE}${ALPINE}/closures.txt`)
  .then((r) => (r.ok ? r.text() : ""))
  .then((t) => {
    const map = new Map();
    for (const l of t.split("\n")) {
      if (l.startsWith("#size ")) {
        const [, f, n] = l.split(" ");
        fileBytes.set(f, +n);
      } else if (l) {
        const [name, bytes, ...files] = l.split(" ");
        map.set(name, { bytes: +bytes, files });
      }
    }
    return map;
  })
  .catch(() => new Map());
const prefetched = new Map(); // "/v3.24/main/aarch64/x.apk" -> Promise<ArrayBuffer | null>
let prefetchedBytes = 0;
async function prefetch(names) {
  const map = await closures();
  for (const n of names) {
    for (const f of map.get(n)?.files ?? []) {
      const path = `/${ALPINE}/${f}`;
      if (prefetched.has(path) || prefetchedBytes > (96 << 20)) continue;
      prefetched.set(path, fetch(PKG_BASE.replace(/\/+$/, "") + path)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((b) => { prefetchedBytes += b?.byteLength ?? 0; return b; })
        .catch(() => null));
    }
  }
}

// ---- Booting ---------------------------------------------------------------


// ---- The machine -----------------------------------------------------------
// One machine per page. It boots once (on load, or for the first tool or repo),
// with the kernel compiled once per tab; every tool or repo after that runs in
// the same machine, in a fresh terminal, so picking one takes a second instead
// of a boot. Restart (or a different Wisp proxy) gives a fresh machine.

let kernelP = null;   // the compiled kernel, shared by every boot in this tab
let active = { repo: null, files: null }; // what http://repo.local/ serves
let mounts = 0;

// The kernel compiles while it streams in, and the CDN doesn't always say how
// big it is: unkernel.wasm in this release is 10.8 MB.
function linuxProgress(p) {
  const mb = (n) => (n / 1048576).toFixed(1);
  if (p.stage === "download" && p.what === "kernel" && !p.done) status(`Downloading Linux: ${mb(p.loaded)} of ${mb(p.total || 11328192)} MB…`);
}

async function bootMachine(sdkP, wisp) {
  status("Starting Linux…");
  const sdk = await sdkP;
  const support = await sdk.checkSupport();
  if (!support.ok) throw new Error(`This browser can't run unkernel: ${support.problems.join("; ")}`);
  kernelP ??= sdk.loadKernelModule(sdk.bundledKernelUrl, { what: "kernel", onProgress: linuxProgress })
    .catch((err) => { kernelP = null; throw err; });
  const kernel = await kernelP;
  status("Booting Linux…");
  const vm = await sdk.createKernel({
    kernel,
    distro: DISTRO,
    memoryMiB: 512,
    net: sdk.fetchRoutes(wisp ? sdk.wispBackend(wisp) : undefined, {
      [PKG_HOST]: mirror,
      ...(RELEASES ? { [REL_HOST]: RELEASES } : {}),
      [REPO_HOST]: (req) => (active.repo ? repoTar(active.repo, active.files, req) : new Response("No repository is open\n", { status: 404 })),
    }),
  });
  const m = { vm, wisp, pty: null, disposers: [], ready: new Set() };
  vm.exited?.then(() => { if (machine === m) machine = null; });

  // apk: the hosted packages, then (with a network) Alpine's own mirror.
  const repos = [`http://${PKG_HOST}/${ALPINE}/main`, `http://${PKG_HOST}/${ALPINE}/community`];
  if (wisp) repos.push(`https://dl-cdn.alpinelinux.org/alpine/${ALPINE}/main`, `https://dl-cdn.alpinelinux.org/alpine/${ALPINE}/community`);
  const prep = [
    `printf '%s\\n' ${repos.map(shq).join(" ")} > /etc/apk/repositories`,
    `mkdir -p /usr/local/sbin && printf '%s' ${shq(APK_WRAPPER)} > /usr/local/sbin/apk && chmod 755 /usr/local/sbin/apk`,
    "/usr/local/sbin/apk add -q zsh oh-my-zsh",
    `[ -f /home/user/.zshrc ] || { printf '%s' ${shq(ZSHRC)} > /home/user/.zshrc && chown user:user /home/user/.zshrc; }`,
    `printf '%s' ${shq(UNBOXED_GET)} > /usr/local/bin/unboxed-get`,
    `printf '%s' ${shq(UNBOXED_RELEASE)} > /usr/local/bin/unboxed-release`,
    `printf '%s' ${shq(UNBOXED_CLONE)} > /usr/local/bin/unboxed-clone`,
    "chmod 755 /usr/local/bin/unboxed-get /usr/local/bin/unboxed-release /usr/local/bin/unboxed-clone",
    "mkdir -p /etc/unboxed",
  ];
  const r = await vm.exec("sh", ["-c", prep.join(" && ")], { user: "root" });
  if (r.exitCode !== 0) {
    try { await vm.stop?.(); } catch {}
    throw new Error(`Setting up the guest failed: ${r.stderr || r.stdout}`);
  }
  return m;
}

// Hang up the terminal's program (and its shell) but keep the machine.
function endTerminal() {
  if (!machine) return;
  for (const d of machine.disposers) try { d(); } catch {}
  machine.disposers = [];
  try { machine.pty?.close(); } catch {}
  machine.pty = null;
}

async function stopMachine() {
  if (!machine) return;
  endTerminal();
  const { vm } = machine;
  machine = null;
  markReady();
  try { await vm.stop?.(); } catch {}
}

// A click while Linux boots isn't dropped: the latest one runs next.
let queued = null;

// spec: { label, app? (shelf id), quick? (suggested commands), repo?: {owner,name,ref}, paths?, release?, pkgs?, bins?, setup?, run?, tip?, focus? }
async function launch(spec, { fresh = false } = {}) {
  if (busy) {
    queued = [spec, { fresh }];
    status(`${spec.label} is next, once Linux is ready…`);
    return;
  }
  busy = true;
  $("go").disabled = true;
  try {
    const wisp = wispUrl();
    if (machine && (fresh || machine.wisp !== wisp)) await stopMachine();
    endTerminal();
    term.reset();
    if (!EMBED && spec.focus !== false) $("term-box").scrollIntoView({ behavior: "smooth", block: "nearest" });

    // Booting, the packages a launch installs, and a repo's files all download
    // at once.
    const sdkP = import(UNKERNEL);
    prefetch([...(machine ? [] : ["zsh", "oh-my-zsh"]), ...(spec.pkgs ?? [])]);
    const bootP = machine ? Promise.resolve(machine) : bootMachine(sdkP, wisp);
    bootP.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled

    // A repo's files are downloaded only when something needs them: its
    // .unkernel.sh, a command to run in it, or no release binary to install
    // instead. Otherwise unboxed-clone fetches them on request.
    let files = null, release = null, plan = null;
    if (spec.repo && spec.release && !spec.run) {
      status(`Looking at ${spec.repo.owner}/${spec.repo.name}…`);
      const [want, rel] = await Promise.all([wantsFiles(spec.repo), findRelease(spec.repo)]);
      release = rel;
      if (want || !release) files = await downloadRepo(spec.repo, spec.paths);
    } else if (spec.repo) {
      [files, release] = await Promise.all([downloadRepo(spec.repo, spec.paths), spec.release ? findRelease(spec.repo) : null]);
    }

    if (!machine) status("Starting Linux…");
    machine = await bootP;
    const { vm } = machine;
    active = { repo: spec.repo ?? null, files };

    const dir = files ? `/home/user/${spec.repo.name}` : "/home/user";
    const prep = ["rm -f /etc/unboxed/repo /etc/unboxed/release /etc/unboxed/installed"];
    if (spec.repo) prep.push(`printf '%s' ${shq(`OWNER=${shq(spec.repo.owner)}\nNAME=${shq(spec.repo.name)}\n`)} > /etc/unboxed/repo`);
    if (release) {
      const conf = Object.entries({
        NAME: release.name, TAG: release.tag, ASSET: release.asset, URL: release.url,
        SHA256: release.sha256, SIZE_MB: (release.size / 1048576).toFixed(1),
      }).map(([k, v]) => `${k}=${shq(v)}\n`).join("");
      prep.push(`printf '%s' ${shq(conf)} > /etc/unboxed/release`);
    }
    let mount = null;
    if (files) {
      status(`Copying ${files.count} files into the machine…`);
      const at = `/mnt/repo-${++mounts}`;
      mount = await vm.mount(at, files.tree, { readOnly: true });
      prep.push(
        `rm -rf ${shq(dir)}`, `cp -r ${at} ${shq(dir)}`, `cd ${shq(dir)}`,
        ...files.execs.map((p) => `chmod +x ${shq(p)}`),
        `chown -R user:user ${shq(dir)}`,
      );
    }
    const r = await vm.exec("sh", ["-c", prep.join(" && ")], { user: "root" });
    try { await mount?.unmount(); } catch {}
    if (r.exitCode !== 0) throw new Error(`Setting up the guest failed: ${r.stderr || r.stdout}`);

    const say = (text, color = "1;34") => `printf '\\033[${color}m%s\\033[0m\\n' ${shq(text)}`;
    const lines = [];
    if (files) lines.push(say(`${spec.label} @ ${files.sha.slice(0, 12)}: ${files.count} files in ${dir}${files.skipped ? ` (${files.skipped} large files skipped)` : ""}`));
    else lines.push(say(spec.label));
    if (spec.pkgs?.length) lines.push(`${say(`$ sudo apk add ${spec.pkgs.join(" ")}`, "2")}; sudo apk add -q ${spec.pkgs.map(shq).join(" ")}`);
    if (spec.bins?.length) lines.push(`${say(`$ sudo unboxed-get ${spec.bins.join(" ")}`, "2")}; sudo unboxed-get ${spec.bins.map(shq).join(" ")} >/dev/null`);
    if (spec.setup) lines.push(`{ ${spec.setup}; }`);
    if (spec.tip) lines.push(say(spec.tip, "0;33"));
    if (spec.run) lines.push(`${say(`$ ${spec.run}`, "2")}; ${spec.run}`);
    else if (files && files.tree[".unkernel.sh"] instanceof Uint8Array) {
      // The project's own setup, in place of the rules.
      lines.push(`${say("$ sh .unkernel.sh", "2")}; sh .unkernel.sh`);
    } else if (files) {
      // The standard rules (rules.js): what the project's files say it is.
      plan = planFor(filesOf(files.tree, files.execs), { network: !!wisp });
      if (plan) {
        lines.push(say(`A ${plan.kind} project (${plan.why}).`, "0;36"));
        if (plan.apk.length) lines.push(`${say(`$ sudo apk add ${plan.apk.join(" ")}`, "2")}; sudo apk add -q ${plan.apk.map(shq).join(" ")}`);
        for (const cmd of plan.setup) lines.push(`${say(`$ ${cmd.replace(/^grep -q .*; export PATH/, "export PATH")}`, "2")}; ${cmd}`);
        if (plan.note) lines.push(say(plan.note, "0;33"));
      } else {
        lines.push("ls -la", say("Nothing here says how to run it; explore it from the shell.", "0;33"));
      }
      if (release) lines.push(say(`Release ${release.tag} has a linux-arm64 build (${release.asset}). Install it with: unboxed-release`, "0;33"));
      if (plan) lines.push(say(`Try: ${plan.tries[0]}  (more under the terminal, or type your own)`, "0;33"));
    } else if (release) {
      // No .unkernel.sh and a release binary: install that, and leave the source on GitHub.
      const mb = `${(release.size / 1048576).toFixed(1)} MB`;
      lines.push(say(`Release ${release.tag} has a linux-arm64 build (${release.asset}, ${mb}).`, "0;33"));
      if (release.size <= AUTO_RELEASE_BYTES) {
        lines.push(`${say("$ unboxed-release", "2")}; unboxed-release && printf '\\033[0;33mTry it: %s --help\\033[0m\\n' "$(head -n1 /etc/unboxed/installed)"`);
      } else {
        lines.push(say("Install it with: unboxed-release", "0;33"));
      }
      lines.push(say(`unboxed-clone copies its source to ~/${spec.repo.name}.`, "2"));
    }

    fit.fit();
    const pty = await vm.spawn("sh", ["-c", `${lines.join("; ")}; exec zsh -l`], {
      cwd: dir, cols: term.cols, rows: term.rows,
    });
    const m = machine;
    m.pty = pty;
    const sub = term.onData((d) => send(d));
    m.disposers.push(() => sub.dispose());
    pty.output.pipeTo(new WritableStream({ write: (b) => term.write(b) })).catch(() => {});
    pty.ended.then(() => { if (m.pty === pty) status("The shell exited. Pick something, or ↻ for a fresh machine."); });

    status(`Running ${spec.label}${wisp ? "" : " (no internet)"}.`);
    if (spec.app) { m.ready.add(spec.app); markReady(); }
    setQuick(plan ? { ...spec, quick: [...(spec.quick ?? []), ...plan.tries] } : spec);
    // On a phone, focusing the terminal would raise the keyboard over the demo.
    if (spec.focus !== false && !TOUCH) term.focus();
  } catch (err) {
    console.error(err);
    status(err.message || String(err), true);
  } finally {
    busy = false;
    $("go").disabled = false;
    if (queued) {
      const [next, opts] = queued;
      queued = null;
      launch(next, opts);
    }
  }
}

// ---- The page --------------------------------------------------------------

const fmtStars = (n) => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);

// The shelf, as chips: each starts its tool in the terminal above. Kinds and
// a search box narrow it; each chip shows its download, and a line under the
// chips says what the hovered, focused or picked tool is. A dot marks tools
// already installed in the running machine (they start at once).
const KINDS = ["All", "Files & search", "Editors", "Data & text", "System", "Git & shell", "Code", "Fun"];
const fmtMB = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
let kind = "All";
const chips = new Map();
const sizes = new Map(); // app id -> bytes it downloads

for (const app of CATALOG) {
  const b = document.createElement("button");
  b.className = "chip";
  b.type = "button";
  b.dataset.app = app.id;
  b.setAttribute("aria-pressed", "false");
  b.append(Object.assign(document.createElement("span"), { textContent: app.title }), document.createElement("small"));
  b.title = `${app.blurb} ★ ${fmtStars(app.stars)} · ${app.repo}`;
  b.addEventListener("click", () => openApp(app));
  b.addEventListener("mouseenter", () => describe(app));
  b.addEventListener("focus", () => describe(app));
  b.addEventListener("mouseleave", () => describe(picked()));
  b.addEventListener("blur", () => describe(picked()));
  $("floor").append(b);
  chips.set(app.id, b);
}
for (const k of KINDS) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = k === "All" ? `All ${CATALOG.length}` : k;
  b.setAttribute("aria-pressed", String(k === kind));
  b.addEventListener("click", () => {
    kind = k;
    for (const x of $("kinds").children) x.setAttribute("aria-pressed", String(x === b));
    filterShelf();
  });
  $("kinds").append(b);
}
$("find").addEventListener("input", filterShelf);
$("find").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  const first = CATALOG.find((a) => !chips.get(a.id).hidden);
  if (first) openApp(first);
});

function filterShelf() {
  const words = $("find").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const app of CATALOG) {
    const hay = `${app.title} ${app.id} ${app.blurb} ${app.kind} ${app.repo}`.toLowerCase();
    const show = (kind === "All" || app.kind === kind) && words.every((w) => hay.includes(w));
    chips.get(app.id).hidden = !show;
    shown += show;
  }
  if (!shown) $("pick").textContent = "No tool matches that. Try another word, or open any repository below.";
  else describe(picked());
}

function picked() {
  return CATALOG.find((a) => chips.get(a.id).getAttribute("aria-pressed") === "true");
}

function describe(app) {
  const pick = $("pick");
  if (!app) {
    pick.textContent = "Hover over a tool to see what it is, or pick one to run it. In the search box, Enter starts the first match.";
    return;
  }
  const repo = Object.assign(document.createElement("a"), { href: `https://github.com/${app.repo}`, textContent: app.repo, target: "_blank", rel: "noopener" });
  const size = machine?.ready?.has(app.id) ? " · installed" : sizes.has(app.id) ? ` · ${fmtMB(sizes.get(app.id))} to download` : "";
  pick.replaceChildren(Object.assign(document.createElement("b"), { textContent: app.title }),
    ` · ${app.kind} · ★ ${fmtStars(app.stars)} · `, repo, `${size}. ${app.blurb}`);
}
describe(null);

// Download sizes: packages from closures.txt (each file counted once, so a
// shared library isn't counted twice), release binaries from the mirror.
(async () => {
  const map = await closures();
  const binBytes = new Map();
  await Promise.all([...new Set(CATALOG.flatMap((a) => a.bins ?? []))].map(async (n) => {
    try {
      const r = await fetch(`${PKG_BASE}bin/${n}`, { method: "HEAD" });
      binBytes.set(n, +r.headers.get("content-length") || 0);
    } catch {}
  }));
  for (const app of CATALOG) {
    const files = new Set((app.pkgs ?? []).flatMap((p) => map.get(p)?.files ?? []));
    let bytes = 0;
    for (const f of files) bytes += fileBytes.get(f) ?? 0;
    for (const n of app.bins ?? []) bytes += binBytes.get(n) ?? 0;
    if (!bytes) continue;
    sizes.set(app.id, bytes);
    chips.get(app.id).querySelector("small").textContent = fmtMB(bytes);
  }
  describe(picked());
})();

// Dots for what the running machine already has.
function markReady() {
  for (const [id, b] of chips) b.toggleAttribute("data-ready", !!machine?.ready?.has(id));
  describe(picked());
  if ($("sheet").open) renderSheet();
}

// The tool sheet (Tools, above the terminal): the shelf as a list of large
// rows, so a phone can pick a tool without scrolling away from the terminal.
let sheetKind = "All";
for (const k of KINDS) {
  const b = Object.assign(document.createElement("button"), { type: "button", textContent: k === "All" ? `All ${CATALOG.length}` : k });
  b.setAttribute("aria-pressed", String(k === sheetKind));
  b.addEventListener("click", () => {
    sheetKind = k;
    for (const x of $("sheet-kinds").children) x.setAttribute("aria-pressed", String(x === b));
    renderSheet();
  });
  $("sheet-kinds").append(b);
}
function renderSheet() {
  const words = $("sheet-find").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = CATALOG.filter((app) => {
    const hay = `${app.title} ${app.id} ${app.blurb} ${app.kind} ${app.repo}`.toLowerCase();
    return (sheetKind === "All" || app.kind === sheetKind) && words.every((w) => hay.includes(w));
  });
  $("sheet-list").replaceChildren(...(list.length ? list.map((app) => {
    const li = document.createElement("li");
    const b = Object.assign(document.createElement("button"), { type: "button" });
    if (machine?.ready?.has(app.id)) b.dataset.ready = "";
    const size = machine?.ready?.has(app.id) ? "installed" : sizes.has(app.id) ? fmtMB(sizes.get(app.id)) : "";
    b.append(Object.assign(document.createElement("b"), { textContent: app.title }),
      Object.assign(document.createElement("small"), { textContent: size }),
      Object.assign(document.createElement("span"), { textContent: `${app.kind} · ${app.blurb}` }));
    b.addEventListener("click", () => { $("sheet").close(); openApp(app); });
    li.append(b);
    return li;
  }) : [Object.assign(document.createElement("li"), { className: "none", textContent: "No tool matches that." })]));
}
$("sheet-find").addEventListener("input", renderSheet);
$("sheet-find").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  e.preventDefault();
  $("sheet-list").querySelector("button")?.click();
});
$("tools-open").addEventListener("click", () => {
  renderSheet();
  $("sheet").showModal();
  if (!TOUCH) $("sheet-find").focus(); // a phone's keyboard would cover the list
});
$("sheet-close").addEventListener("click", () => $("sheet").close());
$("sheet").addEventListener("click", (e) => { if (e.target === $("sheet")) $("sheet").close(); }); // the backdrop

function select(id) {
  for (const c of document.querySelectorAll(".chip")) c.setAttribute("aria-pressed", String(c.dataset.app === id));
  describe(picked());
}

function openApp(app) {
  select(app.id);
  if (!EMBED) history.replaceState(null, "", `?app=${encodeURIComponent(app.id)}${wispParam()}`);
  const files = app.files ? { repo: { ...parseRepo(app.files.repo), ref: app.files.ref ?? "" }, paths: app.files.paths } : {};
  launch({ app: app.id, label: app.title, pkgs: app.pkgs, bins: app.bins, setup: app.setup, run: app.run, tip: app.tip, ...files });
}

function wispParam() {
  const w = $("wisp").value.trim();
  return w ? `&wisp=${encodeURIComponent(w)}` : "";
}

$("form").addEventListener("submit", (e) => {
  e.preventDefault();
  let repo;
  try { repo = parseRepo($("repo").value); } catch (err) { return status(err.message, true); }
  if ($("ref").value.trim()) repo.ref = $("ref").value.trim();
  const cmd = $("cmd").value.trim();
  const params = new URLSearchParams({ repo: `${repo.owner}/${repo.name}` });
  if (repo.ref) params.set("ref", repo.ref);
  if (cmd) params.set("cmd", cmd);
  if (!EMBED) history.replaceState(null, "", `?${params}${wispParam()}`);
  select(null);
  launch({ label: `${repo.owner}/${repo.name}`, repo, release: true, run: cmd || undefined });
});

const q = new URLSearchParams(location.search);
if (q.get("repo")) $("repo").value = q.get("repo");
if (q.get("ref")) $("ref").value = q.get("ref");
if (q.get("cmd")) $("cmd").value = q.get("cmd");
if (q.get("wisp")) $("wisp").value = q.get("wisp");
if (q.get("ref") || q.get("cmd") || q.get("wisp")) $("opts").open = true;
// A link that names a tool or a repo (a shelf link, a README badge) starts it
// right away; that is what the visitor clicked for. Otherwise the page boots a
// plain shell, so the terminal works without picking anything first.
// Embedded, it waits for a click instead: the host page shouldn't pull ~15 MB
// for every reader who scrolls past.
const linked = CATALOG.find((a) => a.id === q.get("app"));
const start = linked ? () => openApp(linked) : q.get("repo") ? () => $("form").requestSubmit() : null;
const SHELL = {
  label: "Alpine Linux 3.24, in your tab",
  tip: "Type away: try ls /, uname -a, or sudo apk add htop && htop. Or pick a tool or repository below.",
  focus: false, // don't pull the page's focus (or a phone's keyboard) on load
  quick: ["uname -a", "ls /", "sudo apk add htop && htop", "cat /etc/os-release"],
};
$("restart").addEventListener("click", () => launch({ ...SHELL, focus: true }, { fresh: true }));
if (EMBED && start) {
  const label = linked ? linked.title : q.get("repo");
  $("embed-title").textContent = `unboxed · ${label}`;
  const b = document.createElement("button");
  b.className = "start";
  b.type = "button";
  b.innerHTML = `<b></b><i>Run it here ▸</i><span>Linux boots in this frame · about 15 MB</span>`;
  b.querySelector("b").textContent = label;
  b.addEventListener("click", () => { b.remove(); start(); }, { once: true });
  $("term-box").append(b);
} else if (start) {
  start();
} else if (!EMBED) {
  launch(SHELL);
}
