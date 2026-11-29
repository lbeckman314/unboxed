"""Resolve Alpine packages and their dependencies (recursively, plus install_if
add-ons) from APKINDEX files.

  resolve.py INDEXDIR installed.txt pkg...
      Prints "repo name version size" for each package the guest would download.

  resolve.py --closures INDEXDIR installed.txt pkg...
      For every package those resolve to, prints one line for closures.txt:
      "name bytes file..." -- the files (repo/aarch64/name-version.apk) that
      `apk add name` needs on top of installed.txt, and their total size. The
      guest's apk wrapper installs from these lists without reading the index.
      Then "#size file bytes" for every file, for the page's download sizes.
"""
import sys, re

closures = sys.argv[1] == "--closures"
apkdir, installed_file, wanted = sys.argv[1 + closures], sys.argv[2 + closures], sys.argv[3 + closures:]
pkgs, provides = {}, {}
for repo in ("main", "community"):
    for block in open(f"{apkdir}/{repo}/APKINDEX").read().split("\n\n"):
        f = {}
        for line in block.splitlines():
            if len(line) > 2 and line[1] == ":": f.setdefault(line[0], line[2:])
        if "P" not in f: continue
        p = {"name": f["P"], "ver": f["V"], "size": int(f.get("S", 0)), "repo": repo,
             "deps": f.get("D", "").split(), "prov": f.get("p", "").split(), "prio": int(f.get("k", 0)), "iif": f.get("i", "").split()}
        pkgs.setdefault(p["name"], p)
        for pv in [p["name"]] + p["prov"]:
            provides.setdefault(re.split(r"[=<>~]", pv)[0], []).append(p)
installed = set(open(installed_file).read().split()) if installed_file != "-" else set()

def pick(token):
    name = re.split(r"[=<>~]", token)[0]
    cands = provides.get(name)
    if not cands: raise SystemExit(f"nothing provides {token}")
    for c in cands:
        if c["name"] in installed: return c
    return max(cands, key=lambda c: (c["name"] == name, c["prio"]))

def resolve(names):
    need, stack = {}, list(names)
    def have(tok):
        name = re.split(r"[=<>~]", tok)[0]
        return any(c["name"] in need or c["name"] in installed for c in provides.get(name, []))
    while True:
        while stack:
            tok = stack.pop()
            if tok.startswith("!"): continue
            p = pick(tok)
            if p["name"] in need or p["name"] in installed: continue
            need[p["name"]] = p
            stack += p["deps"]
        # install_if: apk adds a package by itself once everything it names is present
        extra = [p for p in pkgs.values() if p["iif"] and p["name"] not in need and p["name"] not in installed
                 and all(have(t) for t in p["iif"])]
        if not extra: break
        stack += [p["name"] for p in extra]
    return sorted(need.values(), key=lambda p: p["name"])

if closures:
    every = resolve(wanted)
    for top in every:
        files = resolve([top["name"]])
        print(top["name"], sum(p["size"] for p in files),
              *(f'{p["repo"]}/aarch64/{p["name"]}-{p["ver"]}.apk' for p in files))
    # Each file's size, so the page can total a set of packages without
    # counting shared dependencies twice. "#" lines: the guest's apk wrapper
    # only reads lines that start with a package name.
    for p in every:
        print(f'#size {p["repo"]}/aarch64/{p["name"]}-{p["ver"]}.apk {p["size"]}')
else:
    for p in resolve(wanted):
        print(p["repo"], p["name"], p["ver"], p["size"])
