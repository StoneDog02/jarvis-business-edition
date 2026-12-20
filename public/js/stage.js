// Puts the layout (layout.js) on the page: sizes and places as CSS variables, then the orb, which
// makes room for whatever is showing (the bar, notices, the "Forget this?" card, the status line).
// Runs when something changes, never every frame.

import { hudLayout, orbFit, barFits } from './layout.js';

const $ = (id) => document.getElementById(id);
const GAP = 8;
const MIN_STACK = 190;      // title, two or three lines and the buttons; a window without this room is "tight"
const MIN_NOTICES = 84;
const ORB_ROOM = 80;        // left for the orb above a tall card, unless a notice needs that space too

export function createStage({ engine, panels, reduced }) {
  const body = document.body;
  const px = (name, value) => body.style.setProperty(name, `${Math.round(value * 10) / 10}px`);
  const slot = (id) => { const r = $(id).getBoundingClientRect(); return r.width > 0 ? { x: r.left, y: r.top, w: r.width, h: r.height } : null; };
  let chatOpen = false;

  function layout({ chat = chatOpen, instant = false } = {}) {
    chatOpen = chat;
    const w = window.innerWidth, h = window.innerHeight;
    const l = hudLayout(w, h, { chat });
    body.classList.toggle('narrow', l.narrow);
    body.classList.toggle('shifted', l.shifted);
    body.classList.toggle('chat-sheet', l.sheet);
    body.style.setProperty('--u', `${l.unit}px`);
    px('--cx', l.cx); px('--card-w', l.cardW); px('--card-bottom', l.cardBottom); px('--edge', l.edge);
    px('--chat-w', l.chatW); px('--buffer-w', l.bufferW); px('--buffer-h', l.bufferH);

    const notices = $('notices'), stack = $('stack');
    const noticed = notices.childElementCount > 0, stacked = stack.offsetHeight > 0;

    // ---- The bar: between the title and the clock when it fits, otherwise under them.
    const title = $('title').getBoundingClientRect(), clock = $('clock').getBoundingClientRect();
    const headBottom = Math.max(title.bottom, clock.bottom);
    const bar = $('bar');
    const inRow = barFits(bar.offsetWidth, w, title.right, clock.left);
    const barTop = inRow ? 1.8 * l.unit + GAP : headBottom + GAP;
    const barBottom = barTop + bar.offsetHeight;
    px('--bar-top', barTop);
    px('--chat-top', l.chatTop ?? Math.max(headBottom, inRow ? 0 : barBottom) + 1.5 * GAP);

    // ---- Notices: under the bar, clear of the title, the clock and the chat.
    const right = chat && !l.sheet ? w - l.edge - l.chatW : w;
    const centreW = 2 * (Math.min(l.cx, right - l.cx) - 12);
    const noticeW = Math.min(520, centreW);
    px('--label-w', Math.min(l.cardW + 60, centreW));
    const besideTitle = l.cx - noticeW / 2 > title.right && l.cx + noticeW / 2 < clock.left;
    const top = (besideTitle ? barBottom : Math.max(barBottom, headBottom)) + GAP;
    px('--notice-w', noticeW); px('--notice-top', top);

    // ---- Between them and the status line: the cards, and the orb in what is left.
    const labelTop = $('label').getBoundingClientRect().top, floor = labelTop - GAP;
    const noticeRoom = noticed ? Math.min(notices.scrollHeight, MIN_NOTICES) + GAP : 0;
    const room = floor - top - noticeRoom;
    // A very small window has no room for a card there. It is "tight": the card then starts under the
    // bar (and the notice) and lies over what is below, so its tick boxes and buttons are never covered.
    const tight = room < MIN_STACK;
    body.classList.toggle('tight', tight);
    // In a narrow window a card or notice would half cover the small panels: they step back meanwhile.
    body.classList.toggle('crowded', (l.narrow || tight) && (noticed || stacked));
    px('--stack-h', Math.max(0, tight ? room : Math.max(MIN_STACK, noticed ? room : room - ORB_ROOM)));
    const stackTop = stacked && !tight ? stack.getBoundingClientRect().top - GAP : floor;
    px('--notice-h', Math.max(MIN_NOTICES, tight && stacked ? (l.floor - top) * 0.3 : stackTop - top));
    const orbTop = noticed ? top + notices.offsetHeight + GAP : top;
    px('--tight-y', orbTop - labelTop); px('--tight-h', l.floor - orbTop);
    engine.setLayout({
      w, h, cx: l.cx, cy: l.cy, R: l.R, orb: orbFit(l, orbTop, stackTop),
      radar: slot('radarSlot'), wave: slot('waveSlot'), instant: instant || reduced(),
    });
    panels.fill();
    panels.fit();
  }

  window.addEventListener('resize', () => layout({ instant: true }));
  // Cards, notices and the status line change size with their words: the orb follows.
  const watch = new ResizeObserver(() => layout());
  for (const id of ['stack', 'notices', 'label', 'cardBox', 'bar']) watch.observe($(id));
  return { layout };
}
