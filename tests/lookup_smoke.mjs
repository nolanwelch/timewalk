// The Worker's /api/cards answer gives sim.js the same reading of every bundled list as the
// full card database does. Run: node tests/lookup_smoke.mjs
import fs from "fs";
import assert from "assert";
import {createRequire} from "module";
import * as cards from "../worker/cards.mjs";

const require = createRequire(import.meta.url);
const sim = require("../web/sim.js");
const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const rows = JSON.parse(read("web/cards.json")), combos = JSON.parse(read("web/combos.json"));
const full = new Map(rows.map(r => [r[0].toLowerCase(), r]));
const data = cards.index(rows, combos);

function viaWorker(text) {
  const out = cards.answer(data, sim.keysOf(text));
  const db = new Map(out.rows);
  db.suggest = out.suggest;
  return sim.loadCards(text, db, out.combos);
}
const lists = [...fs.readdirSync(new URL("../decks", import.meta.url)).map(f => `decks/${f}`),
  ...fs.readdirSync(new URL("../candidates", import.meta.url)).map(f => `candidates/${f}`)];
// Typos, an accent, a split card's half, a flavor name and an MTGO-style commander.
const extra = "1 Sol Rnig\n1 Lim-Dul's Vault\n1 Fire\n1 Baldin, Century Herdmaster\n1 Kinnan Bonder Prodigy\n\n1 Kinnan, Bonder Prodigy\n";
for (const [name, text] of [...lists.map(f => [f, read(f)]), ["extra", extra]]) {
  const a = sim.loadCards(text, full, combos), b = viaWorker(text);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)), name);
  console.log(`${name}: ${a.cards.length} cards, ${a.found.length} combos, ${a.unknown.length} unknown, same`);
}
