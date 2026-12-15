//! Goldfish games on SA-engine: Timewalk's pilot plays one deck against a single 120-life
//! opponent that does nothing, and reports the round it wins on.

use std::sync::Arc;

use mtg_engine::db::CardLibrary;
use mtg_engine::seat::commander::CommanderRules;
use mtg_engine::{Action, CardDb, CardDef, Decision, Game, PlayerId, Target, Zone};

pub const MAX_ROUNDS: u32 = 20;
const OPPONENT_LIFE: i32 = 120;
const ME: PlayerId = PlayerId(0);
const OPP: PlayerId = PlayerId(1);

pub struct Deck {
    /// Commander Spellbook combos fully in the list: assembling one on the battlefield wins.
    pub combos: Vec<Vec<String>>,
    pub commanders: Vec<Arc<CardDef>>,
    pub main: Vec<Arc<CardDef>>,
}

/// Parses a Timewalk decklist (Commander/Deck sections, `N Name`, `#` comments, `|` tags).
pub fn parse_list(text: &str) -> (Vec<String>, Vec<(usize, String)>) {
    let mut commanders = Vec::new();
    let mut main = Vec::new();
    let mut in_commander = false;
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap().split('|').next().unwrap().trim();
        if line.is_empty() || line.starts_with("COMBO") {
            continue;
        }
        match line.to_ascii_lowercase().as_str() {
            "commander" => { in_commander = true; continue; }
            "deck" | "main" | "mainboard" => { in_commander = false; continue; }
            _ => {}
        }
        let (n, rest) = match line.split_once(' ') {
            Some((n, rest)) if n.parse::<usize>().is_ok() => (n.parse().unwrap(), rest),
            _ => (1, line),
        };
        // Drop a trailing "(SET) 123" printing and a "*F*" foil marker.
        let mut name = rest.trim().trim_end_matches("*F*").trim();
        if let Some(i) = name.find(" (") {
            name = name[..i].trim();
        }
        if in_commander { commanders.push(name.to_string()); } else { main.push((n, name.to_string())); }
    }
    (commanders, main)
}

pub fn load_deck(db: &mut CardDb, text: &str) -> Result<Deck, Vec<String>> {
    let (cmd, main) = parse_list(text);
    let mut missing = Vec::new();
    let mut get = |name: &str| db.get(name).map_err(|e| missing.push(format!("{name}: {e}"))).ok();
    let commanders: Vec<_> = cmd.iter().filter_map(|n| get(n)).collect();
    let mut cards = Vec::new();
    for (n, name) in &main {
        if let Some(def) = get(name) {
            cards.extend(std::iter::repeat_n(def, *n));
        }
    }
    if missing.is_empty() { Ok(Deck { combos: Vec::new(), commanders, main: cards }) } else { Err(missing) }
}

/// One goldfish game. Returns the winning round, or None if it hasn't won by MAX_ROUNDS.
pub fn goldfish(lib: &Arc<CardLibrary>, deck: &Deck, filler: &Arc<CardDef>, seed: u64) -> (Option<u32>, u64) {
    let mut g = Game::new(2, seed);
    g.set_card_library(lib.clone());
    g.set_commander_rules(CommanderRules { starting_life: 40, damage_limit: None, partner_lock: false });
    for c in &deck.commanders {
        g.add_commander(ME, c.clone());
    }
    for c in &deck.main {
        g.create_card(ME, c.clone(), Zone::Library);
    }
    for _ in 0..99 {
        g.create_card(OPP, filler.clone(), Zone::Library);
    }
    g.start(ME, 7);
    g.players[OPP.0 as usize].life = OPPONENT_LIFE;

    let mut steps = 0u64;
    loop {
        if let Some(w) = &g.game_over {
            return (if w.contains(&ME) { Some(round(&g)) } else { None }, steps);
        }
        if combo_assembled(&g, deck) {
            return (Some(round(&g)), steps);
        }
        if round(&g) > MAX_ROUNDS || steps > 200_000 {
            return (None, steps);
        }
        let Some((who, action)) = choose(&g, deck) else { return (None, steps) };
        if std::env::var("TW_TRACE").is_ok() && who == ME && !matches!(action, Action::Pass) {
            let desc = match &action {
                Action::PlayLand { card, .. } => format!("land {}", g.obj(*card).def.name),
                Action::Cast { card, .. } => format!("cast {}", g.obj(*card).def.name),
                Action::DeclareAttackers { attackers } => format!("attack with {}", attackers.len()),
                a => format!("{:?}", a).chars().take(80).collect(),
            };
            eprintln!("r{} {}", round(&g), desc);
        }
        if g.submit(who, action).is_err() {
            let Some((who, action)) = mtg_engine::scenario::default_answer(&g) else { return (None, steps) };
            if std::env::var("TW_TRACE").is_ok() && who == ME && !matches!(action, Action::Pass) {
            let desc = match &action {
                Action::PlayLand { card, .. } => format!("land {}", g.obj(*card).def.name),
                Action::Cast { card, .. } => format!("cast {}", g.obj(*card).def.name),
                Action::DeclareAttackers { attackers } => format!("attack with {}", attackers.len()),
                a => format!("{:?}", a).chars().take(80).collect(),
            };
            eprintln!("r{} {}", round(&g), desc);
        }
        if g.submit(who, action).is_err() {
                return (None, steps);
            }
        }
        steps += 1;
    }
}

fn round(g: &Game) -> u32 {
    (g.turn + 1) / 2
}

fn targets_mine(g: &Game, a: &Action) -> bool {
    a.object_ids().iter().skip(1).any(|&o| g.obj(o).controller == ME)
        || matches!(a, Action::Cast { choices, .. } | Action::Activate { choices, .. }
            if choices.targets.iter().flatten().any(|t| *t == Target::Player(ME)))
}

fn choose(g: &Game, deck: &Deck) -> Option<(PlayerId, Action)> {
    let d = g.pending();
    let who = d.player()?;
    if who == OPP {
        return Some((OPP, match d {
            Decision::Priority { .. } => Action::Pass,
            Decision::DeclareBlockers { .. } => Action::DeclareBlockers { blocks: vec![] },
            _ => return mtg_engine::scenario::default_answer(g),
        }));
    }
    let action = match d {
        Decision::Priority { player } => {
            if g.active != ME || !g.stack.is_empty() {
                Action::Pass
            } else {
                let acts = g.legal_actions(player);
                if let Some(a) = acts.iter().find(|a| matches!(a, Action::PlayLand { .. })) {
                    a.clone()
                } else if let Some(a) = acts.iter().find(|a| matches!(a, Action::Activate { source, .. }
                    if g.obj(*source).def.types.types.contains(&mtg_engine::card::CardType::Land) && !targets_mine(g, a)))
                {
                    // Fetch lands and other land abilities.
                    a.clone()
                } else {
                    acts.into_iter()
                        .filter(|a| matches!(a, Action::Cast { .. }) && !targets_mine(g, a))
                        .max_by_key(|a| match a {
                            Action::Cast { card, .. } => (is_piece(g, deck, *card), g.mana_value_of(*card)),
                            _ => (false, 0),
                        })
                        .unwrap_or(Action::Pass)
                }
            }
        }
        Decision::DeclareAttackers { candidates, .. } => {
            Action::DeclareAttackers { attackers: candidates.iter().map(|&c| (c, Target::Player(OPP))).collect() }
        }
        // Tutors: take a missing combo piece, else the most expensive card.
        Decision::PickCards { options, min, max, .. }
            if max >= 1 && !options.is_empty() && options.iter().all(|&o| g.obj(o).zone == Zone::Library && g.obj(o).owner == ME) =>
        {
            let bf = on_battlefield(g);
            let missing = |o: &mtg_engine::ObjectId| {
                let n = g.obj(*o).def.name.as_str();
                deck.combos.iter().any(|c| c.iter().any(|p| p == n) && !bf.contains(&n))
            };
            let mut ranked = options.clone();
            ranked.sort_by_key(|o| std::cmp::Reverse((missing(o), g.mana_value_of(*o))));
            ranked.truncate(max.max(min));
            Action::PickCards { cards: ranked }
        }
        _ => return mtg_engine::scenario::default_answer(g),
    };
    Some((who, action))
}

fn on_battlefield(g: &Game) -> Vec<&str> {
    g.battlefield.iter().filter(|&&o| g.obj(o).controller == ME).map(|&o| g.obj(o).def.name.as_str()).collect()
}

fn combo_assembled(g: &Game, deck: &Deck) -> bool {
    if deck.combos.is_empty() {
        return false;
    }
    let bf = on_battlefield(g);
    if deck.combos.iter().any(|c| c.iter().all(|n| bf.contains(&n.as_str()))) {
        return true;
    }
    // As goldfish.py does: missing pieces that can each be cast right now finish the combo.
    if !matches!(g.pending(), Decision::Priority { player } if player == ME) || g.active != ME || !g.stack.is_empty() {
        return false;
    }
    let castable: Vec<&str> = g.legal_actions(ME).iter().filter_map(|a| match a {
        Action::Cast { card, .. } => Some(g.obj(*card).def.name.as_str()),
        _ => None,
    }).collect();
    deck.combos.iter().any(|c| c.iter().all(|n| bf.contains(&n.as_str()) || castable.contains(&n.as_str())))
}

fn is_piece(g: &Game, deck: &Deck, card: mtg_engine::ObjectId) -> bool {
    let name = g.obj(card).def.name.as_str();
    deck.combos.iter().any(|c| c.iter().any(|n| n == name))
}

/// Combos from Timewalk's combos.json snapshot whose cards are all in the deck, as goldfish.py finds them.
pub fn combos_from_json(json: &str, deck: &Deck) -> Vec<Vec<String>> {
    let v: serde_json::Value = serde_json::from_str(json).unwrap();
    let names: Vec<&str> = v["names"].as_array().unwrap().iter().map(|n| n.as_str().unwrap()).collect();
    let cmdrs: Vec<&str> = deck.commanders.iter().map(|c| c.name.as_str()).collect();
    let in_deck = |n: &str| cmdrs.contains(&n) || deck.main.iter().any(|c| c.name == n);
    let mut hits: Vec<Vec<String>> = Vec::new();
    for combo in v["combos"].as_array().unwrap() {
        let pieces = &combo.as_array().unwrap()[1..];
        let ok = pieces.iter().all(|p| {
            let i = p.as_i64().unwrap();
            let name = names[if i < 0 { !i } else { i } as usize];
            in_deck(name) && (i >= 0 || cmdrs.contains(&name))
        });
        if ok {
            hits.push(pieces.iter().map(|p| { let i = p.as_i64().unwrap(); names[if i < 0 { !i } else { i } as usize].to_string() }).collect());
        }
    }
    hits.sort_by_key(|h| h.len());
    let mut kept: Vec<Vec<String>> = Vec::new();
    for h in hits {
        if !kept.iter().any(|k| k.iter().all(|n| h.contains(n))) {
            kept.push(h);
        }
        if kept.len() == 40 {
            break;
        }
    }
    kept
}
pub mod wasm;
