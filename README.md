# timewalk: a Time Walk power metric for Commander decks

> This is a rough model, not a rules engine. Check its assumptions before you trust its numbers.

## What it measures

A Time Walk is worth exactly one turn of clock. The simulator plays a deck solo many times ("goldfishing") and records **T**, the table round on which the deck wins. It then compares that number with a reference precon. Every output is in turns, so every output is in Time Walks.

| Column | Meaning |
|---|---|
| `T*gold` | Discounted kill round with no opponents: T\* = −log_b E[b^−T]. Fast starts count extra, and a game the deck never wins contributes 0. |
| `T*dis` | Same, against a standard table that removes your best permanent every 2 rounds from round 3, wipes the board on round 7, and counters 15% of your key spells. |
| `fragil` | `T*dis − T*gold`: turns the table costs you. |
| `interf` | Turns your removal, counters and wipes add to the reference deck's clock. |
| `speed` | `T0*gold − T*gold`: how many turns faster than the precon you are in pure goldfish. |
| **`POWER`** | `(T0*dis − T*dis) + λ·(interf − interf₀)`. The reference deck scores exactly 0. |

## Quick start

```
python3 goldfish.py decks/*.txt                          # score every deck against the precon
python3 goldfish.py --tag decks/my_deck.txt              # show the tags each card got
python3 goldfish.py decks/my_deck.txt --show-game 7      # play-by-play of one game
python3 goldfish.py decks/*.txt --base 1.25 --lambda 1   # gentler discount, value interaction more
python3 goldfish.py decks/*.txt --removal-every 3 --wipe-rounds 8 --counter-rate 0.05   # softer table
```

The program needs no installs beyond Python 3. Each run measures every deck 4 times (goldfish, disrupted, and two reference-deck runs). At 2,000 trials per measurement, a run takes a few seconds.

## The baseline: Veloci-Ramp-Tor

`decks/reference_precon.txt` is the stock **Veloci-Ramp-Tor** precon (Pantlaza, Sun-Favored; The Lost Caverns of Ixalan, 2023). It defines 0 Time Walks. It was picked from playgroup.gg's win rates for stock precons:

- **Truly average.** Its stock win rate across 688 tracked four-player games is 25.04%, essentially the fair 25%.
- **Balanced.** About 13 ramp pieces, 22 threats with 4+ power, 7 removal spells and 3 wipes, so it isn't a pure aggro, voltron or combo deck.
- **Modeled well.** About 74% of its nonland cards have effects the simulator models, versus 63% for Calling All Angels and 47% for Explorers of the Deep.
- **Not distorted by the model.** Tramplesaurus Rex was rejected because its commander's cost reduction (Ghalta) can't be modeled, and it's close to one-dimensional.

Six cards carry hand overrides, marked with `|` in the file. The biggest is Pantlaza's discover, approximated as `draw_per_turn=1`. Without the overrides, the stock list scores −0.5 speed and −1.6 POWER against the version with them. The old made-up baseline is kept as `decks/generic_precon.txt`, and the four precons compared are in `candidates/`.

## Calibration (3,000 trials, default settings, baseline = Veloci-Ramp-Tor)

| deck | stock win rate | median kill round | T\*gold | T\*dis | speed | POWER |
|---|---|---|---|---|---|---|
| reference_precon (Veloci-Ramp-Tor + overrides) | 25.0% | 12 | 11.1 | 16.8 | 0.0 | 0.0 |
| Tramplesaurus Rex | 25.5% | 11 | 10.3 | 19.7 | +0.8 | −3.1 |
| Calling All Angels | 24.6% | 12 | 11.4 | 20.6 | −0.3 | −4.0 |
| Explorers of the Deep | 24.9% | 12 | 11.6 | 18.9 | −0.6 | −2.5 |
| upgraded_midrange (≈ bracket 3) | | 9 | 8.8 | 13.6 | +2.3 | +3.1 |
| kinnan_plain (auto-tagged) | | 5 | 4.3 | 5.0 | +6.8 | +11.7 |
| cedh_oracle | | 5 | 4.0 | 4.7 | +7.1 | +11.9 |

The stock win rates come from playgroup.gg (December 2026). All four average precons fall within 0.8 turns of each other on goldfish speed, which matches their near-identical real win rates. They separate on POWER because the default table punishes fragile decks such as Angels and Tramplesaurus. If that's too harsh for your pod, soften the table settings.

## Plain decklists (no tagging needed)

Paste a Moxfield, Archidekt or MTGO-style export. Each card name is looked up in `cards.json.gz`, which holds tags derived from the rules scripts of about 34,500 cards in [Forge](https://github.com/Card-Forge/forge), the open-source MTG engine. See `decks/kinnan_plain.txt` for an example.

- Counts like `1`, `1x`, or none are all fine, and set codes such as `(IKO) 192`, foil markers like `*F*` and Archidekt `[Category]` tags are ignored.
- Archidekt's `[Commander]` category and MTGO's commander (a single card after the last blank line) are found automatically. Moxfield's plain-text export leaves the commander out, so mark it yourself with any of these: a first line like `Commander: Loki, the Deceiver`; a `Commander` header followed by the name, ended by a blank line or a `Deck` header; or `*CMDR*` after the card's name. Sideboard, maybeboard and tokens sections are skipped.
- Misspelled names are reported with the closest real card name.
- Names match with or without accents (`Lim-Dul` finds Lim-Dûl), and split or double-faced cards match on their front face.
- Combos are found automatically (see below). To add one it misses, declare it on its own line: `COMBO Thassa's Oracle + Demonic Consultation`. Instants, sorceries and cards that win when they enter are automatically held for the combo turn. Add `*` to a piece to hold it too.
- To fix or add tags for one card, put them after a `|`, as in `1 Sylvan Library | draw_per_turn=1`. They override the looked-up tags.
- Run `--tag` once per deck. It prints every card's tags and lists cards that got no simulated effect, so you can check what the simulator thinks each card does.

The database is good at *what* a card does (ramp, tutor, removal, counter, draw engine) and rough at *how much*. Cards with complicated effects, such as Necropotence, Ad Nauseam and Smothering Tithe, come through untagged. Lands always make 1 mana, so Ancient Tomb and Gaea's Cradle are undercounted.

To rebuild the database from a newer Forge checkout (needs about 140 MB of card scripts):

```
git clone --depth 1 --filter=blob:none --sparse https://github.com/Card-Forge/forge
git -C forge sparse-checkout set forge-gui/res/cardsfolder
python3 build_card_db.py forge/forge-gui/res/cardsfolder cards.json.gz
```


## Combos from Commander Spellbook

Combos come from [Commander Spellbook](https://commanderspellbook.com), the database behind EDHREC's combo pages. `build_combo_db.py` downloads its bulk export and writes `web/combos.json`. It keeps combos that are Commander-legal, use 2 to 4 cards, and win: "Win the game", "Each opponent loses the game", an infinite or near-infinite damage or life-loss loop, infinite turns, or infinite mana. Infinite mana counts because nearly every deck that assembles it has something to spend it on, and the bracket rules treat those combos as two-card combos too.

When a deck is scored, every kept combo whose cards are all in the list is added to its `COMBO` lines (a combo that needs a card to be the commander only counts if it is). Only the smallest are kept: a combo that contains another found combo adds nothing. The simulator treats a combo as a win once its cards are all on the battlefield or cast in one turn, so it ignores the board states some combos also need. `--tag` lists the combos found, and `--no-combos` turns the lookup off.

A GitHub Actions workflow (`.github/workflows/combos.yml`) refreshes the file every Monday and on demand, rebuilds the page, and commits the result, which redeploys the site. To refresh it by hand:

```
python3 build_combo_db.py && python3 web/build.py
```

## Hand-tagged deck format

You can also skip the database and tag cards yourself. Write one line per group of identical cards:

```
<count> <name> | tag tag key=value ...
```

Text after `#` is a comment. Colors, color pips and card types beyond what the tags say are ignored. A deck should have 100 cards including the commander.

| Tag | Effect |
|---|---|
| `commander` | Starts in the command zone, costs 2 more each time it's recast, and returns to the command zone if removed. |
| `land`, `tapped` | Land. `tapped` means it enters tapped. |
| `cost=N` | Total mana value. |
| `creature power=N haste` | Attacks every turn starting the turn after it enters, or right away with `haste`. Assumes no blockers. |
| `mana=N` | Makes N mana each turn. Rocks can be used right away; creatures have to wait a turn. |
| `ritual=N` | One-shot mana. Used only when it lets you cast something. Also covers Mana Vault and Lotus Petal. |
| `ramp_lands=N`, `land_to_hand=N` | Puts lands from your library onto the battlefield (tapped) or into your hand. |
| `draw=N`, `draw_per_turn=N` | Draws N cards once, or N cards every upkeep. |
| `drain=N`, `drain_per_turn=N` | Each opponent loses N life, once or every upkeep. |
| `tutor` | Finds a missing combo piece, then ramp if you're short on mana, then your best threat. |
| `combo=a,b` | This card is a piece of combos `a` and `b`. A combo wins when all of its pieces are on the battlefield or are cast together in one turn. |
| `hold` | Combo piece that's cast only on the turn the whole combo can go off (e.g. Thassa's Oracle, Demonic Consultation). |
| `overrun=N` or `overrun=X` | One-shot +N power and haste for your team (X = number of creatures you control). Cast only when it's lethal. |
| `anthem=N` | Your creatures get +N power. |
| `extra_turn` | You take another turn this round. Each extra turn is literally worth one Time Walk. |
| `win` | Resolving it wins the game. |
| `removal`, `counter`, `wipe` | Interaction. Removal is cast with leftover mana and aimed at the reference deck. You keep one counter to protect your key spells and fire the rest at the reference deck. A wipe is cast only when you have no creatures. |
| `perm`, `spell` | Override whether the card stays on the battlefield. |

## Known simplifications

- This is a goldfish model, not a rules engine. Forge, the engine the card data comes from, can also play real four-player Commander games between AI players from the command line (`forge sim -d <decks> -f Commander -n <games>`). That would give a second, more realistic estimate of kill turns and win rates on your own computer, at the cost of slow games and Forge's imperfect AI.
- Opponents are a 120-life pool (3 × 40). There are no blockers and no commander damage.
- Colors, pips, card selection (Brainstorm and Ponder only draw), and stax effects aren't modeled.
- Vampiric Tutor and Imperial Seal put the card into your hand rather than on top of your library.
- The pilot plays greedily from a fixed priority list: mana first, then tutors, engines, combo pieces, draw, threats.
- Interference is measured against the reference deck only. It counts the effect of your interaction on that deck's clock, even after you would already have won.

## Bracket estimate (web page)

The page also estimates the deck's official Commander bracket. The estimate is the highest bracket any of these checks requires, and it's never Bracket 1, since Exhibition is about intent:

- **Game Changers:** none allows Brackets 1–2, one to three needs Bracket 3, more needs Bracket 4+. The list is in `web/brackets.json`: the 53 cards as last changed by Wizards on 9 February 2026.
- **Mass land denial:** any needs Bracket 4+. This uses Wizards' five named examples plus a short list of similar cards; it's a heuristic, not an official list.
- **Extra turns:** four or more extra-turn cards are treated as chaining, which needs Bracket 4+.
- **Two-card combos:** any two-card combo, found on Commander Spellbook or declared with a COMBO line, needs Bracket 3+.
- **Speed:** against the simulated table, if the deck wins before turn 8, 6 or 4 in more than a quarter of games, it needs Bracket 3, 4, or 4–5. These are the official expected minimum game lengths.

A deck at Bracket 4+ with POWER of +9 or more is shown as "4–5": it plays at competitive speed, and only its intent decides 4 or 5. The Python tool doesn't compute brackets yet.

## Website

The web page lives in `web/` and is served at **https://timewalk.nwe.dev** as a static site on Cloudflare Workers (`wrangler.jsonc`). Cloudflare's Git integration redeploys it on every push to `main`.

- `web/index.html` is generated: edit `web/index.template.html` and the deck files, then run `npm run build` (or `python3 web/build.py`) and commit the result.
- `web/sim.js` is a JavaScript port of `goldfish.py`; if you change the simulator, change both.
- To preview locally: `npm install`, then `npm run dev`.

## License

GPL-3.0; see `LICENSE`. The card database (`cards.json.gz`, `web/cards.json`) is derived from the card scripts of [Forge](https://github.com/Card-Forge/forge), which is also GPL-3.0.
