#!/usr/bin/env python3
"""
build_combo_db.py: snapshot Commander Spellbook's combos into web/combos.json.

Commander Spellbook (https://commanderspellbook.com), the database behind
EDHREC's combo pages, publishes every combo as one bulk file and asks clients
to download that on a schedule rather than page through the API. This script
keeps the combos that win, with 2 to 4 cards, in a compact form that
goldfish.py and web/sim.js read to find combos in a decklist automatically.

A combo is kept when one of its results is a win: "Win the game", "Each
opponent loses the game", an infinite or near-infinite damage or life-loss
loop, infinite turns, or infinite mana. Infinite mana counts because nearly
every deck that assembles it has something to spend it on, and the Commander
bracket rules treat those combos as two-card combos too.

Usage:
  python3 build_combo_db.py                      # download the bulk file
  python3 build_combo_db.py variants.json.gz     # or read a local copy
"""
import gzip, json, pathlib, re, sys, unicodedata, urllib.error, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent
# The API docs point to a bulk export at /variants.json.gz; these are the places it has lived.
URLS = (
    "https://json.commanderspellbook.com/variants.json.gz",
    "https://json.commanderspellbook.com/variants.json",
    "https://backend.commanderspellbook.com/variants.json.gz",
    "https://backend.commanderspellbook.com/variants.json",
)
UA = "timewalk/1.0 (+https://timewalk.nwe.dev; https://github.com/nolanwelch/timewalk)"
MAX_CARDS = 4

WIN = re.compile(
    r"^(win the game.*"
    r"|each opponent loses the game"
    r"|target opponent loses the game"
    r"|(near-)?infinite (combat )?damage( to (each opponent|opponents|one opponent|all players|any target))?"
    r"|(near-)?infinite (lifeloss|life loss)( for (each|target) opponent)?"
    r"|infinite turns"
    r"|infinite( \w+)? mana.*)$", re.I)


def norm(name: str) -> str:
    """Lowercase with accents stripped, as in sim.js and goldfish.py."""
    name = name.lower().replace("æ", "ae").replace("’", "'")
    return "".join(ch for ch in unicodedata.normalize("NFKD", name) if not unicodedata.combining(ch))


def load_bulk(src):
    if src is None:
        for url in URLS:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Encoding": "identity"})
            try:
                with urllib.request.urlopen(req, timeout=300) as r:
                    raw = r.read()
                print(f"downloaded {url} ({len(raw) / 1e6:.1f} MB)")
                break
            except urllib.error.HTTPError as e:
                print(f"{url}: HTTP {e.code}")
        else:
            sys.exit("Commander Spellbook's bulk export wasn't found at any known address.")
    else:
        raw = pathlib.Path(src).read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return json.loads(raw)


def main():
    bulk = load_bulk(sys.argv[1] if len(sys.argv) > 1 else None)
    with gzip.open(ROOT / "cards.json.gz", "rt", encoding="utf-8") as fh:
        db = json.load(fh)
    canon = {}
    for entry in db.values():               # cards.json.gz maps lowercased name -> {"name": ..., "tags": ...}
        canon.setdefault(norm(entry["name"]), entry["name"])

    def find(name):
        n = norm(name)
        return canon.get(n) or (canon.get(n.split("//")[0].strip()) if "//" in n else None)

    index, combos, missing, kept_ids = {}, [], set(), set()
    for v in bulk["variants"]:
        if v.get("status") != "OK" or not v.get("legalities", {}).get("commander", False):
            continue
        if not any(WIN.match(p["feature"]["name"].strip()) for p in v.get("produces", [])):
            continue
        uses = v.get("uses", [])
        if not 2 <= sum(u.get("quantity", 1) for u in uses) <= MAX_CARDS or any(u.get("quantity", 1) > 1 for u in uses):
            continue
        found = [(find(u["card"]["name"]), u) for u in uses]
        lost = [u["card"]["name"] for n, u in found if not n]
        if lost:
            missing.update(lost)
            continue
        pieces = []
        for name, u in found:
            i = index.setdefault(name, len(index))
            pieces.append(~i if u.get("mustBeCommander") else i)
        key = tuple(sorted(pieces))
        if key in kept_ids:
            continue
        kept_ids.add(key)
        combos.append([v["id"], *sorted(pieces, key=lambda x: x if x >= 0 else ~x)])

    out = {
        "source": "Commander Spellbook, https://commanderspellbook.com",
        "built": bulk.get("timestamp"),
        "note": "Each combo is [id, card...]. A card is an index into names; ~index (negative) means it must be the commander.",
        "names": sorted(index, key=index.get),
        "combos": combos,
    }
    path = ROOT / "web" / "combos.json"
    path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")))
    print(f"wrote {path.relative_to(ROOT)}: {len(combos)} winning combos over {len(index)} cards "
          f"({len(missing)} card names not in cards.json.gz, skipped)")


if __name__ == "__main__":
    main()
