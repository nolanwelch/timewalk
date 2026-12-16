#!/usr/bin/env python3
"""
build_card_db.py: derive goldfish.py tags for every card from Forge's card scripts.

The tags are heuristics read off Forge's rules scripts. They are usually right about what a
card *does*, and often rough about *how much* (X costs, conditional effects).

Usage:
  git clone --depth 1 --filter=blob:none --sparse https://github.com/Card-Forge/forge
  git -C forge sparse-checkout set forge-gui/res/cardsfolder
  python3 build_card_db.py forge/forge-gui/res/cardsfolder cards.json.gz web/cards.json [--engine readings.json]

With --engine, the tags SA-engine measured (probe/, `probe --json readings.json`) replace the
script heuristics for every card it could play; the heuristics stay only for cards it couldn't.

Forge (https://github.com/Card-Forge/forge) is GPL-3.0. This script reads its
card scripts; the output file holds derived tags, not Forge's scripts.
"""
from __future__ import annotations

import gzip
import json
import os
import re
import sys

LAND_WORDS = ("Land", "Forest", "Island", "Swamp", "Mountain", "Plains")


def cmc(mana_cost: str) -> int:
    if not mana_cost or mana_cost == "no cost":
        return 0
    total = 0
    for sym in mana_cost.split():
        if sym.isdigit():
            total += int(sym)
        elif sym in ("X", "Y", "Z"):
            continue
        else:
            total += 1            # W, U, B/P, W/U, 2/W (close enough), C, S ...
    return total


def parse_ability(text: str) -> dict:
    parts = [p.strip() for p in text.split(" | ")]
    head = parts[0]
    d = {}
    m = re.match(r"^(SP|AB|DB)\$\s*(\S+)", head)
    if m:
        d["_kind"], d["_api"] = m[1], m[2]
    for p in parts[1:] + ([head] if not m else []):
        if "$" in p:
            k, v = p.split("$", 1)
            d[k.strip()] = v.strip()
    return d


def num(v, default=1):
    try:
        return int(str(v).lstrip("+"))
    except (TypeError, ValueError):
        return default


def is_land_type(change_type: str) -> bool:
    return any(w in change_type for w in LAND_WORDS) and "nonLand" not in change_type


def parse_file(path: str):
    face = {"K": [], "A": [], "T": [], "S": [], "R": [], "SVar": {}}
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.rstrip("\n")
            if line.startswith("ALTERNATE"):
                break                       # front face only
            if ":" not in line or line.startswith("#"):
                continue
            key, val = line.split(":", 1)
            if key in ("K", "A", "T", "S", "R"):
                face[key].append(val)
            elif key == "SVar":
                if ":" in val:
                    n, v = val.split(":", 1)
                    face["SVar"][n] = v
            elif key in ("Name", "ManaCost", "Types", "PT", "Oracle"):
                face[key] = val
            elif key == "Variant" and ":FlavorName:" in val:
                # Universes Within names, e.g. Baldin, Century Herdmaster for E. Honda, Sumo Champion
                face.setdefault("FlavorNames", []).append(val.split(":FlavorName:", 1)[1].strip())
    return face if "Name" in face else None


def chain(face, ab: dict, depth=0):
    """Yield an ability and every SubAbility it chains to."""
    yield ab
    sub = ab.get("SubAbility")
    if sub and depth < 12 and sub in face["SVar"]:
        yield from chain(face, parse_ability(face["SVar"][sub]), depth + 1)


def tags_for(face) -> dict:
    types = face.get("Types", "")
    t = {"cost": cmc(face.get("ManaCost", ""))}
    is_land = "Land" in types.split()
    is_creature = "Creature" in types.split()
    is_spell = any(x in types.split() for x in ("Instant", "Sorcery"))
    oracle = face.get("Oracle", "").replace("\\n", " ")
    if is_land:
        t["land"] = True
        if re.search(r"enters( the battlefield)? tapped", oracle) \
                and not re.search(r"unless|you may pay|If you don't", oracle):
            t["tapped"] = True
        return t
    if is_creature:
        t["creature"] = True
        pt = face.get("PT", "0/0").split("/")[0]
        t["power"] = num(pt, 0)
    if "Haste" in face["K"]:
        t["haste"] = True
    t["spell" if is_spell else "perm"] = True
    if "Legendary" in types and (is_creature or "can be your commander" in oracle):
        t["_legend"] = True

    no_untap = any("Event$ Untap" in r and "Card.Self" in r and "CantHappen" in r
                   for r in face["R"])

    roots = []                                       # (context, ability)
    for a in face["A"]:
        ab = parse_ability(a)
        if ab.get("_kind") == "SP":
            roots.append(("spell", ab))
        elif ab.get("_kind") == "AB":
            roots.append(("activated", ab))
    for trig in face["T"]:
        tp = parse_ability("X$ X | " + trig)
        ex = tp.get("Execute")
        if not ex or ex not in face["SVar"]:
            continue
        mode = tp.get("Mode", "")
        if (mode == "ChangesZone" and tp.get("Destination") == "Battlefield"
                and "Card.Self" in tp.get("ValidCard", "")):
            ctx = "etb"
        elif mode in ("Phase", "SpellCast", "Attacks", "DamageDone", "Drawn",
                      "ChangesZone", "LandPlayed", "CounterAdded"):
            ctx = "recurring"
        else:
            continue
        roots.append((ctx, parse_ability(face["SVar"][ex])))

    mana = ritual = draw = dpt = drain = dpturn = ramp = l2h = anthem = 0
    overrun = 0
    flags = set()
    for ctx, root in roots:
        prev_draw = 0
        cost = root.get("Cost", "")
        repeat_tap = ctx == "activated" and re.search(r"(^|\s)T(\s|$)", cost) \
            and "Sac<" not in cost
        for ab in chain(face, root):
            api = ab.get("_api", "")
            if api in ("Mana", "ManaReflected"):
                amt = num(ab.get("Amount", 1))
                if ctx == "spell" or "Sac<1/CARDNAME>" in cost or no_untap:
                    ritual = max(ritual, amt)
                elif ctx == "activated" and repeat_tap:
                    mana = max(mana, amt)
            elif api == "ChangeZone":
                o, d = ab.get("Origin", ""), ab.get("Destination", "")
                ct = ab.get("ChangeType", "")
                n = num(ab.get("ChangeNum", 1))
                gives_away = any("Targeted" in str(v) for k, v in ab.items()
                                 if k in ("DefinedPlayer", "Defined", "GainControl"))
                if o == "Library" and ctx in ("spell", "etb", "activated") and not gives_away:
                    if is_land_type(ct) or "IsRemembered" in ct and "Land" in ct:
                        if d == "Battlefield":
                            ramp += n
                        elif d == "Hand":
                            l2h += n
                    elif ct and d in ("Hand", "Library", "Battlefield"):
                        flags.add("tutor")
                elif o == "Battlefield" and "ValidTgts" in ab and \
                        d in ("Exile", "Hand", "Graveyard", "Library") and \
                        "YouCtrl" not in ab.get("ValidTgts", ""):
                    flags.add("removal")
                elif o == "Hand" and d == "Library" and prev_draw:
                    draw -= min(n, prev_draw - 1) if ctx in ("spell", "etb") else 0
            elif api in ("Destroy", "Sacrifice") and ("ValidTgts" in ab or
                                                      "Opponent" in ab.get("Defined", "")):
                if "YouCtrl" not in ab.get("ValidTgts", ""):
                    flags.add("removal")
            elif api == "DealDamage" and "ValidTgts" in ab:
                vt = ab["ValidTgts"]
                if any(w in vt for w in ("Creature", "Any", "Permanent", "Planeswalker")):
                    flags.add("removal")
            elif api in ("DestroyAll", "DamageAll") or (
                    api == "ChangeZoneAll" and ab.get("Origin") == "Battlefield"):
                vc = ab.get("ValidCards", "")
                if "Creature" in vc or "Permanent" in vc or api == "DamageAll":
                    if "YouCtrl" not in vc:
                        flags.add("wipe")
            elif api == "PumpAll":
                vc = ab.get("ValidCards", "")
                att = ab.get("NumAtt", "")
                if "YouCtrl" in vc and att.startswith("+"):
                    v = att[1:]
                    if ctx in ("spell", "etb"):
                        overrun = "X" if not v.isdigit() else max(num(v), overrun if overrun != "X" else 0)
                elif "Creature" in vc and "YouCtrl" not in vc and \
                        ab.get("NumDef", "").startswith("-"):
                    flags.add("wipe")
            elif api == "Counter":
                if ctx == "spell":
                    flags.add("counter")
            elif api == "Draw":
                n = num(ab.get("NumCards", 1), 1)
                if ctx in ("spell", "etb"):
                    draw += n
                    prev_draw = n
                elif ctx == "recurring" or repeat_tap:
                    dpt = max(dpt, min(n, 2))
            elif api == "Dig" and ab.get("DestinationZone", "Hand") == "Hand":
                n = num(ab.get("ChangeNum", 1), 1)
                if ctx in ("spell", "etb"):
                    draw += n
                elif ctx == "recurring" or repeat_tap:
                    dpt = max(dpt, min(n, 2))
            elif api in ("LoseLife", "DealDamage"):
                who = ab.get("Defined", "")
                if "Opponent" in who:
                    n = num(ab.get("LifeAmount", ab.get("NumDmg", 1)), 1)
                    if ctx in ("spell", "etb"):
                        drain += n
                    elif ctx == "recurring":
                        dpturn = max(dpturn, n)
            elif api == "AddTurn":
                flags.add("extra_turn")
            elif api == "WinsGame" and ctx == "etb":
                flags.add("_etbwin")
            elif api == "WinsGame" and ctx == "spell" and \
                    "ConditionCheckSVar" not in ab and "Condition" not in ab:
                flags.add("win")

    for s in face["S"]:
        sp = parse_ability("X$ X | " + s)
        if sp.get("Mode") == "AlternativeCost" and "Self" in s:
            toks = sp.get("Cost", "x").split()
            if toks and all(tk == "0" or "<" in tk for tk in toks):
                t["cost"] = 0            # pitch / free spells (Force of Will, Fierce Guardianship)
        if sp.get("Mode") == "Continuous" and "Creature.YouCtrl" in sp.get("Affected", "") \
                and sp.get("AddPower", "").lstrip("+").isdigit():
            anthem = max(anthem, int(sp["AddPower"].lstrip("+")))

    for key, val in (("mana", mana), ("ritual", ritual), ("draw", max(draw, 0)),
                     ("draw_per_turn", dpt), ("drain", drain),
                     ("drain_per_turn", dpturn), ("ramp_lands", ramp),
                     ("land_to_hand", l2h), ("anthem", anthem)):
        if val:
            t[key] = val
    if t.get("ritual") and t.get("perm") and not t.get("mana"):
        t.pop("perm")                  # Lotus Petal, Mana Vault: one-shot mana
        t["spell"] = True
    if overrun:
        t["overrun"] = overrun
    for f in sorted(flags):
        t[f] = True
    return t


FLAGS = ("perm", "creature", "land", "tapped", "haste", "counter", "removal", "wipe", "tutor",
         "extra_turn")


def apply_engine(t: dict, reading: dict) -> dict:
    """The card's tags with SA-engine's reading in place of the heuristics it measured."""
    t = dict(t)
    if t.get("spell") and t.get("ritual") and reading.get("perm"):
        # Lotus Petal, Mana Vault: one-shot mana stays a ritual spell.
        reading = {k: v for k, v in reading.items() if k not in ("perm", "mana")}
    for k, v in reading.items():
        if k == "win":
            if not v:
                t.pop("win", None)
                t.pop("_etbwin", None)
            elif not t.get("_etbwin"):
                t["win"] = True
        elif k in FLAGS:
            if v:
                t[k] = True
            else:
                t.pop(k, None)
        elif v or k == "cost":
            t[k] = v
        else:
            t.pop(k, None)
    if "perm" in reading or "land" in reading:
        if t.get("land"):
            for k in ("perm", "spell", "creature", "power"):
                t.pop(k, None)
        elif t.get("perm"):
            t.pop("spell", None)
        else:
            t["spell"] = True
        if not t.get("creature"):
            for k in ("power", "haste"):
                t.pop(k, None)
        elif "power" not in t:
            t["power"] = 0
    return t


def web_rows(db: dict) -> list:
    """web/cards.json rows for sim.js: [name, "tag string"], and [flavor name, "", real name]."""
    def fmt(tags):
        out = []
        for k in sorted(tags):
            v = tags[k]
            if k == "_legend":
                continue
            out.append(k if v is True else f"{k}={','.join(map(str, v))}" if isinstance(v, list) else f"{k}={v}")
        return " ".join(out)
    rows = []
    for key, e in db.items():
        rows.append([e["name"], fmt(e["tags"])] if key == e["name"].lower() else [e["alias"], "", e["name"]])
    return sorted(rows)


def main():
    args = sys.argv[1:]
    engine = {}
    if "--engine" in args:
        i = args.index("--engine")
        with open(args[i + 1], encoding="utf-8") as fh:
            engine = json.load(fh)
        del args[i:i + 2]
    if len(args) not in (2, 3):
        sys.exit(__doc__)
    src, out = args[0], args[1]
    db, flavor = {}, {}
    for root, _, files in os.walk(src):
        for fn in files:
            if not fn.endswith(".txt"):
                continue
            face = parse_file(os.path.join(root, fn))
            if not face:
                continue
            try:
                tags = tags_for(face)
            except Exception as e:                       # keep going on odd scripts
                print(f"skip {fn}: {e}", file=sys.stderr)
                continue
            if face["Name"] in engine:
                tags = apply_engine(tags, engine[face["Name"]])
            db[face["Name"].lower()] = {"name": face["Name"],
                                        "type": face.get("Types", ""),
                                        "tags": tags}
            for f in face.get("FlavorNames", []):
                flavor[f] = face["Name"].lower()
    # A flavor name looks up its card's entry, unless a real card already has that name.
    for f, key in sorted(flavor.items()):
        if f.lower() not in db:
            db[f.lower()] = {**db[key], "alias": f}
    with gzip.open(out, "wt", encoding="utf-8") as fh:
        json.dump(db, fh, separators=(",", ":"), sort_keys=True)
    print(f"wrote {len(db)} cards and flavor names to {out}")
    if len(args) == 3:
        with open(args[2], "w", encoding="utf-8") as fh:
            fh.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False) for r in web_rows(db)) + "\n]\n")
        print(f"wrote {args[2]}")


if __name__ == "__main__":
    main()
