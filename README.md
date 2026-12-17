# Timewalk

Timewalk scores a Commander deck in Time Walks: how many turns sooner it wins than an average precon, at a table that fights back. Paste a list at **[timewalk.nwe.dev](https://timewalk.nwe.dev)**, or run `goldfish.py` locally.

## The score

A Time Walk is one extra turn, so the score is counted in turns. The simulator plays the deck one turn per round, against three opponents treated as a single 120-life pool, and records $T$, the round it wins on. If it hasn't won by round 20, $T = \infty$.

### Averaging rounds: $T^{\ast}$

Thousands of games give thousands of values of $T$. They are combined as

$$T^{\ast} = -\log_b \mathbb{E}\left[b^{-T}\right], \qquad b = 2$$

- $b^{-T}$ maps each game to a number between 0 and 1: a win on round 1 is $\tfrac12$, round 2 is $\tfrac14$, and a game it never wins is 0, so non-wins can be averaged in.
- $\mathbb{E}$ is the average over all games.
- $-\log_b$ turns that average back into a round. A deck that always wins on round 10 has $T^{\ast} = 10$.

Two properties follow. Fast games count more than slow ones: a deck that wins half its games on round 4 and half on round 8 has $T^{\ast} = 4.9$, not 6. And with $b = 2$, halving the win rate costs exactly one turn: a deck that wins half its games on round 10 and never wins the other half has $T^{\ast} = 11$. A base closer to 1 (`--base`) moves $T^{\ast}$ toward the plain average of winning rounds and punishes non-wins harder.

### The table

Played alone, a deck with no answer to removal looks as fast as one that shrugs it off. So every deck is also played against a table that removes its most threatening nonland permanent every 2 rounds from round 3, destroys all its creatures on round 7, and counters 15% of its key spells (combo pieces, finishers, extra turns, tutors and engines) unless it has a counter of its own in hand and the mana for it. $T^{\ast}_{\text{table}}$ is $T^{\ast}$ in those games.

### Interference: $I$

The table only measures how the deck survives interaction, not what its own interaction does. For that, each removal spell, wipe and counter the deck casts in its games alone is replayed, on the same round, against the reference precon in a paired game. $I$ is how many turns later the reference wins as a result:

$$I = T^{\ast}_{0,\text{hit}} - T^{\ast}_{0}$$

where the subscript 0 marks the reference precon and "hit" means under your deck's interaction.

### $\Delta$

$$\Delta = \left(T^{\ast}_{0,\text{table}} - T^{\ast}_{\text{table}}\right) + \lambda\left(I - I_0\right), \qquad \lambda = 0.5$$

- $T^{\ast}_{0,\text{table}} - T^{\ast}_{\text{table}}$ is how many rounds sooner your deck wins than the reference precon at the same table. Since $T^{\ast}_{\text{table}} = T^{\ast} + F$, where $F$ is the turns lost to the table, this term is raw speed $T^{\ast}_0 - T^{\ast}$ minus the extra fragility $F - F_0$. A fast deck that folds to one removal spell gives back its speed here.
- $I - I_0$ is how many more turns your interaction costs an opponent than the reference precon's own interaction does.
- $\lambda$ weighs a turn taken from an opponent against a turn gained for yourself. At 0.5 (`--lambda`), slowing an opponent by two turns is worth winning one turn sooner.

Both terms are differences from the reference precon, so it scores $\Delta = 0$ exactly, and every other score is in Time Walks: $\Delta = +3$ is three turns ahead of it.

## Reference precon

The zero point is the unmodified Veloci-Ramp-Tor precon (The Lost Caverns of Ixalan, 2023). It won 25.0% of 688 tracked four-player games on playgroup.gg, almost exactly the fair share. It's also a balanced ramp, threat and removal deck, and the simulator models about 74% of its nonland cards. Six cards carry hand-tuned tags, marked with `|` in `decks/reference_precon.txt`.

| Deck | Median winning round alone | $\Delta$ |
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

Decklists are Moxfield, Archidekt or MTGO exports, or a Moxfield, Archidekt or EDHRec link, which the site's Worker fetches. Card effects come from the scripts of [Forge](https://github.com/Card-Forge/forge), and combos from [Commander Spellbook](https://commanderspellbook.com), both refreshed weekly by CI. Add `COMBO Card A + Card B` for a combo it misses, or `| tags` after a card to correct it. See [docs/reference.md](docs/reference.md) for the deck format, tags, combo rules, bracket estimate and the model's limits.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for how changes are made and reviewed.

- `web/` is the static site, deployed to Cloudflare on every push to `main` by the Deploy workflow. Edit `web/index.template.html`, then run `mise run build`.
- `web/sim.js` is a JavaScript port of `goldfish.py`; change both together. It runs in the browser and asks the Worker's `/api/cards` (`worker/cards.mjs`) for just the card rows and combos a list needs.
- `mise run test` runs the checks CI runs: the built page is current, both simulators agree, card lookup gives the full database's reading, and deck links import.
- `infra/` is the OpenTofu configuration for LISTS and the deploy token; the Deploy workflow applies it before each deploy. See [infra/README.md](infra/README.md).
- `build_card_db.py` rebuilds the card database from Forge, with the tags SA-engine measured in `probe/`, and `build_combo_db.py` the combo snapshot.

GPL-3.0. Card data is derived from Forge (GPL-3.0); combo data is from Commander Spellbook.
