# Unboxed

Try popular command-line tools and GitHub repositories in a real Linux machine
that boots in your browser tab, built on [unkernel](https://github.com/pithings/unkernel).

Live at <https://liambeckman.com/unboxed/>: one page, whose terminal
boots a shell on load, with the shelf of tools and a form for any repo below it.

## Run it

The Alpine image and the package mirror are pinned in
`scripts/unboxed/assets.lock`, not kept in git. Fetch them once (about 100 MB;
needs `curl`, `tar`, `python3` and `sha256sum`), then serve:

```sh
scripts/unboxed/fetch.sh
node serve.mjs            # Node 18 or later; no npm install
```

Then open <http://localhost:8080/unboxed/>. Any static server
works if it supports HTTP Range requests, but only `serve.mjs` includes the
release proxy that lets a repo install its own linux-arm64 release binary
(`unboxed-release`; see `scripts/unboxed/README.md`). Beyond these files, the pages load
only the kernel, fonts and the terminal, all from jsDelivr.

Needs a browser with JSPI: Chrome or Edge 137+, Firefox 153+, Safari 27+.

## What's inside

| Path | What it is |
| --- | --- |
| `public/unboxed/index.html`, `app.js` | The page, and its live terminal, shelf and repo loading |
| `public/unboxed/play/` | The shelf (`catalog.js`), the image and package mirror, and a redirect from the old playground URL |
| `public/unboxed/unboxed.css`, `theme.js`, `badge.svg`, `og.png`, `favicon.svg`, `apple-touch-icon.png` | Shared look, theme handling, the try-it badge, the share image, the icons |
| `scripts/unboxed/` | Package mirror builder, asset fetcher, smoke tests, and their README |
| `worker/` | The release and Alpine package proxy, as a Cloudflare Worker (also served by `serve.mjs`) |
| `wisp/` | The Wisp relay that gives the machine internet, for allow-listed hosts only (runs on a server; see its README) |
| `.github/workflows/pages.yaml` | Deploys `public/unboxed/` to GitHub Pages on every push to `main` |
| `.github/workflows/unboxed-refresh.yaml` | The weekly refresh-and-test workflow |
| `serve.mjs` | The local server above, with the release proxy at `/releases/` |

`scripts/unboxed/README.md` covers adding a tool, the tests, the update cadence
and the repository settings the workflows need.

## History

Unboxed started on the `claude/unkernel-custom-kernels-t9wicu` branch of
[lbeckman314/lbeckman314.github.io](https://github.com/lbeckman314/lbeckman314.github.io);
this repo began as that branch's commit `36b6a17` and was brought up to its
latest commit, `1bf93e0`.
