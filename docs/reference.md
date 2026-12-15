# Timewalk reference

## Decklists

- Counts like `1`, `1x` or none all work. Set codes such as `(IKO) 192`, foil markers like `*F*` and Archidekt `[Category]` tags are ignored, as are `#` comments and `// Creatures`-style group headers, and sideboard, maybeboard and token sections are skipped.
- The commander is found from Archidekt's `[Commander]` category or MTGO's last line after a blank line. Moxfield's text export leaves it out, so mark it with `Commander: Name` as the first line, a `Commander` header above it, or `*CMDR*` after its name.
- Names match with or without accents, and split or double-faced cards match on their front face. Misspelled names are reported with the closest real card.
- `COMBO Card A + Card B` declares a combo. Add `*` to a piece to hold it for the combo turn; instants, sorceries and cards that win on entering are held automatically.
- Tags after a `|`, as in `1 Sylvan Library | draw_per_turn=1`, replace the looked-up tags for that card.

Card tags come from Forge's rules scripts. They're good at *what* a card does and rough at *how much*; cards with complicated effects (Necropotence, Ad Nauseam, Smothering Tithe) come through untagged. `--tag` lists the cards with no simulated effect.

## Combos

`build_combo_db.py` snapshots Commander Spellbook's bulk export into `web/combos.json`. It keeps Commander-legal combos of 2 to 4 cards whose results include a win, an infinite or near-infinite damage or life-loss loop, infinite turns or infinite mana. Infinite mana counts because nearly every deck that makes it can spend it.

A combo counts when all its cards are in the list. If it needs a card to be the commander, it only counts when that card is. A combo that contains a smaller one already found is dropped. The simulator wins once a combo's cards are all on the battlefield or cast in one turn, so it ignores board states some combos also need. `--no-combos` turns the lookup off.

The `Refresh combos and cards` workflow runs every Monday and on demand. To refresh by hand: `python3 build_combo_db.py && python3 web/build.py`.

## Tags

| Tag | Effect |
|---|---|
| `commander` | Starts in the command zone, costs 2 more each recast, returns there if removed. |
| `land`, `tapped` | A land; `tapped` enters tapped. Lands always make 1 mana. |
| `cost=N` | Mana value. |
| `creature power=N haste` | Attacks every turn from the turn after it enters, or at once with `haste`. No blockers. |
| `mana=N` | Makes N mana a turn. Rocks work at once, creatures a turn later. |
| `ritual=N` | One-shot mana, used only when it enables a spell. |
| `ramp_lands=N`, `land_to_hand=N` | Lands from the library onto the battlefield (tapped) or into hand. |
| `draw=N`, `draw_per_turn=N` | Draws N once, or every upkeep. |
| `drain=N`, `drain_per_turn=N` | Each opponent loses N life, once or every upkeep. |
| `tutor` | Finds a missing combo piece, then ramp if short on mana, then the best threat. |
| `combo=a,b` | A piece of combos `a` and `b`. |
| `hold` | Cast only on the turn its whole combo can go off. |
| `overrun=N`, `overrun=X` | Team gets +N power (X = creature count) and haste; cast only when lethal. |
| `anthem=N` | Creatures get +N power. |
| `extra_turn` | Take another turn this round. |
| `win` | Resolving it wins. |
| `removal`, `counter`, `wipe` | Interaction. One counter is kept to protect key spells; wipes are cast only with no creatures of your own. |
| `perm`, `spell` | Override whether the card stays on the battlefield. |

## Command-line options

`--trials` (default 2000), `--base` ($b$, default 2), `--lambda` ($\lambda$, default 0.5), and the table: `--removal-every 2`, `--removal-start 3`, `--wipe-rounds 7`, `--counter-rate 0.15`. `--baseline` sets a different zero deck. Columns after `nowin` are in turns: $T^{\ast}$ alone and against the table, fragility (their difference), interference, speed ($T^{\ast}_0 - T^{\ast}$ alone) and $\Delta$.

## Bracket estimate

The site's estimate is the highest bracket any check requires, never Bracket 1, which is about intent:

- **Game Changers** (`web/brackets.json`, the 53 cards as of 9 February 2026): none for Brackets 1–2, up to three for 3, more for 4+.
- **Mass land denial:** any means 4+. Wizards' examples plus similar cards; a heuristic.
- **Extra turns:** four or more count as chaining, which means 4+.
- **Two-card combos:** any means 3+.
- **Speed:** winning before turn 8, 6 or 4 in more than a quarter of games against the table means 3, 4 or 4–5.

Bracket 4+ with $\Delta \ge 9$ shows as 4–5: competitive speed, with intent deciding 4 or 5.

When the speed check sets the bracket and one combo won at least half of those early games, the site names it.

Beside it, the site shows [Commander Spellbook's estimate](https://backend.commanderspellbook.com/estimate-bracket), fetched through the Worker's `/api/bracket`. Spellbook reads only the list: its cards and the combos they form, rated by the mana they need, without playing the deck. Its Ruthless tag covers Brackets 4 and 5 and shows as 4; its Exhibition tag shows as 2, since Bracket 1 is about intent. Where the two differ, the difference is what the games show that the list doesn't.

## Limits

- A goldfish model, not a rules engine: no blockers, colors, pips, commander damage, card selection or stax. Opponents are one 120-life pool.
- The pilot plays greedily from a fixed priority: mana, tutors, engines, combo pieces, draw, threats.
- Interference is measured only against the reference deck.
- For a more realistic second opinion, Forge can play four-player AI games from its command line (`forge sim -d <decks> -f Commander -n <games>`).

## Rebuilding the card database

```
git clone --depth 1 --filter=blob:none --sparse https://github.com/Card-Forge/forge
git -C forge sparse-checkout set forge-gui/res/cardsfolder
python3 build_card_db.py forge/forge-gui/res/cardsfolder cards.json.gz web/cards.json
```
