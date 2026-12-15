/* sim.js: Time Walk goldfish simulator, JavaScript port of goldfish.py.
 * Rough model, not a rules engine.
 * Runs as a Web Worker in the page (messages below) or as a module under node.
 */
"use strict";

const TOTAL_LIFE = 120, MAX_ROUNDS = 20, MAX_EXTRA = 4;
const MIN_LIBRARY = 8;   // an opening hand plus one draw

const INT_FIELDS = ["cost", "power", "mana", "ritual", "draw", "draw_per_turn", "drain",
  "drain_per_turn", "ramp_lands", "land_to_hand", "anthem"];
const BOOL_FIELDS = ["land", "tapped", "creature", "haste", "tutor", "hold", "removal",
  "counter", "wipe", "win", "extra_turn", "commander", "perm", "spell"];
const SIMULATED = ["mana", "ritual", "draw", "draw_per_turn", "drain", "drain_per_turn",
  "ramp_lands", "land_to_hand", "tutor", "combo", "removal", "counter", "wipe", "anthem",
  "overrun", "win", "extra_turn"];

function makeCard(name, kw) {
  const c = { name, combo: [], overrun: 0 };
  for (const f of INT_FIELDS) c[f] = 0;
  for (const f of BOOL_FIELDS) c[f] = false;
  Object.assign(c, kw);
  return finish(c);
}
function finish(c) {
  c.isPerm = c.spell ? false : !!(c.perm || c.land || c.creature || c.mana ||
    c.draw_per_turn || c.drain_per_turn || c.anthem);
  c.isMana = c.mana > 0 || c.ramp_lands > 0;
  c.isKey = !!(c.combo.length || c.overrun || c.win || c.extra_turn || c.tutor ||
    c.draw_per_turn || c.drain_per_turn);
  return c;
}

/* ---------------- deck parsing ---------------- */
function parseTags(tags, where, errors) {
  const kw = {}, flags = new Set();
  for (const tok of tags.trim().split(/\s+/).filter(Boolean)) {
    const eq = tok.indexOf("=");
    if (eq > 0) {
      const k = tok.slice(0, eq), v = tok.slice(eq + 1);
      if (k === "combo") kw.combo = v.split(",").filter(Boolean);
      else if (k === "overrun") kw.overrun = v.toUpperCase() === "X" ? "X" : parseInt(v, 10) || 0;
      else if (INT_FIELDS.includes(k)) kw[k] = parseInt(v, 10) || 0;
      else errors.push(`${where}: unknown key "${k}"`);
    } else if (BOOL_FIELDS.includes(tok)) kw[tok] = true;
    else if (tok[0] === "_") flags.add(tok.slice(1));
    else errors.push(`${where}: unknown tag "${tok}"`);
  }
  return { kw, flags };
}

const SECTION_RE = /^(?:\/\/\s*)?(commanders?|deck|main\s*deck|mainboard|main|sideboard|maybeboard|considering|companion|tokens?)\s*:?\s*(?:\(\d+\))?$/i;
const SKIP = ["sideboard", "maybeboard", "considering", "token"];

function cleanName(name) {
  const isCmdr = /\*CMDR\*|\[commander/i.test(name);   // *CMDR* (Moxfield) or [Commander{top}] (Archidekt)
  name = name.replace(/\*[A-Za-z]+\*/g, "").replace(/\[[^\]]*\]/g, "")
    .replace(/\s+\([A-Za-z0-9]{2,6}\)(\s+\S+)?\s*$/, "").replace(/’/g, "'").trim();
  return { name, isCmdr };
}

function norm(name) {     // lowercase, accents stripped: Lim-Dûl -> lim-dul, Æther -> aether
  return name.toLowerCase().replace(/æ/g, "ae").replace(/\u2019/g, "'")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
}
const normCache = new WeakMap();
function lookup(db, name) {
  const key = name.toLowerCase();
  let e = db.get(key);
  if (!e && key.includes("//")) e = db.get(key.split("//")[0].trim());
  if (!e) {
    let nm = normCache.get(db);
    if (!nm) {
      nm = new Map();
      for (const [k, v] of db) { const n = norm(k); if (!nm.has(n)) nm.set(n, v); }
      normCache.set(db, nm);
    }
    const n = norm(name);
    e = nm.get(n) || (n.includes("//") ? nm.get(n.split("//")[0].trim()) : undefined);
  }
  if (e && e.length > 2) e = db.get(e[2].toLowerCase());   // a flavor name: [flavor name, "", real name]
  return e;
}

/* Returns {cards, errors, unknown, found}. db: Map lowercased name -> [name, tagString].
 * cdb (optional): web/combos.json; winning combos it finds in the list are added to any COMBO lines. */
function loadCards(text, db, cdb) {
  let cards = [];
  const combos = [], unknown = [], errors = [], etbwin = new Set();
  const entries = [];               // [{card, name, kw, count, block}] to find an MTGO-style commander
  let section = "deck", block = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const where = `line ${i + 1}`;
    let line = raw.split(/(?:^|\s)#/)[0].trim();
    if (!line) {                      // a blank line ends the commander block
      if (section.startsWith("commander")) section = "deck";
      if (entries.length && entries[entries.length - 1].block === block) block++;
      return;
    }
    const inline = line.match(/^commanders?\s*:\s*(\S.*)$/i);
    if (inline) { section = "commander-inline"; line = inline[1]; }
    let m = line.match(/^COMBO\s*:?\s*(.+)$/i);
    if (m) { combos.push([m[1], where]); return; }
    m = line.match(SECTION_RE);
    if (m) { section = m[1].toLowerCase(); return; }
    if (SKIP.some(s => section.startsWith(s))) return;
    if (line.startsWith("//")) return;  // other "// Creatures"-style category headers
    m = line.match(/^(\d+)x?\s+(.+)$/i);
    const count = m ? parseInt(m[1], 10) : 1, rest = m ? m[2] : line;
    const bar = rest.indexOf("|");
    const rawName = bar >= 0 ? rest.slice(0, bar) : rest;
    const tags = bar >= 0 ? rest.slice(bar + 1) : "";
    let { name, isCmdr } = cleanName(rawName);
    const entry = lookup(db, name);
    let kw = {};
    if (entry) {
      name = entry[0];
      const p = parseTags(entry[1], where, errors);
      kw = p.kw;
      if (p.flags.has("etbwin")) etbwin.add(name);
    } else if (!tags.trim()) { unknown.push({where, name}); return; }
    Object.assign(kw, parseTags(tags, where, errors).kw);
    if (isCmdr || section.startsWith("commander")) kw.commander = true;
    const card = makeCard(name, kw);
    card.override = !!tags.trim();
    for (let k = 0; k < count; k++) cards.push(card);
    entries.push({card, name, kw, count, block});
    if (section === "commander-inline") section = "deck";
  });
  // MTGO puts the commander alone after a blank line at the end of the list.
  const lb = entries.length ? entries[entries.length - 1].block : 0, lastBlock = entries.filter(e => e.block === lb);
  if (!cards.some(c => c.commander) && lb > 0 && lastBlock.length === 1 && lastBlock[0].count === 1) {
    const e = lastBlock[0], nu = makeCard(e.name, {...e.kw, commander: true});
    nu.override = e.card.override;
    cards = cards.map(c => (c === e.card ? nu : c));
  }
  const found = cdb ? findCombos(cards, cdb) : [];
  const declared = new Set();
  for (const [spec] of combos) declared.add(spec.split("+").map(p => {
    const n = cleanName(p.replace(/\*/g, "")).name, e = lookup(db, n); return e ? e[0] : n; }).sort().join("\n"));
  for (const f of found) if (!declared.has([...f.cards].sort().join("\n"))) combos.push([f.cards, "Commander Spellbook"]);
  combos.forEach(([spec, where], i) => {
    const cname = `combo${i + 1}`;
    for (const piece of Array.isArray(spec) ? spec : spec.split("+")) {
      const star = !Array.isArray(spec) && piece.includes("*");
      let pname = Array.isArray(spec) ? piece : cleanName(piece.replace(/\*/g, "")).name;
      const e = lookup(db, pname);
      if (e) pname = e[0];
      const old = cards.find(c => c.name === pname);
      if (!old) { errors.push(`${where}: a COMBO line names ${pname}, but it isn't in the list`); continue; }
      const nu = finish({ ...old, combo: [...old.combo, cname],
        hold: old.hold || star || !old.isPerm || etbwin.has(pname) });
      cards = cards.map(c => (c === old ? nu : c));
    }
  });
  return { cards, errors, unknown: unknown.map(u => `${u.where}: ${u.name}` + suggest(db, u.name)), found };
}

/* Winning combos from Commander Spellbook whose cards are all in the list. Keeps only the
 * smallest ones (a combo that contains another found combo adds nothing), at most 40. */
const comboIndex = new WeakMap();
function findCombos(cards, cdb) {
  let idx = comboIndex.get(cdb);
  if (!idx) {
    idx = new Map();
    for (const [id, ...pieces] of cdb.combos) {
      const c = {id, pieces: pieces.map(k => ({name: cdb.names[k < 0 ? ~k : k], cmdr: k < 0}))};
      const first = c.pieces[0].name;
      if (!idx.has(first)) idx.set(first, []);
      idx.get(first).push(c);
    }
    comboIndex.set(cdb, idx);
  }
  const inDeck = new Set(cards.map(c => c.name)), cmdrs = new Set(cards.filter(c => c.commander).map(c => c.name));
  const hits = [];
  for (const name of inDeck) for (const c of idx.get(name) || [])
    if (c.pieces.every(p => inDeck.has(p.name) && (!p.cmdr || cmdrs.has(p.name)))) hits.push(c);
  hits.sort((a, b) => a.pieces.length - b.pieces.length);
  const kept = [];
  for (const h of hits) {
    const set = new Set(h.pieces.map(p => p.name));
    if (!kept.some(k => k.cards.every(n => set.has(n)))) kept.push({id: h.id, cards: h.pieces.map(p => p.name)});
    if (kept.length === 40) break;
  }
  return kept;
}

/* "did you mean" for a misspelled name: the closest card name by edit distance, if it's close. */
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
function suggest(db, name) {
  if (db.suggest) { const s = db.suggest[name.toLowerCase()]; return s ? ` (did you mean ${s}?)` : ""; }
  const q = norm(name), max = Math.min(3, Math.max(1, Math.floor(q.length / 4)));
  let best = null, bestD = max + 1;
  for (const [k, v] of db) {
    const d = editDistance(q, norm(k), Math.min(max, bestD - 1));
    if (d < bestD) { bestD = d; best = v[0]; if (d === 1) break; }
  }
  return best ? ` (did you mean ${best}?)` : "";
}

function buildDeck(cards) {
  const commanders = cards.filter(c => c.commander);
  const library = cards.filter(c => !c.commander);
  const combos = {};
  for (const c of new Set(cards)) for (const n of c.combo) (combos[n] ||= new Set()).add(c.name);
  const sorted = {};
  for (const k of Object.keys(combos).sort()) sorted[k] = [...combos[k]].sort();
  return { library, commanders, combos: sorted };
}

/* ---------------- RNG ---------------- */
function rngFrom(seed) {             // sfc32
  let a = 0x9e3779b9, b = 0x243f6a88, c = 0xb7e15162, d = seed >>> 0;
  const next = () => {
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0; a = b ^ (b >>> 9); b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11); d = (d + 1) | 0; t = (t + d) | 0; c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  for (let i = 0; i < 15; i++) next();
  return next;
}
function shuffle(arr, rnd) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}
function removeOne(arr, x) { const i = arr.indexOf(x); if (i >= 0) arr.splice(i, 1); }
function argmax(arr, key) {          // first maximum, like Python's max()
  let best = null, bk = null;
  for (const x of arr) {
    const k = key(x);
    if (best === null || cmp(k, bk) > 0) { best = x; bk = k; }
  }
  return best;
}
function cmp(a, b) {
  if (Array.isArray(a)) {
    for (let i = 0; i < a.length; i++) { const d = cmp(a[i], b[i]); if (d) return d; }
    return 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ---------------- one game ---------------- */
class Game {
  constructor(deck, rnd, dis, log = false) {
    this.deck = deck; this.rnd = rnd; this.dis = dis; this.combos = deck.combos;
    this.command = [...deck.commanders];
    this.casts = new Map(deck.commanders.map(c => [c.name, 0]));
    this.hand = []; this.library = []; this.bf = []; this.gy = [];
    this.damage = 0; this.events = []; this.armed = 0; this.round = 0; this.pool = 0;
    this.landPlayed = false; this.extra = 0; this.bonus = 0; this.allHaste = false;
    this.won = false; this.lost = false; this.winBy = null; this.logging = log; this.lines = [];
  }
  log(msg) { if (this.logging) this.lines.push([this.round, msg]); }
  draw(n) {
    for (let i = 0; i < n; i++) {
      if (!this.library.length) { this.lost = true; return; }
      this.hand.push(this.library.pop());
    }
  }
  bfNames() { return new Set(this.bf.map(p => p.card.name)); }
  creatures() { return this.bf.filter(p => p.card.creature); }
  anthem() { return this.bf.reduce((s, p) => s + p.card.anthem, 0); }
  sources() { return this.bf.reduce((s, p) => s + (p.card.land ? 1 : p.card.mana), 0); }
  available() {
    let m = 0;
    for (const p of this.bf) {
      const c = p.card;
      if (c.land) m += p.sick ? 0 : 1;
      else if (c.mana && !(c.creature && p.sick)) m += c.mana;
    }
    return m;
  }
  static keepable(hand) {
    const lands = hand.filter(c => c.land).length;
    const cheap = hand.filter(c => !c.land && c.cost <= 2 && (c.isMana || c.ritual)).length;
    if (lands >= 3 && lands <= 5) return true;
    if (lands === 2 && cheap >= 1) return true;
    return lands === 1 && cheap >= 2;
  }
  mulligan() {
    let attempt;
    for (attempt = 0; attempt < 4; attempt++) {
      this.library = [...this.deck.library];
      shuffle(this.library, this.rnd);
      this.hand = this.library.splice(this.library.length - 7, 7).reverse();
      if (Game.keepable(this.hand) || attempt === 3) break;
    }
    for (let k = 0; k < Math.max(0, attempt - 1); k++) {
      const lands = this.hand.filter(c => c.land);
      let worst;
      if (lands.length > 3) worst = lands[0];
      else {
        const spells = this.hand.filter(c => !c.land);
        worst = spells.length ? argmax(spells, c => c.cost) : this.hand[0];
      }
      removeOne(this.hand, worst);
      this.library.unshift(worst);
    }
    this.log(`kept ${this.hand.length} after ${attempt} mulligan${attempt === 1 ? "" : "s"}`);
  }
  tutorTarget() {
    const lib = new Map();
    for (const c of this.library) if (!lib.has(c.name)) lib.set(c.name, c);
    const have = this.bfNames();
    for (const c of this.hand) have.add(c.name);
    let best = null;
    for (const pieces of Object.values(this.combos)) {
      const missing = pieces.filter(n => !have.has(n));
      if (missing.length && missing.every(n => lib.has(n))) {
        const key = [missing.length, missing.reduce((s, n) => s + lib.get(n).cost, 0)];
        if (!best || cmp(key, best[0]) < 0) {
          const piece = missing.slice().sort((x, y) =>
            cmp([lib.get(x).cost, x], [lib.get(y).cost, y]))[0];
          best = [key, lib.get(piece)];
        }
      }
    }
    if (best) return best[1];
    const vals = [...lib.values()];
    if (this.sources() < 5) {
      const ramp = vals.filter(c => c.isMana && !c.land);
      if (ramp.length) return argmax(ramp, c => [c.mana + c.ramp_lands, -c.cost]);
    }
    const threats = vals.filter(c => !c.land);
    if (!threats.length) return null;
    return argmax(threats, c => [+!!c.win, +!!c.overrun, c.draw_per_turn + c.drain_per_turn, c.power]);
  }
  threat(p) {
    const c = p.card;
    if (c.land) return -1;
    let s = 0;
    if (c.combo.length) s = 100;
    if (c.draw_per_turn || c.drain_per_turn) s = Math.max(s, 80 + 5 * (c.draw_per_turn + c.drain_per_turn));
    if (c.anthem) s = Math.max(s, 60 + 5 * c.anthem);
    if (c.creature) s = Math.max(s, 20 + 5 * c.power);
    if (c.mana) s = Math.max(s, 25 + 5 * c.mana);
    if (c.commander) s += 30;
    return s;
  }
  removePerm(p) {
    removeOne(this.bf, p);
    (p.card.commander ? this.command : this.gy).push(p.card);
  }
  costOf(c) {
    return c.commander && this.command.includes(c) ? c.cost + 2 * this.casts.get(c.name) : c.cost;
  }
  held(c) {
    if (c.land || c.hold || c.counter || c.overrun) return true;
    if (c.ritual && !c.isPerm) return true;
    if ((c.removal || c.wipe) && !c.isPerm) {
      if (c.wipe) return !(this.round >= 4 && !this.creatures().length);
      return true;
    }
    return false;
  }
  candidates() {
    return [...this.hand.filter(c => !this.held(c)), ...this.command.filter(c => !c.overrun)];
  }
  priority(c) {
    if (c.win) return 1000;
    if (c.extra_turn) return 300;
    if (c.isMana) return this.sources() < 7 ? 200 : 15;
    if (c.tutor) return 150;
    if (c.draw_per_turn || c.drain_per_turn) return 120;
    if (c.combo.length) return 110;
    if (c.draw) return 90;
    if (c.creature || c.anthem || c.isPerm) return 50 + c.power + 5 * c.anthem + (c.haste ? 10 : 0);
    return 10;
  }
  countered(c) {
    if (!c.isKey) return false;
    if (this.armed) { this.armed--; return true; }
    return this.rnd() < this.dis.counterRate;
  }
  protect() {
    const ours = this.hand.filter(c => c.counter && c.cost <= this.pool)
      .sort((a, b) => a.cost - b.cost);
    if (!ours.length) return false;
    const c = ours[0];
    removeOne(this.hand, c); this.gy.push(c); this.pool -= c.cost;
    this.log(`protects with ${c.name}`);
    return true;
  }
  cast(c) {
    const cost = this.costOf(c);
    this.pool -= cost;
    if (this.command.includes(c)) { removeOne(this.command, c); this.casts.set(c.name, this.casts.get(c.name) + 1); }
    else removeOne(this.hand, c);
    if (this.countered(c) && !this.protect()) {
      this.log(`${c.name} is countered`);
      (c.commander ? this.command : this.gy).push(c);
      return false;
    }
    this.log(`casts ${c.name} (${cost})`);
    if (c.isPerm) {
      this.bf.push({ card: c, sick: (c.creature && !c.haste) || (c.land && c.tapped) });
      if (c.mana && !c.creature) this.pool += c.mana;
    } else this.gy.push(c);
    if (c.draw) this.draw(c.draw);
    if (c.drain) this.damage += 3 * c.drain;
    for (let i = 0; i < c.ramp_lands; i++) {
      const land = this.library.find(x => x.land);
      if (land) { removeOne(this.library, land); this.bf.push({ card: land, sick: true }); }
    }
    for (let i = 0; i < c.land_to_hand; i++) {
      const land = this.library.find(x => x.land);
      if (land) { removeOne(this.library, land); this.hand.push(land); }
    }
    if (c.ramp_lands || c.land_to_hand) shuffle(this.library, this.rnd);
    if (c.tutor) {
      const t = this.tutorTarget();
      if (t) {
        removeOne(this.library, t); this.hand.push(t); shuffle(this.library, this.rnd);
        this.log(`tutors for ${t.name}`);
      }
    }
    if (c.removal) this.events.push([this.round, "removal"]);
    if (c.wipe) {
      this.events.push([this.round, "wipe"]);
      for (const p of this.creatures()) this.removePerm(p);
    }
    if (c.extra_turn) this.extra++;
    if (c.win) this.won = true;
    return true;
  }
  playLand() {
    if (this.landPlayed) return;
    const lands = this.hand.filter(c => c.land);
    if (!lands.length) return;
    const land = lands.find(c => !c.tapped) || lands[0];
    removeOne(this.hand, land);
    this.bf.push({ card: land, sick: land.tapped });
    if (!land.tapped) this.pool += 1;
    this.landPlayed = true;
    this.log(`plays ${land.name}`);
  }
  ritualGain(exclude = []) {
    return this.hand.reduce((s, c) =>
      s + (c.ritual && !c.isPerm && !exclude.includes(c) ? Math.max(0, c.ritual - c.cost) : 0), 0);
  }
  fireRitual(exclude = []) {
    const rits = this.hand.filter(c => c.ritual && !c.isPerm && c.cost <= this.pool && c.ritual > c.cost && !exclude.includes(c));
    if (!rits.length) return false;
    const r = argmax(rits, c => c.ritual - c.cost);
    removeOne(this.hand, r); this.gy.push(r); this.pool += r.ritual - r.cost;
    this.log(`ritual: ${r.name}`);
    return true;
  }
  tryCombo() {
    const onBf = this.bfNames();
    for (const [cname, pieces] of Object.entries(this.combos)) {
      const missing = pieces.filter(n => !onBf.has(n));
      if (!missing.length) { this.log(`combo assembled (${pieces.join(" + ")})`); this.won = true; this.winBy = pieces; return true; }
      const handCards = [];
      let ok = true;
      for (const n of missing) {
        const card = this.hand.find(c => c.name === n);
        if (!card) { ok = false; break; }
        handCards.push(card);
      }
      if (!ok) continue;
      const need = handCards.reduce((s, c) => s + c.cost, 0);
      if (need > this.pool + this.ritualGain(handCards)) continue;
      while (this.pool < need && this.fireRitual(handCards)) {}   // never burn a combo piece
      if (this.pool < need) continue;
      let all = true;
      for (const c of handCards) if (!this.cast(c)) { all = false; break; }
      if (all) { this.log(`combo resolves (${pieces.join(" + ")})`); this.won = true; this.winBy = pieces; return true; }
      return false;
    }
    return false;
  }
  tryOverrun() {
    for (const c of this.hand.filter(x => x.overrun)) {
      if (c.cost > this.pool + this.ritualGain()) continue;
      const n = this.creatures().length + (c.creature ? 1 : 0);
      const x = c.overrun === "X" ? n : c.overrun;
      const powers = this.creatures().map(p => p.card.power);
      if (c.creature) powers.push(c.power);
      const anth = this.anthem();
      const potential = powers.reduce((s, pw) => s + pw + anth + x, 0);
      if (this.damage + potential >= TOTAL_LIFE) {
        while (this.pool < c.cost && this.fireRitual()) {}
        if (this.pool < c.cost) continue;
        if (this.cast(c)) { this.bonus = x; this.allHaste = true; return true; }
      }
    }
    return false;
  }
  mainPhase() {
    while (!(this.won || this.lost)) {
      this.playLand();
      if (this.tryCombo() || this.tryOverrun()) return;
      const cands = this.candidates().filter(c => this.costOf(c) <= this.pool);
      if (!cands.length) {
        const gain = this.ritualGain();
        const unlock = this.candidates().filter(c =>
          this.pool < this.costOf(c) && this.costOf(c) <= this.pool + gain && this.priority(c) >= 50);
        if (unlock.length && this.fireRitual()) continue;
        return;
      }
      this.cast(argmax(cands, c => [this.priority(c), this.costOf(c)]));
    }
  }
  combat() {
    const anth = this.anthem();
    let dmg = 0;
    for (const p of this.creatures())
      if (!p.sick || this.allHaste) dmg += Math.max(0, p.card.power + anth + this.bonus);
    if (dmg) { this.damage += dmg; this.log(`attacks for ${dmg} (table has taken ${this.damage})`); }
    this.bonus = 0; this.allHaste = false;
  }
  endStep() {
    const rem = this.hand.filter(c => c.removal && !c.isPerm && !c.wipe).sort((a, b) => a.cost - b.cost);
    for (const c of rem) if (c.cost <= this.pool) {
      this.pool -= c.cost; removeOne(this.hand, c); this.gy.push(c);
      this.events.push([this.round, "removal"]);
      this.log(`uses ${c.name} on an opponent`);
    }
    const ctr = this.hand.filter(c => c.counter).sort((a, b) => a.cost - b.cost);
    while (ctr.length > 1 && ctr[0].cost <= this.pool) {
      const c = ctr.shift();
      this.pool -= c.cost; removeOne(this.hand, c); this.gy.push(c);
      this.events.push([this.round, "counter"]);
    }
    while (this.hand.length > 7) {
      const lands = this.hand.filter(c => c.land);
      const worst = lands.length > 2 ? lands[0] : argmax(this.hand, c => c.cost);
      removeOne(this.hand, worst); this.gy.push(worst);
    }
  }
  takeTurn() {
    for (const p of this.bf) p.sick = false;
    this.landPlayed = false;
    const drain = this.bf.reduce((s, p) => s + p.card.drain_per_turn, 0);
    if (drain) this.damage += 3 * drain;
    this.draw(this.bf.reduce((s, p) => s + p.card.draw_per_turn, 0) + 1);
    if (this.lost) return false;
    if (this.damage >= TOTAL_LIFE) return true;
    this.pool = this.available();
    this.mainPhase();
    if (this.won) return true;
    if (this.lost) return false;
    this.combat();
    if (this.damage >= TOTAL_LIFE) return true;
    this.endStep();
    return false;
  }
  endOfRound(r) {
    for (const kind of this.dis.kinds(r)) {
      if (kind === "removal") {
        const t = this.bf.filter(p => !p.card.land);
        if (t.length) {
          const best = argmax(t, p => this.threat(p));
          this.log(`the table removes ${best.card.name}`);
          this.removePerm(best);
        }
      } else if (kind === "wipe") {
        this.log("the table wipes the board");
        for (const p of this.creatures()) this.removePerm(p);
      } else if (kind === "counter") this.armed++;
    }
  }
  play() {
    this.mulligan();
    for (let r = 1; r <= MAX_ROUNDS; r++) {
      this.round = r;
      let turns = 1, used = 0;
      while (turns > 0) {
        turns--; this.extra = 0;
        if (this.takeTurn()) { this.log("wins"); return r; }
        if (this.lost) return Infinity;
        const g = Math.min(this.extra, MAX_EXTRA - used);
        used += g; turns += g;
      }
      this.endOfRound(r);
    }
    return Infinity;
  }
}

/* ---------------- disruption & statistics ---------------- */
function disruption(s, events) {
  return {
    counterRate: s ? s.counterRate : 0,
    kinds(r) {
      const out = events ? events.filter(e => e[0] === r).map(e => e[1]) : [];
      if (s && s.removalEvery && r >= s.removalStart && (r - s.removalStart) % s.removalEvery === 0)
        out.push("removal");
      if (s && s.wipeRounds.includes(r)) out.push("wipe");
      return out;
    },
  };
}
const NONE = disruption(null, null);

function tStar(ts, base) {
  let m = 0;
  for (const t of ts) if (t !== Infinity) m += base ** -t;
  m /= ts.length;
  return m > 0 ? -Math.log(m) / Math.log(base) : Infinity;
}
function simulate(deck, trials, seed, disFor) {
  const rnd = rngFrom(seed);
  const ts = [], evs = [], by = [];
  for (let i = 0; i < trials; i++) {
    const g = new Game(deck, rnd, disFor(i));
    ts.push(g.play()); evs.push(g.events); by.push(g.winBy);
  }
  return { ts, evs, by };
}

/* Score one deck: goldfish, disrupted, and its interference on the reference deck. */
function measure(deck, ref, s, refAlone, progress) {
  const table = disruption(s, null);
  const gold = simulate(deck, s.trials, s.seed, () => NONE); progress && progress();
  const dis = simulate(deck, s.trials, s.seed + 1, () => table); progress && progress();
  if (refAlone == null) {
    refAlone = tStar(simulate(ref, s.trials, s.seed + 2, () => NONE).ts, s.base);
  }
  progress && progress();
  const hit = simulate(ref, s.trials, s.seed + 2, i => disruption(null, gold.evs[i]));
  progress && progress();
  return {
    gold: gold.ts, dis: dis.ts, disBy: dis.by, tGold: tStar(gold.ts, s.base), tDis: tStar(dis.ts, s.base),
    interf: tStar(hit.ts, s.base) - refAlone, refAlone,
  };
}

function summarize(cards) {
  const non = cards.filter(c => !c.land);
  const roles = { ramp: 0, cards: 0, interaction: 0, wipes: 0, threats: 0, finishers: 0 };
  const unmodeled = [];
  for (const c of non) {
    if (c.isMana || c.ritual) roles.ramp++;
    if (c.draw || c.draw_per_turn || c.tutor) roles.cards++;
    if (c.removal || c.counter) roles.interaction++;
    if (c.wipe) roles.wipes++;
    if (c.creature && c.power >= 4) roles.threats++;
    if (c.overrun || c.anthem || c.extra_turn || c.drain_per_turn || c.win || c.combo.length) roles.finishers++;
    const sim = SIMULATED.some(k => (k === "combo" ? c.combo.length : c[k]));
    if (!sim && !(c.creature && c.power >= 3)) unmodeled.push(c.name);
  }
  return { total: cards.length, lands: cards.length - non.length, nonland: non.length,
    commanders: [...new Set(cards.filter(c => c.commander).map(c => c.name))],
    roles, unmodeled: [...new Set(unmodeled)] };
}

function tagString(c) {
  const parts = [];
  if (c.land) return c.tapped ? "land, enters tapped" : "land";
  parts.push(`${c.cost} mana`);
  if (c.creature) parts.push(`creature ${c.power} power${c.haste ? ", haste" : ""}`);
  if (c.mana) parts.push(`+${c.mana} mana/turn`);
  if (c.ritual) parts.push(`one-shot ${c.ritual} mana`);
  if (c.ramp_lands) parts.push(`ramps ${c.ramp_lands} land${c.ramp_lands > 1 ? "s" : ""}`);
  if (c.land_to_hand) parts.push(`land to hand`);
  if (c.draw) parts.push(`draws ${c.draw}`);
  if (c.draw_per_turn) parts.push(`draws ${c.draw_per_turn}/turn`);
  if (c.drain) parts.push(`drains ${c.drain}`);
  if (c.drain_per_turn) parts.push(`drains ${c.drain_per_turn}/turn`);
  if (c.tutor) parts.push("tutor");
  if (c.removal) parts.push("removal");
  if (c.counter) parts.push("counter");
  if (c.wipe) parts.push("board wipe");
  if (c.anthem) parts.push(`anthem +${c.anthem}`);
  if (c.overrun) parts.push(`overrun +${c.overrun}`);
  if (c.extra_turn) parts.push("extra turn");
  if (c.win) parts.push("wins the game");
  if (c.combo.length) parts.push(`combo piece${c.hold ? " (held)" : ""}`);
  return parts.join(", ");
}

/* ---------------- bracket estimate ---------------- */
/* Highest bracket required by (a) the official deck-building rules and (b) speed:
 * how often the deck wins, against the table, before each bracket's expected
 * minimum number of turns. Bracket 1 is about intent, so it is never assigned. */
function estimateBracket(cards, deck, res, B) {
  const names = new Set(cards.map(c => c.name));
  const has = list => list.filter(n => names.has(n) || [...names].some(x => x.split(" // ")[0] === n.split(" // ")[0]));
  const gc = has(B.game_changers);
  const mld = has([...B.mass_land_denial_official_examples, ...B.mass_land_denial_other]);
  const turns = [...new Set(cards.filter(c => c.extra_turn).map(c => c.name))];
  const twoCard = Object.values(deck.combos).filter(p => p.length === 2);
  const n = res.dis.length;
  const before = r => res.dis.filter(t => t < r).length / n;   // won before round r
  const checks = [];
  const add = (label, found, implies, why) => checks.push({label, found, implies, why});
  add("Game Changers", gc.length ? `${gc.length}: ${gc.join(", ")}` : "none",
    gc.length === 0 ? 2 : gc.length <= 3 ? 3 : 4,
    gc.length === 0 ? "Brackets 1–2 allow none" : gc.length <= 3 ? "Bracket 3 allows up to three" : "more than three means Bracket 4 or 5");
  add("Mass land denial", mld.length ? mld.join(", ") : "none", mld.length ? 4 : 2,
    mld.length ? "not expected in Brackets 1–3" : "none found");
  add("Extra turns", turns.length ? `${turns.length}: ${turns.join(", ")}` : "none",
    turns.length >= 4 ? 4 : 2,
    turns.length >= 4 ? "enough to chain, which Bracket 3 rules out" : turns.length ? "a few, not chained, are fine in Bracket 2" : "none found");
  add("Two-card combos", twoCard.length ? twoCard.map(p => p.join(" + ")).join("; ") : "none found",
    twoCard.length ? 3 : 2,
    twoCard.length ? "none in Brackets 1–2; Bracket 3 only if they can't come together early (the speed check below)" : "from Commander Spellbook and your COMBO lines");
  const p6 = before(6), p4 = before(4), p8 = before(8);
  const speed = p4 > 0.25 ? 5 : p6 > 0.25 ? 4 : p8 > 0.25 ? 3 : 2;
  const pct = x => `${Math.round(100 * x)}%`;
  const by = speed > 2 ? usualCombo(res, {5: 4, 4: 6, 3: 8}[speed]) : null;
  add("Speed vs the table", `wins before turn 8 in ${pct(p8)} of games, before turn 6 in ${pct(p6)}, before turn 4 in ${pct(p4)}`,
    speed, speed === 2 ? "games usually last 8+ turns, as Bracket 2 expects" :
    speed === 3 ? "often wins before turn 8: Bracket 3 expects 6+ turns" :
    speed === 4 ? "often wins before turn 6: Bracket 4 expects 4+ turns" : "often wins before turn 4: competitive speed");
  if (by) checks[checks.length - 1].by = by;
  let est = Math.max(2, ...checks.map(c => c.implies));
  let range = null;
  if (est >= 4 && (res.power >= 9 || speed === 5)) { est = 4; range = "4–5"; }
  else if (est === 5) est = 4;
  return { estimate: est, range, name: B.names[String(est)], checks };
}

/* The combo that won at least half of the games won before round r, if one did. */
function usualCombo(res, r) {
  const counts = new Map();
  let early = 0;
  res.dis.forEach((t, i) => {
    if (t >= r) return;
    early++;
    const by = res.disBy[i];
    if (by) counts.set(by, (counts.get(by) || 0) + 1);
  });
  let top = null, n = 0;
  for (const [pieces, k] of counts) if (k > n) { top = pieces; n = k; }
  return top && 2 * n >= early ? top : null;
}

/* ---------------- worker protocol ---------------- */
let BRACKETS = null;
// The page sends {type: "init", assets: {file: {v, sha256}}}. Each data file is loaded as
// <file>?v=<v>, which is cached for good, and checked against its hash; a copy that doesn't match
// (a server still on the old version answered during a deploy) is fetched again past the cache.
let ASSETS = null;
async function getVerified(name, label, onChunk) {
  const a = ASSETS && ASSETS[name];
  const url = a ? `${name}?v=${a.v}` : name;
  for (const cache of a ? ["default", "reload"] : ["default"]) {
    const res = await fetch(url, { cache });
    if (!res.ok) throw new Error(`couldn't download the ${label} (HTTP ${res.status})`);
    const total = +res.headers.get("Content-Length") || 0;
    const reader = res.body.getReader();
    const chunks = []; let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value); got += value.length;
      if (onChunk) onChunk(got, total);
    }
    const buf = await new Blob(chunks).arrayBuffer();
    if (!a) return buf;
    const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buf))].map(b => b.toString(16).padStart(2, "0")).join("");
    if (hex === a.sha256) return buf;
  }
  throw new Error(`the ${label} didn't match this version of the page. Reload to try again`);
}
const json = buf => JSON.parse(new TextDecoder().decode(buf));
// The lowercased names lookup() would try for a list: its first pass, against a map that records keys.
function keysOf(text) {
  const keys = new Set(), rec = new Map();
  rec.get = k => { keys.add(k); return undefined; };
  rec.suggest = {};
  loadCards(text, rec, null);
  return [...keys];
}
/* The card rows and combos for some lists, from the Worker's /api/cards: a Map like the full
 * database, with only those rows, its "did you mean" answers, and the combos among those cards. */
async function lookupData(texts) {
  if (!BRACKETS) BRACKETS = json(await getVerified("brackets.json", "bracket data"));
  const keys = [...new Set(texts.flatMap(keysOf))];
  const res = await fetch("/api/cards", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ keys }) });
  if (!res.ok) throw new Error(`couldn't look up the cards (${res.status === 400 ? await res.text() : `HTTP ${res.status}`})`);
  const out = await res.json();
  const db = new Map(out.rows);
  db.suggest = out.suggest;
  return { db, cdb: out.combos };
}

const refCache = new Map();
async function handle(msg, post) {
  if (msg.type === "parse" || msg.type === "score" || msg.type === "game") {
    const key = JSON.stringify(msg.settings || null);
    const needRef = msg.type === "score" && !refCache.has(key);
    const { db, cdb } = await lookupData(needRef ? [msg.text, msg.refText] : [msg.text]);
    const parsed = loadCards(msg.text, db, cdb);
    if (!parsed.unknown.length && !parsed.errors.length && parsed.cards.length &&
        parsed.cards.filter(c => !c.commander).length < MIN_LIBRARY)
      parsed.errors.push(`The list has only ${parsed.cards.length} card${parsed.cards.length === 1 ? "" : "s"}, too few to play a game. Paste the whole deck.`);
    const view = parsed.cards.map(c => ({ name: c.name, tags: tagString(c), land: c.land,
      commander: c.commander, override: c.override,
      modeled: SIMULATED.some(k => (k === "combo" ? c.combo.length : c[k])) || (c.creature && c.power >= 3) || c.land }));
    const info = { errors: parsed.errors, unknown: parsed.unknown, cards: view, combos: parsed.found,
      summary: summarize(parsed.cards) };
    if (msg.type === "parse" || parsed.unknown.length || parsed.errors.length || !parsed.cards.length) {
      post({ type: "parsed", id: msg.id, ...info });
      return;
    }
    const deck = buildDeck(parsed.cards);
    if (msg.type === "game") {
      const g = new Game(deck, rngFrom(msg.seed), msg.table ? disruption(msg.settings, null) : NONE, true);
      const t = g.play();
      post({ type: "game", id: msg.id, t, lines: g.lines });
      return;
    }
    const s = msg.settings;
    let steps = 0;
    const of = refCache.has(key) ? 4 : 8;
    const tick = () => post({ type: "progress", id: msg.id, done: ++steps, of });
    if (!refCache.has(key)) {
      const ref = buildDeck(loadCards(msg.refText, db, cdb).cards);
      refCache.set(key, measure(ref, ref, s, null, tick));
      refCache.get(key).deck = ref;
    }
    const base = refCache.get(key);
    const r = measure(deck, base.deck, s, base.refAlone, tick);
    const speed = base.tGold - r.tGold;
    const power = (base.tDis - r.tDis) + s.lambda * (r.interf - base.interf);
    const bracket = estimateBracket(parsed.cards, deck, {...r, power}, BRACKETS);
    post({ type: "scored", id: msg.id, ...info,
      result: { ...r, speed, power, fragility: r.tDis - r.tGold }, bracket,
      base: { gold: base.gold, tGold: base.tGold, tDis: base.tDis, interf: base.interf } });
  }
}

if (typeof self !== "undefined" && typeof module === "undefined") {
  self.onmessage = e => {
    if (e.data.type === "init") { ASSETS = e.data.assets; return; }
    handle(e.data, m => self.postMessage(m)).catch(err =>
      self.postMessage({ type: "error", id: e.data.id, message: String(err && err.message || err) }));
  };
}
if (typeof module !== "undefined") {
  module.exports = { keysOf, loadCards, buildDeck, measure, tStar, Game, rngFrom, disruption, summarize, estimateBracket };
}
