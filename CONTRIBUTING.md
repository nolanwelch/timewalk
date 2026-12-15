# Contributing

The rules for every change to this repository, by people and agents alike.

## Commit messages

Every commit message is a single line following
[Conventional Commits](https://www.conventionalcommits.org/), in the imperative and as concise as
possible:

- `feat(sim): count infinite-mana combos as wins`
- `fix(web): render the score's Δ at caption size`
- `chore(data): refresh cards from Forge`

The type is one of `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `style`, `ci`, `build` or
`chore`. The scope is optional and names the part touched, such as `sim`, `web`, `worker` or
`data`. The description starts lowercase and has no closing period. A pull request's title follows
the same rule, with the type of its kind below; CI checks the title and every commit in the PR.

No signature, `Co-Authored-By` or other trailer, and no attribution line ("Generated with ...")
in commits or PRs: the person who made the change gets the credit.

## Pull requests: "convince me that this is correct"

Every PR has to convince its reader that it is correct, and prose doesn't. Show it instead.

- **Show the scores.** A change to the simulator comes with the output of
  `python3 goldfish.py decks/*.txt candidates/*.txt` before and after, quoted in the PR body. A
  score that moves is either the point of the change or a bug; say which for each.
- **Show the game.** A change to how a card or combo plays comes with the smallest decklist that
  shows it and the relevant lines of `--show-game SEED` or `--tag`.
- **Show the page.** A change to the site comes with a screenshot of the part it touches, on a
  phone-width and a desktop-width window.
- **Cut** jargon the reader has to look up, hedging ("should", "probably", "in most cases"),
  restating the diff, background the reader already has, and every paragraph an example could
  replace.

Before you open a PR, check:

1. Can the reader see the change in one score table, game log or screenshot, in under a minute?
2. Does each claim in the body point at an output, a test or a line?
3. Is there a paragraph you could delete without losing anything the outputs already show?
   Delete it.

| Kind | Title | It shows | It doesn't |
| --- | --- | --- | --- |
| Docs | `docs: ...` | the README or `docs/reference.md` diff, and the output it describes | change the model or the page |
| Feature | `feat: ...` | the score table before and after, and a test or game log for each behavior claimed | redesign the score: a change to $T^{\ast}$, $\Delta$ or the table goes in its own PR first |
| Fix | `fix: ...` | the smallest decklist or input that fails on `main`, the root cause in one line, and the same check passing | refactor, or change scores beyond the fix |

## The model

The README defines the score, and `docs/reference.md` the deck format, tags, combo rules, bracket
estimate and the model's limits. Start there. The code conforms to them: a change to what the
model does updates them in the same PR, including the README's score table.

- **The reference precon scores $\Delta = 0$ exactly.** Every other score is relative to it, so a
  change that moves it is broken.
- **Scores are repeatable.** The same deck, seed and options give the same output, whatever
  `PYTHONHASHSEED` is. Iterate in list order, never over a set or dict whose order isn't fixed.
- **Fix the model before the deck.** A `|` tag or `COMBO` line in a bundled decklist works around
  a card the model reads wrong. Prefer fixing the reading, and keep hand tags to the cards the
  model can't express.

## Two simulators

`goldfish.py` (command line) and `web/sim.js` (the site) implement the same model, and keep the
same promises: the same deck gets the same reading, combos and, within sampling noise, the same
scores. A change to one changes the other in the same PR, with the same names where the languages
allow.

## The site

`web/` is a static site, deployed to Cloudflare on every push to `main`, with a preview build for
each PR.

- **Edit `web/index.template.html`, then run `python3 web/build.py`** and commit both. Never edit
  `web/index.html` by hand; CI rebuilds it and fails on any difference.
- **Keep the page short.** A new control or section needs a strong reason, and replaces something
  where it can.
- **The score is the Δ symbol**, with no word label or caption beside it.
- **No AI-generated labels** anywhere: not on the site, in the README or in code.

## Data

- `web/cards.json` and `cards.json.gz` come from Forge's card scripts via `build_card_db.py`,
  refreshed every Monday by the `Refresh combos and cards` workflow. Rebuild them; don't edit
  them by hand. Universes Within flavor names (Baldin, Century Herdmaster) map to the real card.
- `web/combos.json` is Commander Spellbook's export, refreshed by the same workflow. To refresh it by hand: `python3 build_combo_db.py && python3 web/build.py`.
- `web/brackets.json` is the Game Changers list, with the date it was taken in
  `docs/reference.md`.

## Checks

CI runs these on every push and PR; run them before you push:

```
python3 web/build.py && git diff --exit-code web/index.html
PYTHONHASHSEED=1 python3 goldfish.py decks/*.txt --trials 300 > a.txt
PYTHONHASHSEED=2 python3 goldfish.py decks/*.txt --trials 300 > b.txt
diff a.txt b.txt
node tests/sim_smoke.js
```

Python 3 and Node are all you need for these. `goldfish.py` uses only the standard library; keep it that way.

The Probe check plays each card in `decks/` and `candidates/` under
[SA-engine](https://github.com/smallchao/SA-engine), a real rules engine, and lists the tags where it
and `cards.json` disagree. A new disagreement fails it: fix the reading, or add the line to
`probe/baseline.txt` when the engine or its test board is wrong. It needs Rust and SA-engine's
`cards/` folder at the revision `probe/Cargo.toml` pins:

```
cargo run --release --manifest-path probe/Cargo.toml -- <SA-engine>/cards/cardsfolder web/cards.json decks/*.txt candidates/*.txt | diff probe/baseline.txt -
```

## Comments

Code is obvious and declarative: its names and structure say what it does, so it needs few
comments. A comment is written only when the code cannot say it itself.

- **The comments that earn a place** state a reason the reader could not guess, a fact from outside
  the code with a durable link, or a limit of a tool. Each is one plain sentence, written once in
  the codebase.
- **References are durable.** A comment points at stable URLs and names, never at line numbers.
- **Discovery is by search.** A README or module docstring says what its subject is, and leaves
  its parts to `ls`, `find` and `grep`.

## Design

- **One reason to change.** Reading a decklist, tagging a card and playing a game change for
  different reasons, and live in different functions.
- **Take only what you use.** A function that reads one field of a card takes that field.
- **A type's methods share its fields.** If a class's methods split into groups that share no
  field, each group is a class of its own; a function that reads none of a class's fields is a
  free function.

## License

Timewalk is GPL-3.0, and contributions are under the same license. Card data is derived from
[Forge](https://github.com/Card-Forge/forge) (GPL-3.0); combo data is from
[Commander Spellbook](https://commanderspellbook.com).
