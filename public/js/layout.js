// Where the orb goes inside its box in the Jarvis panel. Pure numbers (CSS px).

const ORB_SPAN = 1.55;   // how far the orb's halo reaches, in radiuses
const ORB_MIN_PX = 8;    // with less room than this the orb is left out

/**
 * @param slot  { x, y, w, h } the orb's space, measured from the canvas's top left corner
 * @returns { cx, cy, R, reach }  reach: nothing is drawn further than this from the centre
 */
export function orbLayout({ x, y, w, h }) {
  const reach = Math.max(0, Math.min(w, h) / 2);
  const R = reach / ORB_SPAN;
  return { cx: x + w / 2, cy: y + h / 2, R: R < ORB_MIN_PX ? 0 : R, reach };
}
