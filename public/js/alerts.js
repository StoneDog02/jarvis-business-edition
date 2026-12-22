// Alert cards on the page (Step 4a, docs/wireframes/alerts.html): reminders, meeting heads-ups,
// the morning brief and "While you were away". The server decides what is due and words every card
// (server/alerts.js); this file asks it every few seconds, shows the cards under the top bar, plays a
// soft chime, has Jarvis say the line at the next quiet moment, and shows a browser notification
// when the Jarvis tab isn't in front.
//
// Notification permission is only ever asked for from a click: in Settings, or the one-time line
// on an alert card.

import { assistantName } from './identity.js';
import { alertPlan, headingText, foldedText, foldSummary, briefLine, NOTIFY_HELP } from './alert-notes.js';

export const POLL_MS = 5000;
const SNOOZED_SHOWN_MS = 2000;           // "Snoozed until 16:10" stays this long (alerts.html 4)
const ASKED_KEY = 'jarvis.notifyAsked';  // the one-time line on a card was answered (kept in Chrome)

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', (e) => { if (e.detail > 0) b.blur(); onClick(e); });
  return b;
}

// ---------------------------------------------------------------- the chime (no sound file)
let audio = null;
function audioContext() {
  if (!audio && window.AudioContext) audio = new AudioContext();
  return audio;
}
// Chrome only lets a page make sound after a click or key press: get ready on the first one.
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => { audioContext()?.resume?.().catch(() => {}); }, { capture: true });
/** Two soft notes, about half a second. */
export function chime() {
  const ctx = audioContext();
  if (!ctx) return;
  ctx.resume?.().catch(() => {});
  const t0 = ctx.currentTime + 0.02;
  [[659.25, 0], [880, 0.18]].forEach(([f, d]) => {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0, t0 + d);
    g.gain.linearRampToValueAtTime(0.12, t0 + d + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.6);
    o.connect(g).connect(ctx.destination);
    o.start(t0 + d); o.stop(t0 + d + 0.65);
  });
}

const permission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
/** Ask for notifications (only ever from a click). Resolves with the new permission. */
export async function askNotifications() {
  if (typeof Notification === 'undefined') return 'unsupported';
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

/**
 * @param box         where the cards go (inside #notices, so the stage makes room for them)
 * @param api         alertsApi (api.js)
 * @param controller  () => the conversation controller (announce, sayAside)
 * @param settings    { muted, get, set } (chat-mode.js: Chrome's storage, jarvis.* keys only)
 * @param ui          the screen (toast, banner, layout via stage)
 * @param stage       { layout }
 */
export function createAlertCards({ notices, api, controller, settings, ui, stage, onSpend = () => {}, openSettings = () => {} }) {
  const box = el('div', 'alerts');
  box.setAttribute('aria-live', 'polite');
  let views = [];               // from the latest ask, newest first
  let away = null;
  let picked = null;            // an older alert he brought to the top with Show
  let shownSig = '';
  let unfolded = false;         // the alerts under the top one are listed (folded to one row otherwise)
  const local = new Map();      // key -> a short local state ({ line } after Snooze), until it fades
  let googleShown = null;
  let busy = false;

  /** The alert on top, for spoken answers ("done", "snooze", "yes" to the brief). */
  function topKey() {
    const v = ordered()[0];
    return v && v.kind !== 'away' && !local.has(v.key) ? v.key : null;
  }
  function ordered() {
    const list = [...views];
    if (picked) { const i = list.findIndex((v) => v.key === picked); if (i > 0) list.unshift(...list.splice(i, 1)); }
    return away ? [...list, away] : list;
  }

  // ---------------------------------------------------------------- drawing
  function draw() {
    const list = ordered();
    const sig = JSON.stringify([list, [...local], unfolded]);
    if (sig === shownSig) return;
    shownSig = sig;
    box.textContent = '';
    if (!list.length) { box.remove(); stage.layout(); return; }
    const [top, ...rest] = list;
    box.appendChild(card(top));
    if (!rest.length) unfolded = false;
    else {
      const older = el('div', 'alfold');
      const toggle = button(foldSummary(rest), 'alsum', (e) => {
        unfolded = !unfolded;
        draw();
        // Redrawn: a keyboard user stays on the row. After a mouse click nothing is focused, so Space talks.
        if (e.detail === 0) box.querySelector('.alsum')?.focus({ preventScroll: true });
      });
      toggle.setAttribute('aria-expanded', String(unfolded));
      older.appendChild(toggle);
      for (const v of unfolded ? rest : []) {
        if (v.kind === 'away' || banner(v)) { older.appendChild(card(v)); continue; }
        const row = el('div', 'alrow small');
        row.append(el('span', 'grow', local.get(v.key)?.line || foldedText(v)));
        if (!local.has(v.key)) row.appendChild(button('Show', 'btn xs', () => { picked = v.key; unfolded = false; draw(); }));
        older.appendChild(row);
      }
      box.appendChild(older);
    }
    if (box.parentNode !== notices) notices.prepend(box);
    stage.layout();
  }

  /** A brief that is only being offered takes one row, wherever it is in the list. */
  const banner = (v) => v.kind === 'brief' && !v.brief && !local.has(v.key);

  function card(v) {
    if (banner(v)) {
      const b = el('div', 'notice alert k-brief briefbar');
      b.dataset.key = v.key;
      b.setAttribute('role', 'group');
      b.setAttribute('aria-label', v.heading);
      b.appendChild(el('span', 'grow', briefLine(v)));
      for (const [label, action, primary] of v.buttons || []) b.appendChild(button(label, primary ? 'btn xs primary' : 'btn xs', () => press(v, action)));
      return b;
    }
    const c = el('div', `notice ticks alert k-${v.kind}${v.quiet ? ' quiet' : ''}`);
    c.dataset.key = v.key;
    c.setAttribute('role', 'group');
    c.setAttribute('aria-label', v.heading);
    const snoozed = local.get(v.key);
    c.appendChild(el('div', 'alhd mono', headingText(v)));
    if (snoozed) {
      c.classList.add('snoozed');
      c.appendChild(el('div', 'small', snoozed.line));
      if (v.title) c.appendChild(el('div', 'dim', v.title));
      return c;
    }
    if (v.title) c.appendChild(el('h3', 'altitle', v.title));
    for (const l of v.lines || []) c.appendChild(el('div', 'alline', l));
    if (v.kind === 'away') c.appendChild(awayRows(v));
    if (v.kind === 'brief' && v.brief) c.appendChild(briefBody(v));
    const row = el('div', 'btns');
    for (const [label, action, primary] of v.buttons || []) row.appendChild(button(label, primary ? 'btn primary' : 'btn', () => press(v, action)));
    c.appendChild(row);
    const ask = notifyAsk();
    if (ask && v.kind !== 'away') c.appendChild(ask);
    return c;
  }

  function awayRows(v) {
    const list = el('div', 'alaway');
    for (const r of v.rows) {
      const row = el('div', 'alrow');
      row.append(el('span', 'num', r.time), el('span', 'grow', r.text));
      if (r.tag) row.appendChild(el('span', 'tag', r.tag));
      if (r.snooze) {   // a reminder
        row.appendChild(button('Done', 'btn xs', () => act(r.key, 'complete')));
        row.appendChild(button('Snooze 10 min', 'btn xs', () => act(r.key, 'snooze')));
        row.appendChild(button('Dismiss', 'btn xs', () => act(r.key, 'dismiss')));
      }
      list.appendChild(row);
    }
    return list;
  }

  /** The brief on screen (alerts.html 8, 9): the lists from code; the spoken version underneath. */
  function briefBody(v) {
    const wrap = el('div', 'albrief');
    if (v.brief.quiet) wrap.appendChild(el('p', '', v.brief.quiet));
    for (const s of v.brief.sections || []) {
      wrap.appendChild(el('div', 'alsec mono', s.title));
      if (s.note) {
        wrap.appendChild(el('div', 'small', s.note));
        if (s.signIn) wrap.appendChild(button('Sign in to Google', 'btn xs', () => ui.banner('google-login')));
      }
      if (!s.note && !s.rows.length) wrap.appendChild(el('div', 'small dim', s.empty));
      for (const r of s.rows) {
        const row = el('div', 'alrow');
        row.append(el('span', 'num', r.time), el('span', 'grow', r.text));
        if (r.note) row.appendChild(el('span', 'dim', ` · ${r.note}`));
        wrap.appendChild(row);
      }
    }
    if (v.spoken) wrap.appendChild(el('p', 'small dim alspoken', `Spoken version: “${v.spoken}”`));
    return wrap;
  }

  /** The one-time line asking to turn notifications on (only from his click). */
  function notifyAsk() {
    if (permission() !== 'default' || settings.get(ASKED_KEY, '') === '1') return null;
    const line = el('div', 'alask small');
    line.append(el('span', 'grow', 'Get alerts when this tab isn’t in front?'));
    line.appendChild(button('Turn on notifications', 'btn xs', async () => {
      settings.set('jarvis.notifyAsked', '1');
      const p = await askNotifications();
      if (p !== 'granted') ui.toast(`Notifications: Not allowed. ${NOTIFY_HELP}`);
      shownSig = ''; draw();
    }));
    line.appendChild(button('Not now', 'btn xs', () => { settings.set('jarvis.notifyAsked', '1'); shownSig = ''; draw(); }));
    return line;
  }

  // ---------------------------------------------------------------- buttons
  async function press(v, action) {
    // The 80% card's "Change limit" (Step 4b): Settings opens with the limit box; the card stays.
    if (action === 'settings') { openSettings(); return; }
    if (action === 'join' && v.link) window.open(v.link, '_blank', 'noopener,noreferrer');   // then dismissed
    if (action === 'play' || action === 'show') {
      const out = await api.brief(action);
      if (out.error) { ui.toast('I couldn’t open the brief just now. Try again in a moment.'); return; }
      // Heard: its words go in the transcript and it leaves Home. Muted or "show": it stays to be read.
      if (action === 'play' && out.say && !settings.muted && controller()) {
        const line = ui.jarvisBegin();
        line.append(out.say);
        line.done();
        controller().sayAside(out.say);
        await act(v.key, 'dismiss');
        return;
      }
      replace(out.view);
      if (action === 'play' && out.say && settings.muted) ui.toast('Voice is muted, so the brief is on screen.');
      return;
    }
    await act(v.key, action);
  }

  async function act(key, action) {
    const out = await api.act(key, action);
    if (out.error && out.error !== 'service') { ui.toast(`${assistantName()} didn’t answer. Try again in a moment.`); return; }
    applied(out);
    void refresh();
  }

  /** The server's answer to a click or a spoken answer: the card goes, or shrinks to "Snoozed until…". */
  function applied(out) {
    if (!out || !out.key) return;
    if (out.state === 'snoozed') {
      local.set(out.key, { line: out.line });
      draw();
      setTimeout(() => { local.delete(out.key); views = views.filter((x) => x.key !== out.key); shownSig = ''; draw(); }, SNOOZED_SHOWN_MS);
      return;
    }
    views = views.filter((x) => x.key !== out.key);
    if (out.key === 'away') away = null;
    if (away) away = { ...away, rows: away.rows.filter((r) => r.key !== out.key) };
    if (away && !away.rows.length) away = null;
    draw();
  }

  function replace(view) {
    if (!view) return;
    views = [view, ...views.filter((x) => x.key !== view.key)];
    picked = view.key;
    shownSig = '';
    draw();
  }

  // ---------------------------------------------------------------- the regular ask
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const out = await api.poll();
      if (out.error) return;
      if (out.spend) onSpend(out.spend);   // the spend chip and the Paused notice (Step 4b)
      // A card shrinking to "Snoozed until…" keeps its place until it fades.
      views = [...out.alerts, ...views.filter((x) => local.has(x.key) && !out.alerts.some((y) => y.key === x.key))];
      away = out.away;
      if (picked && !views.some((v) => v.key === picked)) picked = null;
      draw();
      for (const a of out.announce || []) arrived(a, out.alerts.find((v) => v.key === a.key));
      // No heads-ups while Google's login has expired: the usual sign-in notice says so (AC-30).
      if (out.google === 'login' && googleShown !== 'login') ui.banner('google-login', { account: out.googleAccount });
      googleShown = out.google;
    } finally {
      busy = false;
    }
  }

  /** Something has just come up: chime, voice and notification, as alertPlan says (AC-37, AC-42). */
  function arrived(a, view) {
    const inFront = !document.hidden && document.hasFocus();
    const plan = alertPlan(a, { muted: settings.muted, inFront, permission: permission() });
    if (plan.chime) { try { chime(); } catch { /* no sound: the card is still there */ } }
    if (plan.voice) controller()?.announce(a.say);
    if (plan.notify && view?.notify) {
      try {
        const n = new Notification(view.notify.title, { body: view.notify.body, silent: plan.notifySilent, tag: a.key });
        n.onclick = () => { window.focus(); n.close(); };
      } catch { /* notifications can fail quietly; the card is waiting */ }
    }
  }

  return {
    /** Start asking (once the conversation controller exists, so the first line can be said). */
    start() { setInterval(() => { void refresh(); }, POLL_MS); void refresh(); },
    refresh,
    topKey,
    /** A spoken answer handled by the server ("done", "snooze", "yes" to the brief). */
    fromReply(ev) {
      if (ev.kind === 'acted') applied(ev.result);
      else if (ev.kind === 'brief') {
        replace(ev.view);
        // Said "yes": Jarvis's reply is the brief, so the card has done its job.
        if (ev.view?.spoken && !settings.muted) { void act(ev.view.key, 'dismiss'); return; }
      }
      void refresh();
    },
  };
}
