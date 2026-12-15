// Smoke test for web/sim.js under node: every bundled deck parses, the reference
// deck scores 0, and the cEDH examples land far above it. Run: node tests/sim_smoke.js
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const root = path.resolve(__dirname, "..");
const sim = require(path.join(root, "web/sim.js"));
const read = f => fs.readFileSync(path.join(root, f), "utf8");
const db = new Map(JSON.parse(read("web/cards.json")).map(r => [r[0].toLowerCase(), r]));
const combos = JSON.parse(read("web/combos.json"));
const brackets = JSON.parse(read("web/brackets.json"));
const s = {trials: 300, seed: 1, base: 2, lambda: 0.5, removalEvery: 2, removalStart: 3, wipeRounds: [7], counterRate: 0.15};

function load(text) {
  const p = sim.loadCards(text, db, combos);
  assert.deepStrictEqual(p.unknown, [], "unknown cards");
  assert.deepStrictEqual(p.errors, [], "parse errors");
  return p;
}

// Category headers such as "// Creatures" are skipped; "// Sideboard" still ends the deck.
const hdr = load("// Commander\n1 Kinnan, Bonder Prodigy\n\n// Creatures (1)\n1 Hullbreaker Horror\n// Sideboard\n1 Island\n");
assert.strictEqual(hdr.cards.length, 2);
assert.ok(hdr.cards[0].commander);

const ref = sim.buildDeck(load(read("decks/reference_precon.txt")).cards);
const base = sim.measure(ref, ref, s, null, () => {});
const score = f => {
  const p = load(read(f)), deck = sim.buildDeck(p.cards);
  const r = sim.measure(deck, ref, s, base.refAlone, () => {});
  const power = (base.tDis - r.tDis) + s.lambda * (r.interf - base.interf);
  sim.estimateBracket(p.cards, deck, {...r, power}, brackets);
  return power;
};
const files = [...fs.readdirSync(path.join(root, "decks")).map(f => "decks/" + f),
  ...fs.readdirSync(path.join(root, "candidates")).map(f => "candidates/" + f)].filter(f => f.endsWith(".txt"));
const got = Object.fromEntries(files.map(f => [f, score(f)]));
for (const [f, p] of Object.entries(got)) console.log(`${f.padEnd(40)} ${p.toFixed(2)}`);
assert.ok(Math.abs(got["decks/reference_precon.txt"]) < 1e-9, "reference deck should score 0");
assert.ok(got["decks/kinnan_plain.txt"] > 8, "Kinnan should score as cEDH");
assert.ok(got["decks/cedh_oracle.txt"] > 8, "Oracle should score as cEDH");
console.log("ok");

// The speed check names the combo behind most early wins.
{
  const p = load(read("decks/cedh_oracle.txt")), deck = sim.buildDeck(p.cards);
  const r = sim.measure(deck, ref, s, base.refAlone, () => {});
  const speed = sim.estimateBracket(p.cards, deck, {...r, power: 0}, brackets).checks.find(c => c.label === "Speed vs the table");
  assert.deepStrictEqual(speed.by, ["Demonic Consultation", "Thassa's Oracle"]);
}

// A Universes Within flavor name scores as its real card.
const flavor = load("Commander: Baldin, Century Herdmaster\n1 Sol Ring\n");
assert.strictEqual(flavor.cards[0].name, "E. Honda, Sumo Champion");
assert.ok(flavor.cards[0].commander);
