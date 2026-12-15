// Timewalk's Worker: serves web/ as static assets, plus /api/deck, which fetches a
// Moxfield or EDHRec decklist for the page (neither site allows cross-origin reads).
import {match} from "./decklists.mjs";

const UA = "Timewalk/1.0 (+https://timewalk.nwe.dev)";
const reply = (status, body, extra = {}) => new Response(body, {status, headers: {
  "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", ...extra}});

async function deck(request, ctx) {
  const url = new URL(request.url).searchParams.get("url");
  const src = match(url);
  if (!src) return reply(400, "Paste a Moxfield deck link or an EDHRec deck or average-deck link.");
  const cache = caches.default, key = new Request(src.api);
  let res = await cache.match(key);
  if (!res) {
    const up = await fetch(src.api, {headers: {"user-agent": UA, accept: "application/json"}});
    if (up.status === 404) return reply(404, "That deck wasn't found. Is it public?");
    if (!up.ok) return reply(502, `The site answered ${up.status}. Try again, or paste the exported list.`);
    let out;
    try { out = src.read(await up.json()); }
    catch (e) { return reply(502, `Couldn't read that deck: ${e.message}.`); }
    res = reply(200, out.text, {"cache-control": "public, max-age=600"});
    ctx.waitUntil(cache.put(key, res.clone()));
  }
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === "/api/deck") {
      if (request.method !== "GET") return reply(405, "GET only.", {allow: "GET"});
      try { return await deck(request, ctx); }
      catch (e) { return reply(502, "Couldn't reach that site. Try again, or paste the exported list."); }
    }
    return env.ASSETS.fetch(request);
  },
};
