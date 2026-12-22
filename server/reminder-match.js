// Which reminder did they mean? For "I've done the rent one" and "mark the Brian reminder done".
//
// Decided here, in code, so nothing is ever completed on a guess. Only unresolved reminders are
// looked at (never history), and only one is picked when it is clearly the one:
//   - Claude passes their words for it ("rent", "Brian"). Words they didn't say are not accepted.
//   - Every one of those words must fit the reminder. If two fit equally well, Jarvis asks.
//   - "that one" means the alert on top of the screen, or else the only one that is due.
//   - After Jarvis has asked, their very next message chooses among the ones it offered.

import { dueTime, stageOf, shownText, hhmm } from './reminders.js';
import { withoutName } from '../public/js/identity.js';

// Words that don't say which reminder.
const FILLER = new Set(('i ive im me my you we the a an that this it its one ones reminder reminders thing task '
  + 'done did do finished finish completed complete mark marked tick ticked check checked off dismiss dismissed clear cleared '
  + 'have has had is was are be been to for of on in at about with as from and please ok okay hey yes yeah yep correct '
  + 'right just now already all so also then well oh can could would will s ve m').split(' '));
const NEGATED = /\b(not|haven't|hasn't|didn't|isn't|wasn't|never|can't|couldn't|won't|don't)\b/;

const clean = (text) => String(text || '').toLowerCase().replace(/[’‘]/g, "'");
const tokens = (text) => withoutName(clean(text)).replace(/'s\b/g, '').replace(/'/g, '').match(/\d+(?::\d+)?|[\p{L}]+/gu) || [];
export const contentWords = (text) => [...new Set(tokens(text).filter((w) => !FILLER.has(w)))];

/** "call" fits "calling", "invoice" fits "invoices"; short words must be the same. */
const fits = (a, b) => a === b || (Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= 3 && (a.startsWith(b) || b.startsWith(a)));

/** Everything that can name a reminder: its words, its time, its day and its workspace. */
function namesOf(r, now, labelOf) {
  const d = new Date(dueTime(r));
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  const h12 = d.getHours() % 12 || 12;
  const mi = d.getMinutes();
  return [
    ...tokens(r.text), ...tokens(labelOf(r.scope)),
    hhmm(+d), mi ? `${h12}:${String(mi).padStart(2, '0')}` : String(h12), `${h12}${d.getHours() < 12 ? 'am' : 'pm'}`, d.getHours() < 12 ? 'am' : 'pm',
    d.toLocaleDateString('en-GB', { weekday: 'long' }).toLowerCase(), ...(days === 0 ? ['today'] : days === 1 ? ['tomorrow'] : days === -1 ? ['yesterday'] : []),
  ];
}

/**
 * @param open       every unresolved reminder
 * @param canSee     (reminder) => visible in this window's workspace or project
 * @param said       their own message
 * @param reference  Claude's copy of the words that say which one ("" for "that one")
 * @param topId      the reminder whose alert is on top of the screen, or null
 * @param offered    ids Jarvis asked about in its last reply
 * @param outcome    'done' | 'dismissed'
 * @returns { match } | { ask: [reminders] } | { elsewhere: reminder } | { none: true } | { refused: why }
 */
export function findReminder({ open, canSee, said, reference = '', topId = null, offered = [], outcome = 'done', now = Date.now(), labelOf = () => '' }) {
  if (!String(said || '').trim()) return { refused: 'They didn’t ask for this in a message.' };
  if (outcome === 'done' && NEGATED.test(clean(said))) return { refused: 'They may be saying it is not done.' };
  const heard = contentWords(said);
  // Only words they really said count.
  const words = contentWords(reference).filter((w) => heard.some((h) => fits(h, w)));
  if (contentWords(reference).length && !words.length) return { refused: 'Those aren’t their words.' };

  const mine = open.filter(canSee);
  const hits = (list, ws) => list.map((r) => {
    const names = namesOf(r, now, labelOf);
    return { r, hit: ws.filter((w) => names.some((n) => fits(n, w))) };
  });
  const whole = (list, ws) => hits(list, ws).filter((x) => x.hit.length === ws.length).map((x) => x.r);

  const asked = open.filter((r) => offered.includes(r.id));
  if (asked.length) {
    const among = words.length ? whole(asked, words) : asked.length === 1 && /\b(yes|yeah|yep|correct|that one)\b/.test(clean(said)) ? asked : [];
    if (among.length === 1) return { match: among[0] };
  }

  if (words.length) {
    const full = whole(mine, words);
    if (full.length === 1) return { match: full[0] };
    if (full.length > 1) return { ask: full };
    const part = hits(mine, words).filter((x) => x.hit.length).map((x) => x.r);
    if (part.length) return { ask: part };
    const other = whole(open.filter((r) => !canSee(r)), words);
    return other.length ? { elsewhere: other[0] } : { none: true };
  }

  // "That one": the alert on top of the screen (in sight, whatever workspace it was set in).
  const top = topId ? open.find((r) => r.id === topId) : null;
  const due = mine.filter((r) => ['due', 'overdue'].includes(stageOf(r, now)));
  const pick = top || (due.length === 1 ? due[0] : null);
  // Unless something else they said names a different one.
  if (pick && !hits(mine, heard).some((x) => x.r !== pick && x.hit.length)) return { match: pick };
  return mine.length ? { ask: due.length ? due : mine } : { none: true };
}

/** A choice, as Claude is given it. */
export const choiceLine = (r, label, when) => `- ${shownText(r.text)}${label ? ` [${label}]` : ''}, ${when}`;
