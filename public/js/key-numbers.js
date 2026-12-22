// Draws the owner's key numbers (hud-stats.js) into a card: the one on Home and the editor's preview.

// The value boxes that shrink to fit: [hook, base size in em, smallest scale].
const FIT = [['s1v', 3.2, 0.5], ['s2v', 1.7, 0.65], ['s3v', 1.7, 0.65]];

/**
 * Fill a card from shownStats(). Filled rows move up in order; a bar value that isn't a
 * percentage is text only, with no bar. With no numbers the card says so.
 */
export function fillStatsCard(card, shown) {
  const q = (name) => card.querySelector(`[data-h="${name}"]`);
  const has = shown.items.length > 0;
  q('none').hidden = has; q('stats').hidden = !has;
  q('title').textContent = has ? shown.title : 'Key numbers';
  if (!has) return;
  const it = shown.items;
  for (let n = 1; n <= 4; n++) {
    q(`s${n}l`).textContent = it[n - 1]?.label || '';
    q(`s${n}v`).textContent = it[n - 1]?.value || '';
  }
  q('sec2').hidden = !it[1]; q('sec3').hidden = !it[2];
  q('s4row').hidden = !it[3];
  q('prog').hidden = !shown.bar;
  if (shown.bar) {
    q('pgl').textContent = shown.bar.label;
    q('pgv').textContent = shown.bar.value;
    q('track').hidden = shown.bar.pct == null;
    q('fill').style.width = `${shown.bar.pct ?? 0}%`;
  }
  fitStatsCard(card);
}

/**
 * Is the text wider than its box? Measured exactly: scrollWidth and clientWidth are rounded to
 * whole pixels, but CSS ends text in "…" for any part of a pixel too wide.
 */
function overflows(el) {
  const range = el.ownerDocument?.createRange?.();
  if (!range) return el.scrollWidth > el.clientWidth;
  range.selectNodeContents(el);
  return range.getBoundingClientRect().width > el.getBoundingClientRect().width;
}

/** Long values: the big number shrinks down to half size, the small ones to 65%, then "…". */
export function fitStatsCard(card) {
  if (card.querySelector('[data-h="stats"]').hidden) return;
  for (const [name, base, min] of FIT) {
    const el = card.querySelector(`[data-h="${name}"]`);
    el.style.fontSize = '';
    let scale = 1;
    while (overflows(el) && scale > min) {
      scale = Math.max(min, scale - 0.06);
      el.style.fontSize = `${base * scale}em`;
    }
  }
}
