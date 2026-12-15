// Checks worker/decklists.mjs: which links it accepts, and that the lists it builds
// from Moxfield and EDHRec JSON parse cleanly in web/sim.js. Run: node tests/import_smoke.mjs
import assert from "node:assert";
import fs from "node:fs";
import {createRequire} from "node:module";
import {match} from "../worker/decklists.mjs";
import * as spellbook from "../worker/spellbook.mjs";

const api = u => (match(u) || {}).api;
assert.strictEqual(api("https://moxfield.com/decks/A-EkKB5VfUWfzrV3KXT9rQ"), "https://api2.moxfield.com/v3/decks/all/A-EkKB5VfUWfzrV3KXT9rQ");
assert.strictEqual(api("https://www.moxfield.com/decks/A-EkKB5VfUWfzrV3KXT9rQ/primer?x=1"), undefined);
assert.strictEqual(api("https://www.moxfield.com/decks/A-EkKB5VfUWfzrV3KXT9rQ/"), "https://api2.moxfield.com/v3/decks/all/A-EkKB5VfUWfzrV3KXT9rQ");
assert.strictEqual(api("https://edhrec.com/deckpreview/vjA5QqbrVAZhuJqpPXzI4w"), "https://edhrec.com/api/deckpreview/vjA5QqbrVAZhuJqpPXzI4w");
assert.strictEqual(api("https://edhrec.com/commanders/atraxa-praetors-voice/average-deck"), "https://json.edhrec.com/pages/average-decks/atraxa-praetors-voice.json");
assert.strictEqual(api("https://edhrec.com/commanders/atraxa-praetors-voice/budget/average-deck"), "https://json.edhrec.com/pages/average-decks/atraxa-praetors-voice/budget.json");
assert.strictEqual(api("https://edhrec.com/average-decks/atraxa-praetors-voice/budget"), "https://json.edhrec.com/pages/average-decks/atraxa-praetors-voice/budget.json");
assert.strictEqual(api("https://edhrec.com/commanders/atraxa-praetors-voice"), "https://json.edhrec.com/pages/average-decks/atraxa-praetors-voice.json");
assert.strictEqual(api("https://archidekt.com/decks/1234567/my_deck_name"), "https://archidekt.com/api/decks/1234567/");
assert.strictEqual(api("https://www.archidekt.com/decks/1234567?view=table"), "https://archidekt.com/api/decks/1234567/");
for (const bad of ["https://archidekt.com/decks/abc", "https://deckstats.net/decks/1", "https://moxfield.com.evil.example/decks/abcdefgh", "https://edhrec.com/commanders/../../x/average-deck", "moxfield.com/decks/abcdefgh", ""])
  assert.strictEqual(match(bad), null, bad);

// Fixtures in the shape each site returns, trimmed to the fields that are read.
const cards = ["Sol Ring", "Arcane Signet", "Command Tower", "Swords to Plowshares", "Counterspell", "Cultivate"];
const mox = {name: "Test", boards: {
  commanders: {cards: {a: {quantity: 1, card: {name: "Atraxa, Praetors' Voice"}}}},
  mainboard: {cards: Object.fromEntries([...cards.map((n, i) => [i, {quantity: 1, card: {name: n}}]), ["f", {quantity: 30, card: {name: "Forest"}}]])},
  sideboard: {cards: {s: {quantity: 1, card: {name: "Island"}}}}}};
const edh = {header: "Average Deck", deck: {commander_v2: [["Atraxa, Praetors' Voice", 1]],
  cards: {Artifact: [["Sol Ring", 1], ["Arcane Signet", 1]], Land: [["Command Tower", 1], ["Forest", 30]],
          Instant: [["Swords to Plowshares", 1], ["Counterspell", 1]], Sorcery: [["Cultivate", 1]]}}};

const arch = {name: "Test", categories: [{name: "Commander", includedInDeck: true, isPremier: true},
  {name: "Ramp", includedInDeck: true}, {name: "Maybeboard", includedInDeck: false}, {name: "Sideboard", includedInDeck: true},
  {name: "MAYBEBOARD", includedInDeck: true}],
  cards: [{quantity: 1, categories: ["Commander"], card: {oracleCard: {name: "Atraxa, Praetors' Voice"}}},
    ...cards.map(n => ({quantity: 1, categories: ["Ramp"], card: {oracleCard: {name: n}}})),
    {quantity: 30, categories: ["Land"], card: {oracleCard: {name: "Forest"}}},
    {quantity: 1, categories: ["Maybeboard"], card: {oracleCard: {name: "Island"}}},
    {quantity: 1, categories: ["Ramp", "Sideboard"], card: {oracleCard: {name: "Kodama's Reach"}}},
    {quantity: 1, categories: ["Sideboard", "Commander"], card: {oracleCard: {name: "Kraum, Ludevic's Opus"}}},
    {quantity: 1, categories: ["Removal", "MAYBEBOARD"], card: {oracleCard: {name: "Path to Exile"}}},
    {quantity: 1, categories: [], deletedAt: "2026-01-01", card: {oracleCard: {name: "Rampant Growth"}}}]};

const require = createRequire(import.meta.url);
const sim = require("../web/sim.js");
const db = new Map(JSON.parse(fs.readFileSync(new URL("../web/cards.json", import.meta.url))).map(r => [r[0].toLowerCase(), r]));
for (const [label, read, json] of [["moxfield", match("https://moxfield.com/decks/abcdefgh").read, mox],
                                   ["archidekt", match("https://archidekt.com/decks/1").read, arch],
                                   ["edhrec", match("https://edhrec.com/deckpreview/abcdefgh").read, edh]]) {
  const p = sim.loadCards("# From a link\n" + read(json).text, db, {combos: []});
  assert.deepStrictEqual(p.unknown, [], label);
  assert.deepStrictEqual(p.errors, [], label);
  assert.strictEqual(p.cards.length, 37, label);
  assert.deepStrictEqual(p.cards.filter(c => c.commander).map(c => c.name), ["Atraxa, Praetors' Voice"], label);
}
assert.throws(() => match("https://moxfield.com/decks/abcdefgh").read({boards: {}}));
assert.throws(() => match("https://edhrec.com/deckpreview/abcdefgh").read({}));
assert.throws(() => match("https://archidekt.com/decks/1").read({cards: []}));

// /api/bracket: what it sends Commander Spellbook, and how it reads the answer (shape as of Dec 2026).
assert.deepStrictEqual(spellbook.request({commanders: ["Kinnan, Bonder Prodigy"], main: [["Basalt Monolith", 1], ["Forest", 30]]}),
  {commanders: [{card: "Kinnan, Bonder Prodigy", quantity: 1}], main: [{card: "Basalt Monolith", quantity: 1}, {card: "Forest", quantity: 30}]});
for (const bad of [null, {}, {commanders: [], main: [["Forest", 0]]}, {commanders: [1], main: []}, {commanders: [], main: ["Forest"]}])
  assert.strictEqual(spellbook.request(bad), null, JSON.stringify(bad));
const answer = (tag, cards = []) => ({bracketTag: tag, cards, combos: []});
assert.deepStrictEqual(["E", "C", "O", "P", "S", "R"].map(t => spellbook.read(answer(t)).bracket), [2, 2, 2, 3, 3, 4]);
assert.deepStrictEqual(spellbook.read(answer("B", [{card: {name: "Sol Ring"}, banned: false}, {card: {name: "Mana Crypt"}, banned: true}])),
  {banned: ["Mana Crypt"]});
assert.throws(() => spellbook.read(answer("X")));
console.log("import ok");
