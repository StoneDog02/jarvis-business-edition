// The main window's moving picture (ported from Jarvis Studio's filming view): one canvas for the
// grid, halo, orb, radar and waveform, plus plain-HTML text panels updated by one 250 ms timer.
//
// Real: the state (word, chip, orb, meter and its line in the event log), the orb's movement
// (Jarvis's voice), the waveform (OUT = Jarvis, IN = the microphone), the clock, the running time and
// the card's numbers, which the owner typed (hud-stats.js). Everything else is decoration from the fixed
// lists below: never anything the owner said, anything from memory, or anything from the server.
//
// Performance (audio first): no CSS filters, no canvas shadowBlur (glow comes from sprites drawn
// once); the grid is drawn once per resize; hidden panels are neither updated nor drawn.

import { countUpParts, formatCount, easeOut, COUNT_UP_MS } from './hud-stats.js';

// ------------------------------------------------------------------ the states (tested in Node)

// What each conversation state shows: [word, mode, event-log line, look of the orb].
const STATES = {
  idle: ['STANDBY', '01', 'STANDBY MODE ENGAGED', 'idle'],
  listening: ['LISTENING', '02', 'INPUT CHANNEL OPEN', 'listening'],
  speaking: ['SPEAKING', '03', 'VOICE OUTPUT ACTIVE', 'speaking'],
  thinking: ['PROCESSING', '04', 'QUERY RECEIVED · PROCESSING', 'thinking'],
  approval: ['APPROVAL', '05', 'HOLDING FOR YOUR YES', 'approval'],
  offline: ['OFFLINE', '06', 'NO LINK · RETRYING', 'offline'],
  problem: ['NO ANSWER', '07', 'QUERY RETURNED NO ANSWER', 'offline'],
  paused: ['PAUSED', '08', 'MONTHLY LIMIT · PAID REQUESTS PAUSED', 'offline'],
};
const stateRow = (state) => STATES[state] || STATES.idle;

/** The word on the card and its chip. */
export const statusWord = (state) => stateRow(state)[0];
/** "MODE 01" to "MODE 07". */
export const modeLabel = (state) => `MODE ${stateRow(state)[1]}`;
/** The event-log line when the state changes. */
export const stateEvent = (state) => stateRow(state)[2];
/** The orb's look: offline and "something went wrong" share one, as their words tell them apart. */
export const lookFor = (state) => stateRow(state)[3];

// ------------------------------------------------------------------ decorative wording (fixed)

const EVENTS = ['SUBSYSTEM 4 NOMINAL', 'ARRAY RECALIBRATED', 'PACKET 7F2A VERIFIED', 'THERMAL BALANCE OK', 'NODE 12 HANDSHAKE',
  'SPECTRAL SWEEP COMPLETE', 'LATTICE STABLE', 'CACHE CYCLED', 'SIGNAL LOCK 99.4%', 'RELAY 3 SYNCHRONISED', 'FIELD VARIANCE 0.02',
  'COOLANT LOOP NOMINAL'];
const DIAG_STATUS = ['PASS', 'PASS', 'PASS', 'OK', 'SYNC'];
// LOAD is decorative, but higher while Jarvis speaks or thinks.
const LOAD = { idle: [6, 10], listening: [10, 15], speaking: [34, 52], thinking: [68, 86], approval: [10, 15], offline: [6, 10], problem: [6, 10] };
const MATRIX = {
  core: { v: 31.4, min: 29.5, max: 34, step: 0.3, fmt: (x) => `${x.toFixed(1)} °C`, bar: [27, 36] },
  flux: { v: 0.982, min: 0.95, max: 0.999, step: 0.006, fmt: (x) => x.toFixed(3) },
  sync: { v: 99.7, min: 98.9, max: 99.9, step: 0.2, fmt: (x) => `${x.toFixed(1)} %` },
  shield: { v: 100, min: 94, max: 100, step: 2, fmt: (x) => `${x.toFixed(0)} %`, bar: [0, 100] },
  buffer: { v: 64, min: 52, max: 78, step: 3, fmt: (x) => `${x.toFixed(0)} %` },
  nodes: { v: 2048, min: 2040, max: 2048, step: 2, fmt: (x) => String(Math.round(x)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') },
};

const rand = (a, b) => a + Math.random() * (b - a);
const pad = (n) => (n < 10 ? '0' : '') + n;

// ------------------------------------------------------------------ the stats card

// The value boxes that count up and shrink to fit: [hook, base size in em, smallest scale].
const FIT = [['s1v', 3.2, 0.5], ['s2v', 1.7, 0.65], ['s3v', 1.7, 0.65]];
const VALUE_HOOKS = ['s1v', 's2v', 's3v', 's4v', 'pgv'];

/**
 * Fill a stats card (the window's, or the editor's preview) from shownStats(): the owner's numbers, or,
 * with none, the standard readouts (big status word, LOAD / SYNC / RUNTIME). Filled rows move up
 * in order; no 4th stat = the decorative SYNC; no bar = no progress row; a bar value that isn't a
 * percentage = text only, no bar. Labels show in upper case (CSS), values exactly as typed.
 */
export function fillStatsCard(card, shown) {
  const q = (name) => card.querySelector(`[data-h="${name}"]`);
  const has = shown.items.length > 0;
  card.dataset.mode = has ? 'stats' : 'default';
  q('std').hidden = has; q('stats').hidden = !has;
  q('mode').hidden = has; q('chip').hidden = !has;
  q('title').textContent = has ? shown.title : 'System status';
  if (!has) return;
  const it = shown.items;
  for (let n = 1; n <= 4; n++) {
    q(`s${n}l`).textContent = it[n - 1]?.label || '';
    q(`s${n}v`).textContent = it[n - 1]?.value || '';
  }
  q('sec2').hidden = !it[1]; q('sec3').hidden = !it[2];
  q('s4').hidden = !it[3]; q('syncAlt').hidden = !!it[3];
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
 * whole pixels, but CSS ends text in "…" for any part of a pixel too wide. (The value boxes
 * have no padding, so the box's own width is the room the text has.)
 */
function overflows(el) {
  const range = el.ownerDocument?.createRange?.();
  if (!range) return el.scrollWidth > el.clientWidth;
  range.selectNodeContents(el);
  return range.getBoundingClientRect().width > el.getBoundingClientRect().width;
}

/**
 * Long values: the big number shrinks in steps down to half size, the small ones down to 65%,
 * then CSS ends them in "…". Measured on the final values (never during the count-up), so the
 * size never jumps; run when the numbers or the window change, never every frame.
 */
export function fitStatsCard(card, finals = null) {
  if (card.querySelector('[data-h="stats"]').hidden) return;
  for (const [name, base, min] of FIT) {
    const el = card.querySelector(`[data-h="${name}"]`);
    const showing = el.textContent;
    if (finals?.has(el)) el.textContent = finals.get(el);
    el.style.fontSize = '';
    let scale = 1;
    while (overflows(el) && scale > min) {
      scale = Math.max(min, scale - 0.06);
      el.style.fontSize = `${base * scale}em`;
    }
    el.textContent = showing;
  }
}

// ------------------------------------------------------------------ text panels

/**
 * The text panels inside `stage` (index.html #hudRoot). One 250 ms timer; skipped while the page is
 * hidden; panels that aren't displayed (narrow windows, chat open) are not updated.
 * @param opts.reduced   () => boolean, Reduce motion (4 times fewer updates, no fade-in)
 * @param opts.contacts  () => number of lit radar blips
 */
export function createHudPanels(stage, { reduced, contacts }) {
  const q = (name) => stage.querySelector(`[data-h="${name}"]`);
  const shown = (el) => !!el && el.offsetWidth > 0;
  const openedAt = Date.now();
  let shownState = null, tickN = 0, lastSec = -1, tagI = 0;
  const matrix = Object.fromEntries(Object.entries(MATRIX).map(([k, m]) => [k, { ...m }]));
  const mkeys = Object.keys(matrix);

  function addLine(list, cells, max) {
    const li = document.createElement('li');
    for (const c of cells) { const s = document.createElement('span'); s.textContent = c; li.append(s); }
    if (!reduced()) li.className = 'new';
    list.append(li);
    while (list.children.length > max) list.firstChild.remove();
  }
  const stamp = () => { const s = Math.floor((Date.now() - openedAt) / 1000); return `+${pad(Math.floor(s / 60) % 100)}:${pad(s % 60)}`; };
  const addEvent = (text) => { if (shown(q('events'))) addLine(q('events'), [stamp(), text], 7); };
  function addDiag() {
    if (!shown(q('diag'))) return;
    const hex = `0x${Math.floor(Math.random() * 65536).toString(16).toUpperCase().padStart(4, '0')}`;
    const st = DIAG_STATUS[Math.floor(Math.random() * DIAG_STATUS.length)];
    addLine(q('diag'), [hex, st, Math.random() < 0.5 ? rand(0.9, 1).toFixed(3) : rand(10, 99).toFixed(2)], 6);
  }
  function stepMatrix() {
    const key = mkeys[Math.floor(Math.random() * mkeys.length)], m = matrix[key];
    const el = stage.querySelector(`[data-v="${key}"]`);
    if (!shown(el)) return;
    m.v = Math.min(m.max, Math.max(m.min, m.v + (Math.random() * 2 - 1) * m.step));
    el.textContent = m.fmt(m.v);
    const bar = stage.querySelector(`[data-b="${key}"]`);
    if (bar && m.bar) bar.style.width = `${Math.round(((m.v - m.bar[0]) / (m.bar[1] - m.bar[0])) * 100)}%`;
  }
  const set = (name, text) => { const el = q(name); if (el) el.textContent = text; };
  const card = q('card');
  let finals = null, countRaf = 0;   // the stats' typed values while they count up

  function tick() {
    if (document.hidden) return;
    tickN++;
    const now = new Date(), s = now.getSeconds();
    if (s !== lastSec) {
      lastSec = s;
      set('hhmm', `${pad(now.getHours())}:${pad(now.getMinutes())}`);   // time only, never a date
      set('ss', `:${pad(s)}`);
      const r = Math.floor((Date.now() - openedAt) / 1000);
      const runtime = `${pad(Math.floor(r / 3600))}:${pad(Math.floor(r / 60) % 60)}:${pad(r % 60)}`;
      set('runtime', runtime); set('runtime2', runtime);
    }
    const slow = reduced() ? 4 : 1;
    if (tickN % (5 * slow) === 0) stepMatrix();
    if (tickN % (11 * slow) === 0) addEvent(EVENTS[Math.floor(Math.random() * EVENTS.length)]);
    if (tickN % (3 * slow) === 0) addDiag();
    if (tickN % (8 * slow) === 0) {
      if (shown(q('azi'))) { set('azi', rand(110, 126).toFixed(1)); set('ele', rand(11, 14).toFixed(1)); }
      if (shown(q('coreV'))) { set('coreV', rand(0.96, 0.99).toFixed(2)); set('field', rand(1, 1.04).toFixed(2)); }
      set('sync2', rand(99.5, 99.9).toFixed(1));
    }
    if (tickN % 2 === 0 && shownState) { const [a, b] = LOAD[shownState] || LOAD.idle; set('load', pad(Math.round(rand(a, b)))); }
    if (tickN % 4 === 0 && shown(q('contacts'))) set('contacts', String(Math.max(1, contacts())));
    const tags = q('tags');
    if (!reduced() && tickN % 28 === 0 && shown(tags)) {
      tags.children[tagI].className = ''; tagI = (tagI + 1) % tags.children.length; tags.children[tagI].className = 'on';
    }
  }

  return {
    /** Fill the logs that are showing and still empty (at the start, or a window made wider). */
    fill() {
      if (shown(q('events')) && !q('events').children.length) for (let i = 0; i < 5; i++) addEvent(EVENTS[i * 2]);
      if (shown(q('diag')) && !q('diag').children.length) for (let i = 0; i < 6; i++) addDiag();
    },
    start() {
      this.fill();
      tick();
      setInterval(tick, 250);
    },
    /** The word, mode, chip and meter change at once; the event log gets a line. */
    setState(state, logIt = true) {
      if (state === shownState) return;
      shownState = state;
      const word = q('word');
      word.textContent = statusWord(state);
      word.dataset.s = state;
      q('meter').dataset.s = state;
      set('mode', modeLabel(state));
      q('chip').dataset.s = state;                        // with numbers on the card, the state is the small chip
      set('chipWord', statusWord(state));
      if (logIt) addEvent(stateEvent(state));
    },
    /**
     * The owner's numbers (shownStats()): when the window opens, and while he edits them. With countUp,
     * they wait at zero (and the bar empty) for startCountUp().
     */
    setStats(shown, { countUp = false } = {}) {
      cancelAnimationFrame(countRaf);                     // edited while still counting up: the new values stand
      q('fill').style.transition = '';
      fillStatsCard(card, shown);
      finals = null;
      if (!countUp || reduced() || !shown.items.length) return;
      finals = new Map();
      for (const name of VALUE_HOOKS) {
        const el = q(name), parts = countUpParts(el.textContent);
        if (parts) { finals.set(el, el.textContent); el.textContent = formatCount(parts, 0); }
      }
      const fill = q('fill');
      fill.dataset.to = fill.style.width;
      fill.style.transition = 'none'; fill.style.width = '0%';
    },
    /** The count-up: 1.2 s, then it stops. Only sets text. */
    startCountUp() {
      if (!finals) return;
      const list = [...finals].map(([el, text]) => ({ el, text, parts: countUpParts(text) }));
      const fill = q('fill');
      void fill.offsetWidth;                              // the empty bar is drawn before it fills
      fill.style.transition = ''; fill.style.width = fill.dataset.to || '0%';
      const t0 = performance.now();
      const step = (now) => {
        const u = (now - t0) / COUNT_UP_MS;
        for (const t of list) t.el.textContent = u >= 1 ? t.text : formatCount(t.parts, t.parts.target * easeOut(u));
        if (u < 1) countRaf = requestAnimationFrame(step); else finals = null;
      };
      countRaf = requestAnimationFrame(step);
    },
    /** Long values shrink to fit (after a resize). */
    fit() { fitStatsCard(card, finals); },
  };
}

// ------------------------------------------------------------------ the canvas engine

// Every number the orb uses, per look. The engine eases from one look to the next (about 0.7 s).
// The first four are Studio's "Halo" orb, unchanged: glow = the halo's strength, scan = the comets.
// Two looks are Jarvis's own, told apart by shape as well as colour:
//   offline   grey and still, the halo replaced by a ring in broken pieces (`broken`)
//   approval  amber and steady, a closed ring held by four corner brackets (`lock`)
export const LOOKS = {
  idle: { spin: 0.10, swirl: 0, jit: 0.045, size: 0.90, bright: 0.55, core: 0.35, react: 0, grid: 0.55, glow: 0.45, scan: 0, halo: 1, broken: 0, lock: 0 },
  listening: { spin: 0.05, swirl: 0, jit: 0.010, size: 0.95, bright: 0.92, core: 0.70, react: 0, grid: 0.80, glow: 0.85, scan: 0, halo: 1, broken: 0, lock: 0 },
  speaking: { spin: 0.16, swirl: 0, jit: 0.020, size: 1.00, bright: 1.00, core: 0.85, react: 1, grid: 0.90, glow: 0.70, scan: 0, halo: 1, broken: 0, lock: 0 },
  thinking: { spin: 0.55, swirl: 1, jit: 0.030, size: 0.84, bright: 0.80, core: 0.45, react: 0, grid: 0.70, glow: 0.55, scan: 1, halo: 1, broken: 0, lock: 0 },
  offline: { spin: 0, swirl: 0, jit: 0.010, size: 0.84, bright: 0.55, core: 0.05, react: 0, grid: 0.35, glow: 0, scan: 0, halo: 0, broken: 1, lock: 0 },
  approval: { spin: 0, swirl: 0, jit: 0.010, size: 0.92, bright: 0.90, core: 0.60, react: 0, grid: 0.65, glow: 0.55, scan: 0, halo: 1, broken: 0, lock: 1 },
};
const LOOK_KEYS = Object.keys(LOOKS.idle);
const copyLook = (o) => Object.fromEntries(LOOK_KEYS.map((k) => [k, o[k]]));

// The orb's colours, from the main one to the palest, then the two deep ones of the haze behind it.
const TONES = {
  cyan: { main: '79,216,255', mid: '130,227,255', light: '170,238,255', pale: '225,250,255', deep: '40,140,230', deeper: '20,80,200' },
  grey: { main: '150,166,184', mid: '176,190,204', light: '202,212,222', pale: '228,234,240', deep: '80,96,116', deeper: '40,50,70' },
  amber: { main: '255,181,71', mid: '255,200,110', light: '255,219,150', pale: '255,244,220', deep: '190,110,25', deeper: '110,55,10' },
};
export const toneFor = (look) => ({ offline: 'grey', approval: 'amber' }[look] || 'cyan');
const CY = TONES.cyan.main;
const TAU = Math.PI * 2;

const clamp01 = (a) => (a > 1 ? 1 : a < 0 ? 0 : a);
const rgba = (c, a) => `rgba(${c},${clamp01(a).toFixed(3)})`;

/**
 * Draws the orb, its halo, the grid, radar and waveform on one canvas.
 * setState(look) · setLayout({ w, h, cx, cy, R, orb, radar, wave, instant }) ·
 * draw(dt, { orb, out, inn }, reduced) · lighten() · contacts()
 */
export function HudEngine(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 1, H = 1, dpr = 1, L = null, density = 1, gridKey = '';
  let orb = null;                                          // where the orb is now; it eases towards L.orb
  const cache = document.createElement('canvas'), cctx = cache.getContext('2d');
  const P = copyLook(LOOKS.idle);
  let T = copyLook(LOOKS.idle);
  const ph = { spin: 0, sw: 0, j: 0, v: 0, scan: 0, orb: 0, radar: 0, t: 0, rot: 0 };
  const NT = 120, spec = new Float32Array(NT);
  const ripples = [];
  let prevLvl = 0, lastRipple = 0, clock = 0;
  let parts = [];
  const NW = 90, outH = new Float32Array(NW), inH = new Float32Array(NW);
  let head = 0, acc = 0, mOut = 0, mIn = 0;
  const newBlip = () => ({ a: Math.random() * TAU, d: 0.25 + Math.random() * 0.65, life: 0 });
  const blips = Array.from({ length: 5 }, newBlip);

  // Glow comes from small pre-drawn sprites, never from filters or shadowBlur.
  function sprite(px, stops) {
    const c = document.createElement('canvas'); c.width = c.height = px;
    const g = c.getContext('2d'), gr = g.createRadialGradient(px / 2, px / 2, 0, px / 2, px / 2, px / 2);
    for (const [at, colour] of stops) gr.addColorStop(at, colour);
    g.fillStyle = gr; g.fillRect(0, 0, px, px);
    return c;
  }
  const palette = Object.fromEntries(Object.entries(TONES).map(([name, c]) => [name, {
    main: c.main, light: c.light,
    dot: [
      sprite(8, [[0, `rgba(${c.pale},1)`], [0.35, `rgba(${c.mid},.8)`], [1, `rgba(${c.main},0)`]]),
      sprite(12, [[0, `rgba(${c.pale},1)`], [0.3, `rgba(${c.mid},.75)`], [1, `rgba(${c.main},0)`]]),
      sprite(24, [[0, 'rgba(255,255,255,1)'], [0.18, `rgba(${c.light},.8)`], [0.5, `rgba(${c.main},.18)`], [1, `rgba(${c.main},0)`]]),
    ],
    core: sprite(256, [[0, 'rgba(255,255,255,1)'], [0.1, `rgba(${c.pale},.95)`], [0.28, `rgba(${c.mid},.45)`], [0.6, `rgba(${c.main},.12)`], [1, `rgba(${c.main},0)`]]),
    haze: sprite(256, [[0, `rgba(${c.main},.5)`], [0.5, `rgba(${c.deep},.15)`], [1, `rgba(${c.deeper},0)`]]),
    // A soft ring of light (brightest at 83% of its radius): the halo and the speaking ripples.
    ring: sprite(512, [[0, `rgba(${c.main},0)`], [0.62, `rgba(${c.main},0)`], [0.76, `rgba(${c.main},.2)`], [0.83, `rgba(${c.light},.5)`], [0.9, `rgba(${c.main},.15)`], [1, `rgba(${c.main},0)`]]),
  }]));
  // While one colour fades into another the orb is drawn in both; `gain` is how much of this one shows.
  const weight = { cyan: 1, grey: 0, amber: 0 };
  let tone = 'cyan', ink = palette.cyan, gain = 1;
  const setAlpha = (a) => { ctx.globalAlpha = clamp01(a * gain); };

  function makeParticles(n) {
    parts = [];
    for (let i = 0; i < n; i++) {
      const th = Math.random() * TAU, cz = Math.random() * 2 - 1, sz = Math.sqrt(1 - cz * cz);
      const inner = Math.random() < 0.38;
      const r = inner ? 0.08 + 0.55 * Math.random() ** 1.3 : 0.45 + 0.55 * Math.random() ** 0.6;
      let s = Math.random(); s = s < 0.06 ? 2 : s < 0.38 ? 1 : 0;
      parts.push({ x: sz * Math.cos(th) * r, y: cz * r, z: sz * Math.sin(th) * r, r, p: Math.random() * TAU, s });
    }
  }

  function fit(w, h) {
    dpr = Math.min(2, window.devicePixelRatio || 1);       // a 4K TV is drawn at 2×, not more
    W = Math.max(1, Math.round(w * dpr)); H = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
  }

  // The grid never changes between frames, so it is drawn once per resize and copied in. Its lines
  // sit half a cell off the orb's centre (so none runs through it like a crosshair), and it is
  // clear right round the orb.
  function buildCache() {
    cache.width = W; cache.height = H;
    const c = cctx, cx = L.cx * dpr, cy = L.cy * dpr, R = L.R * dpr;
    const cell = R * 0.26, k = 3 * dpr;
    const gx0 = ((cx + cell / 2) % cell) - cell, gy0 = ((cy + cell / 2) % cell) - cell;
    c.clearRect(0, 0, W, H);
    if (cell < 2) return;                                    // window too small to draw a grid
    c.strokeStyle = `rgba(${CY},.16)`; c.lineWidth = Math.max(1, dpr * 0.8);
    c.beginPath();
    for (let x = gx0; x <= W; x += cell) { c.moveTo(Math.round(x) + 0.5, 0); c.lineTo(Math.round(x) + 0.5, H); }
    for (let y = gy0; y <= H; y += cell) { c.moveTo(0, Math.round(y) + 0.5); c.lineTo(W, Math.round(y) + 0.5); }
    c.stroke();
    c.strokeStyle = `rgba(${CY},.5)`; c.beginPath();
    let ix = 0;
    for (let x = gx0; x <= W; x += cell, ix++) {
      let iy = 0;
      for (let y = gy0; y <= H; y += cell, iy++) {
        if (ix % 2 === 0 && iy % 2 === 0) { c.moveTo(x - k, y); c.lineTo(x + k, y); c.moveTo(x, y - k); c.lineTo(x, y + k); }
      }
    }
    c.stroke();
    c.globalCompositeOperation = 'destination-in';           // clear inside 1.1 R, full at about 1.8 R, gone by 3.8 R
    const g = c.createRadialGradient(cx, cy, R * 1.1, cx, cy, R * 3.8);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.25, 'rgba(0,0,0,1)'); g.addColorStop(0.55, 'rgba(0,0,0,.5)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'source-over';
  }

  function stroke(a, w) { ctx.strokeStyle = `rgba(${CY},${(a > 1 ? 1 : a < 0 ? 0 : a).toFixed(3)})`; ctx.lineWidth = w; }
  function circle(cx, cy, r) { ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.stroke(); }

  // ---- the halo

  function softRing(cx, cy, r, a) {
    if (a < 0.005) return;
    const s = r / 0.83; setAlpha(a);
    ctx.drawImage(ink.ring, cx - s, cy - s, s * 2, s * 2);
    ctx.globalAlpha = 1;
  }
  /** A smooth closed curve through points [x0, y0, x1, y1, ...]. */
  function loopPath(pts) {
    const n = pts.length / 2;
    ctx.beginPath();
    ctx.moveTo((pts[2 * n - 2] + pts[0]) / 2, (pts[2 * n - 1] + pts[1]) / 2);
    for (let i = 0; i < n; i++) {
      const j = ((i + 1) % n) * 2;
      ctx.quadraticCurveTo(pts[2 * i], pts[2 * i + 1], (pts[2 * i] + pts[j]) / 2, (pts[2 * i + 1] + pts[j + 1]) / 2);
    }
    ctx.closePath();
  }
  /** Two passes, no shadowBlur: a wide faint glow, then a thin bright line. */
  function glowStroke(col, a, w) {
    if (a < 0.01) return;
    ctx.globalAlpha = 1; ctx.lineJoin = 'round';
    ctx.strokeStyle = rgba(ink.main, a * gain * 0.18); ctx.lineWidth = w * 5; ctx.stroke();
    ctx.strokeStyle = rgba(col, a * gain); ctx.lineWidth = w; ctx.stroke();
  }
  /** A closed ribbon whose radius follows the voice spectrum (the numbers that drove the old tick ring). */
  function ribbon(cx, cy, R, r0, shift, amp, a, col) {
    const pts = [];
    for (let i = 0; i < NT; i += 2) {
      const th = (i / NT) * TAU - Math.PI / 2 + ph.rot, r = r0 + spec[(i + shift) % NT] * R * amp;
      pts.push(cx + Math.cos(th) * r, cy + Math.sin(th) * r);
    }
    loopPath(pts); glowStroke(col, a, 1.8 * dpr);
  }
  /** A comet: a bright head on a circle with a fading tail behind it (processing). */
  function comet(cx, cy, R, r, head, dir, a, w) {
    const n = 22, step = 0.045 * dir;
    ctx.globalAlpha = 1; ctx.lineCap = 'butt';
    for (let i = 0; i < n; i++) {
      const a0 = head - i * step, a1 = a0 - step;
      ctx.strokeStyle = rgba(ink.main, a * gain * (1 - i / n) ** 1.6); ctx.lineWidth = w * (1 - (i / n) * 0.6);
      ctx.beginPath(); ctx.arc(cx, cy, r, Math.min(a0, a1), Math.max(a0, a1)); ctx.stroke();
    }
    const hs = R * 0.16;
    setAlpha(a);
    ctx.drawImage(ink.dot[2], cx + Math.cos(head) * r - hs / 2, cy + Math.sin(head) * r - hs / 2, hs, hs);
    ctx.globalAlpha = 1;
  }

  /**
   * The soft halo round the dots, gently breathing (brighter when listening); the voice ribbon and
   * soft rings on loud syllables when speaking; two comets circling when processing. Nothing goes
   * beyond about 1.6 R. Reduce motion: no breathing or ripples, a flat ribbon that only brightens,
   * comets standing still. Offline has no halo but a broken ring; approval adds a ring and brackets.
   */
  function drawHalo(cx, cy, R, lvl, reduced) {
    const react = reduced ? 0 : P.react;
    const breathe = 1 + (reduced ? 0 : 0.02 * Math.sin(ph.t * 0.9));
    softRing(cx, cy, R * (1.24 + 0.07 * lvl * react) * breathe, P.halo * (0.3 + 0.6 * P.glow + 0.3 * lvl * P.react));
    for (const u of ripples) softRing(cx, cy, R * (1.24 + u * 0.8), (1 - u) * (1 - u) * 0.7 * P.react);
    if (P.react > 0.02) {                                   // the voice ribbon, two layers for depth
      const a = P.react * (0.15 + 0.7 * Math.min(1, lvl * 1.4));
      ribbon(cx, cy, R, R * 1.2, 0, 0.3, a, '190,242,255');
      ribbon(cx, cy, R, R * 1.15, NT / 4, 0.22, a * 0.5, ink.main);
    }
    if (P.scan > 0.02) {                                    // two comets circling, opposite ways
      comet(cx, cy, R, R * 1.34, reduced ? -Math.PI / 2 : ph.scan, 1, 0.9 * P.scan, 3 * dpr);
      comet(cx, cy, R, R * 1.17, reduced ? Math.PI / 2 : 2 - ph.scan * 0.7, -1, 0.5 * P.scan, 2 * dpr);
    }
    if (P.broken > 0.02) drawBroken(cx, cy, R);
    if (P.lock > 0.02) drawLock(cx, cy, R);
  }

  /** Offline or a problem: the ring in six separate pieces, standing still. */
  function drawBroken(cx, cy, R) {
    for (let i = 0; i < 6; i++) {
      const from = (i / 6) * TAU - Math.PI / 2 + 0.2;
      ctx.beginPath(); ctx.arc(cx, cy, R * 1.24, from, from + TAU / 6 - 0.4);
      glowStroke(ink.light, 0.75 * P.broken, 2 * dpr);
    }
  }

  /** Waiting for his yes: one closed ring, held by four corner brackets, standing still. */
  function drawLock(cx, cy, R) {
    ctx.beginPath(); ctx.arc(cx, cy, R * 1.24, 0, TAU);
    glowStroke(ink.light, 0.8 * P.lock, 2 * dpr);
    const d = R * 1.4, arm = R * 0.34;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.beginPath();
      ctx.moveTo(cx + sx * (d - arm), cy + sy * d); ctx.lineTo(cx + sx * d, cy + sy * d); ctx.lineTo(cx + sx * d, cy + sy * (d - arm));
      glowStroke(ink.light, 0.9 * P.lock, 2.4 * dpr);
    }
  }

  function drawOrb(cx, cy, R, lvl, reduced) {
    const react = reduced ? 0 : P.react;                     // reduced motion: brightness only, no size change
    const hz = R * (2.5 + 0.4 * lvl * react);
    setAlpha(0.16 + 0.14 * P.core + 0.25 * lvl * P.react);
    ctx.drawImage(ink.haze, cx - hz, cy - hz, hz * 2, hz * 2);
    const sc = R * P.size * (1 + 0.12 * lvl * react);
    const cs = Math.cos(ph.spin), sn = Math.sin(ph.spin), ct = Math.cos(0.38), st = Math.sin(0.38);
    const swirl = P.swirl > 0.02, sizes = [2.4 * dpr, 3.6 * dpr, 7 * dpr];
    for (const p of parts) {
      const f = 1 + P.jit * Math.sin(p.p + ph.j * 1.9 + p.r * 4) + react * lvl * 0.32 * (0.35 + p.r) * (0.5 + 0.5 * Math.sin(p.p * 2 + ph.v * 1.4));
      const x = p.x * f, y = p.y * f, z = p.z * f;
      let c = cs, s = sn;
      if (swirl) { const e = ph.sw * (1.35 - p.r) * P.swirl, ce = Math.cos(e), se = Math.sin(e); c = cs * ce - sn * se; s = sn * ce + cs * se; }
      const x1 = x * c + z * s, z1 = -x * s + z * c;
      const y1 = y * ct - z1 * st, z2 = y * st + z1 * ct;
      const depth = 0.5 + (0.5 * z2) / Math.max(0.2, p.r * f);
      const a = P.bright * (0.22 + 0.78 * depth) * (p.s === 2 ? 0.9 : 0.7);
      if (a < 0.03) continue;
      const sz = sizes[p.s] * (0.7 + 0.5 * depth);
      setAlpha(a);
      ctx.drawImage(ink.dot[p.s], cx + x1 * sc - sz / 2, cy + y1 * sc - sz / 2, sz, sz);
    }
    const think = 1 - 0.25 * P.swirl * (0.5 + 0.5 * Math.sin(ph.orb * 2.5));
    const cr = R * (0.5 + 0.35 * P.core + 0.45 * lvl * react);
    setAlpha((0.45 + 0.4 * P.core + (reduced ? 0.55 : 0.25) * lvl * P.react) * think);
    ctx.drawImage(ink.core, cx - cr, cy - cr, cr * 2, cr * 2);
    if (P.react > 0.05 && lvl > 0.02) {                      // a second flare that follows the voice
      const fr = R * (0.22 + (reduced ? 0.15 : 0.3 * lvl));
      setAlpha(lvl * P.react * 0.9); ctx.drawImage(ink.core, cx - fr, cy - fr, fr * 2, fr * 2);
    }
    ctx.globalAlpha = 1;
  }

  function drawRadar(dt, reduced) {
    const b = L.radar, cx = (b.x + b.w / 2) * dpr, cy = (b.y + b.h / 2) * dpr, r = (Math.min(b.w, b.h) / 2) * dpr - dpr, px = Math.max(1, dpr);
    if (r < 4) return;
    ctx.globalAlpha = 1;
    stroke(0.45, px); circle(cx, cy, r);
    stroke(0.2, px); circle(cx, cy, r * 0.66); circle(cx, cy, r * 0.33);
    ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
    stroke(0.5, px); ctx.beginPath();
    for (let i = 0; i < 36; i++) {
      const a = i * 0.1745, l = i % 9 === 0 ? r * 0.1 : r * 0.05;
      ctx.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.lineTo(cx + Math.cos(a) * (r - l), cy + Math.sin(a) * (r - l));
    }
    ctx.stroke();
    const sw = reduced ? -0.8 : ph.radar % TAU, n = 16;
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = `rgba(${CY},${(0.22 * (1 - i / n)).toFixed(3)})`;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, r, sw - (i + 1) * 0.06, sw - i * 0.06); ctx.closePath(); ctx.fill();
    }
    stroke(0.9, px * 1.4); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(sw) * r, cy + Math.sin(sw) * r); ctx.stroke();
    for (let i = 0; i < blips.length; i++) {
      const bp = blips[i];
      if (!reduced) {
        const diff = (((sw - bp.a) % TAU) + TAU) % TAU;
        if (diff < 0.12 && bp.life < 0.5) bp.life = 1;
        bp.life = Math.max(0, bp.life - dt * 0.32);
        if (bp.life === 0 && Math.random() < 0.002) { blips[i] = newBlip(); continue; }
      } else bp.life = 0.6;
      if (bp.life <= 0) continue;
      const bx = cx + Math.cos(bp.a) * bp.d * r, by = cy + Math.sin(bp.a) * bp.d * r, bs = 9 * dpr;
      ctx.globalAlpha = bp.life; ctx.drawImage(palette.cyan.dot[2], bx - bs / 2, by - bs / 2, bs, bs);
    }
    ctx.globalAlpha = 1;
  }

  // Waveform: OUT = Jarvis's voice (playback level), IN = the microphone level. Newest on the right.
  function drawWave(dt, out, inn, reduced) {
    const b = L.wave;
    acc += dt;
    while (acc >= 1 / 40) {                                  // 40 bars a second
      acc -= 1 / 40;
      outH[head] = (out + 0.025) * (0.55 + 0.45 * Math.random());
      inH[head] = (inn + 0.025) * (0.55 + 0.45 * Math.random());
      head = (head + 1) % NW;
    }
    mOut += (out - mOut) * 0.25; mIn += (inn - mIn) * 0.25;
    if (!b || b.w < 4) return;
    const x0 = b.x * dpr, y0 = b.y * dpr, w = b.w * dpr, lane = (b.h * dpr) / 2;
    ctx.globalAlpha = 1;
    stroke(0.14, Math.max(1, dpr)); ctx.beginPath();
    ctx.moveTo(x0, y0 + lane * 0.5); ctx.lineTo(x0 + w, y0 + lane * 0.5); ctx.moveTo(x0, y0 + lane * 1.5); ctx.lineTo(x0 + w, y0 + lane * 1.5); ctx.stroke();
    if (reduced) {                                           // calmer: two level bars, no scrolling
      ctx.fillStyle = `rgba(${CY},.9)`; ctx.fillRect(x0, y0 + lane * 0.5 - 2 * dpr, w * Math.min(1, mOut), 4 * dpr);
      ctx.fillStyle = 'rgba(205,242,255,.75)'; ctx.fillRect(x0, y0 + lane * 1.5 - 2 * dpr, w * Math.min(1, mIn), 4 * dpr);
      return;
    }
    const bw = w / NW;
    for (let ch = 0; ch < 2; ch++) {
      const hist = ch ? inH : outH, mid = y0 + lane * (ch ? 1.5 : 0.5);
      ctx.fillStyle = ch ? 'rgba(205,242,255,.7)' : `rgba(${CY},.9)`;
      ctx.beginPath();
      for (let i = 0; i < NW; i++) {
        const amp = Math.max(dpr * 0.6, Math.min(1, hist[(head + i) % NW]) * lane * 0.44);
        ctx.rect(x0 + i * bw, mid - amp, Math.max(1, bw * 0.55), amp * 2);
      }
      ctx.fill();
    }
  }

  /**
   * @param orb  Jarvis's voice as the orb shows it (a soft made-up movement while his voice is muted)
   * @param out  Jarvis's voice on the OUT trace   @param inn  the microphone on the IN trace
   */
  function draw(dt, { orb: lvl, out, inn }, reduced) {
    if (!L) return;
    const m = reduced ? 0 : 1, k = reduced ? 1 : 1 - Math.exp(-dt * 3);
    for (const key of LOOK_KEYS) P[key] += (T[key] - P[key]) * k;
    for (const name of Object.keys(weight)) weight[name] += ((name === tone ? 1 : 0) - weight[name]) * k;
    const glide = reduced ? 1 : 1 - Math.exp(-dt * 6);       // the orb moves aside for a card, smoothly
    for (const key of ['cx', 'cy', 'R']) orb[key] += (L.orb[key] - orb[key]) * glide;
    clock += dt;
    ph.spin += dt * P.spin * m; ph.sw += dt * P.swirl * m * 1.6; ph.j += dt * m; ph.v += dt * 3 * m;
    ph.scan += dt * 2.4 * m; ph.orb += dt * 1.3 * m; ph.radar += dt * 1.57 * m;
    ph.t += dt * m; ph.rot += dt * 0.03 * m;                 // the halo's breathing and the ribbon's slow turn
    for (let i = 0; i < NT; i++) {
      const j = Math.min(i, NT - i);
      const shape = 0.3 + 0.7 * Math.abs(Math.sin(j * 0.41 + ph.v * 0.7) * Math.sin(j * 0.13 - ph.v * 0.45 + 1.3));
      const tg = reduced ? 0 : lvl * shape;
      spec[i] += (tg - spec[i]) * (1 - Math.exp(-dt * (tg > spec[i] ? 26 : 8)));
    }
    // Ripples on loud syllables: at most 5 a second, each fading over 1.2 s.
    if (!reduced && P.react > 0.5 && lvl > 0.5 && prevLvl <= 0.5 && clock - lastRipple > 0.2) { ripples.push(0); lastRipple = clock; }
    prevLvl = lvl;
    for (let i = ripples.length - 1; i >= 0; i--) { ripples[i] += dt / 1.2; if (ripples[i] >= 1) ripples.splice(i, 1); }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = Math.min(1, P.grid); ctx.drawImage(cache, 0, 0); ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'lighter';
    const cx = orb.cx * dpr, cy = orb.cy * dpr, R = orb.R * dpr;
    for (const name of Object.keys(weight)) {
      if (weight[name] < 0.02 || R < 4 * dpr) continue;      // no room for it behind the cards right now
      ink = palette[name]; gain = weight[name];
      drawHalo(cx, cy, R, lvl, reduced);
      drawOrb(cx, cy, R, lvl, reduced);
    }
    if (L.radar) drawRadar(dt, reduced);
    drawWave(dt, out, inn, reduced);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }

  return {
    /** The look to ease towards (with Reduce motion, draw() switches at once). */
    setState(look) { T = copyLook(LOOKS[look] || LOOKS.idle); tone = toneFor(look); },
    /** cx, cy, R: the layout's own orb, which the grid is drawn round. orb: where it must sit right now. */
    setLayout(l) {
      L = l; fit(l.w, l.h);
      if (!orb || l.instant) orb = { ...l.orb };
      const key = [W, H, l.cx, l.cy, l.R].join();
      if (key === gridKey) return;
      gridKey = key;
      const n = Math.round(Math.max(600, Math.min(1500, l.R * 9)) * density);
      if (Math.abs(n - parts.length) > 50) makeParticles(n);   // keep the particles on small changes
      buildCache();
    },
    /** Frames are taking too long: 30% fewer particles, same look. */
    lighten() { density = Math.max(0.4, density * 0.7); makeParticles(Math.round(parts.length * 0.7)); },
    contacts: () => blips.filter((b) => b.life > 0.05).length,
    draw,
  };
}
