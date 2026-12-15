"""Packs one deck for the WASM goldfish: its card scripts, every token script, the list and the combos.

python3 engine/pack.py <SA-engine cards dir> decks/reference_precon.txt out.json
"""
import json
import os
import re
import sys

cards_dir, deck_path, out_path = sys.argv[1:4]
names = {"Wastes"}
for line in open(deck_path):
    line = line.split("#")[0].split("|")[0].strip()
    m = re.match(r"\d+\s+(.*?)(\s+\([A-Z0-9]+\)\s+\S+)?$", line)
    if m and not line.startswith("COMBO"):
        names.add(m.group(1).replace(" *F*", "").strip())
scripts = {}
for folder, _, files in os.walk(os.path.join(cards_dir, "cardsfolder")):
    for f in files:
        with open(os.path.join(folder, f), errors="replace") as fh:
            text = fh.read()
        name = next((l[5:].strip() for l in text.splitlines() if l.startswith("Name:")), None)
        if name in names and name not in scripts:
            scripts[name] = text
tokens_dir = os.path.join(cards_dir, "tokenscripts")
pack = "".join(f"@@@@ card\n{scripts[n]}\n" for n in sorted(scripts))
pack += "".join(f"@@@@ token {f[:-4]}\n{open(os.path.join(tokens_dir, f)).read()}\n" for f in sorted(os.listdir(tokens_dir)))
combos = open(os.path.join(os.path.dirname(__file__), "..", "web", "combos.json")).read()
json.dump({"pack": pack, "deck": open(deck_path).read(), "combos": combos}, open(out_path, "w"))
print(f"{len(scripts)} of {len(names)} cards packed", file=sys.stderr)
