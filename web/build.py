import hashlib, json, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
decks = [
  ("Veloci-Ramp-Tor (standard reference deck)", "decks/reference_precon.txt", True),
  ("Kinnan cEDH (example list)", "decks/kinnan_plain.txt", False),
  ("Tramplesaurus Rex (unmodified precon)", "candidates/tramplesaurus_rex.txt", False),
  ("Calling All Angels (unmodified precon)", "candidates/calling_all_angels.txt", False),
  ("Explorers of the Deep (unmodified precon)", "candidates/explorers_of_the_deep.txt", False),
  ("Upgraded midrange (hand-tagged example)", "decks/upgraded_midrange.txt", False),
  ("Oracle cEDH (hand-tagged example)", "decks/cedh_oracle.txt", False),
]
data = [{"name": n, "text": (root / p).read_text(), "ref": r} for n, p, r in decks]
blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
tpl = (root / "web/index.template.html").read_text()
# Each file is loaded as <file>?v=<first 10 hex of its SHA-256> and checked against the full hash,
# because those URLs are cached for good: during a deploy a server still on the old version can answer
# a new URL with the old file, and a browser would otherwise keep that copy for a year.
# worker/assets.json gives the Worker the same versions, so it can refuse to let a mismatch be cached.
files = ("sim.js", "cards.json", "brackets.json", "combos.json")
sha = {f: hashlib.sha256((root / "web" / f).read_bytes()).hexdigest() for f in files}
assets = {f: {"v": h[:10], "sha256": h} for f, h in sha.items()}
(root / "web/index.html").write_text(tpl.replace("/*DECKS*/", blob).replace("/*ASSETS*/", json.dumps(assets)))
(root / "worker/assets.json").write_text(json.dumps({f: a["v"] for f, a in assets.items()}, indent=2) + "\n")
print("built web/index.html and worker/assets.json")
