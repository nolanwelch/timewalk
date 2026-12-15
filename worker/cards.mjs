// Card and combo lookups for the page, so it downloads only the rows a list needs instead of
// all of cards.json and combos.json. The page records the keys sim.js's lookup() would try;
// `answer` returns the rows for them, the suggestions for names it can't find, and the combos
// whose cards are all among them. norm() and suggest() are the same as in web/sim.js.

export const MAX_KEYS = 1000;

export function norm(name) {
  return name.toLowerCase().replace(/æ/g, "ae").replace(/’/g, "'")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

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
  const q = norm(name), max = Math.min(3, Math.max(1, Math.floor(q.length / 4)));
  let best = null, bestD = max + 1;
  for (const [k, v] of db) {
    const d = editDistance(q, norm(k), Math.min(max, bestD - 1));
    if (d < bestD) { bestD = d; best = v[0]; if (d === 1) break; }
  }
  return best;
}

/** Indexes the parsed cards.json rows and combos.json once per isolate. */
export function index(rows, combos) {
  const db = new Map(rows.map(r => [r[0].toLowerCase(), r]));
  const byPiece = new Map();
  combos.combos.forEach((c, i) => {
    for (const k of c.slice(1)) {
      const n = combos.names[k < 0 ? ~k : k];
      if (!byPiece.has(n)) byPiece.set(n, []);
      byPiece.get(n).push(i);
    }
  });
  return {db, normed: null, combos, byPiece};
}

/** keys: lowercased names. Returns {rows: [[key, row]], suggest: {key: name}, combos: {names, combos}}. */
export function answer(data, keys) {
  const {db, combos, byPiece} = data;
  // Accent-free names, built on the first name that misses, as most lists never need them.
  const normed = () => {
    if (!data.normed) {
      data.normed = new Map();
      for (const [k, v] of db) { const n = norm(k); if (!data.normed.has(n)) data.normed.set(n, v); }
    }
    return data.normed;
  };
  const rows = [], suggestions = {}, names = new Set();
  const add = (key, row) => { rows.push([key, row]); if (row.length <= 2) names.add(row[0]); };
  for (const key of new Set(keys)) {
    const row = db.get(key) || normed().get(norm(key));
    if (!row) { const s = suggest(db, key); if (s) suggestions[key] = s; continue; }
    add(key, row);
    // A flavor name, [flavor name, "", real name]: the page resolves it with a second lookup.
    if (row.length > 2) { const real = db.get(row[2].toLowerCase()); if (real) add(row[2].toLowerCase(), real); }
  }
  // Combos whose cards are all found, in combos.json's order (sim.js keeps the first 40 by size).
  const hit = new Set();
  for (const n of names) for (const i of byPiece.get(n) || []) hit.add(i);
  const keep = [...hit].sort((a, b) => a - b).map(i => combos.combos[i])
    .filter(([, ...ps]) => ps.every(k => names.has(combos.names[k < 0 ? ~k : k])));
  const used = [], at = new Map();
  const ref = k => {
    const n = combos.names[k < 0 ? ~k : k];
    if (!at.has(n)) { at.set(n, used.length); used.push(n); }
    return k < 0 ? ~at.get(n) : at.get(n);
  };
  return {rows, suggest: suggestions, combos: {names: used, combos: keep.map(([id, ...ps]) => [id, ...ps.map(ref)])}};
}
