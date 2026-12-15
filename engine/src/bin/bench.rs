use std::sync::Arc;
use std::time::Instant;

use mtg_engine::db::CardLibrary;
use mtg_engine::CardDb;
use timewalk_engine::{goldfish, load_deck, MAX_ROUNDS};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (root, deck_path, trials) = (&args[1], &args[2], args.get(3).and_then(|s| s.parse().ok()).unwrap_or(200u64));
    let mut db = CardDb::from_dir(root);
    let deck = match load_deck(&mut db, &std::fs::read_to_string(deck_path).unwrap()) {
        Ok(d) => d,
        Err(m) => { eprintln!("missing: {m:?}"); std::process::exit(1) }
    };
    let mut deck = deck;
    if let Some(path) = args.get(4) {
        deck.combos = timewalk_engine::combos_from_json(&std::fs::read_to_string(path).unwrap(), &deck);
        println!("{} combos in list", deck.combos.len());
    }
    let filler = db.get("Wastes").unwrap();
    let lib = Arc::new(CardLibrary::new(db));
    let t0 = Instant::now();
    let mut rounds = Vec::new();
    let mut steps = 0;
    for seed in 0..trials {
        let (r, s) = goldfish(&lib, &deck, &filler, seed);
        steps += s;
        rounds.push(r.unwrap_or(MAX_ROUNDS + 1));
    }
    let dt = t0.elapsed().as_secs_f64();
    let wins: Vec<_> = rounds.iter().filter(|&&r| r <= MAX_ROUNDS).cloned().collect();
    let mut sorted = wins.clone();
    sorted.sort();
    let tstar = -(rounds.iter().map(|&r| if r <= MAX_ROUNDS { 0.5f64.powi(r as i32) } else { 0.0 }).sum::<f64>() / trials as f64).log2();
    println!("{} games in {:.1}s = {:.1} games/s, {:.0} steps/game", trials, dt, trials as f64 / dt, steps as f64 / trials as f64);
    println!("won {}/{} by round {}, median winning round {:?}, T* {:.2}", wins.len(), trials, MAX_ROUNDS, sorted.get(sorted.len() / 2), tstar);
}
