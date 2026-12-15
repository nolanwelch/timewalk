// /api/bracket: Commander Spellbook's bracket estimate for a list, which it makes from the cards
// and the combos they form, without playing the deck. Its API doesn't allow cross-origin reads.
// https://github.com/SpaceCowMedia/commander-spellbook-backend/blob/master/backend/spellbook/models/variant.py
export const ESTIMATE = "https://backend.commanderspellbook.com/estimate-bracket";

// Spellbook's tags and the brackets they stand for. Ruthless covers Brackets 4 and 5. Exhibition
// (Bracket 1) is read as 2, as Timewalk reads every deck: Bracket 1 is about intent, not cards.
const BRACKET = {E: 2, C: 2, O: 2, P: 3, S: 3, R: 4};
const MAX_CARDS = 600;

// The page sends {commanders: [name], main: [[name, quantity]]}; the answer is {bracket} or {banned}.
export function request(body) {
  const {commanders, main} = body || {};
  if (!Array.isArray(commanders) || !Array.isArray(main) || commanders.length > 4 || main.length > MAX_CARDS ||
      !commanders.every(n => typeof n === "string") ||
      !main.every(e => Array.isArray(e) && typeof e[0] === "string" && Number.isInteger(e[1]) && e[1] > 0))
    return null;
  return {
    commanders: commanders.map(card => ({card, quantity: 1})),
    main: main.map(([card, quantity]) => ({card, quantity})),
  };
}

export function read(estimate) {
  if (estimate.bracketTag === "B")
    return {banned: estimate.cards.filter(c => c.banned).map(c => c.card.name)};
  const bracket = BRACKET[estimate.bracketTag];
  if (!bracket) throw new Error(`unknown bracket tag ${estimate.bracketTag}`);
  return {bracket};
}
