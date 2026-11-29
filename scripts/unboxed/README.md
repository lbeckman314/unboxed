# Unboxed

The page lives in `public/unboxed/`: `index.html` (one page, with the live
terminal in the hero, booted into a shell on load), `app.js` (the terminal,
the shelf and repo loading), `unboxed.css` and `theme.js`. Every session's
shell is zsh with Oh My Zsh (Alpine's `zsh` and `oh-my-zsh`, installed from
the mirror at boot, about 6.6 MB with their dependencies); a tool's demo and a
repo's `.unkernel.sh` still run in `sh`. `play/`
holds the shelf (`catalog.js`), the image and the package mirror, plus a
redirect for old `play/` links. Everything runs in the visitor's browser on
[unkernel](https://github.com/pithings/unkernel); there is no server. The
"Deploy to GitHub Pages" workflow publishes `public/unboxed/` as
<https://liambeckman.com/unboxed/>.

## Local setup

The Alpine image and the package mirror are pinned in `assets.lock`, not kept
in git. Fetch them once (about 100 MB):

```sh
scripts/unboxed/fetch.sh
node serve.mjs     # then open http://localhost:8080/unboxed/
```

## Add a tool to the shelf

1. Check Alpine packages it for aarch64 (`resolve.py` prints its dependencies);
   if not, see "Add a prebuilt binary" below.
2. Add the package to `packages.txt` and run `build-apk.sh`.
3. Add an entry to `public/unboxed/play/catalog.js`: `pkgs`, a `run` demo, a
   `tip`, and a `check`: text the terminal shows once the demo works, and
   never text from the `run` command or `tip` (those are echoed first). For a
   demo that needs repo files, add `files` with the repo, a pinned commit
   (`git ls-remote https://github.com/OWNER/REPO HEAD`) and only the `paths` it
   needs. Fewer files start faster.
4. Run `node scripts/unboxed/smoke.mjs <id>` until it passes.

## Add a prebuilt binary

For a tool Alpine doesn't package, use its own GitHub release:

1. Find a linux-arm64 asset that is statically linked or built for musl
   (`file` says "statically linked"; Go tools usually are, Rust tools often
   ship a `-musl` build). A glibc-only build also needs `gcompat`.
2. Add a line to `binaries.lock`: the name to install it as, the asset URL
   (pinned to a release tag), the SHA-256 the project publishes (its
   `checksums.txt` or `.sha256` file), and the file inside the archive (`-`
   when the download is the binary itself). Run `build-apk.sh`, then
   `build-bin.sh`.
3. In `catalog.js`, list it under `bins` instead of `pkgs`.

In the guest, `sudo unboxed-get NAME` installs a binary to `/usr/local/bin`
after checking it against the mirror's `SHA256SUMS`, and `unboxed-get -o FILE
NAME` saves a data file instead (tealdeer's offline pages work this way). A
repo's `.unkernel.sh` can use it too.

## Release binaries for any repo

A repository opened on the page can also get its own release binary,
not only the pinned ones above. The page asks GitHub's API for the latest
release and picks a linux-arm64 asset (preferring static or musl builds and
tarballs; packages, signatures and checksum files never match).
`unboxed-release` in the guest downloads it, checks it against GitHub's
SHA-256 digest (or the release's checksum file), unpacks it and installs every
program in it to `/usr/local/bin`, adding `gcompat` for glibc builds.

What a repo link does, in order:

1. It has a `.unkernel.sh`, or files of a project that runs from source
   (`pyproject.toml`, `setup.py`, `requirements.txt`, `Pipfile`,
   `package.json`, `Gemfile`; one request each checks): its files are copied
   in. A `.unkernel.sh` then runs (it can run `sudo unboxed-release` itself);
   otherwise the standard rules below set it up.
2. Its release has a linux-arm64 build: no files are downloaded. A build of
   20 MB or less installs on its own; a bigger one waits for `unboxed-release`.
   `unboxed-clone` copies the source in on request.
3. Neither (or a `?cmd=` to run): its files are copied in and the rules apply.

### The standard rules

`public/unboxed/rules.js` turns a repo's files into a plan; the first rule that
matches wins. Runtimes install from the mirror (offline); dependencies need the
internet, so they install only with a Wisp relay, and the terminal says so
otherwise. A project's own commands are suggested (as `Try:` and as chips
under the terminal), never run on their own.

| Found | Installs | Then, with internet | Suggests |
| --- | --- | --- | --- |
| `pyproject.toml`, `setup.py`, `setup.cfg`, `requirements.txt`, `Pipfile`, root `*.py` | `python3` | `pip install --user --break-system-packages` (`-r requirements.txt`, `-e .`), `~/.local/bin` on PATH | its scripts, `python3 -m PKG` for a `__main__.py` (with `PYTHONPATH=src`), `main.py` and friends, the tests |
| `package.json` | `nodejs` (`npm` when needed) | `npm ci` (with a lockfile) or `npm install` | its `bin`, `npm start`, `npm test`, `main` |
| `Gemfile`, `*.gemspec` | `ruby` | `bundle install` into `vendor/bundle` | `exe/` and `bin/` programs |
| `go.mod`, `Cargo.toml` | nothing | | how to build it, slowly; a release binary is preferred |
| `Makefile` | `make` | | `make` (with `build-base`, 80 MB, for C) |
| executable or `*.sh` scripts | `bash` if they need it | | the scripts (not install scripts) |
| Markdown | | | `glow README.md` |

No virtualenv: creating one takes about two minutes on the emulated CPU, while
`pip install --user` takes seconds. Repos the rules get wrong can ship a
`.unkernel.sh` instead.

GitHub's release downloads send no CORS headers, so the guest's
`http://releases.local/` goes through a small proxy, `worker/release-proxy.mjs`.
It forwards only `/OWNER/REPO/releases/download/TAG/ASSET` to github.com,
`/alpine/v3.24/…/aarch64/NAME.apk` to Alpine's CDN and `/archive/OWNER/REPO/REF`
to codeload.github.com (a whole repo as one tarball, which the page unpacks;
without the proxy it downloads repos file by file), streams the file back with
CORS headers, and refuses everything else. The Alpine half fills in packages
the mirror doesn't host, so `apk add` reaches every Alpine package with no
network (apk still checks each against the signed index). It is
plain `fetch` code, so the same file runs in both places:

| Where | Proxy |
| --- | --- |
| `node serve.mjs` | At `/releases/`; the page uses it on localhost automatically |
| The live site | The Cloudflare Worker in `worker/`, whose URL is `RELEASES_DEPLOYED` in `public/unboxed/app.js` |
| Anything else | `?releases=URL`, or none: repos then open without release binaries |

To deploy the Worker (Cloudflare's free plan is enough: 100,000 requests a day):

```sh
cd worker
npx wrangler login     # once, in the browser
npx wrangler deploy    # prints https://unboxed-releases.<subdomain>.workers.dev
```

Then set `RELEASES_DEPLOYED` to that URL. `ALLOW_ORIGINS` in
`worker/wrangler.toml` lists the pages that may use it (other sites get 403);
add your own domain there if the site moves. `MAX_MB` caps the asset size
(default 200, also counted as an archive streams, since GitHub often sends no
length). Cloudflare caches assets, and archives of a full commit SHA, for a
day, so popular ones aren't fetched from GitHub for every visitor. After
changing `release-proxy.mjs`, run `npx wrangler deploy` again.

## Fast installs

Reading Alpine's index (20,000 packages) takes the emulated CPU about 4 s, so
every `apk add` used to start with that. `build-apk.sh` now also writes
`apk/v3.24/closures.txt` (`resolve.py --closures`): for each mirrored package,
the files `apk add NAME` needs. The page installs an `apk` wrapper at
`/usr/local/sbin/apk`, ahead of the real one on every PATH (sudo's too): for
plain `apk add NAME…` of mirrored packages it downloads those files and has the
real apk install them, still checking Alpine's signatures, without the index
(about 0.6 s instead of 4 s). Anything else goes to the real apk unchanged.

The page also keeps one machine per tab: it boots once (the kernel compiles
once), and every tool or repo after that runs in it, in a fresh terminal.
Restart (↻) gives a fresh machine. While Linux boots, the page prefetches the
packages the launch will install.

## Phones

On touch screens (or with Keys on) the page shows a native command line under
the terminal, suggested commands that fill it (a tool's `Try:` tip, its demo,
or a spec's `quick` list), and the key bar. Launching a tool doesn't focus the
terminal there, so the keyboard doesn't cover the demo, and the terminal's
hidden text field has autocorrect and autocapitalize off. Tools opens a sheet
of the shelf beside the terminal. The expanded terminal follows
`visualViewport`, so it stays above an open keyboard.

## Tests

`node scripts/unboxed/smoke.mjs [id...]` serves `public/`, boots each entry in
headless Chromium, and waits for its `check`. It also runs `shell` (the page
with nothing picked, which boots zsh with Oh My Zsh), `unkernel.sh`: a
simulated repo (the GitHub API and jsDelivr are intercepted) whose
`.unkernel.sh` installs a package and a prebuilt binary and runs a file that
needs its executable bit, so the maintainer path stays tested without a real
repo, and `release`: a simulated repo whose release has a linux-arm64 build
among assets the picker must skip, installed with `unboxed-release` (the
release proxy is intercepted too), and `archive`: a repo the page can only get
as one archive (its path is longer than tar's 100-character name field), and
`rules-python` and `rules-node`: repos with no `.unkernel.sh` that the standard
rules set up offline, whose suggested command then runs the project. It needs Playwright
(`npm i --no-save playwright && npx playwright install chromium`).
The "Smoke tests" workflow runs it for every pull request.

## Which repos to add

`top-100-repos.md` sorts GitHub's 100 most-starred repositories by how well
they would work here, with draft recipes for the promising ones.

## Update cadence

| When | What | How |
| --- | --- | --- |
| Weekly | Rebuild the mirror from Alpine's stable branch, boot every tool, publish a tested snapshot | Automatic: the "Unboxed refresh" workflow opens a pull request when packages changed, and fails (GitHub emails you) when a tool breaks |
| Monthly | Add 2 to 4 tools; bump the pinned repo commits in `catalog.js` | By hand, about an hour |
| When needed | Upgrade unkernel: `UNKERNEL_RELEASE` and `IMAGE_SHA256` in `assets.lock`, `UNKERNEL` in `play/index.html`, and `installed.txt` (`apk info` in the new image) together | By hand; the kernel and image must come from the same release |
| About every 6 months | Move to Alpine's next release, once unkernel ships an image for it (`ALPINE` in `build-apk.sh`) | By hand, with a full smoke test |

The refresh workflow needs Settings > Actions > General > "Allow GitHub Actions
to create and approve pull requests", and the deploy workflow needs Settings >
Pages > Source: "GitHub Actions". Until the refresh's first run pins a
snapshot, deploys build the mirror fresh from Alpine. Merging a refresh pull
request deploys the new snapshot.
