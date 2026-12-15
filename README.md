# Timewalk

Timewalk scores a Commander deck in Time Walks: how many turns sooner it wins than an average precon, at a table that fights back. Paste a list at **[timewalk.nwe.dev](https://timewalk.nwe.dev)**, or run `goldfish.py` locally.

## The score

The simulator plays the deck alone thousands of times and records $T$, the round it wins on ($T = \infty$ if it doesn't win within 20). Rounds are averaged with a discount, so fast starts count extra and games it never wins count as 0:

$$T^{\ast} = -\log_b \mathbb{E}\left[b^{-T}\right], \qquad b = 2$$

Each deck is measured twice: alone, and against a table that removes its best permanent every 2 rounds from round 3, wipes the board on round 7 and counters 15% of its key spells. The score compares the table result with the reference precon's:

$$\Delta = \left(T^{\ast}_{0,\text{table}} - T^{\ast}_{\text{table}}\right) + \lambda\left(I - I_0\right), \qquad \lambda = 0.5$$

$I$ is interference, the turns your removal, counters and wipes add to the reference deck's clock. The reference precon scores $\Delta = 0$ exactly.

## Reference precon

The zero point is the unmodified Veloci-Ramp-Tor precon (The Lost Caverns of Ixalan, 2023). It won 25.0% of 688 tracked four-player games on playgroup.gg, almost exactly the fair share. It's also a balanced ramp, threat and removal deck, and the simulator models about 74% of its nonland cards. Six cards carry hand-tuned tags, marked with `|` in `decks/reference_precon.txt`.

| Deck | Median winning round | $\Delta$ |
|---|---|---|
| Reference precon | 12 | 0.0 |
| Explorers of the Deep (precon) | 12 | −2.5 |
| Tramplesaurus Rex (precon) | 11 | −3.1 |
| Calling All Angels (precon) | 12 | −4.0 |
| Upgraded midrange (about Bracket 3) | 9 | +3.1 |
| Kinnan cEDH | 5 | +11.7 |
| Thassa's Oracle cEDH | 5 | +11.9 |

The three other precons win about as often as the reference in real games and are within a turn of it alone; the table separates them because they fall apart under removal.

## Command line

Needs only Python 3.

```
python3 goldfish.py decks/*.txt                     # score decks against the reference precon
python3 goldfish.py --tag decks/my_deck.txt         # how each card was read, and combos found
python3 goldfish.py decks/my_deck.txt --show-game 7 # play-by-play of one game
```

Decklists are Moxfield, Archidekt or MTGO exports. Card effects come from the scripts of [Forge](https://github.com/Card-Forge/forge), and combos from [Commander Spellbook](https://commanderspellbook.com), refreshed weekly by CI. Add `COMBO Card A + Card B` for a combo it misses, or `| tags` after a card to correct it. See [docs/reference.md](docs/reference.md) for the deck format, tags, combo rules, bracket estimate and the model's limits.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for how changes are made and reviewed.

- `web/` is the static site, deployed to Cloudflare on every push to `main`. Edit `web/index.template.html`, then run `python3 web/build.py`.
- `web/sim.js` is a JavaScript port of `goldfish.py`; change both together.
- `tests/sim_smoke.js` checks the JavaScript simulator; CI runs it with `goldfish.py` on every push.
- `build_card_db.py` rebuilds the card database from Forge, and `build_combo_db.py` the combo snapshot.

GPL-3.0. Card data is derived from Forge (GPL-3.0); combo data is from Commander Spellbook.
