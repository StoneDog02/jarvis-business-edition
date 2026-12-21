// When the controls bar shows: it appears when the mouse moves and fades once the mouse is still,
// but never while he is using it. The rules are separate from the page so they can be tested in Node
// (tests/controls-bar.test.js); connectControlsBar() wires them to the real bar.

export const BAR_STILL_MS = 2500;    // fades this long after the last mouse movement
export const BAR_FIRST_MS = 8000;    // and stays a little longer when the window opens, so it is found

/** Shown while it is in use (pointer on it, keyboard focus in it, its menu open) or the mouse just moved. */
export function barShown({ now, until, over, focus, menu }) {
  return over || focus || menu || now < until;
}

/**
 * @param clock  { now, setTimeout, clearTimeout }
 * @param show   (visible) => {}, called only when it changes
 */
export function createBarState({ clock, show }) {
  const s = { until: clock.now() + BAR_FIRST_MS, over: false, focus: false, menu: false };
  let visible = null, timer = null;
  function update() {
    const now = clock.now();
    const next = barShown({ now, ...s });
    if (next !== visible) { visible = next; show(visible); }
    clock.clearTimeout(timer);
    if (now < s.until) timer = clock.setTimeout(update, s.until - now);
  }
  update();
  return {
    get visible() { return visible; },
    moved() { s.until = Math.max(s.until, clock.now() + BAR_STILL_MS); update(); },
    set(part, on) { if (s[part] !== on) { s[part] = on; update(); } },   // part: 'over' | 'focus' | 'menu'
  };
}

/**
 * The real bar. `body.awake` is on while it shows; the card's Edit button follows the same class.
 * @param menus  the bar's menus (native <select>s, whose open lists the page can't see directly)
 */
export function connectControlsBar({ bar, menus, body = document.body }) {
  const clock = { now: () => performance.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) };
  const state = createBarState({ clock, show: (on) => body.classList.toggle('awake', on) });

  let menuOpenedAt = 0;
  const closeMenu = () => state.set('menu', false);
  for (const menu of menus) {
    menu.addEventListener('pointerdown', () => { menuOpenedAt = clock.now(); state.set('menu', true); });
    menu.addEventListener('change', closeMenu);
    menu.addEventListener('blur', closeMenu);
  }

  document.addEventListener('pointermove', () => {
    // While the list is open it takes all mouse movement, so movement on the page means it has closed.
    if (clock.now() - menuOpenedAt > 400) closeMenu();
    state.moved();
  });
  document.addEventListener('pointerdown', () => state.moved());     // a tap, where nothing "moves"
  bar.addEventListener('pointerenter', () => state.set('over', true));
  bar.addEventListener('pointerleave', () => state.set('over', false));
  // Keyboard focus keeps it up; the focus a mouse click leaves behind doesn't.
  const checkFocus = () => state.set('focus', bar.contains(document.activeElement) && document.activeElement.matches(':focus-visible'));
  bar.addEventListener('focusin', checkFocus);
  bar.addEventListener('focusout', () => setTimeout(checkFocus, 0));
  return state;
}
