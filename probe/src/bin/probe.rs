//! cargo run --release --manifest-path probe/Cargo.toml -- <SA-engine cardsfolder> web/cards.json <deck.txt>...
//! Plays each card in the decks under SA-engine and prints the tags where the engine and
//! goldfish.py disagree, as `card | tag | goldfish.py | engine`.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use mtg_engine::db::CardLibrary;
use mtg_engine::CardDb;
use timewalk_probe::{parse_list, probe::probe};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let db = CardDb::from_dir(&args[1]);
    let tags: HashMap<String, String> = serde_json::from_str::<Vec<Vec<String>>>(&std::fs::read_to_string(&args[2]).unwrap())
        .unwrap()
        .into_iter()
        .filter(|row| row.len() == 2)
        .map(|row| (row[0].clone(), row[1].clone()))
        .collect();
    let mut names = BTreeSet::new();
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
    let lib = Arc::new(CardLibrary::new(db));
    let (mut probed, mut differ, mut skipped) = (0, 0, Vec::new());
    for name in &names {
        let Some(fast) = tags.get(name) else { skipped.push(format!("{name} (not in cards.json)")); continue };
        let fast = match overrides.get(name) {
            Some(o) => format!("{fast} {o}"),
            None => fast.clone(),
        };
        let Some(def) = lib.get(name) else { skipped.push(format!("{name} (no SA-engine script)")); continue };
        if fast.split(' ').any(|t| t == "land") {
            continue;
        }
        let r = match probe(&lib, &def, 1) {
            Ok(r) if r.cast => r,
            Ok(_) => { skipped.push(format!("{name} (couldn't cast it)")); continue }
            Err(e) => { skipped.push(format!("{name} ({e})")); continue }
        };
        probed += 1;
        let tag = |k: &str| -> i64 {
            fast.split(' ').filter_map(|t| match t.split_once('=') {
                Some((key, v)) if key == k => v.parse().ok(),
                None if t == k => Some(1),
                _ => None,
            }).last().unwrap_or(0)
        };
        let has = |k: &str| fast.split(' ').any(|t| t == k || t.starts_with(&format!("{k}=")));
        let creature = has("creature");
        let mut rows: Vec<(&str, i64, i64)> = vec![
            ("draw", tag("draw"), r.draw as i64),
            ("land_to_hand", tag("land_to_hand"), r.land_to_hand as i64),
            ("ramp_lands", tag("ramp_lands"), r.ramp_lands as i64),
            ("drain", tag("drain"), r.drain as i64),
            // An overrun's pump lasts the turn; goldfish.py tags it apart from anthems.
            ("anthem", tag("anthem"), if has("overrun") { 0 } else { r.anthem as i64 }),
            ("removal", tag("removal"), r.removal as i64),
            ("wipe", tag("wipe"), r.wipe as i64),
            ("tutor", tag("tutor"), r.tutor as i64),
            ("win", tag("win"), r.win as i64),
            ("extra_turn", tag("extra_turn"), r.extra_turn as i64),
            // A one-shot rock (Lotus Petal, Mana Vault) is tagged ritual; the probe reads one activation.
            ("mana", tag("mana").max(tag("ritual")), r.mana as i64),
            ("draw_per_turn", tag("draw_per_turn"), r.draw_per_turn as i64),
            ("drain_per_turn", tag("drain_per_turn"), r.drain_per_turn as i64),
        ];
        if creature {
            rows.push(("power", tag("power"), r.power as i64));
        }
        for (k, f, e) in rows.into_iter().filter(|(_, f, e)| f != e) {
            println!("{name} | {k} | {f} | {e}");
            differ += 1;
        }
    }
    eprintln!("{probed} cards probed, {differ} disagreements, {} skipped", skipped.len());
    for s in skipped {
        eprintln!("skipped: {s}");
    }
}
