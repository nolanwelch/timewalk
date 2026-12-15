//! WebAssembly entry point: JSON in, JSON out through linear memory, no wasm-bindgen.

use std::cell::RefCell;
use std::sync::Arc;

use mtg_engine::db::CardLibrary;
use mtg_engine::CardDb;

use crate::{combos_from_json, goldfish, load_deck, MAX_ROUNDS};

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn tw_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

#[no_mangle]
pub extern "C" fn tw_result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

/// Input: `{"pack": "...", "deck": "...", "combos": "...", "seed": 0, "trials": 100}`, where the
/// pack has `@@@@ card` before each card script and `@@@@ token <name>` before each token script.
/// Output: `{"rounds": [..]}` (MAX_ROUNDS + 1 for a game it didn't win) or `{"error": ".."}`.
///
/// # Safety
/// `ptr` must point to `len` bytes of UTF-8.
#[no_mangle]
pub unsafe extern "C" fn tw_goldfish(ptr: *const u8, len: usize) -> usize {
    let input = std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).unwrap_or("{}");
    let out = run(input).unwrap_or_else(|e| format!("{{\"error\":{:?}}}", e));
    let n = out.len();
    RESULT.with(|r| *r.borrow_mut() = out.into_bytes());
    n
}

fn run(input: &str) -> Result<String, String> {
    let v: serde_json::Value = serde_json::from_str(input).map_err(|e| e.to_string())?;
    let pack = v["pack"].as_str().ok_or("no pack")?;
    let (mut cards, mut tokens) = (Vec::new(), Vec::new());
    for chunk in pack.split("@@@@ ").filter(|c| !c.is_empty()) {
        let (head, body) = chunk.split_once('\n').unwrap_or((chunk, ""));
        match head.strip_prefix("token ") {
            Some(name) => tokens.push((name.trim().to_string(), body)),
            None => cards.push(body),
        }
    }
    let mut db = CardDb::from_texts(cards);
    for (name, text) in &tokens {
        db.add_token_script(name, text);
    }
    let mut deck = load_deck(&mut db, v["deck"].as_str().ok_or("no deck")?).map_err(|m| m.join("; "))?;
    if let Some(c) = v["combos"].as_str() {
        deck.combos = combos_from_json(c, &deck);
    }
    let filler = db.get("Wastes")?;
    let lib = Arc::new(CardLibrary::new(db));
    let seed = v["seed"].as_u64().unwrap_or(0);
    let rounds: Vec<u32> = (0..v["trials"].as_u64().unwrap_or(100))
        .map(|i| goldfish(&lib, &deck, &filler, seed + i).0.unwrap_or(MAX_ROUNDS + 1))
        .collect();
    Ok(format!("{{\"rounds\":{:?}}}", rounds))
}
