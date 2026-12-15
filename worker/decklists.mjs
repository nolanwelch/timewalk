// Turn a Moxfield, Archidekt or EDHRec deck link into a plain decklist that web/sim.js reads.
// Neither site sends CORS headers, so the page asks the Worker, which fetches here.

// Each pattern maps a pasted link to the JSON the site's own pages load. Only ids
// matched here ever reach a fetch, so the Worker can't be pointed at other hosts.
const SOURCES = [
  {re: /^https?:\/\/(?:www\.)?moxfield\.com\/decks\/([A-Za-z0-9_-]{6,40})\/?(?:[?#].*)?$/,
   api: m => `https://api2.moxfield.com/v3/decks/all/${m[1]}`, read: moxfield},
  {re: /^https?:\/\/(?:www\.)?archidekt\.com\/decks\/(\d{1,12})(?:\/[^?#\s]*)?(?:[?#].*)?$/,
   api: m => `https://archidekt.com/api/decks/${m[1]}/`, read: archidekt},
  {re: /^https?:\/\/(?:www\.)?edhrec\.com\/deckpreview\/([A-Za-z0-9_-]{6,40})\/?(?:[?#].*)?$/,
   api: m => `https://edhrec.com/api/deckpreview/${m[1]}`, read: edhrec},
  // Average decks: /commanders/<slug>[/<theme or budget>]/average-deck, the older
  // /average-decks/<slug>[/<theme>], and a bare commander page, which means its average deck.
  {re: /^https?:\/\/(?:www\.)?edhrec\.com\/(?:commanders\/([a-z0-9-]{1,120})(?:\/([a-z0-9-]{1,60}))?\/average-deck|average-decks\/([a-z0-9-]{1,120})(?:\/([a-z0-9-]{1,60}))?|commanders\/([a-z0-9-]{1,120}))\/?(?:[?#].*)?$/,
   api: m => {
     const slug = m[1] || m[3] || m[5], sub = m[2] || m[4];
     return `https://json.edhrec.com/pages/average-decks/${slug}${sub ? "/" + sub : ""}.json`;
   }, read: edhrec},
];

export function match(url) {
  const u = String(url || "").trim();
  for (const s of SOURCES) {
    const m = u.match(s.re);
    if (m) return {api: s.api(m), read: s.read};
  }
  return null;
}

const line = (n, name) => `${n} ${name}`;

// Moxfield: boards.{commanders,mainboard}.cards is an object of {quantity, card: {name}}.
export function moxfield(j) {
  const board = b => Object.values((j.boards && j.boards[b] && j.boards[b].cards) || {})
    .map(e => line(e.quantity || 1, e.card.name)).sort();
  const cmd = board("commanders"), main = board("mainboard");
  if (!main.length) throw new Error("that Moxfield deck is empty");
  return {name: j.name || "", text: ["Commander", ...cmd, "", "Deck", ...main].join("\n") + "\n"};
}

// Archidekt: cards = [{quantity, categories: [name], card: {oracleCard: {name}}}]. A card
// in any category marked includedInDeck: false, or named Sideboard or Maybeboard in any
// case (Archidekt can mark those as included), is left out; the commander sits in the
// "Commander" category, or whichever is isPremier.
const SIDE = /^(side|maybe)\s*board$/i;
export function archidekt(j) {
  const cats = j.categories || [];
  const out = new Set(cats.filter(c => c.includedInDeck === false || SIDE.test(c.name)).map(c => c.name));
  for (const e of j.cards || []) for (const x of e.categories || []) if (SIDE.test(x)) out.add(x);
  const premier = new Set(cats.filter(c => c.isPremier).map(c => c.name).concat("Commander"));
  const cmd = [], main = [];
  for (const e of j.cards || []) {
    const name = e.card && e.card.oracleCard && e.card.oracleCard.name;
    const c = e.categories || [];
    if (!name || e.deletedAt || !(e.quantity > 0) || c.some(x => out.has(x))) continue;
    (c.some(x => premier.has(x)) ? cmd : main).push(line(e.quantity, name));
  }
  if (!main.length) throw new Error("that Archidekt deck is empty");
  return {name: j.name || "", text: ["Commander", ...cmd.sort(), "", "Deck", ...main.sort()].join("\n") + "\n"};
}

// EDHRec deck previews and average decks share one shape:
// deck.commander_v2 = [[name, n]], deck.cards = {Type: [[name, n]]}.
export function edhrec(j) {
  const d = j.deck || {};
  const cmd = (d.commander_v2 || (d.commander || []).map(n => [n, 1])).map(([n, q]) => line(q, n));
  const main = Object.values(d.cards || {}).flat().map(([n, q]) => line(q, n));
  if (!main.length) throw new Error("that EDHRec page has no decklist");
  return {name: j.header || "", text: ["Commander", ...cmd, "", "Deck", ...main].join("\n") + "\n"};
}
