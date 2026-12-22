// Sizes the orb's canvas to its box in the Jarvis panel. Runs when the box changes size (window
// resized, panel collapsed, a card taking room), never every frame.

import { orbLayout } from './layout.js';

const $ = (id) => document.getElementById(id);

export function createStage({ engine }) {
  function layout() {
    const box = $('orbBox').getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const within = (id) => {
      const r = $(id).getBoundingClientRect();
      return r.width > 0 && r.height > 0 ? { x: r.left - box.left, y: r.top - box.top, w: r.width, h: r.height } : null;
    };
    const slot = within('orbSlot');
    if (!slot) return;
    const orb = orbLayout(slot);
    engine.setLayout({ w: box.width, h: box.height, ...orb, wave: within('waveSlot') });
    // The glass sphere drawn behind the orb (CSS) sits where the canvas's halo ring is.
    for (const [name, v] of [['--ocx', orb.cx], ['--ocy', orb.cy], ['--or', orb.R * 1.24]]) $('orbBox').style.setProperty(name, `${v}px`);
  }

  window.addEventListener('resize', layout);
  new ResizeObserver(layout).observe($('orbBox'));
  return { layout };
}
