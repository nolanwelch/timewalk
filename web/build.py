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
# Version the worker and its data by content, so a browser never pairs a new page with an old cached sim.js.
version = hashlib.sha256(b"".join((root / "web" / f).read_bytes() for f in ("sim.js", "cards.json", "brackets.json", "combos.json"))).hexdigest()[:10]
(root / "web/index.html").write_text(tpl.replace("/*DECKS*/", blob).replace("/*VERSION*/", version))
print("built web/index.html")
