//! Timewalk's checks on SA-engine, a real rules engine: `probe` plays one card and measures
//! what it did, so CI can compare that with the tags goldfish.py gives it.

pub mod probe;

/// Parses a Timewalk decklist (Commander/Deck sections, `N Name`, `#` comments, `|` tags)
/// into commander names and (count, name) pairs.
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
