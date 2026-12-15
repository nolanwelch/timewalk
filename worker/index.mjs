// Timewalk's Worker: serves web/ as static assets, plus /api/deck, which fetches a
// Moxfield, Archidekt or EDHRec decklist for the page (neither site allows cross-origin reads),
// /api/share, which saves a list in KV so it can be shared by a short link, and /api/bracket,
// which asks Commander Spellbook for its bracket estimate, and /api/cards, which looks up the
// card rows and combos for the names in a list.
import {match} from "./decklists.mjs";
import * as cards from "./cards.mjs";
import * as spellbook from "./spellbook.mjs";
import ASSET_VERSIONS from "./assets.json";

const UA = "Timewalk/1.0 (+https://timewalk.nwe.dev)";
const reply = (status, body, extra = {}) => new Response(body, {status, headers: {
  "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...extra}});

// The upstream JSON is cached for 10 minutes, not the list made from it, so a fix to a
// reader takes effect on the next deploy. Browsers don't keep the answer at all.
async function deck(request, ctx) {
  const url = new URL(request.url).searchParams.get("url");
  const src = match(url);
  if (!src) return reply(400, "Paste a Moxfield or Archidekt deck link, or an EDHRec deck or average-deck link.");
  const cache = caches.default, key = new Request(src.api + (src.api.includes("?") ? "&" : "?") + "timewalk=raw");
  let up = await cache.match(key);
  if (!up) {
    up = await fetch(src.api, {headers: {"user-agent": UA, accept: "application/json"}});
    if (up.status === 404) return reply(404, "That deck wasn't found. Is it public?");
    if (up.status === 403 && src.api.includes("moxfield")) return reply(502, "Moxfield turned the request away. Export the list from Moxfield and paste it instead.");
    if (!up.ok) return reply(502, `The site answered ${up.status}. Try again, or paste the exported list.`);
    up = new Response(up.body, {headers: {"content-type": "application/json", "cache-control": "public, max-age=600"}});
    ctx.waitUntil(cache.put(key, up.clone()));
  }
  let out;
  try { out = src.read(await up.json()); }
  catch (e) { return reply(502, `Couldn't read that deck: ${e.message}.`); }
  return reply(200, out.text, {"cache-control": "no-store"});
}

// Shared lists live in KV under the first 8 base64url characters of their SHA-256, so the
// same list always gets the same link and nothing is ever overwritten.
const MAX_LIST = 32768;
async function share(request, env) {
  const text = await request.text();
  if (!text.trim()) return reply(400, "The list is empty.");
  if (text.length > MAX_LIST) return reply(413, "That list is too long to share.");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  const id = btoa(String.fromCharCode(...hash.slice(0, 6))).replace(/\+/g, "-").replace(/\//g, "_");
  if ((await env.LISTS.get(id)) === null) await env.LISTS.put(id, text);
  return reply(200, id);
}
async function shared(id, env) {
  const text = await env.LISTS.get(id);
  if (text === null) return reply(404, "No list has that ID.");
  return reply(200, text, {"cache-control": "public, max-age=31536000, immutable"});
}

// Spellbook's answer for a list is cached for a day, under a hash of the list.
async function bracket(request, ctx) {
  let body;
  try { body = spellbook.request(await request.json()); } catch { body = null; }
  if (!body) return reply(400, "Send {commanders: [name], main: [[name, quantity]]}.");
  const json = JSON.stringify(body);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json)));
  const cache = caches.default;
  const key = new Request(`${spellbook.ESTIMATE}?timewalk=${[...hash].map(b => b.toString(16).padStart(2, "0")).join("")}`);
  let out = await cache.match(key);
  if (!out) {
    const up = await fetch(spellbook.ESTIMATE, {method: "POST", body: json,
      headers: {"user-agent": UA, accept: "application/json", "content-type": "application/json"}});
    if (!up.ok) return reply(502, `Commander Spellbook answered ${up.status}.`);
    out = new Response(JSON.stringify(spellbook.read(await up.json())), {headers: {
      "content-type": "application/json", "cache-control": "public, max-age=86400"}});
    ctx.waitUntil(cache.put(key, out.clone()));
  }
  return new Response(out.body, {headers: {"content-type": "application/json", "cache-control": "no-store"}});
}

// cards.json and combos.json are read from the static assets once per isolate.
let CARD_DATA = null;
async function cardData(request, env) {
  if (!CARD_DATA) {
    const get = async f => (await env.ASSETS.fetch(new Request(new URL(f, request.url)))).json();
    const [rows, combos] = await Promise.all([get("/cards.json"), get("/combos.json")]);
    CARD_DATA = cards.index(rows, combos);
  }
  return CARD_DATA;
}
async function lookup(request, env) {
  let keys;
  try { keys = (await request.json()).keys; } catch { keys = null; }
  if (!Array.isArray(keys) || keys.length > cards.MAX_KEYS || !keys.every(k => typeof k === "string" && k.length <= 200))
    return reply(400, `Send {keys: [lowercased name]}, at most ${cards.MAX_KEYS}.`);
  const out = cards.answer(await cardData(request, env), keys);
  return new Response(JSON.stringify(out), {headers: {"content-type": "application/json", "cache-control": "no-store"}});
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/api/deck") {
      if (request.method !== "GET") return reply(405, "GET only.", {allow: "GET"});
      try { return await deck(request, ctx); }
      catch (e) { return reply(502, "Couldn't reach that site. Try again, or paste the exported list."); }
    }
    if (path === "/api/cards") {
      if (request.method !== "POST") return reply(405, "POST only.", {allow: "POST"});
      return lookup(request, env);
    }
    if (path === "/api/bracket") {
      if (request.method !== "POST") return reply(405, "POST only.", {allow: "POST"});
      try { return await bracket(request, ctx); }
      catch (e) { return reply(502, "Couldn't reach Commander Spellbook."); }
    }
    // Previews have no LISTS binding (see wrangler.jsonc), so sharing is off there.
    if (path.startsWith("/api/share") && !env.LISTS) return reply(503, "Share links are off in previews.");
    if (path === "/api/share") {
      if (request.method !== "POST") return reply(405, "POST only.", {allow: "POST"});
      return share(request, env);
    }
    const id = /^\/api\/share\/([\w-]{8})$/.exec(path);
    if (id) return shared(id[1], env);
    // The page asks for sim.js and its data as <file>?v=<hash>, cached for good. During a deploy
    // this version can be asked for another version's file; answer with what it has, but uncached,
    // so the page's hash check fetches it again instead of a browser keeping the wrong file.
    const name = path.slice(1), v = new URL(request.url).searchParams.get("v");
    if (name in ASSET_VERSIONS && v && v !== ASSET_VERSIONS[name]) {
      const res = await env.ASSETS.fetch(request), out = new Response(res.body, res);
      out.headers.set("cache-control", "no-store");
      return out;
    }
    return env.ASSETS.fetch(request);
  },
};
