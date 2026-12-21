// Jarvis's own reminders (Step 4a, AC-36 to AC-39, AC-43): the time maths, the words Jarvis says
// about them, and the store. They stay inside Jarvis, so they need no approval (AC-36).
//
// Times: Claude passes a day (YYYY-MM-DD, or null) and a clock time (HH:MM), or a number of
// minutes from now. The exact moment is worked out here, in the Mac's own time zone, so a clock
// change is handled by the calendar maths, never by Claude. A time that can't exist (25:00,
// 30 February, or 01:30 on the night the clocks go forward) is refused.
//
// The store is the owner's own record, like past conversations: data/reminders/reminders.json, on this
// Mac only (never under data/logs/). Without a root (the tests) it lives in working memory.
//
// A reminder's state:
//   pending    waiting for its time            showing    its alert card is on screen
//   snoozed    comes back at snoozeUntil       missed     came due while Jarvis was closed
//   dismissed  done; never shown again         deleted    removed (Undo brings it back)

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ensurePrivateDir } from './logs.js';
import { parseDay, dayName, sameDay } from './tools/google.js';

const MINUTE = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE;
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
export const MAX_AHEAD_DAYS = 366;        // a reminder can be set up to a year ahead
export const MAX_IN_MINUTES = 7 * 24 * 60; // "in N minutes": up to a week
export const TEXT_MAX = 200;
export const SNOOZE_MS = 10 * MINUTE;      // AC-43: "Snooze 10 min"

// ---------------------------------------------------------------- the moment (Mac's time zone)

const startOfDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Local day + "HH:MM" -> a Date, or null when that clock time doesn't exist that day (clocks forward). */
function localMoment(day, h, mi) {
  const d = new Date(day.y, day.m - 1, day.d, h, mi);
  return d.getFullYear() === day.y && d.getMonth() === day.m - 1 && d.getDate() === day.d && d.getHours() === h && d.getMinutes() === mi ? d : null;
}

/**
 * When a reminder is for. Returns { at (ms), rolled (moved to tomorrow), inMinutes } or { error }
 * (a sentence for Claude).
 *   inMinutes  "in 20 minutes": now plus that, exactly (date and time are then ignored)
 *   time       "HH:MM", 24-hour
 *   date       "YYYY-MM-DD", or null: today, or tomorrow if that time has already passed today
 *   keepDay    (changing a reminder) the day to use when date is null
 */
export function resolveWhen({ date = null, time = null, inMinutes = null, keepDay = null } = {}, now = Date.now()) {
  if (inMinutes != null) {
    if (!Number.isInteger(inMinutes) || inMinutes < 1 || inMinutes > MAX_IN_MINUTES) return { error: `Minutes from now must be a whole number from 1 to ${MAX_IN_MINUTES}.`, code: 'bad' };
    return { at: now + inMinutes * MINUTE, rolled: false, inMinutes };
  }
  const hm = HHMM.exec(String(time ?? '').trim());
  if (!hm) return { error: time == null || time === '' ? 'Ask the owner what time they want the reminder.' : 'The time must be HH:MM, 24-hour, from 00:00 to 23:59.', code: 'bad' };
  const [h, mi] = [Number(hm[1]), Number(hm[2])];
  const named = date != null && date !== '';
  const base = named ? parseDay(date) : keepDay ? parseDay(keepDay) : parseDay(ymd(new Date(now)));
  if (!base) return { error: 'The day must be a real day written as YYYY-MM-DD, or null.', code: 'bad' };
  const today = startOfDay(now);
  const baseStart = new Date(base.y, base.m - 1, base.d);
  if (baseStart < today && named) return { error: 'That day has already passed. Ask the owner which day they mean.', code: 'past' };
  let day = baseStart < today ? parseDay(ymd(today)) : base;
  let at = localMoment(day, h, mi);
  if (!at) return { error: `There is no ${hm[1].padStart(2, '0')}:${hm[2]} on ${dayName(new Date(day.y, day.m - 1, day.d))}, because the clocks go forward that night. Ask the owner for another time.`, code: 'clock-change' };
  let rolled = false;
  if (+at <= now) {
    if (named) return { error: 'That time has already passed. Ask the owner whether they mean tomorrow.', code: 'past' };
    // "at 4" when 4pm has gone: tomorrow at 4, and Jarvis says so (AC-37, alerts.html 1).
    const next = new Date(day.y, day.m - 1, day.d + 1);
    day = { y: next.getFullYear(), m: next.getMonth() + 1, d: next.getDate() };
    at = localMoment(day, h, mi);
    if (!at) return { error: `There is no ${hm[1].padStart(2, '0')}:${hm[2]} tomorrow, because the clocks go forward that night. Ask the owner for another time.`, code: 'clock-change' };
    rolled = true;
  }
  if (+at - now > MAX_AHEAD_DAYS * DAY_MS) return { error: 'That is more than a year ahead. Ask the owner for a nearer day.', code: 'far' };
  return { at: +at, rolled, inMinutes: null };
}

// ---------------------------------------------------------------- words (alerts.html, design-notes.md)

const two = (n) => String(n).padStart(2, '0');
/** "16:00": the card's time (24-hour, like the rest of Jarvis). */
export const hhmm = (ms) => { const d = new Date(ms); return `${two(d.getHours())}:${two(d.getMinutes())}`; };

/** Spoken 12-hour time: "4pm", "4:30pm", "midday", "midnight". */
export function spokenTime(ms) {
  const d = new Date(ms);
  const h = d.getHours(), mi = d.getMinutes();
  if (mi === 0 && h === 12) return 'midday';
  if (mi === 0 && h === 0) return 'midnight';
  const h12 = h % 12 || 12;
  return `${h12}${mi ? `:${two(mi)}` : ''}${h < 12 ? 'am' : 'pm'}`;
}

/** "It's 4 o'clock" / "It's 4:30": the start of a reminder's alert line. */
export function spokenClock(ms) {
  const d = new Date(ms);
  const h12 = d.getHours() % 12 || 12;
  return d.getMinutes() ? `${h12}:${two(d.getMinutes())}` : `${h12} o’clock`;
}

/** "today", "tomorrow", "on Monday" (this week) or "on Monday 21 December". */
export function dayPhrase(ms, now = Date.now()) {
  const d = new Date(ms);
  if (sameDay(d, new Date(now))) return 'today';
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY_MS);
  if (days === 1) return 'tomorrow';
  if (days > 1 && days < 7) return `on ${d.toLocaleDateString('en-GB', { weekday: 'long' })}`;
  return `on ${dayName(d)}`;
}

/** "Today 16:00", "Tomorrow 09:00", "Mon 09:00", "Fri 20 Nov 18:00": the Reminders page and cards. */
export function whenLabel(ms, now = Date.now()) {
  const d = new Date(ms);
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY_MS);
  const t = hhmm(ms);
  if (days === 0) return `Today ${t}`;
  if (days === 1) return `Tomorrow ${t}`;
  if (days === -1) return `Yesterday ${t}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${t}`;
  return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${t}`;
}

/** The text as said after "to": "call Mum" (a leading capital is dropped unless it starts a name like "I"). */
export function speakable(text) {
  const t = String(text || '').trim();
  return /^[A-Z][a-z]/.test(t) && !/^I\b/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
}
/** The text as shown on a card: "Call Mum". */
export const shownText = (text) => { const t = String(text || '').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };

/** Clean what Claude (or the page) gave: one line, no trailing full stop, no leading "to". */
export function cleanText(text) {
  return String(text ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(remind me )?(to )/i, '').replace(/[.!]+$/, '').slice(0, TEXT_MAX).trim();
}

/**
 * What Jarvis says after setting a reminder (AC-37): always the exact time and text.
 * "Sure. At 4pm today I’ll remind you to call Mum." / "At 4pm tomorrow…" / "In 20 minutes, at 4:02pm, …"
 */
export function setLine(rem, when, now = Date.now()) {
  const what = speakable(rem.text);
  if (when.inMinutes) return `Sure. In ${when.inMinutes} minute${when.inMinutes === 1 ? '' : 's'}, at ${spokenTime(rem.dueAt)}, I’ll remind you to ${what}.`;
  return `Sure. At ${spokenTime(rem.dueAt)} ${dayPhrase(rem.dueAt, now)} I’ll remind you to ${what}.`;
}
export function changedLine(rem, now = Date.now()) {
  return `Done. I’ll remind you to ${speakable(rem.text)} at ${spokenTime(rem.dueAt)} ${dayPhrase(rem.dueAt, now)}.`;
}
export const cancelledLine = (rem) => `OK, I’ve cancelled the reminder to ${speakable(rem.text)}.`;
/** The alert, spoken (alerts.html 2): "It’s 4 o’clock: time to call Mum." */
export const alertLine = (rem, now = Date.now()) => `It’s ${spokenClock(now)}: time to ${speakable(rem.text)}.`;

// ---------------------------------------------------------------- the store

/**
 * Write a JSON file in Jarvis's data folder: to a temporary name first, then renamed into place
 * (atomic), readable only by the owner's account. Never throws: returns false and logs the error code.
 * Used for data/reminders/ and data/settings.json (server/alerts.js too).
 */
export function writeJsonFile(root, file, data, logs, where) {
  if (!file) return true;
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  try {
    ensurePrivateDir(root);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ }
    logs?.error(where, `could not save ${path.basename(file)} (${err.code || 'error'})`);
    return false;
  }
}

const OPEN = new Set(['pending', 'showing', 'snoozed', 'missed']);
export const isOpen = (r) => OPEN.has(r.state);
const KEEP_DONE_MS = 14 * DAY_MS;     // dismissed reminders stay under "Earlier" for two weeks
const KEEP_DELETED_MS = DAY_MS;       // deleted ones a day (long enough for Undo)

/**
 * @param root  the data folder (data/ or data/test-mode/); null keeps everything in working memory
 * @param now   () => ms (the test clock in test mode)
 */
export function createReminderStore({ root = null, now = Date.now, logs = null } = {}) {
  const file = root ? path.join(root, 'reminders', 'reminders.json') : null;
  let list = null;
  let nextNo = 1;

  function load() {
    if (list) return list;
    list = [];
    if (file) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (Array.isArray(data?.reminders)) list = data.reminders.filter((r) => r && typeof r.id === 'string' && typeof r.dueAt === 'number');
        nextNo = Number(data?.nextNo) || 1;
      } catch (err) {
        if (err.code !== 'ENOENT') logs?.error('reminders', `reminders.json could not be read (${err.code || 'not JSON'})`);
      }
    }
    // Tidy: old done and deleted ones go.
    const t = now();
    list = list.filter((r) => !(r.state === 'dismissed' && t - (r.doneAt || r.dueAt) > KEEP_DONE_MS) && !(r.state === 'deleted' && t - (r.deletedAt || 0) > KEEP_DELETED_MS));
    for (const r of list) { const n = Number(String(r.id).slice(1)); if (n >= nextNo) nextNo = n + 1; }
    return list;
  }

  const save = () => writeJsonFile(root, file, { nextNo, reminders: list }, logs, 'reminders');

  const find = (id) => load().find((r) => r.id === String(id || '').trim() && r.state !== 'deleted') || null;

  return {
    /** Delete everything (Privacy page): forget what is loaded; the files are already gone. */
    reset() { list = null; nextNo = 1; },
    all: () => load().filter((r) => r.state !== 'deleted'),
    open: () => load().filter(isOpen).sort((a, b) => a.dueAt - b.dueAt),
    get: find,
    /** `scope`: the workspace or project it was set in. Reminders are shared; this only labels them. */
    add(text, dueAt, scope = null) {
      load();
      const r = { id: `r${nextNo++}`, text: cleanText(text), dueAt, createdAt: now(), state: 'pending', ...(scope ? { scope } : {}) };
      list.push(r);
      save();
      return r;
    },
    /** A new time and/or text: it waits for its (new) time again, as if just set. */
    change(id, { text, dueAt } = {}) {
      const r = find(id);
      if (!r) return null;
      if (text != null) r.text = cleanText(text);
      if (dueAt != null) { r.dueAt = dueAt; r.state = 'pending'; delete r.snoozeUntil; delete r.announced; delete r.shownAt; }
      save();
      return r;
    },
    remove(id) {
      const r = find(id);
      if (!r) return null;
      r.before = r.state;
      r.state = 'deleted';
      r.deletedAt = now();
      save();
      return r;
    },
    undoRemove(id) {
      const r = load().find((x) => x.id === String(id) && x.state === 'deleted');
      if (!r) return null;
      r.state = r.before || 'pending';
      delete r.before; delete r.deletedAt;
      save();
      return r;
    },
    /** For the alert engine (server/alerts.js): change fields, then save. */
    update(r, fields) { Object.assign(r, fields); save(); return r; },
    save,
  };
}

/** One reminder as the page shows it. */
export function reminderView(r, now = Date.now()) {
  return {
    id: r.id, text: shownText(r.text), when: whenLabel(r.dueAt, now), at: r.dueAt, state: r.state,
    day: ymd(new Date(r.dueAt)), time: hhmm(r.dueAt),
    ...(r.scope ? { scope: r.scope } : {}),
    ...(r.state === 'snoozed' ? { snoozeUntil: r.snoozeUntil } : {}),
  };
}
