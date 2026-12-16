//! Plays one card under real rules and measures what it did, in the terms of goldfish.py's tags.
//!
//! The board: five of each basic land and a Grizzly Bears for the prober, a 120-life opponent
//! with a 1/1, a 2/2, a 3/3, a 6/4, a Mind Stone, an Intangible Virtue and two Wastes, and libraries of basics and Hill Giants. The prober
//! keeps ten of each card type in its library, casts the card on turn 3, lets it resolve, and plays on to its next turn.

use std::sync::Arc;

use mtg_engine::card::CardType;
use mtg_engine::db::CardLibrary;
use mtg_engine::events::Event;
use mtg_engine::card::keyword::Keyword;
use mtg_engine::{Action, CardDef, Decision, Game, ObjectId, PlayerId, Step, Target, Zone};

const ME: PlayerId = PlayerId(0);
const OPP: PlayerId = PlayerId(1);
const BASICS: [&str; 5] = ["Plains", "Island", "Swamp", "Mountain", "Forest"];

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Reading {
    /// Read from the engine's card definition, whether or not it could be cast.
    pub cost: u32,
    pub creature: bool,
    pub perm: bool,
    pub land: bool,
    /// The probe got the card onto the stack (or, for a land, onto the battlefield).
    pub cast: bool,
    pub tapped: bool,
    pub haste: bool,
    pub overrun: i32,
    /// Creatures the prober controls once the card resolved: an "X" overrun's size.
    pub creatures: i32,
    pub counter: bool,
    pub ritual: u32,
    pub draw: i32,
    pub land_to_hand: i32,
    pub ramp_lands: i32,
    pub drain: i32,
    pub power: i32,
    pub anthem: i32,
    pub removal: bool,
    pub wipe: bool,
    pub tutor: bool,
    pub win: bool,
    pub mana: u32,
    pub draw_per_turn: i32,
    pub drain_per_turn: i32,
    pub extra_turn: bool,
}

struct Snap {
    lands: i32,
    opp_life: i32,
    bear_power: i32,
    /// The opponent's permanents, lands included: land destruction counts as removal, as in goldfish.py.
    opp_nonland: Vec<ObjectId>,
    creatures: Vec<ObjectId>,
}

fn is(g: &Game, o: ObjectId, t: CardType) -> bool {
    g.chars(o).types.has(t)
}

fn snap(g: &Game, bear: ObjectId) -> Snap {
    let mine: Vec<_> = g.battlefield.iter().copied().filter(|&o| g.obj(o).controller == ME).collect();
    Snap {
        lands: mine.iter().filter(|&&o| is(g, o, CardType::Land)).count() as i32,
        opp_life: g.player(OPP).life,
        bear_power: if g.is_on_battlefield(bear) { g.chars(bear).power.unwrap_or(0) } else { 0 },
        opp_nonland: g.battlefield.iter().copied().filter(|&o| g.obj(o).controller == OPP).collect(),
        creatures: mine.iter().copied().filter(|&o| g.is_creature(o)).collect(),
    }
}

/// What happened to the prober's library while play went on.
#[derive(Default)]
struct Seen {
    /// It searched its library and could have taken a nonland card.
    tutor: bool,
    /// Cards that went from library to hand by drawing, and lands that went there by a search.
    drawn: i32,
    searched_lands: i32,
}

/// Answers every question until `done` holds, or the game ends.
fn play_until(g: &mut Game, seen: &mut Seen, done: impl Fn(&Game) -> bool) {
    for _ in 0..5_000 {
        if g.game_over.is_some() || done(g) {
            return;
        }
        let d = g.pending();
        let Some(who) = d.player() else { return };
        let action = match d {
            Decision::Priority { .. } => Action::Pass,
            Decision::DeclareAttackers { .. } => Action::DeclareAttackers { attackers: vec![] },
            Decision::DeclareBlockers { .. } => Action::DeclareBlockers { blocks: vec![] },
            Decision::PickCards { ref options, max, .. }
                if who == ME && max >= 1 && options.iter().all(|&o| g.obj(o).zone == Zone::Library) =>
            {
                seen.tutor |= options.len() > 7 && options.iter().any(|&o| !is(g, o, CardType::Land));
                let mut picks = options.clone();
                picks.sort_by_key(|&o| is(g, o, CardType::Land));
                picks.truncate(max);
                Action::PickCards { cards: picks }
            }
            // Triggered abilities aim at the opponent's things, as a player would.
            Decision::PickTargets { ref options, min, max, .. } if who == ME && max >= 1 => {
                let rank = |t: &Target| match t {
                    Target::Object(o) if g.obj(*o).controller == OPP => 0,
                    Target::Player(p) if *p == OPP => 1,
                    Target::Object(o) if g.obj(*o).controller == ME => 3,
                    Target::Player(_) => 3,
                    _ => 2,
                };
                let mut picks = options.clone();
                picks.sort_by_key(rank);
                let good = picks.iter().filter(|t| rank(t) < 3).count();
                picks.truncate(good.clamp(min.max(1), max));
                Action::PickTargets { targets: picks }
            }
            _ => match mtg_engine::scenario::default_answer(g) {
                Some((_, a)) => a,
                None => return,
            },
        };
        if std::env::var_os("PROBE_TRACE").is_some() {
            eprintln!("t{} {:?} {:?} -> {}", g.turn, g.step, who, format!("{action:?}").chars().take(160).collect::<String>());
        }
        // A search of the whole library; picking from the top few cards (Impulse) counts as drawing.
        let search = who == ME && matches!(d, Decision::PickCards { ref options, .. } if options.len() > 7);
        let events = match g.submit(who, action) {
            Ok(ev) => ev,
            Err(_) => match mtg_engine::scenario::default_answer(g) {
                Some((w, a)) => match g.submit(w, a) { Ok(ev) => ev, Err(_) => return },
                None => return,
            },
        };
        for e in events {
            // Cards put back (Brainstorm) count against cards drawn: the tags count net cards.
            if let Event::ZoneChanged { to, from_zone: Zone::Hand, to_zone: Zone::Library, .. } = e {
                if g.obj(to).owner == ME {
                    seen.drawn -= 1;
                }
            }
            if let Event::ZoneChanged { to, from_zone: Zone::Library, to_zone: Zone::Hand, .. } = e {
                if g.obj(to).owner != ME {
                    continue;
                }
                if search && is(g, to, CardType::Land) {
                    seen.searched_lands += 1;
                } else if !search {
                    seen.drawn += 1;
                }
            }
        }
    }
}

/// How a cast's targets are ranked: the opponent's permanents, then the opponent, then none, then our own.
/// X is chosen near 3, as goldfish.py reads an X spell at a mid-game size.
fn target_rank(g: &Game, a: &Action) -> (u8, u32) {
    let (Action::Cast { choices, .. } | Action::Activate { choices, .. }) = a else { return (9, 0) };
    let ts: Vec<&Target> = choices.targets.iter().flatten().collect();
    let rank = if ts.iter().any(|t| matches!(t, Target::Object(o) if g.obj(*o).controller == ME) || **t == Target::Player(ME)) {
        3
    } else if ts.iter().any(|t| matches!(t, Target::Object(_))) {
        0
    } else if !ts.is_empty() {
        1
    } else {
        2
    };
    (rank, choices.x.abs_diff(3))
}

/// The probe board, with `card` in the prober's hand. Returns the game, the prober's Grizzly
/// Bears, and the card. `opp_turn` starts on the opponent's main phase with a Hill Giant in its
/// hand and the mana to cast it, for counterspells.
fn board(lib: &Arc<CardLibrary>, card: &Arc<CardDef>, seed: u64, opp_spell: Option<&str>) -> Result<(Game, ObjectId, ObjectId), String> {
    let mut g = Game::new(2, seed);
    g.set_card_library(lib.clone());
    let get = |name: &str| lib.get(name).ok_or_else(|| format!("no script for {name}"));
    let land = |i: usize| get(BASICS[i % 5]);
    // Ten of each card type, so a search for any type finds something.
    for i in 0..80 {
        let def = match i % 8 {
            0 => get("Hill Giant")?,
            1 => get("Opt")?,
            2 => get("Divination")?,
            3 => get("Mind Stone")?,
            4 => get("Pacifism")?,
            _ => land(i)?,
        };
        g.create_card(ME, def, Zone::Library);
        g.create_card(OPP, get("Wastes")?, Zone::Library);
    }
    for i in 0..25 {
        g.create_card(ME, land(i)?, Zone::Battlefield);
    }
    let bear = g.create_card(ME, get("Grizzly Bears")?, Zone::Battlefield);
    // Creatures of three sizes, an artifact and an enchantment, so conditional removal has a target.
    for name in ["Llanowar Elves", "Grizzly Bears", "Hill Giant", "Craw Wurm", "Mind Stone", "Intangible Virtue", "Wastes", "Wastes"] {
        g.create_card(OPP, get(name)?, Zone::Battlefield);
    }
    if let Some(spell) = opp_spell {
        for i in 0..4 {
            g.create_card(OPP, land(i)?, Zone::Battlefield);
        }
        // (plus the two Wastes)
        g.create_card(OPP, get(spell)?, Zone::Hand);
    }
    for _ in 0..3 {
        g.create_card(ME, land(0)?, Zone::Hand);
    }
    // A five-color commander, so "a color in your commander's identity" means any color.
    g.set_commander_rules(mtg_engine::seat::commander::CommanderRules::COMMANDER);
    g.add_commander(ME, get("Jodah, Archmage Eternal")?);
    let me = g.create_card(ME, card.clone(), Zone::Hand);
    g.first_player = ME;
    g.track.turn_first = g.objects.len() as u32;
    g.start_at(3, if opp_spell.is_some() { OPP } else { ME }, Step::Main1);
    g.players[OPP.0 as usize].life = 120;
    Ok((g, bear, me))
}

/// Whether any of the opponent's `before` permanents left, and whether three or more creatures did.
fn removal(g: &Game, before: &[ObjectId]) -> (bool, bool) {
    let gone: Vec<ObjectId> = before.iter().copied().filter(|&o| !g.is_on_battlefield(o)).collect();
    let creatures = gone.iter().filter(|&&o| g.obj(o).def.is_creature()).count();
    (!gone.is_empty() && creatures < 3, creatures >= 3)
}

fn my_priority(g: &Game) -> bool {
    g.stack.is_empty() && matches!(g.pending(), Decision::Priority { player } if player == ME)
}

pub fn probe(lib: &Arc<CardLibrary>, card: &Arc<CardDef>, seed: u64) -> Result<Reading, String> {
    let mut r = Reading {
        cost: card.mana_cost.mana_value(),
        creature: card.is_creature(),
        perm: card.types.is_permanent(),
        land: card.types.has(CardType::Land),
        ..Reading::default()
    };
    if r.land {
        return probe_land(lib, card, seed, r);
    }
    if card.types.has(CardType::Instant) || card.keywords.contains(&Keyword::Flash) {
        // A creature spell and a sorcery, for counters that only hit one kind.
        r.counter = probe_counter(lib, card, seed, "Hill Giant")? || probe_counter(lib, card, seed, "Divination")?;
    }
    let (mut g, bear, me) = board(lib, card, seed, None)?;
    let before = snap(&g, bear);
    let cast = g.legal_actions(ME).into_iter()
        .filter(|a| matches!(a, Action::Cast { card, .. } if *card == me))
        .min_by_key(|a| target_rank(&g, a));
    let Some(cast) = cast else { return Ok(r) };
    if g.submit(ME, cast).is_err() {
        return Ok(r);
    }
    r.cast = true;
    let mut seen = Seen::default();
    play_until(&mut g, &mut seen, my_priority);
    r.tutor = seen.tutor;
    r.win = g.game_over.as_ref().is_some_and(|w| w.contains(&ME));
    if g.game_over.is_some() {
        return Ok(r);
    }
    let after = snap(&g, bear);
    // A ritual leaves its mana in the pool.
    r.ritual = g.player(ME).pool.total();
    r.draw = seen.drawn;
    r.land_to_hand = seen.searched_lands;
    r.ramp_lands = after.lands - before.lands;
    r.drain = (before.opp_life - after.opp_life).max(0);
    r.ramp_lands = r.ramp_lands.max(0);
    let new: Vec<ObjectId> = after.creatures.iter().copied().filter(|o| !before.creatures.contains(o)).collect();
    // Power the card brought: creatures that weren't there before (the card itself, its tokens).
    r.power = new.iter().map(|&o| g.chars(o).power.unwrap_or(0)).sum();
    r.haste = new.iter().any(|&o| g.has_keyword(o, &Keyword::Haste));
    let new_count = new.len() as i32;
    r.creatures = after.creatures.len() as i32;
    if g.is_on_battlefield(bear) {
        // Until end of turn it's an overrun; an anthem is still there next turn (read below).
        r.overrun = after.bear_power - before.bear_power;
    }
    (r.removal, r.wipe) = removal(&g, &before.opp_nonland);

    // Play on to the prober's next turn and read what the card did over the round.
    let turn = g.turn;
    let drawn = seen.drawn;
    play_until(&mut g, &mut seen, |g| g.turn > turn + 1 || (g.turn > turn && g.active == ME));
    r.extra_turn = g.turn == turn + 1 && g.active == ME;
    play_until(&mut g, &mut seen, |g| g.active == ME && g.step == Step::Main1 && my_priority(g));
    if g.game_over.is_some() {
        r.win |= g.game_over.as_ref().is_some_and(|w| w.contains(&ME));
        return Ok(r);
    }
    let next = snap(&g, bear);
    r.draw_per_turn = seen.drawn - drawn - 1;
    r.drain_per_turn = (after.opp_life - next.opp_life).max(0);
    if g.is_on_battlefield(bear) {
        r.anthem = next.bear_power - before.bear_power;
        if r.anthem == r.overrun {
            r.overrun = 0;
        }
    }
    // An overrun pumps the card's own creatures too (Craterhoof); goldfish.py adds it on its own.
    r.power -= r.overrun * new_count;
    let perm = g.battlefield.iter().copied().find(|&o| g.obj(o).controller == ME && g.obj(o).def.name == card.name);
    // Its activated abilities, once each: what they do counts as what the card does each turn.
    if let Some(perm) = perm {
        let opp_before: Vec<ObjectId> = g.battlefield.iter().copied().filter(|&o| g.obj(o).controller == OPP).collect();
        let (life, drawn) = (g.player(OPP).life, seen.drawn);
        let mut tried = Vec::new();
        while let Some(a) = g.legal_actions(ME).into_iter()
            .filter(|a| matches!(a, Action::Activate { source, index, .. } if *source == perm && !tried.contains(index)))
            .min_by_key(|a| target_rank(&g, a))
        {
            let Action::Activate { index, .. } = a else { break };
            tried.push(index);
            if g.submit(ME, a).is_ok() {
                play_until(&mut g, &mut seen, my_priority);
            }
            if g.game_over.is_some() || !g.is_on_battlefield(perm) {
                break;
            }
        }
        r.tutor |= seen.tutor;
        r.draw_per_turn = r.draw_per_turn.max(seen.drawn - drawn);
        r.drain_per_turn = r.drain_per_turn.max(life - g.player(OPP).life);
        let (one, all) = removal(&g, &opp_before);
        r.wipe |= all;
        r.removal |= one && !r.wipe;
        r.win |= g.game_over.as_ref().is_some_and(|w| w.contains(&ME));
    }
    if let Some(perm) = perm.filter(|&o| g.is_on_battlefield(o)) {
        let pool = g.player(ME).pool.total();
        if let Some(a) = g.legal_actions(ME).into_iter().find(|a| matches!(a, Action::ActivateMana { source, .. } if *source == perm)) {
            if g.submit(ME, a).is_ok() {
                r.mana = g.player(ME).pool.total().saturating_sub(pool);
            }
        }
    }
    Ok(r)
}

/// Plays the land, and reads whether it entered tapped and what one tap makes.
fn probe_land(lib: &Arc<CardLibrary>, card: &Arc<CardDef>, seed: u64, mut r: Reading) -> Result<Reading, String> {
    let (mut g, _, me) = board(lib, card, seed, None)?;
    let play = g.legal_actions(ME).into_iter().find(|a| matches!(a, Action::PlayLand { card, .. } if *card == me));
    let Some(play) = play else { return Ok(r) };
    if g.submit(ME, play).is_err() {
        return Ok(r);
    }
    r.cast = true;
    play_until(&mut g, &mut Seen::default(), my_priority);
    let Some(land) = g.battlefield.iter().copied().find(|&o| g.obj(o).def.name == card.name) else { return Ok(r) };
    r.tapped = g.obj(land).tapped;
    Ok(r)
}

/// Whether the card, cast in answer to the opponent's `spell`, stops it resolving.
fn probe_counter(lib: &Arc<CardLibrary>, card: &Arc<CardDef>, seed: u64, spell: &str) -> Result<bool, String> {
    let (mut g, _, me) = board(lib, card, seed, Some(spell))?;
    let giant = g.player(OPP).hand.iter().copied().find(|&o| g.obj(o).def.name == spell).ok_or("no spell to counter")?;
    let Some(cast) = g.legal_actions(OPP).into_iter().find(|a| matches!(a, Action::Cast { card, .. } if *card == giant)) else {
        return Ok(false);
    };
    g.submit(OPP, cast).map_err(|e| format!("{e:?}"))?;
    // The opponent passes with the Giant on the stack; the prober answers it.
    while !matches!(g.pending(), Decision::Priority { player } if player == ME) {
        let Some((w, a)) = mtg_engine::scenario::default_answer(&g) else { return Ok(false) };
        if g.submit(w, a).is_err() {
            return Ok(false);
        }
    }
    let answer = g.legal_actions(ME).into_iter().find(|a| match a {
        Action::Cast { card, choices } => *card == me && choices.targets.iter().flatten().any(|t| matches!(t, Target::Object(o) if g.obj(*o).zone == Zone::Stack)),
        _ => false,
    });
    let Some(answer) = answer else { return Ok(false) };
    if g.submit(ME, answer).is_err() {
        return Ok(false);
    }
    play_until(&mut g, &mut Seen::default(), |g| g.stack.is_empty());
    // Countered: the spell went to the graveyard (or exile) without resolving.
    let resolved = g.battlefield.iter().any(|&o| g.obj(o).def.name == spell)
        || g.player(OPP).hand.len() >= 2 && spell == "Divination";
    Ok(!resolved)
}
