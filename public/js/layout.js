// Where things go in the main window. Pure numbers (CSS px), tested in tests/layout.test.js;
// stage.js measures the page and puts these on it.
//
// The shape is Studio's: one unit = 1.28% of the height, the orb centred 43% down, columns down both
// sides, the card at the bottom. Studio only ever filled a TV. This window can be half a screen, or
// have the chat open, so three things are added: the chat's width, a centre that steps aside when the
// chat needs its space ("shifted"), and a card that sits higher when something goes beneath it.

const SIDE = 31.5;          // a side column: 5.5 units from the edge and 26 wide
const CARD = 46;            // the card's width, in units
const MIN_CARD_PX = 330;    // below this its numbers are too small to read
const CHAT = { min: 330, max: 460 };
const SHEET_BELOW = 620;    // windows narrower than this have the chat as a sheet along the bottom
const TYPE_BOX = 62;        // the height of the type box at the bottom of the chat
const ORB_SPAN = 1.5;       // how far the orb's glow reaches, in radiuses
const ORB_MIN_PX = 20;      // with less room than this the orb is left out (the card still shows the state)

/**
 * @param chat  true while the chat panel is open
 * @returns { unit, cx, cy, R, narrow, shifted, sheet, cardW, cardBottom, edge, chatW, chatTop, bufferW, bufferH, floor }
 *   narrow   under 1.3 : 1, the extra decorative panels are left out (as in Studio)
 *   shifted  the chat leaves no room for a centred card: the centre moves over, the left column goes
 *   chatTop  only for the sheet; otherwise the chat starts under the clock (null)
 *   floor    how far down a "Forget this?" card may reach when it has to lie over the rest (stage.js):
 *            the type box, or the Input Buffer's strip, stays free
 */
export function hudLayout(w, h, { chat = false } = {}) {
  w = Math.max(1, w); h = Math.max(1, h);
  const narrow = w / h < 1.3;
  // Studio's 0.72% of the width is unreadable in half a window, so narrow ones get a larger unit.
  const unit = Math.min(h * 0.0128, w * (narrow ? 0.0105 : 0.0072));
  const edge = Math.max(12, 3.4 * unit);
  const cardW = Math.min(w - 2 * edge, Math.max(CARD * unit, MIN_CARD_PX));
  const sheet = chat && w < SHEET_BELOW;

  let cx = w / 2, chatW = 0, shifted = false;
  if (sheet) { chatW = w - 24; shifted = true; }
  else if (chat) {
    const beside = w / 2 - cardW / 2 - 2 * unit - edge;         // room right of a centred card
    shifted = beside < CHAT.min;
    chatW = Math.min(CHAT.max, shifted ? Math.max(CHAT.min, w - 2 * edge - cardW - 3 * unit) : beside);
    if (shifted) cx = (w - edge - chatW) / 2;
  }
  const free = sheet ? w : 2 * cx;                              // the width the centre has to itself
  const lifted = narrow || shifted;
  const cardBottom = sheet ? h * 0.48 + 34 : h * (lifted ? 0.22 : 0.105);
  const bufferTop = h * 0.52 + 13.5 * unit;                     // just under the event log
  return {
    unit, cx, cy: h * 0.43, R: Math.min(h * 0.148, w * 0.09, free * 0.2),
    narrow, shifted, sheet, edge, chatW, chatTop: sheet ? h * 0.52 : null,
    cardW: Math.min(cardW, free - 24), cardBottom,
    // The Input Buffer (latest line): beside the card, or the whole strip beneath a lifted card.
    bufferW: lifted ? w - 11 * unit : Math.min(40 * unit, w / 2 - cardW / 2 - 7.5 * unit),
    bufferH: lifted ? cardBottom - h * 0.07 - 34 : h * 0.93 - bufferTop,
    floor: sheet ? h - 3.4 * unit - TYPE_BOX - 8 : narrow && !chat ? h - cardBottom + 26 : h - edge,
  };
}

/** How far out a side column reaches from the edge of the window. */
export const sideReach = (unit) => SIDE * unit;

/**
 * The orb makes room: it stays where the layout wants it if it fits between `top` (under the bar or
 * a notice) and `bottom` (above the cards and the status line); otherwise it moves, then shrinks,
 * and with next to no room it goes (R = 0) rather than sit behind words.
 */
export function orbFit({ cx, cy, R }, top, bottom) {
  const r = Math.min(R, (bottom - top) / 2 / ORB_SPAN);
  if (r < ORB_MIN_PX) return { cx, cy: Math.max(top, (top + bottom) / 2), R: 0 };
  const reach = r * ORB_SPAN;
  const y = Math.min(bottom - reach, Math.max(top + reach, cy));
  return { cx, cy: y, R: r };
}

/** Does the bar fit between the title and the clock (centred on the window)? If not it goes below them. */
export function barFits(barW, w, titleRight, clockLeft) {
  const half = barW / 2 + 12;
  return w / 2 - half >= titleRight && w / 2 + half <= clockLeft;
}
