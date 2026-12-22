// Jarvis's own spending meter (Step 4b, AC-44 to AC-47, docs/wireframes/settings.html).
//
// The server counts what each paid service was asked to do, prices it (server/prices.js) and keeps
// a monthly total. At 80% of the monthly limit Jarvis warns once (server/alerts.js shows the card);
// at 100% the server stops making paid requests: Claude replies are refused before Claude is called,
// ElevenLabs and Deepgram are refused, and the free voice and Chrome's listening take over.
// "Continue this month anyway" lifts that until the month ends, and is recorded with its time.
//
// Stored on this computer in data/spend/YYYY-MM.json, one file per month, so a new month starts at $0
// by itself. Counts and amounts only: never any words.

import fs from 'node:fs';
import path from 'node:path';
import { writeJsonFile } from './reminders.js';
import { claudeCost, voiceCost, fishCost, listenCost, DEFAULT_VOICE_PER_1K_CHARS, DEFAULT_LISTEN_PER_MINUTE, VOICE_PRICES_CHECKED } from './prices.js';

export const WARN_AT = 0.8;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12": the month on the Mac's own calendar. */
export function monthKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
/** "December" */
export const monthName = (ms) => MONTHS[new Date(ms).getMonth()];
/** Midnight on the 1st of the next month (local time): when the count starts again. */
export function nextMonthStart(ms) {
  const d = new Date(ms);
  return +new Date(d.getFullYear(), d.getMonth() + 1, 1);
}
/** "1 January" */
export const resetsOn = (ms) => `1 ${monthName(nextMonthStart(ms))}`;

/** "$6.40"; whole dollars without cents ("$20"). */
export function dollars(n) {
  const v = Math.max(0, Number(n) || 0);
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`;
}

const emptyMonth = (month) => ({ month, claude: {}, voiceChars: 0, fishBytes: 0, listenSeconds: 0, warnedAt: null, override: null, testDollars: 0 });
const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/** A month file as read from disk: only known fields, numbers only. */
function cleanMonth(raw, month) {
  const out = emptyMonth(month);
  if (!raw || raw.month !== month) return out;
  for (const [model, c] of Object.entries(raw.claude || {})) {
    if (!/^[\w.-]{1,60}$/.test(model) || !c || typeof c !== 'object') continue;
    out.claude[model] = { input: num(c.input), cacheRead: num(c.cacheRead), cacheWrite: num(c.cacheWrite), output: num(c.output), calls: num(c.calls), dollars: num(c.dollars) };
  }
  out.voiceChars = num(raw.voiceChars);
  out.fishBytes = num(raw.fishBytes);
  out.listenSeconds = num(raw.listenSeconds);
  out.warnedAt = typeof raw.warnedAt === 'string' ? raw.warnedAt : null;
  out.override = raw.override && typeof raw.override.at === 'string' ? { at: raw.override.at } : null;
  out.testDollars = num(raw.testDollars);
  return out;
}

/**
 * @param root      data folder (data/ or data/test-mode/), or null to keep everything in memory (tests)
 * @param settings  the settings store (server/alerts.js): monthlyLimit, voicePer1kChars, listenPerMinute
 * @param now       () => ms (the test clock in test mode)
 * @param safetyCap the most Claude calls one reply may make (server/brain.js), shown in Settings
 */
export function createSpendMeter({ root = null, settings, now = Date.now, logs = null, safetyCap = null } = {}) {
  const dir = root ? path.join(root, 'spend') : null;
  let state = null;

  const fileFor = (month) => (dir ? path.join(dir, `${month}.json`) : null);
  function read(month) {
    const file = fileFor(month);
    if (!file) return emptyMonth(month);
    try { return cleanMonth(JSON.parse(fs.readFileSync(file, 'utf8')), month); } catch (err) {
      if (err.code !== 'ENOENT') logs?.error('spend', `${month}.json could not be read (${err.code || 'not JSON'}); counting from $0`);
      return emptyMonth(month);
    }
  }
  /** This month's record; a new month starts a new file (the old one stays as a record). */
  function current() {
    const month = monthKey(now());
    if (!state || state.month !== month) state = read(month);
    return state;
  }
  const save = () => writeJsonFile(root, fileFor(state.month), state, logs, 'spend');

  function totals() {
    const s = current();
    const cfg = settings.get();
    const claude = Object.values(s.claude).reduce((sum, c) => sum + c.dollars, 0) + s.testDollars;
    const voice = voiceCost(s.voiceChars, cfg.voicePer1kChars) + fishCost(s.fishBytes) + listenCost(s.listenSeconds, cfg.listenPerMinute);
    const total = claude + voice;
    const limit = cfg.monthlyLimit;
    // `used` is worked out from the total in cents, so the chip, the % and the pause always agree.
    return { claude, voice, total, limit, used: limit > 0 ? round2(total) / limit : 1 };
  }
  const reached = () => totals().used >= 1;

  return {
    /** Are paid requests stopped right now? (100% reached and no override this month.) */
    blocked: () => reached() && !current().override,

    /** One Claude call's usage (from the API's usage numbers): counted and priced at once. */
    addClaude(model, usage) {
      if (!usage) return;
      const s = current();
      const id = String(model || 'unknown').slice(0, 60).replace(/[^\w.-]/g, '_');
      const c = s.claude[id] ||= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0, dollars: 0 };
      c.input += num(usage.input_tokens);
      c.cacheRead += num(usage.cache_read_input_tokens);
      c.cacheWrite += num(usage.cache_creation_input_tokens);
      c.output += num(usage.output_tokens);
      c.calls += 1;
      c.dollars += claudeCost(id, usage);
      save();
    },
    /** Characters sent to ElevenLabs to be spoken. */
    addVoiceChars(n) { if (num(n)) { current().voiceChars += Math.round(n); save(); } },
    /** Bytes of text sent to Fish Audio's paid model. */
    addFishBytes(n) { if (num(n)) { current().fishBytes += Math.round(n); save(); } },
    /** Seconds of audio streamed to Deepgram. */
    addListenSeconds(sec) { if (num(sec)) { current().listenSeconds += sec; save(); } },

    /** The 80% warning, once a month: true the first time it is due (and records that it was given). */
    takeWarning() {
      const s = current();
      if (s.warnedAt || totals().used < WARN_AT) return false;
      s.warnedAt = new Date(now()).toISOString();
      save();
      // Straight past 100%: the "Paused" notice says it all; no separate 80% card.
      return !reached();
    },

    /** "Continue this month anyway": paid requests go on until the month ends. Only at the limit. */
    continueAnyway() {
      const s = current();
      if (!reached()) return { ok: false };
      if (!s.override) { s.override = { at: new Date(now()).toISOString() }; save(); }
      logs?.event?.({ type: 'spend', state: 'override' });
      return { ok: true };
    },

    /** Test mode only (server/app.js checks): pretend this much has been spent on Claude this month. */
    setTestDollars(d) {
      const s = current();
      const t = totals();
      const want = Math.max(0, Number(d) || 0);
      s.testDollars = Math.max(0, want - (t.total - s.testDollars));
      if (want < WARN_AT * t.limit) s.warnedAt = null;   // so the 80% card can be tried again
      s.override = null;
      save();
    },

    /** What the page shows: the chip, Settings' Spending section, and the Paused notice. */
    view() {
      const t = totals();
      const s = current();
      const at = now();
      const state = t.used >= 1 ? (s.override ? 'override' : 'paused') : t.used >= WARN_AT ? 'warning' : 'ok';
      const of = `${dollars(round2(t.total))} of ${dollars(t.limit)}`;
      const cfg = settings.get();
      return {
        state,
        chip: state === 'paused' ? `Limit reached · ${of}` : state === 'warning' ? `${of} · ${percentOf(t.used)}% used` : of,
        month: monthName(at), resetsOn: resetsOn(at),
        claude: round2(t.claude), voice: round2(t.voice), total: round2(t.total), limit: t.limit,
        percent: percentOf(t.used), warnAt: round2(t.limit * WARN_AT),
        voicePer1kChars: cfg.voicePer1kChars, listenPerMinute: cfg.listenPerMinute,
        overrideAt: s.override?.at || null,
        safetyCap,
        // The Paused notice's words (AC-46), and where the voice price defaults came from.
        ...(state === 'paused' ? { notice: pausedText({ limit: t.limit, month: monthName(at), resetsOn: resetsOn(at) }) } : {}),
        defaults: { voicePer1kChars: DEFAULT_VOICE_PER_1K_CHARS, listenPerMinute: DEFAULT_LISTEN_PER_MINUTE, checked: VOICE_PRICES_CHECKED },
      };
    },
  };
}
const round2 = (n) => Math.round(n * 100) / 100;
// Whole percent, rounded down (79.9% is not yet 80%), ignoring floating-point dust.
const percentOf = (used) => Math.floor(used * 100 + 1e-9);

// ---------------------------------------------------------------- Jarvis's words (design-notes "Spending")

/** Spoken 80% warning: "Quick heads-up: you've used 16 of your 20 dollars for this month." */
export function warningSpoken(v) {
  return `Quick heads-up: you’ve used ${Math.floor(v.total)} of your ${Math.floor(v.limit)} dollars for this month.`;
}
/** The 80% card's line: "$16.10 of $20. I'll pause anything that costs money at $20. It resets on 1 January." */
export function warningLine(v) {
  return `${dollars(v.total)} of ${dollars(v.limit)}. I’ll pause anything that costs money at ${dollars(v.limit)}. It resets on ${v.resetsOn}.`;
}
/** The Paused notice (AC-46). */
export function pausedText(v) {
  return `You’ve used your ${dollars(v.limit)} for ${v.month}, so I’ve paused anything that costs money. Reminders, Memory and Activity still work. Everything starts again on ${v.resetsOn}.`;
}
/** Jarvis's reply to a message while paused: written here, no Claude call. */
export const PAUSED_REPLY = 'I’m paused because this month’s limit is reached. Raise the limit, or continue this month anyway, and I’ll answer.';
/** The safety cap was hit (AC-47): Jarvis stops and says so; it doesn't carry on by itself. */
export const CAP_LINE = 'I’ve stopped. That was taking far more steps than usual, which can mean I’m going round in circles. I won’t carry on unless you ask. A simpler request often works better.';
