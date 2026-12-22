// What the window is looking at: the words for the Google account in the top bar, and which
// things belong to the open workspace. Pure, so it is tested in Node.

/**
 * The top bar's account line, from /api/google/status. An inherited account always says whose it is.
 * @param g  the server's view, or null when it couldn't be asked
 */
export function googleLine(g) {
  if (!g || typeof g.connected !== 'boolean') return 'Google account unknown';
  if (g.own) return g.connected ? g.account || 'Google connected' : 'Google not connected';
  return `${g.profileLabel} Google inherited · ${g.connected ? g.account || 'connected' : 'signed out'}`;
}

/** The dashboard's two views. "Everything" is only a way of looking, never a workspace. */
export const VIEWS = ['workspace', 'everything'];

/**
 * Does something saved under `itemScope` show for the open workspace or project `scope`?
 * No scope saved means Personal. server/dashboard.js keeps the same rule for what it sends.
 */
export function inView(itemScope, scope, view) {
  if (view === 'everything') return true;
  if (!scope) return false;                       // not known which workspace: show nothing of anyone's
  const s = itemScope || 'personal';
  // A workspace includes its projects. A project also sees what its workspace has, never a sibling's.
  return s === scope || s.startsWith(`${scope}/`) || (scope.includes('/') && s === scope.split('/')[0]);
}

// ---------------------------------------------------------------- the schedule: events and reminders

const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const startOfDay = (ms, add = 0) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + add); return +d; };

/**
 * The reminders still to come in this view (/api/reminders/list). Due and missed ones are not here:
 * they are things to do, and belong to Needs attention. A snoozed one counts when it comes back.
 */
export function comingReminders(coming = [], { scope, view, now }) {
  const all = coming.map((r) => ({ ...r, at: r.state === 'snoozed' && r.snoozeUntil ? r.snoozeUntil : r.at }))
    .filter((r) => r.state !== 'showing' && r.state !== 'missed' && r.at > now);
  const mine = all.filter((r) => inView(r.scope, scope, view)).sort((a, b) => a.at - b.at);
  return { mine, elsewhere: all.length - mine.length };
}

/** One day's list: all-day events first, then events and reminders in time order. */
export function dayEntries(dayStart, { events = [], reminders = [], now }) {
  const end = startOfDay(dayStart, 1);
  const here = events.filter((e) => e.start < end && Math.max(e.end, e.start + 1) > dayStart);
  const allDay = here.filter((e) => e.allDay).map((e) => ({ kind: 'event', at: dayStart, ...e }));
  const timed = [
    ...here.filter((e) => !e.allDay).map((e) => ({ kind: 'event', at: e.start, past: e.end <= now, ...e })),
    ...reminders.filter((r) => r.at >= dayStart && r.at < end).map((r) => ({ kind: 'reminder', ...r })),
  ].sort((a, b) => a.at - b.at);
  return [...allDay, ...timed];
}

/**
 * Next up: the event happening now, else the next one today or tomorrow. With neither, the next
 * reminder; failing that, the next event later in the week.
 */
export function nextUp({ events = [], reminders = [], now }) {
  const timed = events.filter((e) => !e.allDay).sort((a, b) => a.start - b.start);
  const current = timed.filter((e) => e.start <= now && now < e.end).at(-1);
  if (current) return { kind: 'event', now: true, at: current.start, ...current };
  const soon = timed.find((e) => e.start > now);
  if (soon && soon.start < startOfDay(now, 2)) return { kind: 'event', at: soon.start, ...soon };
  if (reminders.length) return { kind: 'reminder', ...reminders[0] };
  return soon ? { kind: 'event', at: soon.start, ...soon } : null;
}

/** "Today", "Tomorrow", "Thursday 24 December". */
export function dayName(ms, now) {
  if (sameDay(ms, now)) return 'Today';
  if (sameDay(ms, startOfDay(now, 1))) return 'Tomorrow';
  return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** "in 25 min", "in 2 h 5 min", "tomorrow", "in 3 days". */
export function untilText(at, now) {
  const mins = Math.max(1, Math.ceil((at - now) / 60000));
  if (mins < 60) return `in ${mins} min`;
  if (sameDay(at, now)) return `in ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
  const days = Math.round((startOfDay(at) - startOfDay(now)) / 86400000);
  return days === 1 ? 'tomorrow' : `in ${days} days`;
}
