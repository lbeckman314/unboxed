# Unboxed Progress Notes

Nov 28, 2026 · @Liam Beckman

## What Unboxed is

Unboxed lets anyone try a command-line tool or a public GitHub repo in a real Linux machine that boots in their browser tab, with no install, account or server. It now lives in its own repo, `lbeckman314/unboxed`, published on GitHub Pages: a landing page at `https://lbeckman314.github.io/unboxed/` and the playground at `/unboxed/play/`.

- **The machine:** [unkernel](https://github.com/pithings/unkernel), a Linux kernel compiled to WebAssembly that runs unmodified aarch64 (64-bit ARM) programs on an emulated CPU. Unboxed boots its Alpine Linux 3.24 image.
- **Repos:** the page fetches a repo's files from GitHub (or jsDelivr), copies them into the machine and runs the repo's `.unkernel.sh` if it has one.
- **Tools:** a shelf of 26 tools, each a tested recipe. They install from a mirror of Alpine's signed packages, plus checksum-verified release binaries for tools Alpine lacks, all hosted next to the page, so no network or proxy is needed.

## Steps so far

In one day Unboxed went from a paste-a-repo prototype to a tested, embeddable product with 26 tools. All of it is on the branch `claude/unkernel-custom-kernels-t9wicu` (times UTC, 2026-11-28, newest first):

| Time | Milestone | Commit |
| --- | --- | --- |
| 21:08 | Added the top-100 repo report (`scripts/unboxed/top-100-repos.md`) | `1bf93e0` |
| 20:56 | Prebuilt release binaries for tools Alpine lacks: Glow, duf and tealdeer (offline), installed in the guest by `unboxed-get`; gcompat added | `a9b4b99` |
| 07:29 | Skipped lazygit's first-run popup. **This is the version in your zip.** | `36b6a17` |
| 07:07–07:23 | Overnight: smoke tests, weekly refresh workflow, binaries out of git, try-it badge, embed mode, phone key bar, download progress, accessibility fixes, lazygit and gum | `0f28576`…`811b725` |
| 07:03 | Animated "From repo to running" section | `46d6a4a` |
| 06:13 | Launched the landing page at `/unboxed/`; playground moved to `/unboxed/play/` | `c1ff260` |
| \~06:00 | Two landing-page drafts compared (Workbench, Showroom); Showroom chosen | no commit |
| 05:36 | Tool catalog of 21 entries, installed from a hosted Alpine package mirror | `e934f8c` |
| 05:06 | Prototype: paste a public repo, get a shell in its files | `6272524` |

## Your local copy

Your new repo is the zip of commit `36b6a17`: the Unboxed files only, not the whole site, plus the Alpine image, a 97-package mirror and a `serve.mjs` that the site repo doesn't have. It is missing the two later commits, the prebuilt binaries and the top-100 report.

To run it (Node 18 or later, nothing to install):

```sh
node serve.mjs        # then open http://localhost:8080/unboxed/
```

To run the smoke tests:

```sh
npm i --no-save playwright && npx playwright install chromium
node scripts/unboxed/smoke.mjs        # 24 checks at 36b6a17
```

To catch up with the branch, copy `public/unboxed/` and `scripts/unboxed/` from `claude/unkernel-custom-kernels-t9wicu`, then rebuild the mirror with `scripts/unboxed/build-apk.sh` and `scripts/unboxed/build-bin.sh` (about 100 MB of downloads; needs `curl`, `tar`, `python3`, `sha256sum` or `shasum`). The smoke tests then run 27 checks.

The standalone repo has its own deploy workflow (`.github/workflows/pages.yaml`, which publishes `public/unboxed/` to GitHub Pages), and `fetch.sh` now looks up the refresh workflow's release snapshots under `lbeckman314/unboxed`. The binary assets are in `.gitignore`, as they were in the site repo.

## Next steps to try

Start with faster repo loads: every visitor feels them, and the first two are small changes. In priority order:

| # | Step | Effort | Why |
| --- | --- | --- | --- |
| 1 | Boot Linux while a repo's files download, and preload the kernel while the visitor types a URL | Small | Saves a few seconds on every repo; today the download and the boot run one after the other |
| 2 | Fetch a repo as one archive instead of file by file (check in a real browser whether GitHub's tarball can be read cross-origin; otherwise load files only when the guest reads them) | Medium | Repos with 1,000+ files take a minute or more today; this is the slow case |
| 3 | Put a `.unkernel.sh` and the try-it badge in one of your own repos | Small | The first real example, and the best pitch to other maintainers |
| 4 | Run a Wisp proxy on the DigitalOcean droplet, allowing only Alpine, PyPI and npm hosts | Medium | Unlocks `pip`, `npm` and every Alpine package for repos |
| 5 | Suggest a starting `.unkernel.sh` from a repo's files (`requirements.txt`, `package.json`, `mise.toml`) and offer it, without running it automatically | Medium | Most repos have no `.unkernel.sh` yet, so today they open to a bare shell |
| 6 | Test a small in-browser model (Transformers.js) on about 12 repos: download size, speed, and how often its script passes first time | Medium | Decides whether a model is worth adding on top of step 5 |
| 7 | Use eget or ubi in the weekly workflow to propose newer release binaries in its pull request | Small | Keeps the binary pins current without hand edits |
| 8 | Count tool launches and failures with a privacy-friendly service such as GoatCounter | Small | Shows which tools people use and which break; it means an outside service, so it's your call |
| 9 | Contact unkernel's author | Small | Unboxed depends entirely on their project |

Before the first deploy from `lbeckman314/unboxed`, set Settings > Pages > Source to "GitHub Actions", turn on "Allow GitHub Actions to create and approve pull requests", and run the Unboxed refresh workflow once.

## Reference

| What | Where |
| --- | --- |
| Branch | `claude/unkernel-custom-kernels-t9wicu` in [lbeckman314/lbeckman314.github.io](https://github.com/lbeckman314/lbeckman314.github.io) |
| Landing page and its animation | `public/unboxed/index.html`, `public/unboxed/pipeline.js` |
| Playground and the shelf | `public/unboxed/play/index.html`, `public/unboxed/play/catalog.js` |
| Mirror, binaries, tests, cadence | `scripts/unboxed/` (start with its `README.md`) |
| Weekly refresh | `.github/workflows/unboxed-refresh.yaml` |
| Version comparison | [Unboxed Iterations](https://claude.ai/artifact/VtHmA8Twm97wj3dhoYBzG2) |
| Landing-page drafts | [Workbench](https://claude.ai/artifact/1iw3bHod559PZGmeu9a32M), [Showroom](https://claude.ai/artifact/88PxQ6CvDrLpdpKcvUfJoP) |
| Built on | [pithings/unkernel](https://github.com/pithings/unkernel) |
