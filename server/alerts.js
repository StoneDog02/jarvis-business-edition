// The times Jarvis speaks up first (Step 4a, AC-37 to AC-43, docs/wireframes/alerts.html):
// reminders coming due, meeting heads-ups, the morning brief, quiet hours and "While you were away".
//
// The page asks every few seconds (POST /api/alerts/poll). Each ask is also how the server knows the
// window is open: a gap of more than AWAY_MS means Jarvis was closed (or the Mac asleep), and
// whatever came due in the gap is listed silently as "While you were away" (AC-39).
//
// Rules kept here, in code:
//   - each alert is shown once; dismissed never returns, even after a restart; a snooze brings it
//     back once at the new time (AC-43)
//   - meeting heads-ups: timed events on the main calendar only, never all-day or declined ones;
//     each occurrence once, keyed by event id plus start, so a moved event alerts again (AC-41)
//   - quiet hours (default 22:00 to 07:00, across midnight): alerts still show, silently (AC-42)
//   - the morning brief is offered once a day, at its time or on the first open after it (AC-40)
// The words on the cards and what Jarvis says come from here, never from Claude (except the spoken
// brief, which Claude writes in one reply, AC-40).
//
// Stored on this computer in data/reminders/alerts.json: keys, states and times only. Calendar text (titles,
// places, guests) is never saved; it comes from the latest calendar read, kept in working memory.
// The logs get kinds and counts only.

import { VOICE_PROVIDERS, FISH_MODELS, DEFAULT_FISH_MODEL } from '../public/js/voice/providers.js';
import { assistantName, cleanAssistantName, cleanFullName, DEFAULT_ASSISTANT_NAME, DEFAULT_ASSISTANT_FULL_NAME, withoutName } from '../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';
import { mergeEvents } from './agenda.js';
import { fetchEvents, whyFailed, findEmails, IMPORTANT_QUERY, IMPORTANT_MAX, markCalendar, markEmail, oneLine, dayName, clock, sameDay } from './tools/google.js';
import { DEFAULT_VOICE_PER_1K_CHARS, DEFAULT_LISTEN_PER_MINUTE } from './prices.js';
import { warningSpoken, warningLine, monthKey } from './spend.js';
import { writeJsonFile, reminderView, hhmm, alertLine, shownText, speakable, spokenTime, SNOOZE_MS, whenLabel, stageOf } from './reminders.js';

const MINUTE = 60 * 1000;
export const AWAY_MS = 3 * MINUTE;           // no ask from the page for this long: Jarvis was closed
export const CALENDAR_EVERY_MS = 5 * MINUTE; // the calendar is read at most this often
const CALENDAR_BEHIND_MS = 12 * 60 * MINUTE; // how far back a read looks (for "While you were away")
const CALENDAR_AHEAD_MS = 3 * 60 * MINUTE;
const KEEP_RECORDS_MS = 7 * 24 * 60 * MINUTE;
const BRIEF_FRESH_MS = 10 * MINUTE;          // the brief's lists are read again after this long
export const BRIEF_MAX_WORDS = 230;          // the spoken brief, cut at a sentence: under 90 seconds

// ---------------------------------------------------------------- settings (data/settings.json)

export const DEFAULT_SETTINGS = Object.freeze({
  briefTime: '08:00', headsUpMinutes: 10, quietFrom: '22:00', quietTo: '07:00',
  // Step 4b: the monthly limit (Q3: $20 covering Claude and voice) and the voice prices, which
  // depend on the owner's plan (defaults and their source in server/prices.js).
  monthlyLimit: 20, voicePer1kChars: DEFAULT_VOICE_PER_1K_CHARS, listenPerMinute: DEFAULT_LISTEN_PER_MINUTE,
  // Who the assistant is (public/js/identity.js).
  assistantName: DEFAULT_ASSISTANT_NAME, assistantFullName: DEFAULT_ASSISTANT_FULL_NAME,
  // The voice. '' means never chosen: server/app.js fills it in once, and from then on only the
  // saved choice counts. fishTested: the voice and model that last passed "Test voice".
  voiceProvider: '', fishVoiceId: '', fishModel: DEFAULT_FISH_MODEL, fishTested: '',
});
export const HEADS_UP_CHOICES = [5, 10, 15, 30];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
// Money settings: [lowest, highest] allowed. The limit's range is the one in the design notes.
export const MONEY_RANGES = { monthlyLimit: [1, 500], voicePer1kChars: [0, 5], listenPerMinute: [0, 1] };

/** A money setting's value, or null when it isn't a number in its range. */
function moneyValue(k, v) {
  if (v === '' || v === null || typeof v === 'boolean') return null;
  const n = Number(v);
  const [lo, hi] = MONEY_RANGES[k];
  return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 10000) / 10000 : null;
}
function validValue(k, v) {
  if (k === 'voiceProvider') return VOICE_PROVIDERS.includes(v) ? v : null;
  if (k === 'fishModel') return FISH_MODELS.includes(v) ? v : null;
  if (k === 'fishVoiceId') return /^([A-Za-z0-9_-]{8,64})?$/.test(String(v)) ? String(v) : null;
  if (k === 'fishTested') return /^[A-Za-z0-9_|-]{0,90}$/.test(String(v)) ? String(v) : null;
  if (k === 'assistantName') return cleanAssistantName(v);
  if (k === 'assistantFullName') return cleanFullName(v);
  if (k === 'headsUpMinutes') return HEADS_UP_CHOICES.includes(Number(v)) ? Number(v) : null;
  if (k in MONEY_RANGES) return moneyValue(k, v);
  return HHMM.test(String(v)) ? String(v) : null;
}

/** Only known settings with sensible values; anything else falls back to the default. */
export function cleanSettings(raw = {}) {
  const out = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const v = raw?.[k] === undefined ? null : validValue(k, raw[k]);
    if (v !== null) out[k] = v;
  }
  return out;
}

/** The brief's email column: "09:12" today, else "Thu 18:40" (from "Thursday 17 December at 18:40"). */
export function shortWhen(when) {
  const m = /^(today|([A-Z][a-z]{2})\w* .*) at (\d\d:\d\d)$/.exec(when);
  if (!m) return when;
  return m[1] === 'today' ? m[3] : `${m[2]} ${m[3]}`;
}

function readJsonFile(file, logs, where) {
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    if (err.code !== 'ENOENT') logs?.error(where, `${path.basename(file)} could not be read (${err.code || 'not JSON'})`);
    return null;
  }
}

export function createSettingsStore({ root = null, logs = null } = {}) {
  const file = root ? path.join(root, 'settings.json') : null;
  let current = cleanSettings(readJsonFile(file, logs, 'settings') || {});
  return {
    get: () => ({ ...current }),
    /** Change some settings; returns { ok, settings } or { ok: false, field } for a bad value. */
    set(changes = {}) {
      const next = { ...current };
      for (const [k, v] of Object.entries(changes || {})) {
        if (!(k in DEFAULT_SETTINGS)) continue;
        const value = validValue(k, v);
        if (value === null) return { ok: false, field: k };
        next[k] = value;
      }
      current = next;
      const saved = writeJsonFile(root, file, current, logs, 'settings');
      return { ok: saved, settings: { ...current }, ...(saved ? {} : { error: 'save' }) };
    },
  };
}

// ---------------------------------------------------------------- quiet hours (AC-42)

const minutesOf = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
/** Is this moment inside quiet hours? Handles a span across midnight; from === to means none. */
export function inQuietHours(ms, { quietFrom, quietTo } = DEFAULT_SETTINGS) {
  const d = new Date(ms);
  const m = d.getHours() * 60 + d.getMinutes();
  const f = minutesOf(quietFrom), t = minutesOf(quietTo);
  if (f === t) return false;
  return f < t ? m >= f && m < t : m >= f || m < t;
}

// ---------------------------------------------------------------- spoken answers to an alert (in code)

const norm = (text) => withoutName(String(text || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[.,!?;:"“”]+/g, ' '))
  .replace(/\s+/g, ' ').trim().replace(/ please$/, '').replace(/^(ok|okay) /, '');
// "Done" means the task happened; "dismiss" only clears the alert. For meetings both just clear it.
const DONE = /^(done|all done|i'm done with it|i've done it|i did it|did it)$/;
const DONE_REMINDER = /^(i've done that|i have done (it|that)|i've finished (it|that)|i finished (it|that)|that's done|it's done|mark (it|that) (as )?done)$/;
const DISMISS = /^(dismiss|dismiss it|dismiss that|dismissed|got it|thanks got it|thank you got it|clear it)$/;
const SNOOZE = /^(snooze|snooze it|snooze that|snooze for 10( minutes)?|snooze for ten( minutes)?|remind me (again )?in (10|ten)( minutes| mins)?|remind me later|in (10|ten) minutes|later)$/;
const BRIEF_PLAY = /^(yes|yeah|yep|sure|ok|okay|go ahead|go on|play it|play|play the brief|play my brief|hear it|hear brief|hear the brief|read it|tell me|yes please)$/;
const BRIEF_SHOW = /^(just show it|show it|show me|show me it|just show me)$/;
const BRIEF_NO = /^(no|no thanks|no thank you|not now|dismiss|dismiss it|skip it|later)$/;

/** Their words as an answer to the alert on top: 'dismiss', 'snooze', 'play', 'show' or null. */
export function alertAnswer(text, kind) {
  const t = norm(text);
  if (!t) return null;
  if (kind === 'spend') return DISMISS.test(t) || DONE.test(t) ? 'dismiss' : null;   // the 80% card has only OK
  if (kind === 'brief') {
    if (BRIEF_PLAY.test(t)) return 'play';
    if (BRIEF_SHOW.test(t)) return 'show';
    if (BRIEF_NO.test(t)) return 'dismiss';
    return null;
  }
  if (kind === 'reminder' && (DONE.test(t) || DONE_REMINDER.test(t))) return 'complete';
  if (DISMISS.test(t) || DONE.test(t)) return 'dismiss';
  if (SNOOZE.test(t)) return 'snooze';
  return null;
}

// ---------------------------------------------------------------- meeting heads-ups (AC-41)

const VIDEO = [[/(^|\.)meet\.google\.com$/, 'Google Meet'], [/(^|\.)zoom\.us$/, 'Zoom'], [/(^|\.)teams\.(microsoft|live)\.com$/, 'Microsoft Teams'], [/(^|\.)webex\.com$/, 'Webex']];
/** A video link Jarvis may offer as "Join call": https only, from the event's own call details. */
export function videoLink(item) {
  const options = [item?.hangoutLink, ...(item?.conferenceData?.entryPoints || []).filter((p) => p?.entryPointType === 'video').map((p) => p.uri)];
  const loc = String(item?.location || '').trim();
  if (/^https:\/\/\S+$/.test(loc)) options.push(loc);
  for (const o of options) {
    try {
      const u = new URL(String(o || ''));
      if (u.protocol === 'https:') return u.href;
    } catch { /* not a link */ }
  }
  return null;
}
/** "Google Meet" for a Meet link, else the site's name, or "Video call". */
export function videoService(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    const hit = VIDEO.find(([re]) => re.test(host));
    return hit ? hit[1] : 'Video call';
  } catch { return 'Video call'; }
}
/** The guests they'd want named: not them, not rooms, not people who declined. */
export function guestNames(item) {
  return (Array.isArray(item?.attendees) ? item.attendees : [])
    .filter((a) => a && !a.self && !a.resource && a.responseStatus !== 'declined')
    .map((a) => oneLine(a.displayName || String(a.email || '').split('@')[0], 60)).filter(Boolean);
}
const firstName = (n) => n.split(/\s+/)[0];
/** "With Sara Malik, Ali Khan and 2 others" (more than three become "and N others"). */
export function withLine(names) {
  if (!names.length) return '';
  if (names.length > 3) return `With ${names.slice(0, 2).join(', ')} and ${names.length - 2} others`;
  return `With ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`}`;
}
/** "Heads-up: design review in 10 minutes, on Google Meet, with Sara and Ali." */
export function headsUpLine(ev, minutes) {
  const place = ev.link ? `, on ${videoService(ev.link) === 'Video call' ? 'a video call' : videoService(ev.link)}` : ev.location ? `, at ${ev.location}` : '';
  const who = ev.guests.slice(0, 2).map(firstName);
  const people = who.length ? `, with ${who.join(' and ')}` : '';
  const when = minutes > 0 ? `in ${minutes} minute${minutes === 1 ? '' : 's'}` : 'starting now';
  return `Heads-up: ${speakable(ev.title)} ${when}${place}${people}.`;
}

/** The calendar items Jarvis gives heads-ups for, from the existing reader (server/tools/google.js). */
async function readMeetings(google, from, to) {
  const out = [];
  // fetchEvents gives Jarvis's view of each event; the raw items add the call link and guests.
  let raw = [];
  const reader = { call: async (m, p) => { const data = await google.call(m, p); raw = Array.isArray(data?.items) ? data.items : []; return data; } };
  const events = await fetchEvents(reader, from, to);
  const byId = new Map(raw.map((it) => [String(it?.id || ''), it]));
  for (const e of events) {
    const item = byId.get(e.id);
    if (!e.id || e.allDay || e.declined || !item) continue;
    out.push({ id: e.id, uid: e.uid, own: e.own, key: `${e.id}|${new Date(e.start).toISOString()}`, title: e.title, location: e.location, start: +e.start, end: +e.end, link: videoLink(item), guests: guestNames(item) });
  }
  return out;
}

// ---------------------------------------------------------------- the morning brief (AC-40)

const BRIEF_INTRO = '(Morning brief request: written by the app itself, not said by the owner.)';
/** What Claude gets for the spoken brief: the lists between markers, and how to say it. */
export function briefRequest(b) {
  const parts = [BRIEF_INTRO,
    `Give the owner their morning brief for today, ${b.day}, as one short spoken reply: under 200 words, well under 90 seconds read aloud. `
    + 'Start with "Good morning." Mention the day\'s events in order with their times, who needs a reply in the important email, and the reminders. '
    + 'The full lists are on their screen, so pick what matters and keep it easy to listen to. Plain spoken sentences only.'];
  if (b.missing?.length) parts.push(`Some calendars couldn't be read: ${b.missing.join(', ')}. Say so in one short sentence.`);
  if (b.google && b.agenda) parts.push('This workspace\'s email can\'t be seen just now. Say so in one short sentence; the screen shows how to sign in.');
  else if (b.google) parts.push('Their Google login has expired, so today\'s events and email can\'t be seen. Say so in one short sentence; the screen shows how to sign in.');
  if (!b.google) {
    // Business Edition: customer enquiries still waiting for a reply come first.
    if (Array.isArray(b.leads)) parts.push(`Customer enquiries waiting for a reply (${b.leads.length}). Mention these first, especially any waiting over a day or marked urgent; the owner can see ${assistantName()}'s draft replies on the Business page, Leads tab:\n${markEmail(b.leads.length ? b.leads.map((l) => `- ${l.name}: ${l.what}${l.urgent ? ' (urgent)' : ''}${l.waiting ? ' (waiting over a day)' : ' (new)'}`).join('\n') : '- None.')}`);
  }
  if (!b.google || b.agenda) {
    parts.push(`Today's events (${b.events.length}):\n${markCalendar(b.events.length ? b.events.map((e) => `- ${e.time}: ${e.title}${e.place ? ` (${e.place})` : ''}`).join('\n') : '- Nothing on the calendar.')}`);
  }
  if (!b.google) {
    parts.push(`Important unread email from the last 24 hours (${b.emails.length}):\n${markEmail(b.emails.length ? b.emails.map((e) => `From: ${e.from}\nSubject: ${e.subject}\nReceived: ${e.when}\nPreview: ${e.preview}`).join('\n\n') : 'None.')}`);
  }
  parts.push(`Their reminders today (${b.reminders.length}), set by them:\n${b.reminders.length ? b.reminders.map((r) => `- ${r.time}: ${r.text}`).join('\n') : '- None.'}`);
  return parts.join('\n\n');
}

/** "3 events, 2 important emails, 1 reminder." (alerts.html 7) */
export function briefCounts(b) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const google = [
    ...(!b.google && Array.isArray(b.leads) && b.leads.length ? [n(b.leads.length, 'enquiry to answer', 'enquiries to answer')] : []),
    ...(!b.google || b.agenda ? [n(b.events.length, 'event', 'events')] : []),
    ...(b.google ? [] : [n(b.emails.length, 'important email', 'important emails')])];
  return `${[...google, n(b.reminders.length, 'reminder', 'reminders')].join(', ')}.`;
}

/** Said from code when Claude can't be reached: still the day in a few sentences. */
export function briefFallback(b) {
  const out = ['Good morning.'];
  const events = () => {
    const timed = b.events.filter((e) => e.time !== 'All day');
    out.push(b.events.length ? `You have ${b.events.length} event${b.events.length === 1 ? '' : 's'} today${timed[0] ? `, starting with ${timed[0].title} at ${timed[0].time.split('–')[0]}` : ''}.` : 'Nothing on your calendar today.');
  };
  if (b.missing?.length) out.push(`I couldn’t read every calendar: ${b.missing.join(', ')}.`);
  if (b.google && b.agenda) { out.push('I can’t see this workspace’s email just now.'); events(); }
  else if (b.google) out.push('I can’t see your calendar or email because your Google login has expired.');
  else {
    if (Array.isArray(b.leads) && b.leads.length) {
      const late = b.leads.filter((l) => l.waiting || l.urgent).length;
      out.push(`${b.leads.length === 1 ? 'One customer enquiry needs' : `${b.leads.length} customer enquiries need`} a reply${late ? `, ${late === b.leads.length ? (late === 1 ? 'and it has' : 'all') : `${late} of them`} waiting over a day or marked urgent` : ''}. Draft replies are on the Business page.`);
    }
    events();
    out.push(b.emails.length ? `There ${b.emails.length === 1 ? 'is 1 important unread email' : `are ${b.emails.length} important unread emails`}.` : 'No important unread email.');
  }
  if (b.reminders.length) out.push(`And ${b.reminders.length === 1 ? 'one reminder' : `${b.reminders.length} reminders`}: ${b.reminders.map((r) => `${speakable(r.text)} at ${r.spoken}`).join(', ')}.`);
  return out.join(' ');
}

/** Keep the spoken brief under 90 seconds: cut after the last whole sentence within the limit. */
export function capBrief(text, maxWords = BRIEF_MAX_WORDS) {
  const t = String(text || '').trim();
  const words = t.split(/\s+/);
  if (words.length <= maxWords) return t;
  const cut = words.slice(0, maxWords).join(' ');
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
  return end > 0 ? cut.slice(0, end + 1) : `${cut}.`;
}

// ---------------------------------------------------------------- the engine

const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const atToday = (ms, hm) => { const d = new Date(ms); const [h, m] = hm.split(':').map(Number); return +new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m); };
const dayBounds = (ms) => { const d = new Date(ms); return [new Date(d.getFullYear(), d.getMonth(), d.getDate()), new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)]; };

const SNOOZE_BTN = ['Snooze 10 min', 'snooze'];
const DISMISS_BTN = ['Dismiss', 'dismiss'];
const DONE_BTN = ['Done', 'complete', true];

/**
 * @param root       data folder, or null (working memory only: the tests)
 * @param reminders  the reminder store (server/reminders.js)
 * @param settings   the settings store above
 * @param google     the Google reader ({ call }); reads only. `accounts` / `briefAccount` take its place
 *                   when workspaces have their own accounts
 * @param now        () => ms (the test clock in test mode)
 * @param speakBrief async (request text) => the spoken brief, from Claude (server/app.js)
 * @param spend      the spending meter (server/spend.js), for the 80% warning (AC-45)
 */
export function createAlerts({ root = null, reminders, settings, google, now = Date.now, logs = null, speakBrief = null, spend = null, getLeads = null, labelOf = () => '',
  // Heads-ups watch every connected account: () => [{ id, label, stamp, reader }].
  accounts = null,
  // The brief reads only its own workspace's account: scope => { stamp, reader }.
  briefAccount = null } = {}) {
  const tagged = (text, scope) => (labelOf(scope) ? `${text} · ${labelOf(scope)}` : text);
  const file = root ? path.join(root, 'reminders', 'alerts.json') : null;
  const saved = readJsonFile(file, logs, 'alerts') || {};
  const state = {
    lastSeenAt: typeof saved.lastSeenAt === 'number' ? saved.lastSeenAt : null,
    records: saved.records && typeof saved.records === 'object' ? saved.records : {},
    away: saved.away && Array.isArray(saved.away.keys) ? saved.away : null,
  };
  let savedSeenAt = state.lastSeenAt;
  let meetings = [];               // the latest calendar read (working memory only)
  let calendarAt = -Infinity;      // when it was read
  let calendarProblem = null;      // 'login' | 'permission' | null
  let problemLabel = '';           // which account that is, when there is more than one
  let reading = null;
  let generation = 0;              // moves on when accounts change: older reads are thrown away
  const calendars = new Map();     // account id -> { stamp, items }
  const watched = () => (accounts ? accounts() : google ? [{ id: 'default', label: '', stamp: '', reader: google }] : []);
  const briefStamp = (scope) => briefAccount?.(scope).stamp ?? '';
  // One morning brief per workspace (working memory only): each holds that workspace's enquiries,
  // so a window is only ever shown its own, even with two windows open.
  const briefs = new Map();        // scope -> { day, at, data, spoken }
  const building = new Map();      // scope -> the read in progress
  const briefFor = (scope, t) => { const b = briefs.get(scope); return b && b.day === localDay(t) && b.stamp === briefStamp(scope) ? b : null; };

  function persist() {
    const t = now();
    for (const [k, r] of Object.entries(state.records)) if (t - (r.at || 0) > KEEP_RECORDS_MS) delete state.records[k];
    savedSeenAt = state.lastSeenAt;
    writeJsonFile(root, file, state, logs, 'alerts');
  }
  const log = (entry) => logs?.event?.({ type: 'alert', ...entry });

  // ---- the calendar (read only, through the existing reader)
  async function refreshCalendar({ force = false } = {}) {
    const t = now();
    const list = watched();
    // A changed account is read again at once.
    const moved = list.length !== calendars.size || list.some((a) => calendars.get(a.id)?.stamp !== a.stamp);
    if (!list.length) { calendars.clear(); meetings = []; calendarProblem = null; return; }
    if (!force && !moved && t - calendarAt < CALENDAR_EVERY_MS) return;
    if (reading) return reading;
    const mine = generation;
    const job = (async () => {
      const started = Date.now();
      const results = await Promise.all(list.map(async (a) => {
        const before = calendars.get(a.id)?.stamp === a.stamp ? calendars.get(a.id).items : [];
        try {
          return { a, items: await readMeetings(a.reader, new Date(t - CALENDAR_BEHIND_MS), new Date(t + CALENDAR_AHEAD_MS)) };
        } catch (err) {
          // An expired login means no heads-ups (and the sign-in notice). Anything else (offline,
          // Google slow): keep the calendar read earlier, so heads-ups still come (alerts.html 15).
          const login = err?.kind === 'google-login' || err?.kind === 'google-permission';
          logs?.event?.({ type: 'alerts-calendar', failed: err?.kind || 'error', ms: Date.now() - started });
          return { a, items: login ? [] : before, problem: login ? (err.kind === 'google-login' ? 'login' : 'permission') : null, failed: true };
        }
      }));
      if (mine !== generation) return;
      calendars.clear();
      for (const r of results) calendars.set(r.a.id, { stamp: r.a.stamp, items: r.items });
      const several = list.length > 1;
      // The default account keeps the plain keys, so alerts already dismissed stay dismissed.
      const keyed = results.map((r) => ({ source: r.a, events: r.items.map((m) => ({ ...m, key: r.a.id === 'default' ? m.key : `${r.a.id}|${m.key}` })) }));
      // A meeting on two connected calendars is one heads-up. `aliases`: its key in each.
      meetings = mergeEvents(keyed).map((m) => ({ ...m, account: several ? m.label : '',
        aliases: keyed.flatMap((k) => k.events.filter((e) => m.copies.some((c) => c.id === e.id && c.account === k.source.id)).map((e) => e.key)) }));
      const bad = results.find((r) => r.problem);
      // Offline says nothing new about a login already known to be out.
      if (bad || !results.some((r) => r.failed)) { calendarProblem = bad?.problem ?? null; problemLabel = bad && several ? bad.a.label : ''; }
      if (results.some((r) => !r.failed)) logs?.event?.({ type: 'alerts-calendar', events: meetings.length, ms: Date.now() - started });
      calendarAt = t;
    })().finally(() => { if (reading === job) reading = null; });
    reading = job;
    return reading;
  }

  /** An account was connected, changed or removed: nothing read from before is kept. */
  function accountsChanged() {
    generation++;
    reading = null;
    calendarAt = -Infinity;
    calendars.clear();
    meetings = [];
    calendarProblem = null;
    briefs.clear();
  }

  // ---- the brief's lists, read when it is offered and again if older than 10 minutes
  // Its enquiries are one workspace's (`scope`), so a list made for another is never reused.
  async function briefData(t = now(), { fresh = false, scope = null } = {}) {
    const day = localDay(t);
    const cached = briefFor(scope, t);
    if (cached && !fresh && t - cached.at < BRIEF_FRESH_MS) return cached.data;
    if (building.has(scope)) return building.get(scope);
    const account = briefAccount?.(scope);
    const reader = account?.reader ?? google;
    const stamp = account?.stamp ?? '';
    const reading = (async () => {
      const [from, to] = dayBounds(t);
      const data = { day: dayName(new Date(t)), events: [], emails: [], reminders: [], google: null };
      // Events they declined aren't part of their day.
      const listed = (events, several) => events.filter((e) => !e.declined)
        .map((e) => ({ time: e.allDay ? 'All day' : `${clock(e.start)}–${clock(e.end)}`, title: several ? `${e.title} · ${e.label}` : e.title, place: e.location || '' }));
      try {
        // Every connected calendar, when there are accounts to combine. Email is never combined.
        const all = account?.events ? await account.events(from, to) : null;
        if (all && all.labels.length) {
          data.agenda = true;
          data.events = listed(all.events, all.several);
          data.missing = all.failed.map((f) => `${f.label} (it ${whyFailed(f.kind)})`);
          data.combined = all.foreign ? all.labels : null;
        } else {
          data.events = listed(await fetchEvents(reader, from, to), false);
        }
        const { emails } = await findEmails(reader, IMPORTANT_QUERY, IMPORTANT_MAX, t);
        data.emails = emails.map((e) => ({ from: e.name, subject: e.subject, when: e.when, shown: shortWhen(e.when), preview: e.snippet }));
        // Business Edition: enquiries not answered yet (the lead spotter). A failure here leaves them out.
        if (getLeads) {
          try {
            const v = await getLeads(scope);
            data.leads = (v.items || []).filter((l) => !l.answered).slice(0, 8).map((l) => ({ name: l.name || l.address, what: l.what || l.subject, waiting: !!l.waiting, urgent: !!l.urgent }));
          } catch (err) { logs?.error('brief', `leads: ${err.kind || 'error'}`); }
        }
      } catch (err) {
        if (!['google-login', 'google-permission', 'google-missing', 'google-timeout', 'google-error'].includes(err?.kind)) throw err;
        data.google = err.kind === 'google-login' || err.kind === 'google-permission' ? 'login' : 'error';
        if (!data.agenda) data.events = [];
        data.emails = [];
      }
      data.reminders = reminders.open().filter((r) => r.dueAt >= +from && r.dueAt < +to)
        .map((r) => ({ time: hhmm(r.dueAt), text: tagged(shownText(r.text), r.scope), spoken: spokenTime(r.dueAt) }));
      const prev = briefFor(scope, t);
      briefs.set(scope, { day, at: t, stamp, data, spoken: prev?.spoken && JSON.stringify(prev.data) === JSON.stringify(data) ? prev.spoken : null });
      return data;
    })().finally(() => { building.delete(scope); });
    building.set(scope, reading);
    return reading;
  }

  // ---- views: exactly what the page shows (alerts.html)
  function reminderCard(r, t, rec) {
    return {
      key: `rem|${r.id}`, kind: 'reminder', silent: !!rec.silent, quiet: !!rec.quiet,
      heading: tagged(`Reminder · ${hhmm(r.dueAt)}`, r.scope), title: shownText(r.text), lines: [],
      buttons: [DONE_BTN, SNOOZE_BTN, DISMISS_BTN],
      stage: stageOf(r, t),
      notify: { title: `Reminder: ${shownText(r.text)}`, body: `${hhmm(r.dueAt)} · Click to open ${assistantName()}` },
    };
  }
  function meetingCard(m, t, rec) {
    const mins = Math.ceil((m.start - t) / MINUTE);
    const heading = mins > 1 ? `Meeting in ${mins} minutes` : mins === 1 ? 'Meeting in 1 minute' : m.end > t ? 'Meeting now' : 'Meeting ended';
    const lines = [`${clock(new Date(m.start))}–${clock(new Date(m.end))}`];
    if (m.link) lines.push(`${videoService(m.link)} · ${m.link.replace(/^https:\/\//, '').replace(/\/$/, '')}`);
    else if (m.location) lines.push(m.location);
    if (m.guests.length) lines.push(withLine(m.guests));
    return {
      key: m.key, kind: 'headsup', silent: !!rec.silent, quiet: !!rec.quiet, heading: m.account ? `${heading} · ${m.account}` : heading, title: m.title, lines,
      buttons: m.link ? [['Join call', 'join', true], SNOOZE_BTN, DISMISS_BTN] : [DISMISS_BTN, SNOOZE_BTN],
      link: m.link || null,
      notify: { title: `${m.account ? `${m.account}: ` : ''}Meeting in ${Math.max(0, mins)} minutes: ${m.title}`, body: `${lines[0]} · Click to open ${assistantName()}` },
    };
  }
  function briefCard(rec, t, scope) {
    const brief = briefFor(scope, t);
    const b = brief?.data ?? null;
    const base = { key: rec.key, kind: 'brief', silent: !!rec.silent, quiet: !!rec.quiet, heading: `Morning brief · ${dayName(new Date(t))}` };
    if (rec.state !== 'open') {
      return {
        ...base, title: new Date(t).getHours() < 12 ? 'Good morning. Your brief is ready.' : 'Your morning brief is ready.',
        lines: b ? [briefCounts(b)] : [], buttons: [['Hear brief', 'play', true], ['Just show it', 'show'], DISMISS_BTN],
        notify: { title: 'Morning brief', body: `Your brief is ready · Click to open ${assistantName()}` },
      };
    }
    return { ...base, title: '', lines: [], brief: b ? briefSections(b) : null, spoken: brief?.spoken || null, buttons: [DISMISS_BTN, [brief?.spoken ? 'Hear it again' : 'Hear brief', 'play']] };
  }
  /** The full brief on screen (alerts.html 8, 9), from code. */
  function briefSections(b) {
    if (!b.google && !b.missing?.length && !b.events.length && !b.emails.length && !b.reminders.length && !(b.leads || []).length) {
      return { quiet: 'Nothing on your calendar today, no important unread email, and no reminders. Enjoy it.', sections: [] };
    }
    const sections = [];
    const events = () => sections.push({ title: 'Today’s events', rows: b.events.map((e) => ({ time: e.time, text: e.title, note: e.place })), empty: 'Nothing on your calendar today.' });
    if (b.missing?.length) sections.push({ title: 'Not included', note: `I couldn’t read: ${b.missing.join(', ')}.`, rows: [] });
    if (b.google && b.agenda) events();
    if (b.google) sections.push({ title: b.agenda ? 'Email' : 'Today’s events and email', note: b.google === 'login' ? 'I can’t see these right now because your Google login has expired.' : 'I couldn’t reach Google just now, so these are missing. Try again in a minute.', signIn: b.google === 'login', rows: [] });
    else {
      if (Array.isArray(b.leads)) sections.push({ title: 'Enquiries to answer', rows: b.leads.map((l) => ({ time: l.urgent ? 'Urgent' : l.waiting ? 'Over a day' : 'New', text: l.name, note: l.what })), empty: 'No enquiries waiting for a reply.' });
      events();
      sections.push({ title: 'Important unread email', rows: b.emails.map((e) => ({ time: e.shown, text: e.from, note: e.subject })), empty: 'No important unread email.' });
    }
    sections.push({ title: 'Reminders today', rows: b.reminders.map((r) => ({ time: r.time, text: r.text })), empty: 'No reminders today.' });
    return { sections };
  }
  /** The 80% warning (settings.html "Warnings and stops"): the numbers are always the latest. */
  function spendCard(rec) {
    const v = spend.view();
    return {
      key: rec.key, kind: 'spend', silent: !!rec.silent, quiet: !!rec.quiet, heading: `Spending · ${v.month}`,
      title: 'You’ve used 80% of this month’s limit.', lines: [warningLine(v)],
      buttons: [['OK', 'dismiss', true], ['Change limit', 'settings']],
      notify: { title: 'You’ve used 80% of this month’s limit', body: `${v.chip} · Click to open ${assistantName()}` },
    };
  }
  function awayCard(t) {
    const a = state.away;
    const rows = [];
    for (const key of a.keys) {
      if (key.startsWith('rem|')) {
        const r = reminders.get(key.slice(4));
        if (!r || r.state !== 'missed') continue;
        const due = r.snoozeUntil || r.dueAt;   // a snoozed one was due again at its snooze time
        rows.push({ key, at: due, time: hhmm(due), text: `Reminder: ${shownText(r.text)}`, snooze: true });
      } else {
        const rec = state.records[key];
        if (!rec || rec.state !== 'missed') continue;
        const m = meetings.find((x) => x.key === key);
        rows.push({ key, at: rec.alertAt, time: hhmm(rec.alertAt), text: `Meeting heads-up: ${m ? m.title : 'a meeting'} (${hhmm(rec.start)})`, tag: 'Missed' });
      }
    }
    if (!rows.length) return null;
    rows.sort((x, y) => x.at - y.at);
    return { key: 'away', kind: 'away', silent: true, heading: 'While you were away', title: '', lines: [`${assistantName()} was closed ${hhmm(a.from)}–${hhmm(a.to)}`], rows, buttons: [['Got it', 'gotit', true]] };
  }

  /** What is on screen now, newest first. Alerts whose event has gone (moved, cancelled) drop out. */
  function views(t, scope) {
    const out = [];
    for (const r of reminders.all()) {
      if (r.state !== 'showing') continue;
      out.push({ at: r.shownAt || r.dueAt, view: reminderCard(r, t, r) });
    }
    for (const rec of Object.values(state.records)) {
      if (rec.kind === 'headsup' && rec.state === 'showing') {
        const m = meetings.find((x) => x.key === rec.key);
        if (m) out.push({ at: rec.shownAt, view: meetingCard(m, t, rec) });
      } else if (rec.kind === 'brief' && (rec.state === 'showing' || rec.state === 'open') && rec.day === localDay(t)) {
        out.push({ at: rec.shownAt, view: briefCard(rec, t, scope) });
      } else if (rec.kind === 'spend' && rec.state === 'showing' && spend?.view().state === 'warning') {
        // (Past 100% the Paused notice says it instead; under 80% again, after a raised limit, it's old news.)
        out.push({ at: rec.shownAt, view: spendCard(rec) });
      }
    }
    return out.sort((a, b) => b.at - a.at).map((x) => x.view);
  }

  /**
   * The page's regular ask. Brings due things on screen, marks what came due while Jarvis was
   * closed as missed, and returns { alerts, away, announce, google }. `announce` lists what has
   * just come up (chime, voice, notification), once: each is { key, say, silent }.
   */
  async function poll(scope = null) {
    const t = now();
    const since = state.lastSeenAt;
    const away = since != null && t - since > AWAY_MS;
    const cfg = settings.get();
    const quiet = inQuietHours(t, cfg);
    // Anything that comes up in the same ask as "While you were away" is silent too (no burst of chimes).
    const silent = quiet || away;
    const announce = [];
    const missed = [];
    let changed = false;
    const show = (rec, say, extra = {}) => { Object.assign(rec, { state: 'showing', shownAt: t, silent, quiet, announced: true }, extra); announce.push({ key: rec.key, say, silent, quiet }); changed = true; };

    // Reminders (AC-37, AC-39)
    for (const r of reminders.all()) {
      const dueNow = (r.state === 'pending' && r.dueAt <= t) || (r.state === 'snoozed' && r.snoozeUntil <= t);
      if (!dueNow) continue;
      if (away) { reminders.update(r, { state: 'missed', missedAt: t }); missed.push(`rem|${r.id}`); log({ kind: 'reminder', state: 'missed' }); continue; }
      const dueAt = r.state === 'snoozed' ? r.snoozeUntil : r.dueAt;
      reminders.update(r, { state: 'showing', shownAt: t, silent, quiet });
      announce.push({ key: `rem|${r.id}`, say: alertLine(r, dueAt), silent, quiet });
      log({ kind: 'reminder', state: 'shown', silent });
    }

    // Meeting heads-ups (AC-41)
    await refreshCalendar();
    const lead = cfg.headsUpMinutes * MINUTE;
    for (const m of meetings) {
      const alertAt = m.start - lead;
      if (alertAt > t) continue;
      // Already shown or dismissed under another copy's key: the same alert.
      m.key = [m.key, ...(m.aliases || [])].find((k) => state.records[k]) || m.key;
      const rec = state.records[m.key];
      if (!rec) {
        const fresh = { key: m.key, kind: 'headsup', start: m.start, alertAt, at: t };
        if (m.start > t) { state.records[m.key] = fresh; show(fresh, headsUpLine(m, Math.ceil((m.start - t) / MINUTE))); log({ kind: 'headsup', state: 'shown', silent }); }
        else if (away && alertAt > since) { state.records[m.key] = { ...fresh, state: 'missed' }; missed.push(m.key); changed = true; log({ kind: 'headsup', state: 'missed' }); }
        // Otherwise it started before Jarvis was looking: nothing to say about it.
        continue;
      }
      if (rec.state === 'snoozed' && rec.snoozeUntil <= t) {
        if (away) { rec.state = 'missed'; missed.push(m.key); changed = true; continue; }
        show(rec, headsUpLine(m, Math.ceil((m.start - t) / MINUTE)));
      }
    }

    // The morning brief (AC-40): once a day, at its time or the first open after it.
    const day = localDay(t);
    const briefKey = `brief|${day}`;
    if (t >= atToday(t, cfg.briefTime) && !state.records[briefKey]) {
      const rec = { key: briefKey, kind: 'brief', day, at: t };
      state.records[briefKey] = rec;        // claimed first, so two asks at once offer it once
      try { await briefData(t, { fresh: true, scope }); } catch (err) { logs?.error('brief', err); }
      show(rec, t < atToday(t, '12:00') ? 'Morning. Want your brief?' : 'Your morning brief is ready. Want to hear it?');
      log({ kind: 'brief', state: 'offered', silent });
    } else if (['showing', 'open'].includes(state.records[briefKey]?.state) ) {
      // Still on screen after a restart: its lists are read again (they are never saved).
      try { await briefData(t, { scope }); } catch (err) { logs?.error('brief', err); }
    }

    // The 80% spending warning (AC-45): once a month, on screen and out loud (silent in quiet hours).
    // The spend file remembers that it was given, so a restart never repeats it.
    if (spend?.takeWarning()) {
      const rec = { key: `spend80|${monthKey(t)}`, kind: 'spend', at: t };
      state.records[rec.key] = rec;
      show(rec, warningSpoken(spend.view()));
      log({ kind: 'spend', state: 'shown', silent });
    }

    if (missed.length) {
      state.away = state.away ? { from: Math.min(state.away.from, since), to: t, keys: [...new Set([...state.away.keys, ...missed])] } : { from: since, to: t, keys: missed };
      changed = true;
    }
    state.lastSeenAt = t;
    // The "last seen" time is saved now and then (enough to spot a closed window after a restart).
    if (changed || savedSeenAt == null || t - savedSeenAt > 30 * 1000 || t < savedSeenAt) persist();
    return {
      alerts: views(t, scope), away: state.away ? awayCard(t) : null, announce,
      google: calendarProblem, googleAccount: problemLabel,
    };
  }

  /** One reminder's alert record in the shape the actions use. */
  function target(key) {
    if (key.startsWith('rem|')) {
      const r = reminders.get(key.slice(4));
      return r ? { kind: 'reminder', r } : null;
    }
    const rec = state.records[key];
    return rec ? { kind: rec.kind, rec } : null;
  }

  /**
   * A click (or a spoken answer) on an alert: 'complete' (reminders) | 'dismiss' | 'snooze' |
   * 'join' | 'gotit' (the away card) | 'show'. Returns { ok, key, state, line? } or { ok: false } when there is no such alert.
   */
  function act(key, action) {
    const t = now();
    key = String(key || '');
    if (key === 'away' && action === 'gotit') {
      // "Got it" closes the summary. Meeting heads-ups listed are over with; reminders stay
      // unresolved (Overdue) until marked done or dismissed.
      for (const k of state.away?.keys || []) {
        const x = target(k);
        if (x?.rec && x.rec.state === 'missed') x.rec.state = 'dismissed';
      }
      state.away = null;
      persist();
      log({ kind: 'away', state: 'dismissed' });
      return { ok: true, key, state: 'dismissed' };
    }
    const x = target(key);
    if (!x) return { ok: false };
    const live = x.kind === 'reminder' ? ['showing', 'missed', 'snoozed'].includes(x.r.state) || (x.r.state === 'pending' && x.r.dueAt <= t) : ['showing', 'open', 'missed', 'snoozed'].includes(x.rec.state);
    if (!live) return { ok: false, key, state: x.kind === 'reminder' ? x.r.state : x.rec.state };
    if (action === 'dismiss' || action === 'join' || (action === 'complete' && x.kind === 'reminder')) {
      const done = action === 'complete' ? 'completed' : 'dismissed';
      if (x.kind === 'reminder') reminders.resolve(x.r.id, done);
      else x.rec.state = 'dismissed';
      dropFromAway(key);
      persist();
      log({ kind: x.kind, state: done });
      return { ok: true, key, state: done };
    }
    if (action === 'snooze' && (x.kind === 'reminder' || x.kind === 'headsup')) {
      // A heads-up snoozed 10 minutes comes back no later than the meeting's start (alerts.html 10).
      const start = x.kind === 'headsup' ? x.rec.start : null;
      const until = start && start > t ? Math.min(t + SNOOZE_MS, start) : t + SNOOZE_MS;
      if (x.kind === 'reminder') reminders.update(x.r, { state: 'snoozed', snoozeUntil: until });
      else Object.assign(x.rec, { state: 'snoozed', snoozeUntil: until });
      dropFromAway(key);
      persist();
      log({ kind: x.kind, state: 'snoozed' });
      return { ok: true, key, state: 'snoozed', line: `Snoozed until ${hhmm(until)}`, say: `Snoozed until ${spokenTime(until)}.` };
    }
    return { ok: false, key };
  }
  function dropFromAway(key) {
    if (!state.away) return;
    state.away.keys = state.away.keys.filter((k) => k !== key);
    if (!state.away.keys.length) state.away = null;
  }

  /**
   * The brief opened: 'show' (lists on screen, from code) or 'play' (also the spoken version,
   * written by Claude in one reply, or by code if Claude can't be reached). Returns { view, say }.
   */
  async function openBrief(action, scope = null) {
    const t = now();
    const rec = state.records[`brief|${localDay(t)}`];
    if (!rec || !['showing', 'open'].includes(rec.state)) return { ok: false };
    const data = await briefData(t, { scope });
    const brief = briefFor(scope, t);
    rec.state = 'open';
    persist();
    let say = null;
    if (action === 'play') {
      if (!brief.spoken) {
        try {
          const text = speakBrief ? capBrief(await speakBrief(briefRequest(data))) : '';
          brief.spoken = text || briefFallback(data);
        } catch (err) {
          logs?.error('brief', err?.kind ? `the spoken brief failed (${err.kind})` : 'the spoken brief failed');
          brief.spoken = briefFallback(data);
        }
      }
      say = brief.spoken;
      log({ kind: 'brief', state: 'played', words: say.split(/\s+/).length });
    }
    return { ok: true, view: briefCard(rec, t, scope), say, combined: data.combined ?? null };
  }

  /** Is this alert on screen right now (for a spoken answer)? Its kind, or null. */
  function showingKind(key) {
    const x = target(String(key || ''));
    if (!x) return null;
    if (x.kind === 'reminder') return x.r.state === 'showing' ? 'reminder' : null;
    if (x.kind === 'brief') return x.rec.state === 'showing' ? 'brief' : null;   // an open brief has no question
    return x.rec.state === 'showing' ? x.kind : null;
  }

  return {
    poll, act, openBrief, showingKind, refreshCalendar, accountsChanged,
    /** Delete everything (Privacy page): forget what was shown; the file is already gone. */
    reset() { state.records = {}; state.away = null; accountsChanged(); },
    /** Test clock moved (test mode only): the jump is time Jarvis was open, not "away". */
    clockMoved(from) { if (state.lastSeenAt !== null && state.lastSeenAt >= from - AWAY_MS) state.lastSeenAt = now(); },
    /** The Reminders page and the reminder tools read reminders through this too. */
    reminderView: (r) => reminderView(r, now()),
    get calendarProblem() { return calendarProblem; },
  };
}

export { whenLabel };
