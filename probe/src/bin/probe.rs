//! cargo run --release --manifest-path probe/Cargo.toml -- <SA-engine cardsfolder> web/cards.json [deck.txt...]
//! Plays each card under SA-engine (every card in cards.json, or those in the given decks) and
//! prints the tags where the engine and goldfish.py disagree, as `card | tag | goldfish.py | engine`.
//! With `--json <path>`, it also writes every engine reading as `{card: {tag: value}}` for
//! build_card_db.py --engine.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use mtg_engine::db::CardLibrary;
use mtg_engine::CardDb;
use timewalk_probe::{parse_list, probe::probe};

fn main() {
    let mut args: Vec<String> = std::env::args().collect();
    let json_out = args.iter().position(|a| a == "--json").map(|i| {
        let path = args[i + 1].clone();
        args.drain(i..i + 2);
        path
    });
    let mut readings: serde_json::Map<String, serde_json::Value> = serde_json::Map::new();
    let db = CardDb::from_dir(&args[1]);
    let tags: HashMap<String, String> = serde_json::from_str::<Vec<Vec<String>>>(&std::fs::read_to_string(&args[2]).unwrap())
        .unwrap()
        .into_iter()
        .filter(|row| row.len() == 2)
        .map(|row| (row[0].clone(), row[1].clone()))
        .collect();
    let mut names: BTreeSet<String> = BTreeSet::new();
    // Hand tags in a list (`1 Card | key=value`) override cards.json, as in goldfish.py.
    let mut overrides: HashMap<String, String> = HashMap::new();
    for path in &args[3..] {
        let text = std::fs::read_to_string(path).unwrap();
        let (cmd, main) = parse_list(&text);
        names.extend(cmd);
        names.extend(main.into_iter().map(|(_, n)| n));
        for line in text.lines() {
            let line = line.split('#').next().unwrap();
            if let Some((card, tags)) = line.split_once('|') {
                let (cmd, main) = parse_list(card);
                if let Some(name) = cmd.into_iter().chain(main.into_iter().map(|(_, n)| n)).next() {
                    overrides.insert(name, tags.trim().to_string());
                }
            }
        }
    }
    if args.len() == 3 {
        names.extend(tags.keys().cloned());
    }
    let lib = Arc::new(CardLibrary::new(db));
    let (mut probed, mut differ, mut skipped) = (0, 0, Vec::new());
    for name in &names {
        let Some(fast) = tags.get(name) else { skipped.push(format!("{name} (not in cards.json)")); continue };
        let fast = match overrides.get(name) {
            Some(o) => format!("{fast} {o}"),
            None => fast.clone(),
        };
        let Some(def) = lib.get(name) else { skipped.push(format!("{name} (no SA-engine script)")); continue };
        let r = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| probe(&lib, &def, 1))) {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => { skipped.push(format!("{name} ({e})")); continue }
            Err(_) => { skipped.push(format!("{name} (the engine panicked)")); continue }
        };
        probed += 1;
        let words: Vec<&str> = fast.split(' ').collect();
        let has = |k: &str| words.iter().any(|t| *t == k || t.starts_with(&format!("{k}=")));
        let tag = |k: &str| -> i64 {
            words.iter().filter_map(|t| match t.split_once('=') {
                Some((key, v)) if key == k => v.parse().ok(),
                None if *t == k => Some(1),
                _ => None,
            }).last().unwrap_or(0)
        };
        let fast_perm = !has("spell") && (has("perm") || has("land") || has("creature"));
        let mut rows: Vec<(&str, String, String)> = Vec::new();
        let mut row = |k: &'static str, f: i64, e: i64| rows.push((k, f.to_string(), e.to_string()));
        // Craterhoof's overrun=X: the engine's reading equals the creature count it saw.
        let x_overrun = words.iter().any(|t| *t == "overrun=X") && r.overrun as i64 == r.creatures as i64;
        row("cost", tag("cost"), r.cost as i64);
        row("perm", fast_perm as i64, r.perm as i64);
        row("creature", has("creature") as i64, r.creature as i64);
        row("land", has("land") as i64, r.land as i64);
        if !r.cast {
            skipped.push(format!("{name} (couldn't cast it; only cost and types compared)"));
        } else if r.land {
            row("tapped", has("tapped") as i64, r.tapped as i64);
        } else {
            row("draw", tag("draw"), r.draw as i64);
            row("land_to_hand", tag("land_to_hand"), r.land_to_hand as i64);
            row("ramp_lands", tag("ramp_lands"), r.ramp_lands as i64);
            row("drain", tag("drain"), r.drain as i64);
            row("anthem", tag("anthem"), r.anthem as i64);
            row("removal", tag("removal"), r.removal as i64);
            row("wipe", tag("wipe"), r.wipe as i64);
            row("tutor", tag("tutor"), r.tutor as i64);
            row("win", tag("win").max(tag("_etbwin")), r.win as i64);
            row("extra_turn", tag("extra_turn"), r.extra_turn as i64);
            row("draw_per_turn", tag("draw_per_turn"), r.draw_per_turn as i64);
            row("drain_per_turn", tag("drain_per_turn"), r.drain_per_turn as i64);
            if r.perm {
                // A one-shot rock (Lotus Petal, Mana Vault) is tagged ritual; the probe reads one activation.
                row("mana", tag("mana").max(tag("ritual")), r.mana as i64);
            } else {
                row("ritual", tag("ritual"), r.ritual as i64);
            }
            if r.creature {
                row("power", tag("power"), r.power as i64);
                row("haste", tag("haste"), r.haste as i64);
            }
            if words.iter().any(|t| *t == "overrun=X") {
                let x = r.creatures as i64;
                row("overrun", x, r.overrun as i64);
            } else {
                row("overrun", tag("overrun"), r.overrun as i64);
            }
        }
        if r.counter || has("counter") {
            row("counter", has("counter") as i64, r.counter as i64);
        }
        let reading: serde_json::Map<String, serde_json::Value> = rows
            .iter()
            .map(|(k, _, e)| {
                let v = if *k == "overrun" && x_overrun { serde_json::json!("X") } else { serde_json::json!(e.parse::<i64>().unwrap()) };
                (k.to_string(), v)
            })
            .collect();
        readings.insert(name.clone(), serde_json::Value::Object(reading));
        for (k, f, e) in rows {
            if f != e {
                println!("{name} | {k} | {f} | {e}");
                differ += 1;
            }
        }
    }
    if let Some(path) = json_out {
        std::fs::write(&path, serde_json::to_string(&readings).unwrap()).unwrap();
    }
    eprintln!("{probed} cards probed, {differ} disagreements, {} skipped or partly probed", skipped.len());
    for s in skipped {
        eprintln!("skipped: {s}");
    }
}
