// Jarvis's orb and the small waveform under it, on one canvas inside the Jarvis panel
// (js/stage.js sizes it). The orb follows Jarvis's state and real voice; the waveform is real too:
// OUT = Jarvis, IN = the microphone.
//
// Performance (audio first): no CSS filters, no canvas shadowBlur (glow comes from sprites drawn once).

/** The orb's look: offline, "something went wrong" and paused share one, as their words tell them apart. */
export const lookFor = (state) => (state === 'problem' || state === 'paused' ? 'offline' : LOOKS[state] ? state : 'idle');

// ------------------------------------------------------------------ the canvas engine

// Every number the orb uses, per look. The engine eases from one look to the next (about 0.7 s).
// The first four are Studio's "Halo" orb, unchanged: glow = the halo's strength, scan = the comets.
// Two looks are Jarvis's own, told apart by shape as well as colour:
//   offline   grey and still, the halo replaced by a ring in broken pieces (`broken`)
//   approval  amber and steady, a closed ring held by four corner brackets (`lock`)
export const LOOKS = {
  idle: { spin: 0.10, swirl: 0, jit: 0.045, size: 0.90, bright: 0.55, core: 0.35, react: 0, glow: 0.45, scan: 0, halo: 1, broken: 0, lock: 0 },
  listening: { spin: 0.05, swirl: 0, jit: 0.010, size: 0.95, bright: 0.92, core: 0.70, react: 0, glow: 0.85, scan: 0, halo: 1, broken: 0, lock: 0 },
  speaking: { spin: 0.16, swirl: 0, jit: 0.020, size: 1.00, bright: 1.00, core: 0.85, react: 1, glow: 0.70, scan: 0, halo: 1, broken: 0, lock: 0 },
  thinking: { spin: 0.55, swirl: 1, jit: 0.030, size: 0.84, bright: 0.80, core: 0.45, react: 0, glow: 0.55, scan: 1, halo: 1, broken: 0, lock: 0 },
  offline: { spin: 0, swirl: 0, jit: 0.010, size: 0.84, bright: 0.55, core: 0.05, react: 0, glow: 0, scan: 0, halo: 0, broken: 1, lock: 0 },
  approval: { spin: 0, swirl: 0, jit: 0.010, size: 0.92, bright: 0.90, core: 0.60, react: 0, glow: 0.55, scan: 0, halo: 1, broken: 0, lock: 1 },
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
 * Draws the orb, its halo and the waveform on one canvas.
 * setState(look) · setLayout({ w, h, cx, cy, R, reach, wave }) · draw(dt, { orb, out, inn }, reduced) · lighten()
 * `reach`: how far from the orb's centre anything may be drawn, so no glow ends at a hard edge.
 */
export function HudEngine(canvas) {
  const ctx = canvas.getContext('2d');
  let W = 1, H = 1, dpr = 1, L = null, density = 1;
  const P = copyLook(LOOKS.idle);
  let T = copyLook(LOOKS.idle);
  const ph = { spin: 0, sw: 0, j: 0, v: 0, scan: 0, orb: 0, t: 0, rot: 0 };
  const NT = 120, spec = new Float32Array(NT);
  const ripples = [];
  let prevLvl = 0, lastRipple = 0, clock = 0;
  let parts = [];
  const NW = 90, outH = new Float32Array(NW), inH = new Float32Array(NW);
  let head = 0, acc = 0;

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

  function stroke(a, w) { ctx.strokeStyle = `rgba(${CY},${(a > 1 ? 1 : a < 0 ? 0 : a).toFixed(3)})`; ctx.lineWidth = w; }

  // ---- the halo

  function softRing(cx, cy, r, a) {
    if (a < 0.005) return;
    const s = Math.min(r / 0.83, L.reach * dpr); setAlpha(a);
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
    const hz = Math.min(R * (2.5 + 0.4 * lvl * react), L.reach * dpr);
    setAlpha(0.16 + 0.14 * P.core + 0.25 * lvl * P.react);
    ctx.drawImage(ink.haze, cx - hz, cy - hz, hz * 2, hz * 2);
    const sc = R * P.size * (1 + 0.12 * lvl * react);
    const cs = Math.cos(ph.spin), sn = Math.sin(ph.spin), ct = Math.cos(0.38), st = Math.sin(0.38);
    const swirl = P.swirl > 0.02, small = Math.max(0.4, Math.min(1, R / (90 * dpr))), sizes = [2.4 * dpr * small, 3.6 * dpr * small, 7 * dpr * small];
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

  // Waveform: Jarvis's voice and the microphone, newest in the middle and spreading outwards. In
  // silence it rests as a still, small swell (no pretend movement).
  function drawWave(dt, out, inn, reduced) {
    const b = L.wave;
    acc += dt;
    while (acc >= 1 / 40) {                                  // 40 bars a second
      acc -= 1 / 40;
      outH[head] = out * (0.55 + 0.45 * Math.random());
      inH[head] = inn * (0.55 + 0.45 * Math.random());
      head = (head + 1) % NW;
    }
    if (!b || b.w < 4) return;
    const x0 = b.x * dpr, mid = (b.y + b.h / 2) * dpr, w = b.w * dpr, tall = (b.h * dpr) / 2;
    const half = Math.floor(NW / 2), bw = w / 2 / half;
    ctx.globalAlpha = 1;
    ctx.fillStyle = inn > out ? 'rgba(205,242,255,.85)' : `rgba(${CY},.85)`;
    ctx.beginPath();
    for (let k = 0; k < half; k++) {
      const i = (head - 1 - (reduced ? 0 : k) + NW * 2) % NW;
      const taper = 1 - (k / half) ** 2;
      const rest = 0.5 * Math.exp(-((k / 7) ** 2)) * (0.45 + 0.55 * Math.abs(Math.cos(k * 1.9)));
      const amp = Math.max(dpr * 0.7, Math.min(1, Math.max(rest, Math.max(outH[i], inH[i]) * 1.2)) * tall * taper);
      for (const side of k ? [-1, 1] : [1]) ctx.rect(x0 + w / 2 + side * k * bw - bw * 0.25, mid - amp, Math.max(1, bw * 0.5), amp * 2);
    }
    ctx.fill();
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
    clock += dt;
    ph.spin += dt * P.spin * m; ph.sw += dt * P.swirl * m * 1.6; ph.j += dt * m; ph.v += dt * 3 * m;
    ph.scan += dt * 2.4 * m; ph.orb += dt * 1.3 * m;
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
    ctx.globalCompositeOperation = 'lighter';
    const cx = L.cx * dpr, cy = L.cy * dpr, R = L.R * dpr;
    for (const name of Object.keys(weight)) {
      if (weight[name] < 0.02 || R < 4 * dpr) continue;      // no room for it
      ink = palette[name]; gain = weight[name];
      drawHalo(cx, cy, R, lvl, reduced);
      drawOrb(cx, cy, R, lvl, reduced);
    }
    drawWave(dt, out, inn, reduced);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }

  return {
    /** The look to ease towards (with Reduce motion, draw() switches at once). */
    setState(look) { T = copyLook(LOOKS[look] || LOOKS.idle); tone = toneFor(look); },
    setLayout(l) {
      L = l; fit(l.w, l.h);
      // Fewer dots for the small orb in the collapsed rail.
      const n = Math.round(Math.max(Math.min(600, l.R * 14), Math.min(1500, l.R * 11)) * density);
      if (n && Math.abs(n - parts.length) > 50) makeParticles(n);
    },
    /** Frames are taking too long: 30% fewer particles, same look. */
    lighten() { density = Math.max(0.4, density * 0.7); makeParticles(Math.round(parts.length * 0.7)); },
    draw,
  };
}
