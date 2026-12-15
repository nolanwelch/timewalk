// node engine/bench.mjs <timewalk_engine.wasm> <packed deck.json> <trials>: times the WASM goldfish.
import fs from 'fs';
const [wasmPath, inPath, trials] = process.argv.slice(2);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(wasmPath), {});
const e = instance.exports;
const input = JSON.parse(fs.readFileSync(inPath, 'utf8'));
input.trials = +trials; input.seed = 0;
const bytes = new TextEncoder().encode(JSON.stringify(input));
const p = e.tw_alloc(bytes.length);
new Uint8Array(e.memory.buffer, p, bytes.length).set(bytes);
const t0 = performance.now();
const n = e.tw_goldfish(p, bytes.length);
const dt = (performance.now() - t0) / 1000;
const out = JSON.parse(new TextDecoder().decode(new Uint8Array(e.memory.buffer, e.tw_result_ptr(), n)));
if (out.error) { console.log(out.error); process.exit(1); }
const r = out.rounds, wins = r.filter(x => x <= 20).sort((a, b) => a - b);
const tstar = -Math.log2(r.reduce((s, x) => s + (x <= 20 ? 2 ** -x : 0), 0) / r.length);
console.log(`${r.length} games in ${dt.toFixed(1)}s = ${(r.length / dt).toFixed(1)} games/s; won ${wins.length}, median ${wins[wins.length >> 1]}, T* ${tstar.toFixed(2)}`);
