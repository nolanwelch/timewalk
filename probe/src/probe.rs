//! Plays one card under real rules and measures what it did, in the terms of goldfish.py's tags.
//!
//! The board: five of each basic land and a Grizzly Bears for the prober, a 120-life opponent
//! with three Grizzly Bears and a Mind Stone, and libraries of basics and Hill Giants. The prober
//! keeps ten of each card type in its library, casts the card on turn 3, lets it resolve, and plays on to its next turn.

use std::sync::Arc;

use mtg_engine::card::CardType;
use mtg_engine::db::CardLibrary;
use mtg_engine::events::Event;
use mtg_engine::{Action, CardDef, Decision, Game, ObjectId, PlayerId, Step, Target, Zone};

const ME: PlayerId = PlayerId(0);
const OPP: PlayerId = PlayerId(1);
const BASICS: [&str; 5] = ["Plains", "Island", "Swamp", "Mountain", "Forest"];

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Reading {
    pub cast: bool,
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
    hand: i32,
    hand_lands: i32,
    lands: i32,
    opp_life: i32,
    power: i32,
    bear_power: i32,
    opp_nonland: Vec<ObjectId>,
    creatures: Vec<ObjectId>,
}

fn is(g: &Game, o: ObjectId, t: CardType) -> bool {
    g.chars(o).types.has(t)
}

fn snap(g: &Game, bear: ObjectId) -> Snap {
    let mine: Vec<_> = g.battlefield.iter().copied().filter(|&o| g.obj(o).controller == ME).collect();
    let hand = &g.player(ME).hand;
    Snap {
        hand: hand.len() as i32,
        hand_lands: hand.iter().filter(|&&o| is(g, o, CardType::Land)).count() as i32,
        lands: mine.iter().filter(|&&o| is(g, o, CardType::Land)).count() as i32,
        opp_life: g.player(OPP).life,
        power: mine.iter().filter(|&&o| g.is_creature(o)).map(|&o| g.chars(o).power.unwrap_or(0)).sum(),
        bear_power: if g.is_on_battlefield(bear) { g.chars(bear).power.unwrap_or(0) } else { 0 },
        opp_nonland: g.battlefield.iter().copied().filter(|&o| g.obj(o).controller == OPP && !is(g, o, CardType::Land)).collect(),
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
                if who == ME && max >= 1 && options.len() > 7 && options.iter().all(|&o| g.obj(o).zone == Zone::Library) =>
            {
                seen.tutor |= options.iter().any(|&o| !is(g, o, CardType::Land));
                let mut picks = options.clone();
                picks.sort_by_key(|&o| is(g, o, CardType::Land));
                picks.truncate(max);
                Action::PickCards { cards: picks }
            }
            _ => match mtg_engine::scenario::default_answer(g) {
                Some((_, a)) => a,
                None => return,
            },
        };
        let search = matches!(action, Action::PickCards { .. }) && who == ME;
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
fn target_rank(g: &Game, a: &Action) -> u8 {
    let Action::Cast { choices, .. } = a else { return 9 };
    let ts: Vec<&Target> = choices.targets.iter().flatten().collect();
    if ts.iter().any(|t| matches!(t, Target::Object(o) if g.obj(*o).controller == ME) || **t == Target::Player(ME)) {
        3
    } else if ts.iter().any(|t| matches!(t, Target::Object(_))) {
        0
    } else if !ts.is_empty() {
        1
    } else {
        2
    }
}

pub fn probe(lib: &Arc<CardLibrary>, card: &Arc<CardDef>, seed: u64) -> Result<Reading, String> {
    let mut g = Game::new(2, seed);
    g.set_card_library(lib.clone());
    let get = |name: &str| lib.get(name).ok_or_else(|| format!("no script for {name}"));
    let land = |_: (), i: usize| get(BASICS[i % 5]);
    // Ten of each card type, so a search for any type finds something.
    for i in 0..80 {
        let def = match i % 8 {
            0 => get("Hill Giant")?,
            1 => get("Opt")?,
            2 => get("Divination")?,
            3 => get("Mind Stone")?,
            4 => get("Pacifism")?,
            _ => land((), i)?,
        };
        g.create_card(ME, def, Zone::Library);
        g.create_card(OPP, get("Wastes")?, Zone::Library);
    }
    for i in 0..25 {
        g.create_card(ME, land((), i)?, Zone::Battlefield);
    }
    let bear = g.create_card(ME, get("Grizzly Bears")?, Zone::Battlefield);
    for _ in 0..3 {
        g.create_card(OPP, get("Hill Giant")?, Zone::Battlefield);
    }
    g.create_card(OPP, get("Mind Stone")?, Zone::Battlefield);
    for _ in 0..3 {
        g.create_card(ME, land((), 0)?, Zone::Hand);
    }
    // A five-color commander, so "a color in your commander's identity" means any color.
    g.set_commander_rules(mtg_engine::seat::commander::CommanderRules::COMMANDER);
    g.add_commander(ME, get("Jodah, Archmage Eternal")?);
    let me = g.create_card(ME, card.clone(), Zone::Hand);
    g.first_player = ME;
    g.track.turn_first = g.objects.len() as u32;
    g.start_at(3, ME, Step::Main1);
    g.players[OPP.0 as usize].life = 120;

    let mut r = Reading::default();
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
    play_until(&mut g, &mut seen, |g| g.stack.is_empty() && matches!(g.pending(), Decision::Priority { player } if player == ME));
    r.tutor = seen.tutor;
    r.win = g.game_over.as_ref().is_some_and(|w| w.contains(&ME));
    if g.game_over.is_some() {
        return Ok(r);
    }
    let after = snap(&g, bear);
    // A ritual leaves its mana in the pool.
    r.mana = g.player(ME).pool.total();
    r.draw = seen.drawn;
    r.land_to_hand = seen.searched_lands;
    let _ = (after.hand, after.hand_lands, before.hand, before.hand_lands);
    r.ramp_lands = after.lands - before.lands;
    r.drain = (before.opp_life - after.opp_life).max(0);
    // Power the card brought: creatures that weren't there before (the card itself, its tokens).
    r.power = after.creatures.iter().filter(|o| !before.creatures.contains(o)).map(|&o| g.chars(o).power.unwrap_or(0)).sum();
    let _ = (after.power, before.power);
    if g.is_on_battlefield(bear) {
        r.anthem = after.bear_power - before.bear_power;
    }
    let removed = before.opp_nonland.iter().filter(|&&o| !g.is_on_battlefield(o)).count();
    r.wipe = removed >= 3;
    r.removal = removed >= 1 && !r.wipe;

    // Play on to the prober's next turn and read what the card did over the round.
    let turn = g.turn;
    let drawn = seen.drawn;
    play_until(&mut g, &mut seen, |g| g.turn > turn + 1 || (g.turn > turn && g.active == ME));
    r.extra_turn = g.turn == turn + 1 && g.active == ME;
    play_until(&mut g, &mut seen, |g| g.active == ME && g.step == Step::Main1 && g.stack.is_empty()
        && matches!(g.pending(), Decision::Priority { player } if player == ME));
    if g.game_over.is_some() {
        r.win |= g.game_over.as_ref().is_some_and(|w| w.contains(&ME));
        return Ok(r);
    }
    let next = snap(&g, bear);
    r.draw_per_turn = seen.drawn - drawn - 1;
    let _ = next.hand;
    r.drain_per_turn = (after.opp_life - next.opp_life).max(0);
    let perm = g.battlefield.iter().copied().find(|&o| g.obj(o).controller == ME && g.obj(o).def.name == card.name);
    if let Some(perm) = perm.filter(|&o| !is(&g, o, CardType::Land)) {
        let pool = g.player(ME).pool.total();
        if let Some(a) = g.legal_actions(ME).into_iter().find(|a| matches!(a, Action::ActivateMana { source, .. } if *source == perm)) {
            if g.submit(ME, a).is_ok() {
                r.mana = g.player(ME).pool.total().saturating_sub(pool);
            }
        }
    }
    Ok(r)
}
