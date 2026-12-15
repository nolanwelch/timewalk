#!/usr/bin/env python3
"""
goldfish.py: score Commander decks in Time Walks, the command-line version of Timewalk.

It is a rough model, not a rules engine. Check its assumptions before relying on it.

Idea
----
A Time Walk is worth exactly one turn of clock. So we measure a deck by how
many table rounds it needs to win, and compare that with a reference deck.

  T          round on which the deck wins a game (infinity if it never does)
  T*         -log_b E[b^-T], a "discounted" kill round (b = 2 by default).
             Fast starts count extra and games the deck can't win count as 0.
  speed      T0* - T* in pure goldfish (T0* = reference deck)
  fragility  T*(disrupted) - T*(goldfish): turns lost to a standard table
  interfere  turns your interaction adds to the reference deck's clock
  Δ (delta)  (T0*_dis - T*_dis) + lambda * (interfere - interfere_0)

The reference deck scores exactly 0. Every term is measured in Time Walks.

Usage
-----
  python3 goldfish.py decks/*.txt --baseline decks/reference_precon.txt
  python3 goldfish.py decks/my_deck.txt --show-game 1     # play-by-play log

Deck format (see README.md): one line per card group,
  <count> <name> | tag tag key=value ...
"""
from __future__ import annotations

import argparse
import gzip
import json
import math
import os
import random
import re
import statistics
import sys
import unicodedata
from dataclasses import dataclass, field, fields, replace

INF = math.inf
TOTAL_LIFE = 120          # three opponents at 40 each
MAX_ROUNDS = 20
MAX_EXTRA_TURNS_PER_ROUND = 4


# --------------------------------------------------------------------------
# Cards and decks
# --------------------------------------------------------------------------
@dataclass(frozen=True)
class Card:
    name: str
    cost: int = 0
    land: bool = False
    tapped: bool = False        # land enters tapped
    creature: bool = False
    power: int = 0
    haste: bool = False
    mana: int = 0               # mana per turn while on the battlefield
    ritual: int = 0             # one-shot mana (spell or sacrificed rock)
    draw: int = 0               # cards drawn on resolution
    draw_per_turn: int = 0
    drain: int = 0              # each opponent loses N on resolution
    drain_per_turn: int = 0     # each opponent loses N every upkeep
    ramp_lands: int = 0         # lands from library to battlefield (tapped)
    land_to_hand: int = 0       # lands from library to hand
    tutor: bool = False
    combo: tuple = ()           # names of combos this card belongs to
    hold: bool = False          # only cast as part of a full combo turn
    removal: bool = False
    counter: bool = False
    wipe: bool = False
    anthem: int = 0             # +N power to your creatures
    overrun: object = 0         # int, or "X" = number of creatures you control
    win: bool = False           # resolving it wins the game
    extra_turn: bool = False
    commander: bool = False
    perm: bool = False          # force "permanent"
    spell: bool = False         # force "instant/sorcery"

    @property
    def is_permanent(self) -> bool:
        if self.spell:
            return False
        return bool(self.perm or self.land or self.creature or self.mana
                    or self.draw_per_turn or self.drain_per_turn or self.anthem)

    @property
    def is_mana(self) -> bool:
        return self.mana > 0 or self.ramp_lands > 0

    @property
    def is_key(self) -> bool:
        """Spells a table is likely to counter."""
        return bool(self.combo or self.overrun or self.win or self.extra_turn
                    or self.tutor or self.draw_per_turn or self.drain_per_turn)


@dataclass
class Deck:
    name: str
    library: list
    commanders: list
    combos: dict                # combo name -> sorted tuple of card names


_INT_FIELDS = {f.name for f in fields(Card) if f.type in ("int", int)}
_BOOL_FIELDS = {f.name for f in fields(Card) if f.type in ("bool", bool)}


# ---- card database (derived from Forge's card scripts by build_card_db.py) --
_DB = None
DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cards.json.gz")
COMBO_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web", "combos.json")
USE_COMBOS = True          # --no-combos turns off the Commander Spellbook lookup
LAST_FOUND = []            # combos found in the most recently loaded deck, for --tag
_COMBOS = None


def combo_index():
    """Winning combos from web/combos.json (see build_combo_db.py), indexed by first card."""
    global _COMBOS
    if _COMBOS is None:
        _COMBOS = {}
        try:
            with open(COMBO_PATH, encoding="utf-8") as fh:
                data = json.load(fh)
        except FileNotFoundError:
            return _COMBOS
        names = data["names"]
        for cid, *pieces in data["combos"]:
            ps = [(names[~k if k < 0 else k], k < 0) for k in pieces]
            _COMBOS.setdefault(ps[0][0], []).append((cid, ps))
    return _COMBOS


def find_combos(cards):
    """Commander Spellbook combos whose cards are all in the list, smallest first; a combo
    that contains another found combo is dropped. At most 40, as in sim.js."""
    in_deck = dict.fromkeys(c.name for c in cards)   # list order, not set order, so runs repeat (and match sim.js)
    cmdrs = {c.name for c in cards if c.commander}
    hits = [(cid, ps) for n in in_deck for cid, ps in combo_index().get(n, [])
            if all(name in in_deck and (not must or name in cmdrs) for name, must in ps)]
    hits.sort(key=lambda h: len(h[1]))
    kept = []
    for cid, ps in hits:
        names = {n for n, _ in ps}
        if not any(set(k[1]) <= names for k in kept):
            kept.append((cid, [n for n, _ in ps]))
        if len(kept) == 40:
            break
    return kept


def card_db() -> dict:
    global _DB
    if _DB is None:
        try:
            with gzip.open(DB_PATH, "rt", encoding="utf-8") as fh:
                _DB = json.load(fh)
        except FileNotFoundError:
            _DB = {}
    return _DB


_NORM = None


def norm(name: str) -> str:
    """Lowercase, accents stripped (Lim-Dûl -> lim-dul, Æther -> aether)."""
    name = name.lower().replace("æ", "ae").replace("\u2019", "'")
    return "".join(ch for ch in unicodedata.normalize("NFKD", name)
                   if not unicodedata.combining(ch))


def lookup(name: str):
    global _NORM
    db = card_db()
    key = name.lower()
    entry = db.get(key)
    if entry is None and "//" in key:
        entry = db.get(key.split("//")[0].strip())
    if entry is None:
        if _NORM is None:
            _NORM = {}
            for k, v in db.items():
                _NORM.setdefault(norm(k), v)
        n = norm(name)
        entry = _NORM.get(n) or (_NORM.get(n.split("//")[0].strip()) if "//" in n else None)
    return entry


SECTION_RE = re.compile(
    r"^(?://\s*)?(commanders?|deck|main\s*deck|mainboard|main|sideboard|maybeboard|"
    r"considering|companion|tokens?)\s*:?\s*(?:\(\d+\))?$", re.I)
SKIP_SECTIONS = ("sideboard", "maybeboard", "considering", "token")


def clean_name(name: str):
    is_cmdr = "*CMDR*" in name.upper() or "[COMMANDER" in name.upper()   # Moxfield or Archidekt
    name = re.sub(r"\*[A-Za-z]+\*", "", name)                   # *F*, *CMDR*
    name = re.sub(r"\[[^\]]*\]", "", name)                      # [Ramp] categories
    name = re.sub(r"\s+\([A-Za-z0-9]{2,6}\)(\s+\S+)?\s*$", "", name)   # (SET) 123
    name = name.replace("’", "'").strip()
    return name, is_cmdr


def parse_tags(tags: str, where: str) -> dict:
    kw = {}
    for tok in tags.split():
        if "=" in tok:
            k, v = tok.split("=", 1)
            if k == "combo":
                kw[k] = tuple(x for x in v.split(",") if x)
            elif k == "overrun" and v.upper() == "X":
                kw[k] = "X"
            elif k in _INT_FIELDS or k == "overrun":
                kw[k] = int(v)
            else:
                sys.exit(f"{where}: unknown key {k!r}")
        elif tok in _BOOL_FIELDS:
            kw[tok] = True
        else:
            sys.exit(f"{where}: unknown tag {tok!r}")
    return kw


def load_cards(path: str):
    """Return (cards, combo specs, notes). Accepts tagged lines, plain decklists
    (Moxfield/Archidekt/MTGO style, looked up in cards.json.gz), or a mix."""
    cards, combo_specs, unknown, etbwin = [], [], [], set()
    entries = []                            # (card, count, block) to find an MTGO-style commander
    section, block = "deck", 0
    with open(path, encoding="utf-8") as fh:
        for lineno, raw in enumerate(fh, 1):
            where = f"{path}:{lineno}"
            line = re.split(r"(?:^|\s)#", raw.rstrip("\n"), maxsplit=1)[0].strip()
            if not line:
                if section.startswith("commander"):
                    section = "deck"        # a blank line ends the commander block
                if entries and entries[-1][2] == block:
                    block += 1
                continue
            m = re.match(r"^commanders?\s*:\s*(\S.*)$", line, re.I)
            if m:                           # one-line form: "Commander: Name"
                section, line = "commander-inline", m[1]
            m = re.match(r"^COMBO\s*:?\s*(.+)$", line, re.I)
            if m:
                combo_specs.append((m[1], where))
                continue
            m = SECTION_RE.match(line)
            if m:
                section = m[1].lower()
                continue
            if section.startswith(SKIP_SECTIONS):
                continue
            if line.startswith("//"):       # other "// Creatures"-style category headers
                continue
            m = re.match(r"^(\d+)x?\s+(.+)$", line)
            count, rest = (int(m[1]), m[2]) if m else (1, line)
            name, _, tags = rest.partition("|")
            name, is_cmdr = clean_name(name)
            entry = lookup(name)
            kw = {}
            if entry:
                name = entry["name"]
                for k, v in entry["tags"].items():
                    if k == "_etbwin":
                        etbwin.add(name)
                    elif not k.startswith("_"):
                        kw[k] = v
            elif not tags.strip():
                unknown.append(f"{where}: {name}")
                continue
            kw.update(parse_tags(tags, where))
            if is_cmdr or section.startswith("commander"):
                kw["commander"] = True
            card = Card(name=name, **kw)
            cards.extend([card] * count)
            entries.append((card, count, block))
            if section == "commander-inline":
                section = "deck"
    # MTGO puts the commander alone after a blank line at the end of the list.
    lb = entries[-1][2] if entries else 0
    last = [e for e in entries if e[2] == lb]
    if not any(c.commander for c in cards) and lb > 0 and len(last) == 1 and last[0][1] == 1:
        old = last[0][0]
        cards = [replace(old, commander=True) if c is old else c for c in cards]
    if unknown:
        hint = "" if card_db() else " (cards.json.gz not found next to goldfish.py)"
        sys.exit("Unknown cards; fix the name or add tags after a '|'" + hint +
                 ":\n  " + "\n  ".join(unknown))

    # Combos from Commander Spellbook, unless the list already declares the same one.
    global LAST_FOUND
    LAST_FOUND = find_combos(cards) if USE_COMBOS else []
    declared = set()
    for spec, _ in combo_specs:
        ns = []
        for piece in spec.split("+"):
            n, _ = clean_name(piece.replace("*", ""))
            e = lookup(n)
            ns.append(e["name"] if e else n)
        declared.add(frozenset(ns))
    combo_specs += [(names, "Commander Spellbook") for _, names in LAST_FOUND if frozenset(names) not in declared]

    # COMBO lines: "COMBO Thassa's Oracle + Demonic Consultation"; '*' marks hold.
    by_name = {c.name: c for c in cards}
    for i, (spec, where) in enumerate(combo_specs, 1):
        cname = f"combo{i}"
        for piece in (spec if isinstance(spec, list) else spec.split("+")):
            star = not isinstance(spec, list) and "*" in piece
            if isinstance(spec, list):
                pname = piece
            else:
                pname, _ = clean_name(piece.replace("*", ""))
            entry = lookup(pname)
            pname = entry["name"] if entry else pname
            if pname not in by_name:
                sys.exit(f"{where}: a COMBO line names {pname}, but it isn't in the list")
            old = by_name[pname]
            hold = old.hold or star or not old.is_permanent or pname in etbwin
            new = replace(old, combo=old.combo + (cname,), hold=hold)
            cards = [new if c is old else c for c in cards]
            by_name[pname] = new
    return cards


SIMULATED = ("mana", "ritual", "draw", "draw_per_turn", "drain", "drain_per_turn",
             "ramp_lands", "land_to_hand", "tutor", "combo", "removal", "counter",
             "wipe", "anthem", "overrun", "win", "extra_turn")


def format_card(c: Card, count: int) -> str:
    parts = []
    for f in fields(Card):
        if f.name == "name":
            continue
        v = getattr(c, f.name)
        if v in (False, 0, (), "") and not (f.name == "cost" and not c.land):
            continue
        if v is True:
            parts.append(f.name)
        elif f.name == "combo":
            parts.append("combo=" + ",".join(v))
        else:
            parts.append(f"{f.name}={v}")
    return f"{count} {c.name} | {' '.join(parts)}"


def tag_report(path: str):
    cards = load_cards(path)
    counts = {}
    for c in cards:
        counts[c] = counts.get(c, 0) + 1
    print(f"# Tags for {path} (derived from Forge card scripts)")
    blank = []
    for c, n in counts.items():
        print(format_card(c, n))
        if not c.land and not c.creature and not any(getattr(c, k) for k in SIMULATED):
            blank.append(c.name)
    if LAST_FOUND:
        print("\n# Combos found on Commander Spellbook (https://commanderspellbook.com/combo/<id>):\n#   "
              + "\n#   ".join(f"{' + '.join(names)}  ({cid})" for cid, names in LAST_FOUND))
    if blank:
        print("\n# These cards have no simulated effect. If they matter, add tags after"
              " a '|' in your decklist:\n#   " + "\n#   ".join(blank))


def parse_deck(path: str) -> Deck:
    cards = load_cards(path)
    commanders = [c for c in cards if c.commander]
    library = [c for c in cards if not c.commander]
    if len(library) < 8:                # an opening hand plus one draw
        sys.exit(f"{path} has only {len(cards)} card{'' if len(cards) == 1 else 's'}, too few to play a game")
    if len(cards) != 100:
        print(f"warning: {path} has {len(cards)} cards (expected 100)",
              file=sys.stderr)
    combos: dict = {}
    for c in dict.fromkeys(cards):
        for cname in c.combo:
            combos.setdefault(cname, set()).add(c.name)
    combos = {k: tuple(sorted(v)) for k, v in sorted(combos.items())}
    for k, v in combos.items():
        if len(v) < 2:
            print(f"warning: {path}: combo {k!r} has only one piece", file=sys.stderr)
    name = re.sub(r"\.txt$", "", path.split("/")[-1])
    return Deck(name, library, commanders, combos)


# --------------------------------------------------------------------------
# Disruption from the rest of the table
# --------------------------------------------------------------------------
@dataclass
class Disruption:
    removal_every: int = 0      # remove your best permanent every N rounds
    removal_start: int = 3
    wipe_rounds: tuple = ()
    counter_rate: float = 0.0   # chance each key spell is countered
    events: list = field(default_factory=list)   # [(round, kind)] from a real deck

    def end_of_round(self, r: int) -> list:
        kinds = [k for (er, k) in self.events if er == r]
        if (self.removal_every and r >= self.removal_start
                and (r - self.removal_start) % self.removal_every == 0):
            kinds.append("removal")
        if r in self.wipe_rounds:
            kinds.append("wipe")
        return kinds


NO_DISRUPTION = Disruption()


# --------------------------------------------------------------------------
# One game
# --------------------------------------------------------------------------
class Perm:
    __slots__ = ("card", "sick")

    def __init__(self, card: Card, sick: bool):
        self.card = card
        self.sick = sick


class Game:
    def __init__(self, deck: Deck, rng: random.Random, dis: Disruption,
                 log: bool = False):
        self.deck = deck
        self.rng = rng
        self.dis = dis
        self.combos = deck.combos
        self.command = list(deck.commanders)
        self.casts = {c.name: 0 for c in deck.commanders}
        self.hand: list = []
        self.library: list = []
        self.bf: list = []
        self.gy: list = []
        self.damage = 0
        self.events: list = []       # interaction we cast: (round, kind)
        self.armed_counters = 0
        self.round = 0
        self.pool = 0
        self.land_played = False
        self.extra_turns = 0
        self.overrun_bonus = 0
        self.all_haste = False
        self.won = False
        self.lost = False
        self.logging = log
        self.lines: list = []

    # ---- utilities -------------------------------------------------------
    def log(self, msg: str):
        if self.logging:
            self.lines.append(f"  R{self.round}: {msg}")

    def draw(self, n: int):
        for _ in range(n):
            if not self.library:
                self.lost = True          # decked
                return
            self.hand.append(self.library.pop())

    def bf_names(self):
        return {p.card.name for p in self.bf}

    def creatures(self):
        return [p for p in self.bf if p.card.creature]

    def anthem_total(self):
        return sum(p.card.anthem for p in self.bf)

    def mana_sources(self):
        return sum(1 if p.card.land else p.card.mana for p in self.bf)

    def mana_available(self):
        m = 0
        for p in self.bf:
            c = p.card
            if c.land:
                m += 0 if p.sick else 1
            elif c.mana and not (c.creature and p.sick):
                m += c.mana
        return m

    # ---- opening hand ----------------------------------------------------
    @staticmethod
    def keepable(hand) -> bool:
        lands = sum(c.land for c in hand)
        cheap = sum(1 for c in hand if not c.land and c.cost <= 2
                    and (c.is_mana or c.ritual))
        if 3 <= lands <= 5:
            return True
        if lands == 2 and cheap >= 1:
            return True
        return lands == 1 and cheap >= 2

    def mulligan(self):
        # Commander: first mulligan is free, then London mulligan.
        for attempt in range(4):
            self.library = list(self.deck.library)
            self.rng.shuffle(self.library)
            self.hand = [self.library.pop() for _ in range(7)]
            if self.keepable(self.hand) or attempt == 3:
                break
        for _ in range(max(0, attempt - 1)):
            lands = [c for c in self.hand if c.land]
            if len(lands) > 3:
                worst = lands[0]
            else:
                spells = [c for c in self.hand if not c.land]
                worst = max(spells, key=lambda c: c.cost) if spells else self.hand[0]
            self.hand.remove(worst)
            self.library.insert(0, worst)          # bottom of library
        self.log(f"kept {len(self.hand)} after {attempt} mulligan(s)")

    # ---- targets ---------------------------------------------------------
    def tutor_target(self):
        lib_by_name = {}
        for c in self.library:
            lib_by_name.setdefault(c.name, c)
        have = self.bf_names() | {c.name for c in self.hand}
        best = None
        for pieces in self.combos.values():
            missing = [n for n in pieces if n not in have]
            if missing and all(n in lib_by_name for n in missing):
                # Fewest missing pieces first, then the cheapest to finish.
                key = (len(missing), sum(lib_by_name[n].cost for n in missing))
                if best is None or key < best[0]:
                    piece = min(missing, key=lambda n: (lib_by_name[n].cost, n))
                    best = (key, lib_by_name[piece])
        if best:
            return best[1]
        if self.mana_sources() < 5:
            ramp = [c for c in lib_by_name.values() if c.is_mana and not c.land]
            if ramp:
                return max(ramp, key=lambda c: (c.mana + c.ramp_lands, -c.cost))
        threats = [c for c in lib_by_name.values() if not c.land]
        if not threats:
            return None
        return max(threats, key=lambda c: (bool(c.win), bool(c.overrun),
                                           c.draw_per_turn + c.drain_per_turn,
                                           c.power))

    def threat_score(self, p: Perm) -> float:
        c = p.card
        if c.land:
            return -1
        s = 0.0
        if c.combo:
            s = 100
        if c.draw_per_turn or c.drain_per_turn:
            s = max(s, 80 + 5 * (c.draw_per_turn + c.drain_per_turn))
        if c.anthem:
            s = max(s, 60 + 5 * c.anthem)
        if c.creature:
            s = max(s, 20 + 5 * c.power)
        if c.mana:
            s = max(s, 25 + 5 * c.mana)
        if c.commander:
            s += 30
        return s

    def remove_perm(self, p: Perm):
        self.bf.remove(p)
        if p.card.commander:
            self.command.append(p.card)
        else:
            self.gy.append(p.card)

    # ---- casting ---------------------------------------------------------
    def cost_of(self, c: Card) -> int:
        if c.commander and c in self.command:
            return c.cost + 2 * self.casts[c.name]
        return c.cost

    def is_held(self, c: Card) -> bool:
        if c.land or c.hold or c.counter or c.overrun:
            return True
        if c.ritual and not c.is_permanent:
            return True
        if (c.removal or c.wipe) and not c.is_permanent:
            if c.wipe:
                return not (self.round >= 4 and not self.creatures())
            return True                     # cast in the end step
        return False

    def candidates(self):
        out = [c for c in self.hand if not self.is_held(c)]
        out += [c for c in self.command if not c.overrun]
        return out

    def priority(self, c: Card) -> float:
        if c.win:
            return 1000
        if c.extra_turn:
            return 300
        if c.is_mana:
            return 200 if self.mana_sources() < 7 else 15
        if c.tutor:
            return 150
        if c.draw_per_turn or c.drain_per_turn:
            return 120
        if c.combo:
            return 110
        if c.draw:
            return 90
        if c.creature or c.anthem or c.is_permanent:
            return 50 + c.power + 5 * c.anthem + (10 if c.haste else 0)
        return 10

    def opponents_counter(self, c: Card) -> bool:
        if not c.is_key:
            return False
        if self.armed_counters:
            self.armed_counters -= 1
            return True
        return self.rng.random() < self.dis.counter_rate

    def protect(self) -> bool:
        ours = sorted((c for c in self.hand if c.counter and c.cost <= self.pool),
                      key=lambda c: c.cost)
        if not ours:
            return False
        c = ours[0]
        self.hand.remove(c)
        self.gy.append(c)
        self.pool -= c.cost
        self.log(f"protects with {c.name}")
        return True

    def cast(self, c: Card) -> bool:
        cost = self.cost_of(c)
        self.pool -= cost
        if c in self.command:
            self.command.remove(c)
            self.casts[c.name] += 1
        else:
            self.hand.remove(c)
        if self.opponents_counter(c) and not self.protect():
            self.log(f"{c.name} is countered")
            (self.command if c.commander else self.gy).append(c)
            return False
        self.log(f"casts {c.name} ({cost})")

        if c.is_permanent:
            sick = (c.creature and not c.haste) or (c.land and c.tapped)
            self.bf.append(Perm(c, sick))
            if c.mana and not c.creature:
                self.pool += c.mana
        else:
            self.gy.append(c)

        if c.draw:
            self.draw(c.draw)
        if c.drain:
            self.damage += 3 * c.drain
        for _ in range(c.ramp_lands):
            land = next((x for x in self.library if x.land), None)
            if land:
                self.library.remove(land)
                self.bf.append(Perm(land, True))
        for _ in range(c.land_to_hand):
            land = next((x for x in self.library if x.land), None)
            if land:
                self.library.remove(land)
                self.hand.append(land)
        if c.ramp_lands or c.land_to_hand:
            self.rng.shuffle(self.library)
        if c.tutor:
            t = self.tutor_target()
            if t:
                self.library.remove(t)
                self.hand.append(t)
                self.rng.shuffle(self.library)
                self.log(f"  tutors {t.name}")
        if c.removal:
            self.events.append((self.round, "removal"))
        if c.wipe:
            self.events.append((self.round, "wipe"))
            for p in self.creatures():
                self.remove_perm(p)
        if c.extra_turn:
            self.extra_turns += 1
        if c.win:
            self.won = True
        return True

    def play_land(self):
        if self.land_played:
            return
        lands = [c for c in self.hand if c.land]
        if not lands:
            return
        land = min(lands, key=lambda c: c.tapped)       # untapped first
        self.hand.remove(land)
        self.bf.append(Perm(land, land.tapped))
        if not land.tapped:
            self.pool += 1
        self.land_played = True
        self.log(f"plays {land.name}")

    def ritual_gain(self, exclude=()):
        return sum(max(0, c.ritual - c.cost) for c in self.hand
                   if c.ritual and not c.is_permanent and c not in exclude)

    def fire_ritual(self, exclude=()) -> bool:
        rits = [c for c in self.hand if c.ritual and not c.is_permanent
                and c.cost <= self.pool and c.ritual > c.cost and c not in exclude]
        if not rits:
            return False
        r = max(rits, key=lambda c: c.ritual - c.cost)
        self.hand.remove(r)
        self.gy.append(r)
        self.pool += r.ritual - r.cost
        self.log(f"rituals with {r.name}")
        return True

    def try_combo(self) -> bool:
        on_bf = self.bf_names()
        for cname, pieces in self.combos.items():
            missing = [n for n in pieces if n not in on_bf]
            if not missing:
                self.log(f"combo {cname} assembled")
                self.won = True
                return True
            hand_cards = []
            for n in missing:
                card = next((c for c in self.hand if c.name == n), None)
                if card is None:
                    break
                hand_cards.append(card)
            else:
                need = sum(c.cost for c in hand_cards)
                if need > self.pool + self.ritual_gain(exclude=hand_cards):
                    continue
                while self.pool < need and self.fire_ritual(exclude=hand_cards):   # never burn a piece
                    pass
                if self.pool < need:
                    continue
                if all(self.cast(c) for c in hand_cards):
                    self.log(f"combo {cname} resolves")
                    self.won = True
                    return True
                return False          # combo got countered this turn
        return False

    def try_overrun(self) -> bool:
        for c in [x for x in self.hand if x.overrun]:
            if c.cost > self.pool + self.ritual_gain():
                continue
            n_creatures = len(self.creatures()) + (1 if c.creature else 0)
            x = n_creatures if c.overrun == "X" else c.overrun
            powers = [p.card.power for p in self.creatures()]
            if c.creature:
                powers.append(c.power)
            potential = sum(pw + self.anthem_total() + x for pw in powers)
            if self.damage + potential >= TOTAL_LIFE:
                while self.pool < c.cost and self.fire_ritual():
                    pass
                if self.pool < c.cost:
                    continue
                if self.cast(c):
                    self.overrun_bonus = x
                    self.all_haste = True
                    return True
        return False

    # ---- turn structure --------------------------------------------------
    def main_phase(self):
        while not (self.won or self.lost):
            self.play_land()
            if self.try_combo() or self.try_overrun():
                return
            cands = [c for c in self.candidates() if self.cost_of(c) <= self.pool]
            if not cands:
                # Can a ritual unlock something worth casting?
                gain = self.ritual_gain()
                unlock = [c for c in self.candidates()
                          if self.pool < self.cost_of(c) <= self.pool + gain
                          and self.priority(c) >= 50]
                if unlock and self.fire_ritual():
                    continue
                return
            best = max(cands, key=lambda c: (self.priority(c), self.cost_of(c)))
            self.cast(best)

    def combat(self):
        anth = self.anthem_total()
        dmg = 0
        for p in self.creatures():
            if not p.sick or self.all_haste:
                dmg += max(0, p.card.power + anth + self.overrun_bonus)
        if dmg:
            self.damage += dmg
            self.log(f"attacks for {dmg} (total {self.damage})")
        self.overrun_bonus = 0
        self.all_haste = False

    def end_step(self):
        # Spend leftover mana on interaction (aimed at the rest of the table).
        for c in sorted((c for c in self.hand
                         if c.removal and not c.is_permanent and not c.wipe),
                        key=lambda c: c.cost):
            if c.cost <= self.pool:
                self.pool -= c.cost
                self.hand.remove(c)
                self.gy.append(c)
                self.events.append((self.round, "removal"))
        counters = sorted((c for c in self.hand if c.counter), key=lambda c: c.cost)
        while len(counters) > 1 and counters[0].cost <= self.pool:   # keep one
            c = counters.pop(0)
            self.pool -= c.cost
            self.hand.remove(c)
            self.gy.append(c)
            self.events.append((self.round, "counter"))
        while len(self.hand) > 7:
            lands = [c for c in self.hand if c.land]
            if len(lands) > 2:
                worst = lands[0]
            else:
                worst = max(self.hand, key=lambda c: c.cost)
            self.hand.remove(worst)
            self.gy.append(worst)

    def take_turn(self) -> bool:
        for p in self.bf:
            p.sick = False
        self.land_played = False
        drain = sum(p.card.drain_per_turn for p in self.bf)
        if drain:
            self.damage += 3 * drain
        self.draw(sum(p.card.draw_per_turn for p in self.bf) + 1)
        if self.lost:
            return False
        if self.damage >= TOTAL_LIFE:
            return True
        self.pool = self.mana_available()
        self.main_phase()
        if self.won:
            return True
        if self.lost:
            return False
        self.combat()
        if self.damage >= TOTAL_LIFE:
            return True
        self.end_step()
        return False

    def end_of_round(self, r: int):
        for kind in self.dis.end_of_round(r):
            if kind == "removal":
                targets = [p for p in self.bf if not p.card.land]
                if targets:
                    t = max(targets, key=self.threat_score)
                    self.log(f"table removes {t.card.name}")
                    self.remove_perm(t)
            elif kind == "wipe":
                self.log("table wipes the board")
                for p in self.creatures():
                    self.remove_perm(p)
            elif kind == "counter":
                self.armed_counters += 1

    def play(self) -> float:
        self.mulligan()
        for r in range(1, MAX_ROUNDS + 1):
            self.round = r
            turns, extras_used = 1, 0
            while turns > 0:
                turns -= 1
                self.extra_turns = 0
                if self.take_turn():
                    self.log("WINS")
                    return r
                if self.lost:
                    return INF
                gained = min(self.extra_turns, MAX_EXTRA_TURNS_PER_ROUND - extras_used)
                extras_used += gained
                turns += gained
            self.end_of_round(r)
        return INF


# --------------------------------------------------------------------------
# Statistics
# --------------------------------------------------------------------------
def t_star(ts, base: float) -> float:
    m = sum(base ** -t for t in ts if t != INF) / len(ts)
    return -math.log(m, base) if m > 0 else INF


def simulate(deck, trials, seed, dis_for_trial):
    rng = random.Random(seed)
    ts, events = [], []
    for i in range(trials):
        g = Game(deck, rng, dis_for_trial(i))
        ts.append(g.play())
        events.append(g.events)
    return ts, events


@dataclass
class Report:
    name: str
    gold: list
    t_gold: float
    t_dis: float
    interference: float
    power: float = 0.0
    speed: float = 0.0


def evaluate(deck, ref, args, ref_alone_t=None):
    table = Disruption(removal_every=args.removal_every,
                       removal_start=args.removal_start,
                       wipe_rounds=tuple(args.wipe_rounds),
                       counter_rate=args.counter_rate)
    gold, events = simulate(deck, args.trials, args.seed, lambda i: NO_DISRUPTION)
    dis, _ = simulate(deck, args.trials, args.seed + 1, lambda i: table)
    if ref_alone_t is None:
        ref_alone, _ = simulate(ref, args.trials, args.seed + 2, lambda i: NO_DISRUPTION)
        ref_alone_t = t_star(ref_alone, args.base)
    ref_hit, _ = simulate(ref, args.trials, args.seed + 2,
                          lambda i: Disruption(events=events[i]))
    return Report(deck.name, gold, t_star(gold, args.base), t_star(dis, args.base),
                  t_star(ref_hit, args.base) - ref_alone_t), ref_alone_t


def fmt(x, nd=2):
    return "  inf" if x == INF else f"{x:{nd + 4}.{nd}f}"


def main():
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("decks", nargs="+")
    ap.add_argument("--tag", action="store_true",
                    help="print each deck's resolved tags (for checking) and exit")
    ap.add_argument("--baseline", required=False,
                    help="reference deck that defines 0 Time Walks "
                         "(default: decks/reference_precon.txt)")
    ap.add_argument("--trials", type=int, default=2000)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--base", type=float, default=2.0,
                    help="discount base b in T* = -log_b E[b^-T] (default 2; "
                         "closer to 1 = closer to the plain average)")
    ap.add_argument("--lambda", dest="lam", type=float, default=0.5,
                    help="weight on interference (default 0.5)")
    ap.add_argument("--removal-every", type=int, default=2)
    ap.add_argument("--removal-start", type=int, default=3)
    ap.add_argument("--wipe-rounds", type=int, nargs="*", default=[7])
    ap.add_argument("--counter-rate", type=float, default=0.15)
    ap.add_argument("--no-combos", action="store_true",
                    help="don't look up combos from Commander Spellbook (web/combos.json); use only COMBO lines")
    ap.add_argument("--show-game", type=int, metavar="SEED",
                    help="print a play-by-play goldfish game for each deck and exit")
    args = ap.parse_args()
    global USE_COMBOS
    USE_COMBOS = not args.no_combos

    if args.tag:
        for path in args.decks:
            tag_report(path)
            print()
        return

    if args.show_game is not None:
        for path in args.decks:
            deck = parse_deck(path)
            g = Game(deck, random.Random(args.show_game), NO_DISRUPTION, log=True)
            t = g.play()
            print(f"== {deck.name}: {'no win' if t == INF else f'wins round {t}'}")
            print("\n".join(g.lines))
        return

    ref_path = args.baseline or "decks/reference_precon.txt"
    ref = parse_deck(ref_path)
    paths = [p for p in args.decks if p != ref_path]
    base_rep, ref_alone_t = evaluate(ref, ref, args)
    reps = [base_rep] + [evaluate(parse_deck(p), ref, args, ref_alone_t)[0]
                         for p in paths]
    for r in reps:
        r.speed = base_rep.t_gold - r.t_gold
        r.power = ((base_rep.t_dis - r.t_dis)
                   + args.lam * (r.interference - base_rep.interference))

    print(f"Trials per measurement: {args.trials}   discount base: {args.base}   "
          f"lambda: {args.lam}")
    print(f"Table: removal every {args.removal_every} rounds from round "
          f"{args.removal_start}, wipes on {args.wipe_rounds}, "
          f"counter rate {args.counter_rate}")
    print(f"Baseline (Δ 0): {ref.name}\n")
    hdr = (f"{'deck':<24}{'median':>7}{'win<=4':>8}{'win<=6':>8}{'nowin':>7}"
           f"{'T*gold':>8}{'T*dis':>8}{'fragil':>8}{'interf':>8}"
           f"{'speed':>8}{'Δ':>8}")
    print(hdr)
    print("-" * len(hdr))
    for r in reps:
        finite = [t for t in r.gold if t != INF]
        med = statistics.median(r.gold) if len(finite) * 2 > len(r.gold) else INF
        n = len(r.gold)
        print(f"{r.name[:23]:<24}{fmt(med, 0) if med != INF else '   inf':>7}"
              f"{sum(t <= 4 for t in r.gold) / n:>8.0%}"
              f"{sum(t <= 6 for t in r.gold) / n:>8.0%}"
              f"{(n - len(finite)) / n:>7.0%}"
              f"{fmt(r.t_gold):>8}{fmt(r.t_dis):>8}"
              f"{fmt(r.t_dis - r.t_gold):>8}{fmt(r.interference):>8}"
              f"{fmt(r.speed):>8}{fmt(r.power):>8}")
    print("\nAll columns after 'nowin' are in turns (= Time Walks). "
          "Δ is relative to the baseline.")


if __name__ == "__main__":
    main()
