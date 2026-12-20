// Key Metrics: the owner's own numbers for the card under the orb (ported from Jarvis Studio).
// Typed in the small editor (stats-editor.js) and kept in Chrome's storage on this Mac. Shown only on
// the card: never sent to Jarvis's server, Claude, ElevenLabs or Deepgram, and never logged.
//
// Pure: tested in tests/hud-stats.test.js. Stored shape:
//   { title, items: [{ label, value }] (4 rows, empty rows kept), bar: { label, value } }

export const STATS_LIMITS = { title: 24, label: 24, value: 16, items: 4 };
export const DEFAULT_TITLE = 'Key metrics';      // shown (upper case) when no title is typed

const str = (x) => (typeof x === 'string' ? x : '');
const blankRow = () => ({ label: '', value: '' });

/** No stats at all: the first run, and "Clear stats". */
export function emptyStats() {
  return { title: '', items: [blankRow(), blankRow(), blankRow(), blankRow()], bar: blankRow() };
}

/**
 * Check stats before saving them, and when reading them back. Spaces at either end are trimmed.
 * Anything not shaped like stats is 'bad'; text over the limits is 'long' (the editor's boxes
 * never let it get that long).
 * @returns { ok: true, stats } | { ok: false, kind: 'bad' | 'long' }
 */
export function validateStats(raw) {
  if (raw == null) return { ok: true, stats: emptyStats() };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, kind: 'bad' };
  const items = raw.items ?? [];
  if (!Array.isArray(items) || items.length > STATS_LIMITS.items) return { ok: false, kind: 'bad' };
  const row = (r) => {
    if (r == null) return blankRow();
    if (typeof r !== 'object' || Array.isArray(r)) return null;
    if ((r.label != null && typeof r.label !== 'string') || (r.value != null && typeof r.value !== 'string')) return null;
    return { label: str(r.label).trim(), value: str(r.value).trim() };
  };
  if (raw.title != null && typeof raw.title !== 'string') return { ok: false, kind: 'bad' };
  const rows = items.map(row);
  const bar = row(raw.bar);
  if (rows.includes(null) || !bar) return { ok: false, kind: 'bad' };
  while (rows.length < STATS_LIMITS.items) rows.push(blankRow());
  const title = str(raw.title).trim();
  const tooLong = title.length > STATS_LIMITS.title
    || [...rows, bar].some((r) => r.label.length > STATS_LIMITS.label || r.value.length > STATS_LIMITS.value);
  if (tooLong) return { ok: false, kind: 'long' };
  return { ok: true, stats: { title, items: rows, bar } };
}

/** Stats as saved, or none: a damaged entry reads as no stats (never an error). */
export function readStats(saved) {
  const out = validateStats(saved);
  return out.ok ? out.stats : emptyStats();
}

/**
 * What the HUD card shows: rows with both a label and a value, in typed order (gaps closed up,
 * at most 4); the progress bar if it has a value; the title, or "Key metrics" when none is typed.
 * `items` empty = the card keeps its standard readouts (big status word, LOAD / SYNC / RUNTIME).
 */
export function shownStats(hudStats) {
  const s = readStats(hudStats);
  const items = s.items.filter((r) => r.label && r.value).slice(0, STATS_LIMITS.items);
  const bar = s.bar.value ? { label: s.bar.label, value: s.bar.value, pct: barPercent(s.bar.value) } : null;
  return { title: s.title || DEFAULT_TITLE, items, bar };
}

/** True when the card would show the owner's stats (at least one complete row). */
export const hasStats = (hudStats) => shownStats(hudStats).items.length > 0;

/**
 * How full the progress bar is, from what was typed: "62%" -> 62; "7,400 / 10,000" or
 * "7400 of 10000" -> 74; a plain number from 0 to 100 is a percentage. Kept between 0 and 100.
 * Anything else ("about 74k") -> null: shown as text, with no bar.
 */
export function barPercent(value) {
  const s = str(value).replace(/,/g, '');
  const clamp = (x) => Math.max(0, Math.min(100, x));
  let m = /(-?\d*\.?\d+)\s*%/.exec(s);
  if (m) return clamp(Number(m[1]));
  m = /(\d*\.?\d+)\s*(?:\/|of)\s*(\d*\.?\d+)/i.exec(s);
  if (m && Number(m[2]) > 0) return clamp((Number(m[1]) / Number(m[2])) * 100);
  m = /^\s*(\d*\.?\d+)\s*$/.exec(s);
  if (m && Number(m[1]) <= 100) return Number(m[1]);
  return null;
}

/**
 * The first number in a value, for the count-up: "$30,000" -> { pre: '$', target: 30000, dec: 0,
 * commas: true, post: '' }; "12.4K followers" -> { pre: '', target: 12.4, dec: 1, post: 'K followers' }.
 * null when there's no number (the value simply appears).
 */
export function countUpParts(value) {
  const m = /^(.*?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(.*)$/s.exec(str(value));
  if (!m) return null;
  return {
    pre: m[1], target: Number.parseFloat((m[2] + (m[3] || '')).replace(/,/g, '')),
    dec: m[3] ? m[3].length - 1 : 0, commas: m[2].includes(','), post: m[4],
  };
}

/** The value with its first number at x, decimals and commas as typed: (parts of "$30,000", 1500) -> "$1,500". */
export function formatCount(parts, x) {
  let s = Math.max(0, x).toFixed(parts.dec);
  if (parts.commas) {
    const [whole, frac] = s.split('.');
    s = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac != null ? `.${frac}` : '');
  }
  return parts.pre + s + parts.post;
}

/** The count-up's easing over its 1.2 s: fast at first, settling on the typed value. */
export const easeOut = (u) => 1 - (1 - Math.min(1, Math.max(0, u))) ** 3;
export const COUNT_UP_MS = 1200;

/**
 * Rows that are half filled (kept as typed, but not shown on the HUD), for the editor:
 * [{ row: 0..3, missing: 'label' | 'value' }].
 */
export function halfRows(hudStats) {
  return readStats(hudStats).items.flatMap((r, i) => {
    if (r.label && !r.value) return [{ row: i, missing: 'value' }];
    if (!r.label && r.value) return [{ row: i, missing: 'label' }];
    return [];
  });
}

// ------------------------------------------------------------------ saving on this Mac

/** Where the numbers live in Chrome's storage (through the settings wrapper in chat-mode.js). */
export const STATS_KEY = 'jarvis.hudStats';

/** The saved numbers, or none. A damaged entry reads as none. */
export function loadStats(settings) {
  try { return readStats(JSON.parse(settings.get(STATS_KEY, 'null'))); } catch { return emptyStats(); }
}

/** Save the numbers. False when they were refused or Chrome's storage is switched off. */
export function saveStats(settings, raw) {
  const out = validateStats(raw);
  if (!out.ok) return false;
  const text = JSON.stringify(out.stats);
  settings.set(STATS_KEY, text);
  return settings.get(STATS_KEY, '') === text;      // set() hides a blocked storage, so look
}

// ------------------------------------------------------------------ the editor's wording

export const STATS_WORDS = {
  barHint: 'For a bar, type a percentage (62%) or two numbers (7,400 / 10,000).',
  barText: 'Shown as text only. For a bar, type a percentage (62%) or two numbers (7,400 / 10,000).',
  noLabel: 'Add a label for this value, or clear it. Until then this row isn’t shown.',
  noValue: 'Add a value for this label, or clear it. Until then this row isn’t shown.',
  saved: 'Saved on this Mac',
  notSaved: 'Not saved: Chrome’s storage is switched off for this page.',
};

/** "15/16", shown once a box is within 4 characters of its limit; '' before that. */
export const charCount = (n, limit) => (n >= limit - 4 ? `${n}/${limit}` : '');
