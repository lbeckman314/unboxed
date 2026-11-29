// What to do with a repository, from its own files: the standard ruleset
// Unboxed applies to any repo (a .unkernel.sh at its root, if it has one,
// replaces all of this). Pure: files in, a plan out, so it's easy to test.
//
//   planFor(files, { network }) -> plan | null
//     files:    { has(path), text(path), paths } for the repo's files
//     network:  whether the guest can reach the internet (a Wisp relay), which
//               installing a project's dependencies (pip, npm, bundle) needs
//
//   plan: {
//     kind:    "Python", "Node.js", ...      what was found
//     why:     "pyproject.toml"               the file that said so
//     apk:     ["python3"]                    runtimes to install (offline: the mirror has them)
//     setup:   ["pip install ..."]            more setup, run in the repo (only when it can work)
//     tries:   ["python3 -m hello --help"]    suggested commands, shown and offered as chips
//     note:    "..."                          one line on what wasn't done, and why
//   }
//
// Rules run in order and the first that matches wins: Python, Node.js, Ruby,
// Go, Rust, a Makefile, shell scripts, then Markdown docs. Nothing a project
// ships runs by itself; its commands are offered, not run. Compiled projects
// (Go, Rust, C) prefer a release binary when there is one (app.js decides
// that before downloading anything).

// Files that say which kind of project a repo is, for app.js to check before
// deciding whether to download the files at all.
export const MARKERS = ["pyproject.toml", "setup.py", "requirements.txt", "Pipfile", "package.json", "Gemfile"];

// Interpreted projects run from their files; compiled ones would rather use a
// release binary than build in the emulator.
export const INTERPRETED = ["Python", "Node.js", "Ruby"];

const NEEDS_NET = "Installing its dependencies needs the internet; set a Wisp relay in Options (or ask the site for one) to do it here.";
const PIP = "pip install --user --break-system-packages --no-compile --quiet";
const LOCAL_BIN = `grep -q '.local/bin' ~/.zshrc 2>/dev/null || echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc; export PATH="$HOME/.local/bin:$PATH"`;

const top = (paths) => paths.filter((p) => !p.includes("/"));
const unique = (xs) => [...new Set(xs.filter(Boolean))];

// [project.scripts] / [tool.poetry.scripts] names in a pyproject.toml.
function pyprojectScripts(toml) {
  const out = [];
  let inScripts = false;
  for (const line of toml.split("\n")) {
    const t = line.trim();
    if (t.startsWith("[")) { inScripts = /^\[(project\.scripts|tool\.poetry\.scripts)\]$/.test(t); continue; }
    const m = inScripts && /^["']?([\w.-]+)["']?\s*=/.exec(t);
    if (m) out.push(m[1]);
  }
  return out;
}

// console_scripts names in a setup.py or setup.cfg.
function setupScripts(src) {
  return [...src.matchAll(/["']?([\w.-]+)\s*=\s*[\w.]+:[\w.]+/g)].map((m) => m[1]);
}

function python(f) {
  const marker = ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile"].find((p) => f.has(p));
  const rootPy = top(f.paths).filter((p) => p.endsWith(".py"));
  if (!marker && !rootPy.length) return null;
  const plan = { kind: "Python", why: marker ?? rootPy[0], apk: ["python3"], setup: [], tries: [] };

  // Entry points the project names, then modules with a __main__, then root scripts.
  const scripts = unique([
    ...(f.has("pyproject.toml") ? pyprojectScripts(f.text("pyproject.toml")) : []),
    ...(f.has("setup.py") ? setupScripts(f.text("setup.py")) : []),
    ...(f.has("setup.cfg") ? setupScripts(f.text("setup.cfg")) : []),
  ]);
  const mains = f.paths.filter((p) => /^(src\/)?[\w-]+\/__main__\.py$/.test(p));
  const runnable = ["main.py", "app.py", "cli.py", "run.py", "manage.py", "__main__.py"].filter((p) => f.has(p));
  const installable = f.has("pyproject.toml") || f.has("setup.py");
  const deps = f.has("requirements.txt") || installable || f.has("Pipfile");

  if (f.network) {
    if (f.has("requirements.txt")) plan.setup.push(`${PIP} -r requirements.txt`);
    if (installable) plan.setup.push(`${PIP} -e .`);
    if (plan.setup.length) plan.apk.push("py3-pip"), plan.setup.unshift(LOCAL_BIN);
    for (const s of scripts) plan.tries.push(`${s} --help`);
  } else if (deps) {
    plan.note = NEEDS_NET;
  }
  for (const m of mains) {
    const src = m.startsWith("src/");
    plan.tries.push(`${src ? "PYTHONPATH=src " : ""}python3 -m ${m.split("/").at(-2)} --help`);
  }
  for (const r of runnable) plan.tries.push(r === "manage.py" ? "python3 manage.py help" : `python3 ${r} --help`);
  if (!plan.tries.length && rootPy.length) plan.tries.push(`python3 ${rootPy[0]}`);
  if (f.paths.some((p) => /^tests?\//.test(p))) plan.tries.push(f.network ? "python3 -m pytest -q" : "python3 -m unittest discover -v");
  return plan;
}

function node(f) {
  if (!f.has("package.json")) return null;
  let pkg = {};
  try { pkg = JSON.parse(f.text("package.json")); } catch {}
  const plan = { kind: "Node.js", why: "package.json", apk: ["nodejs"], setup: [], tries: [] };
  const deps = Object.keys(pkg.dependencies ?? {}).length + Object.keys(pkg.devDependencies ?? {}).length;
  if (deps) {
    if (f.network) {
      plan.apk.push("npm");
      plan.setup.push(f.has("package-lock.json") ? "npm ci --no-audit --no-fund" : "npm install --no-audit --no-fund");
    } else {
      plan.note = NEEDS_NET;
    }
  }
  const bins = typeof pkg.bin === "string" ? { [pkg.name ?? "cli"]: pkg.bin } : (pkg.bin ?? {});
  for (const p of Object.values(bins)) plan.tries.push(`node ${p.replace(/^\.\//, "")} --help`);
  if (pkg.scripts?.start) plan.tries.push("npm start");
  if (pkg.scripts?.test) plan.tries.push("npm test");
  if ((pkg.scripts?.start || pkg.scripts?.test) && !plan.apk.includes("npm")) plan.apk.push("npm");
  const main = pkg.main ?? (f.has("index.js") ? "index.js" : null);
  if (main && f.has(main.replace(/^\.\//, ""))) plan.tries.push(`node ${main.replace(/^\.\//, "")}`);
  return plan;
}

function ruby(f) {
  if (!f.has("Gemfile") && !top(f.paths).some((p) => p.endsWith(".gemspec"))) return null;
  const plan = { kind: "Ruby", why: f.has("Gemfile") ? "Gemfile" : top(f.paths).find((p) => p.endsWith(".gemspec")), apk: ["ruby"], setup: [], tries: [] };
  if (f.network && f.has("Gemfile")) {
    plan.apk.push("ruby-bundler");
    plan.setup.push("bundle config set --local path vendor/bundle && bundle install --quiet");
  } else if (f.has("Gemfile")) {
    plan.note = NEEDS_NET;
  }
  for (const p of f.paths.filter((p) => /^(exe|bin)\/[\w.-]+$/.test(p))) plan.tries.push(`${f.network ? "bundle exec " : ""}ruby ${p} --help`);
  return plan;
}

function compiled(f) {
  if (f.has("go.mod")) {
    return { kind: "Go", why: "go.mod", apk: [], setup: [], tries: ["sudo apk add go && go build -o app . && ./app --help"],
      note: "Go builds slowly on an emulated CPU (and the toolchain is about 110 MB); a release with a linux-arm64 binary installs much faster." };
  }
  if (f.has("Cargo.toml")) {
    return { kind: "Rust", why: "Cargo.toml", apk: [], setup: [], tries: ["sudo apk add cargo && cargo build --release"],
      note: "Rust builds very slowly on an emulated CPU and needs the internet for crates; a release with a linux-arm64 binary installs much faster." };
  }
  if (f.has("Makefile") || f.has("makefile") || f.has("GNUmakefile")) {
    const c = f.paths.some((p) => /\.(c|cc|cpp|h)$/.test(p));
    return { kind: c ? "C (make)" : "make", why: f.has("Makefile") ? "Makefile" : "makefile", apk: ["make"], setup: [],
      tries: [c ? "sudo apk add build-base && make" : "make"],
      note: c ? "A C compiler (build-base) is about 80 MB, so it isn't installed until you ask." : undefined };
  }
  return null;
}

function scripts(f) {
  const sh = top(f.paths).filter((p) => /\.(sh|bash)$/.test(p) || f.exec?.has(p));
  if (!sh.length) return null;
  return { kind: "Shell scripts", why: sh[0], apk: sh.some((p) => /\.bash$/.test(p) || /^#!.*bash/.test(f.text(p) ?? "")) ? ["bash"] : [],
    // install/setup scripts change the machine, so they aren't suggested
    setup: [], tries: sh.filter((p) => !/^(install|setup|uninstall)/i.test(p)).slice(0, 3).map((p) => `./${p} --help`) };
}

function docs(f) {
  const md = top(f.paths).filter((p) => /\.md$/i.test(p));
  if (!md.length) return null;
  const readme = md.find((p) => /^readme/i.test(p)) ?? md[0];
  return { kind: "Documentation", why: readme, apk: [], setup: [], tries: [`sudo unboxed-get glow && glow ${readme}`] };
}

export function planFor(files, { network = false } = {}) {
  const f = { ...files, network };
  for (const rule of [python, node, ruby, compiled, scripts, docs]) {
    const plan = rule(f);
    if (plan) {
      plan.tries = unique([...plan.tries, "ls -la"]);
      return plan;
    }
  }
  return null;
}

// A view of a downloaded repo's files (app.js's tree of name -> bytes) for planFor.
export function filesOf(tree, execs = []) {
  const map = new Map();
  const walk = (node, at) => {
    for (const [k, v] of Object.entries(node)) {
      const p = at ? `${at}/${k}` : k;
      if (v instanceof Uint8Array) map.set(p, v);
      else walk(v, p);
    }
  };
  walk(tree, "");
  const dec = new TextDecoder();
  return {
    paths: [...map.keys()],
    has: (p) => map.has(p),
    text: (p) => (map.has(p) ? dec.decode(map.get(p).subarray(0, 256 << 10)) : null),
    exec: new Set(execs),
  };
}
