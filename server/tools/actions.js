// Propose tools (Steps 3b and 3c, AC-27 to AC-29, AC-31, AC-33): Claude asks for an event to be
// added, moved or removed, or an email to be sent, and these tools turn that into an approval card.
//
// They never change anything. They check the details, work out the exact Google request here in
// code (times in the Mac's time zone, the raw email bytes, invitations), and hand a frozen
// proposal to ctx.propose, which shows the card. Only the owner's click or their own "yes", judged in
// code (server/approvals.js), can run it. These tools get only the Google reader, never the writer.
//
// Addresses are never invented (tools/people.js). Moves and removals are only for events the owner
// organises or that have no other guests. A repeating event changes only that one occurrence.
//
// activity_today reads the Activity record for "what have you done today?" (AC-35).

import { buildMessage, newMessageId, toRaw } from '../email-raw.js';
import { resolvePerson, personText, firstName, notePeople, parseAddressList } from './people.js';
import {
  parseDay, atTime, dayName, clock, sameDay, timeZone, oneLine, header, guarded, fetchEvents, eventPeople, eventRef, noteEmailPeople, neutralise,
} from './google.js';
import { activityRow } from '../activity.js';

const str = (v) => (typeof v === 'string' ? v : '');
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MINUTE = 60 * 1000;
export const MAX_EVENT_MINUTES = 12 * 60;
export const MAX_GUESTS = 20;
export const MAX_EMAIL_CHARS = 20000;
export const MAX_RECIPIENTS = 10;

const problem = (result) => ({ result, needsReply: true, isError: true });
const two = (n) => String(n).padStart(2, '0');

/** "Friday 20 November 2026" */
export const fullDay = (d) => `${dayName(d)} ${d.getFullYear()}`;
/** "30 minutes", "1 hour", "1 hour 30 minutes" */
export function lengthText(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const hs = h ? `${h} hour${h === 1 ? '' : 's'}` : '';
  const ms = m ? `${m} minute${m === 1 ? '' : 's'}` : '';
  return [hs, ms].filter(Boolean).join(' ');
}
/** "15:00–15:30", or "23:30–00:30 on Saturday 21 November" when it ends on another day. */
export const spanText = (start, end) => `${clock(start)}–${clock(end)}${sameDay(start, end) ? '' : ` on ${dayName(end)}`}`;
/** The time with its offset from UTC, as Google wants it: 2026-11-20T15:00:00+00:00. */
export function isoLocal(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}:00${sign}${two(Math.floor(a / 60))}:${two(a % 60)}`;
}
/** A 20-character Jarvis-made event id (base32hex: 0-9 and a-v), so a repeat can't make a second event. */
export function newEventId(random = Math.random) {
  const chars = '0123456789abcdefghijklmnopqrstuv';
  let id = 'jarvis';
  for (let i = 0; i < 20; i++) id += chars[Math.floor(random() * 32)];
  return id;
}

/**
 * The exact start and end, worked out here in the Mac's time zone: { start, end } or { error }.
 * A time that doesn't exist on that day (the hour skipped when the clocks go forward) is refused.
 */
export function eventTimes(date, startTime, minutes, now = Date.now()) {
  const day = parseDay(date);
  if (!day) return { error: 'The date must be a real day written as YYYY-MM-DD.' };
  const t = str(startTime).trim();
  if (!HHMM.test(t)) return { error: 'The start time must be HH:MM, 24-hour.' };
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > MAX_EVENT_MINUTES) return { error: `The length must be a whole number of minutes from 5 to ${MAX_EVENT_MINUTES}.` };
  const start = atTime(day, t);
  const [, h, m] = HHMM.exec(t);
  if (start.getHours() !== Number(h) || start.getMinutes() !== Number(m)) {
    return { error: `${t} doesn't exist on ${dayName(start)}: the clocks go forward that night. Ask the owner for another time.` };
  }
  if (+start < now) return { error: 'That time has already passed. Check the day with the owner.' };
  // Minutes are real minutes, so an event across a clock change still lasts exactly that long.
  return { start, end: new Date(+start + minutes * MINUTE) };
}

/** "Clashes with: Studio session, 14:30–16:00." for busy events overlapping [start, end). */
async function clashes(google, start, end, session, skipId = null) {
  const dayFrom = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const dayTo = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
  const events = await fetchEvents(google, dayFrom, dayTo, session);
  const hit = events.filter((e) => e.blocks && e.id !== skipId && e.start < end && e.end > start);
  return hit.map((e) => `${e.title}, ${spanText(e.start, e.end)}`);
}

/** The guests asked for, each one known: { people } or { error } (a sentence for Claude). */
function resolveAll(session, names, what) {
  const list = Array.isArray(names) ? names.map((n) => str(n).trim()).filter(Boolean) : [];
  if (list.length > (what === 'guest' ? MAX_GUESTS : MAX_RECIPIENTS)) return { error: `That is too many people for one ${what === 'guest' ? 'event' : 'email'}.` };
  const people = [];
  for (const name of list) {
    const r = resolvePerson(session, name);
    if (r.several) {
      return { error: `More than one person matches "${oneLine(name, 80)}": ${r.several.map(personText).join(' and ')}. Ask the owner which one they mean, then pass that address. Don't guess.` };
    }
    if (!r.person) {
      return { error: `The app doesn't know an email address for "${oneLine(name, 80)}" from this conversation, and never makes one up. `
        + 'Search their email for that person first (search_email, for example "from:Sara"), or ask the owner for the address. Don\'t guess.' };
    }
    if (!people.some((p) => p.address === r.person.address)) people.push(r.person);
  }
  return { people };
}

/** "Your main calendar", or which one when there is more than one. */
const calendarName = (ctx, target) => (target && ctx.agenda.several() ? `${target.label}${target.email ? ` (${target.email})` : ''}` : 'Your main calendar');

/** "Sara will get an email invitation." / "Sara and Ali will get …" / "They'll get …" */
function guestNote(people, what) {
  if (!people.length) return '';
  const names = people.map(firstName);
  const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : 'They';
  const verb = who === 'They' ? 'They’ll' : `${who} will`;
  return what === 'invite' ? `${verb} get an email invitation.` : what === 'change' ? `${verb} get an email about the change.` : `${verb} get a cancellation email.`;
}

/** The result Claude gets once a card is up. */
function onScreen(summary, tool, extra = '') {
  return `The approval card is on screen now, waiting for the owner: ${summary}.${extra} Nothing has happened yet: don't say it's done, sent, booked or changed. `
    + 'In one short sentence, ask whether to go ahead (for example "Here\'s the call. Shall I add it?"). Only the owner can approve it, by clicking the card or saying yes; you can\'t. '
    + `If they ask for a change, call ${tool} again with the change: the new card replaces this one.`;
}

/** Show the card (ctx.propose) and tell Claude it is waiting. */
function showCard(ctx, draft, summary, tool, extra) {
  const out = ctx.propose(draft);
  if (out.busy) return problem('Another approved action is running right now. Wait for it to finish, then try again.');
  return { result: onScreen(summary, tool, extra), needsReply: true, events: out.views.map((v) => ({ type: 'action', action: v })) };
}

// ---------------------------------------------------------------- add an event (AC-27)

export const proposeEventTool = {
  definition: {
    name: 'propose_event',
    description: 'Put an approval card on screen to add an event to the owner\'s main Google Calendar, for "book a call with Sara on Friday at 3 '
      + 'for 30 minutes". Nothing is added until the owner approves the card. Work out the date from the local time note. Guests are names or '
      + 'addresses that came up in their email or calendar in this conversation, or that they gave you; if the app doesn\'t know a guest\'s '
      + 'address, search their email for them first. Use an empty list for no guests. If they change their mind ("make it 4pm"), call this again '
      + 'with the new details.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The event title, for example "Call with Sara".' },
        date: { type: 'string', description: 'The day, YYYY-MM-DD, in their local time.' },
        start_time: { type: 'string', description: 'The start, HH:MM, 24-hour, in their local time.' },
        minutes: { type: 'integer', description: 'How long it lasts, in minutes (30 if they didn\'t say).' },
        guests: { type: 'array', items: { type: 'string' }, description: 'People to invite: the name they used ("Sara") or an address. Empty for none.' },
        calendar: { type: 'string', description: '"" for this window\'s workspace (the usual choice), or the one workspace or project id whose calendar they named. If their words point to more than one, ask which before calling this.' },
      },
      required: ['title', 'date', 'start_time', 'minutes', 'guests', 'calendar'],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  lookup: 'calendar',
  run: guarded('calendar', async (input, ctx) => {
    const { session, now = Date.now } = ctx;
    const target = ctx.agenda?.target(input.calendar);
    if (target?.error) return problem(target.error);
    if (target && !target.connected) return problem(`The ${target.label} calendar isn't connected. Tell the owner: "The ${target.label} Google account needs signing in first."`);
    const google = target?.reader ?? ctx.google;
    // Another account's calendar: its details are for this reply only.
    if (target?.foreign) ctx.combined?.([target.label], 'change');
    const title = oneLine(input.title, 200);
    if (!title) return problem('The event needs a title.');
    const t = eventTimes(input.date, input.start_time, input.minutes, now());
    if (t.error) return problem(t.error);
    const guests = resolveAll(session, input.guests, 'guest');
    if (guests.error) return problem(guests.error);
    const clash = await clashes(google, t.start, t.end, target?.foreign ? null : session);
    const people = guests.people;
    const id = newEventId();
    const when = `${dayName(t.start)}, ${spanText(t.start, t.end)}`;
    const lines = [
      { label: 'Title', value: title },
      { label: 'Date', value: fullDay(t.start) },
      { label: 'Time', value: `${spanText(t.start, t.end)} (${lengthText(input.minutes)})` },
      ...(people.length ? [{ label: 'Attendees', value: people.map(personText).join(', '), note: guestNote(people, 'invite') }] : []),
      { label: 'Calendar', value: calendarName(ctx, target) },
      ...(clash.length ? [{ label: 'Clashes with', value: clash.join('; '), warn: true }] : []),
    ];
    const zone = timeZone();
    const draft = {
      kind: 'event-add',
      card: { lines },
      facts: { title, when, short: `${title}, ${clock(t.start)}`, guests: people.map(firstName) },
      plan: {
        // Invitations go out only when there are guests (and the card says so).
        send: {
          method: 'calendar events insert',
          params: { calendarId: 'primary', sendUpdates: people.length ? 'all' : 'none' },
          body: {
            id, summary: title,
            start: { dateTime: isoLocal(t.start), timeZone: zone }, end: { dateTime: isoLocal(t.end), timeZone: zone },
            ...(people.length ? { attendees: people.map((p) => ({ email: p.address, ...(p.name ? { displayName: p.name } : {}) })) } : {}),
          },
        },
        check: { eventId: id },
      },
    };
    return showCard(ctx, { ...draft, target }, `add "${title}" on ${when}${people.length ? `, inviting ${people.map(firstName).join(' and ')}` : ''}`, 'propose_event',
      clash.length ? ` It clashes with ${clash.join(' and ')}: mention that.` : '');
  }),
};

// ---------------------------------------------------------------- move or remove an event (AC-28)

/** The event behind a ref, fresh from Google, and whether Jarvis may change it. */
async function eventToChange(ctx, ref) {
  const { session } = ctx;
  const known = session?.eventRefs instanceof Map ? session.eventRefs.get(str(ref).trim()) : null;
  const id = known?.id;
  if (!id) return { error: problem('That isn\'t an event ref from this conversation. Use calendar_events to find the event first, then pass the ref it gives.') };
  // The ref says whose calendar it is on; nothing Claude says can move the change elsewhere.
  const target = ctx.agenda?.target(known.scope || '');
  if (target && (target.error || (known.account && target.id !== known.account))) return { error: problem('The Google account for that event has changed. Look it up again with calendar_events.') };
  const google = target?.reader ?? ctx.google;
  if (target?.foreign) ctx.combined?.([target.label], 'change');
  let item;
  try {
    item = await google.call('calendar events get', { calendarId: 'primary', eventId: id });
  } catch (err) {
    if (err?.status === 404 || err?.status === 410) return { error: problem('That event is no longer on their calendar. Tell the owner so.') };
    throw err;
  }
  if (!item || item.status === 'cancelled') return { error: problem('That event is no longer on their calendar. Tell the owner so.') };
  if (!target?.foreign) notePeople(session, eventPeople(item));
  const title = oneLine(item.summary || 'Busy', 120);
  const others = (Array.isArray(item.attendees) ? item.attendees : []).filter((a) => a && a.email && !a.self && !a.resource)
    .map((a) => ({ name: oneLine(a.displayName || '', 120), address: String(a.email).toLowerCase() }));
  // Only events they organises: other people's meetings are theirs to change, even when the guest
  // list looks empty (an organiser can hide it, and then Google shows a guest only themselves; BUG-56).
  // Google always names the organiser; an event with none at all is treated as their own.
  const organiser = item.organizer;
  if (organiser && organiser.self !== true) {
    const by = oneLine(organiser.displayName || organiser.email || 'someone else', 120);
    return { error: { result: `The app can't change this one. Tell the owner plainly: "${title} was set up by ${by}, so I can't change it for you. You'd need to do that in Google Calendar."`, needsReply: true } };
  }
  if (!item.start?.dateTime) {
    return { error: { result: `The app can only change events with a start and end time. Tell the owner: "${title} is an all-day event, so you'd need to change it in Google Calendar."`, needsReply: true } };
  }
  const start = new Date(item.start.dateTime), end = new Date(item.end?.dateTime || item.start.dateTime);
  const calendar = ctx.agenda?.several() ? [{ label: 'Calendar', value: calendarName(ctx, target) }] : [];
  return { id, item, title, others, start, end, recurring: !!item.recurringEventId, target, google, calendar };
}

export const proposeEventChangeTool = {
  definition: {
    name: 'propose_event_change',
    description: 'Put an approval card on screen to move one event on the owner\'s main calendar to a new time ("move the design review to 11"). '
      + 'Use calendar_events first and pass the event\'s ref. Give only what changes; null keeps the date, start time or length as it is. '
      + 'A repeating event changes only that one time. Nothing changes until the owner approves the card.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        event_ref: { type: 'string', description: 'The ref calendar_events gave for the event, for example "e3".' },
        new_date: { type: ['string', 'null'], description: 'The new day, YYYY-MM-DD, or null to keep the day.' },
        new_start_time: { type: ['string', 'null'], description: 'The new start, HH:MM 24-hour, or null to keep the start time.' },
        new_minutes: { type: ['integer', 'null'], description: 'The new length in minutes, or null to keep the length.' },
      },
      required: ['event_ref', 'new_date', 'new_start_time', 'new_minutes'],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  lookup: 'calendar',
  run: guarded('calendar', async (input, ctx) => {
    const ev = await eventToChange(ctx, input.event_ref);
    if (ev.error) return ev.error;
    const { now = Date.now } = ctx;
    const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
    const minutes = input.new_minutes == null ? Math.round((ev.end - ev.start) / MINUTE) : input.new_minutes;
    const t = eventTimes(input.new_date || ymd(ev.start), input.new_start_time || clock(ev.start), minutes, now());
    if (t.error) return problem(t.error);
    if (+t.start === +ev.start && +t.end === +ev.end) return problem('That is the time it already has. Ask the owner what to change.');
    const clash = await clashes(ev.google, t.start, t.end, ev.target?.foreign ? null : ctx.session, ev.id);
    const nowWhen = `${dayName(ev.start)}, ${spanText(ev.start, ev.end)}`;
    const newWhen = `${dayName(t.start)}, ${spanText(t.start, t.end)}`;
    const lines = [
      { label: 'Title', value: ev.title },
      { label: 'Now', value: nowWhen },
      ...ev.calendar,
      { label: 'New time', value: newWhen },
      ...(ev.recurring ? [{ label: 'Repeats', value: 'Only this one, not the whole series' }] : []),
      ...(ev.others.length ? [{ label: 'Attendees', value: ev.others.map((p) => p.name || p.address).join(', '), note: guestNote(ev.others, 'change') }] : []),
      ...(clash.length ? [{ label: 'Clashes with', value: clash.join('; '), warn: true }] : []),
    ];
    const zone = timeZone();
    const draft = {
      kind: 'event-move',
      card: { lines },
      facts: { title: ev.title, when: nowWhen, newWhen, newShort: clock(t.start), short: `${ev.title} to ${clock(t.start)}`, guests: ev.others.map(firstName) },
      plan: {
        send: {
          method: 'calendar events patch',
          params: { calendarId: 'primary', eventId: ev.id, sendUpdates: ev.others.length ? 'all' : 'none' },
          body: { start: { dateTime: isoLocal(t.start), timeZone: zone }, end: { dateTime: isoLocal(t.end), timeZone: zone } },
        },
        check: { eventId: ev.id, start: +t.start, end: +t.end },
      },
    };
    return showCard(ctx, { ...draft, target: ev.target }, `move "${ev.title}" from ${nowWhen} to ${newWhen}${ev.recurring ? ' (only this one, not the whole series)' : ''}`, 'propose_event_change',
      clash.length ? ` It would clash with ${clash.join(' and ')}: mention that.` : '');
  }),
};

export const proposeEventRemoveTool = {
  definition: {
    name: 'propose_event_remove',
    description: 'Put an approval card on screen to remove one event from the owner\'s main calendar ("cancel lunch on Friday"). Use calendar_events '
      + 'first and pass the event\'s ref. A repeating event is removed only that one time. Nothing is removed until the owner approves the card.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { event_ref: { type: 'string', description: 'The ref calendar_events gave for the event, for example "e3".' } },
      required: ['event_ref'],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  lookup: 'calendar',
  run: guarded('calendar', async (input, ctx) => {
    const ev = await eventToChange(ctx, input.event_ref);
    if (ev.error) return ev.error;
    const when = `${dayName(ev.start)}, ${spanText(ev.start, ev.end)}`;
    const lines = [
      { label: 'Title', value: ev.title },
      { label: 'When', value: when },
      ...ev.calendar,
      ...(ev.recurring ? [{ label: 'Repeats', value: 'Only this one, not the whole series' }] : []),
      ...(ev.others.length ? [{ label: 'Attendees', value: ev.others.map((p) => p.name || p.address).join(', '), note: guestNote(ev.others, 'remove') }] : []),
    ];
    const draft = {
      kind: 'event-remove',
      card: { lines },
      facts: { title: ev.title, when, short: ev.title, guests: ev.others.map(firstName) },
      plan: {
        send: { method: 'calendar events delete', params: { calendarId: 'primary', eventId: ev.id, sendUpdates: ev.others.length ? 'all' : 'none' } },
        check: { eventId: ev.id },
      },
    };
    return showCard(ctx, { ...draft, target: ev.target }, `remove "${ev.title}" on ${when}${ev.recurring ? ' (only this one, not the whole series)' : ''}`, 'propose_event_remove');
  }),
};

// ---------------------------------------------------------------- write an email (AC-29)

/** Plain text exactly as it will be sent: other control characters go, line breaks and tabs stay. */
const cleanBody = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/^\s*\n|\s+$/g, '');

export const proposeEmailTool = {
  definition: {
    name: 'propose_email',
    description: 'Put an approval card on screen with an email for the owner to approve: a reply ("reply to Ali saying I\'ll send it Monday") or '
      + 'a new email. The card shows the full text exactly as it will be sent, and the owner can approve it, save it as a draft, or cancel. '
      + 'Nothing is sent until they approve. For a reply, pass the Id of the email being answered (from search_email, important_email or '
      + 'read_email); the app takes the address and subject from that email, so leave to empty and subject null. For a new email, pass who it '
      + 'goes to (a name or address that came up in their email or calendar in this conversation, or that they gave you) and a subject. '
      + 'Write plain text in the business\'s tone of voice, short and friendly, signed with the owner\'s name (given after the instructions). No attachments, CC or BCC. If they ask for a change, call this again.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        reply_to_email_id: { type: ['string', 'null'], description: 'The Id of the email being replied to, or null for a new email.' },
        to: { type: 'array', items: { type: 'string' }, description: 'For a new email: names or addresses. Empty for a reply.' },
        subject: { type: ['string', 'null'], description: 'For a new email: the subject. Null for a reply.' },
        text: { type: 'string', description: 'The whole email text, exactly as it should be sent, greeting and sign-off included.' },
      },
      required: ['reply_to_email_id', 'to', 'subject', 'text'],
      additionalProperties: false,
    },
  },
  needsApproval: true,
  lookup: 'email',
  run: guarded('email', async (input, ctx) => {
    const { google, session, now = Date.now } = ctx;
    const text = cleanBody(input.text);
    if (!text) return problem('The email needs some text.');
    if (text.length > MAX_EMAIL_CHARS) return problem(`That email is too long (over ${MAX_EMAIL_CHARS} characters). Make it shorter.`);
    let to, subject, threadId = null, inReplyTo = '', references = '';
    const replyId = str(input.reply_to_email_id).trim();
    if (replyId) {
      if (!/^[A-Za-z0-9_-]{6,64}$/.test(replyId)) return problem('That is not an email Id. Use the Id given by search_email, important_email or read_email.');
      const msg = await google.call('gmail users messages get', {
        userId: 'me', id: replyId, format: 'metadata', metadataHeaders: ['From', 'Reply-To', 'Subject', 'Message-ID', 'References'],
        fields: 'id,threadId,payload/headers',
      });
      noteEmailPeople(session, msg);
      // The reply goes where the email asks replies to go (Reply-To), else back to its sender: decided here, never by Claude.
      to = parseAddressList(header(msg, 'Reply-To'));
      if (!to.length) to = parseAddressList(header(msg, 'From'));
      to = to.slice(0, MAX_RECIPIENTS);
      if (!to.length) return problem('That email has no address to reply to. Tell the owner you can\'t reply to it.');
      const original = oneLine(header(msg, 'Subject'), 200);
      subject = /^re:/i.test(original) ? original : `Re: ${original || '(no subject)'}`;
      threadId = str(msg.threadId) || null;
      const mid = oneLine(header(msg, 'Message-ID'), 300);
      if (/^<[^<>\s]+>$/.test(mid)) { inReplyTo = mid; references = `${oneLine(header(msg, 'References'), 2000)} ${mid}`.trim(); }
    } else {
      const r = resolveAll(session, input.to, 'recipient');
      if (r.error) return problem(r.error);
      if (!r.people.length) return problem('A new email needs at least one person to send it to.');
      to = r.people;
      subject = oneLine(input.subject, 200);
      if (!subject) return problem('A new email needs a subject.');
    }
    const messageId = newMessageId();
    const raw = toRaw(buildMessage({ to, subject, text, messageId, inReplyTo, references, date: new Date(now()) }));
    const who = to.length === 1 ? (to[0].name || to[0].address) : `${to[0].name || to[0].address} and ${to.length - 1} other${to.length > 2 ? 's' : ''}`;
    const withThread = (o) => (threadId ? { ...o, threadId } : o);
    const draft = {
      kind: 'email',
      card: {
        lines: [
          { label: 'To', value: to.map(personText).join(', ') },
          { label: 'Subject', value: subject },
          { label: 'Message', value: 'Full text below, exactly as it will be sent' },
        ],
        text,
      },
      facts: { who, subject, short: `${who}, “${subject}”` },
      plan: {
        send: { method: 'gmail users messages send', params: { userId: 'me' }, body: withThread({ raw }) },
        draft: { method: 'gmail users drafts create', params: { userId: 'me' }, body: { message: withThread({ raw }) } },
        check: { messageId },
      },
    };
    return showCard(ctx, draft, `${replyId ? 'a reply' : 'an email'} to ${to.map(personText).join(', ')}, subject "${subject}"`, 'propose_email',
      ' The card shows the full text; don\'t read it all out unless they ask.');
  }),
};

// ---------------------------------------------------------------- "what have you done today?" (AC-35)

export const activityTool = {
  definition: {
    name: 'activity_today',
    description: 'Read the app\'s Activity record: every email, event or change the app proposed today, and what happened to each (done, '
      + 'cancelled, replaced, didn\'t work). Use it for "what have you done today?" or "did that email go?". Answer in a few spoken sentences.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  needsApproval: false,   // reading Jarvis's own record
  run(input, { activity, now = Date.now }) {
    const d = new Date(now());
    const rows = activity.list({ since: +new Date(d.getFullYear(), d.getMonth(), d.getDate()) });
    if (!rows.length) return { result: 'Nothing in the Activity record today: The app hasn\'t proposed or done anything outside itself. Tell them so in one sentence.', needsReply: true };
    const lines = rows.map((e) => { const r = activityRow(e); return `- ${clock(new Date(e.proposedAt))} ${r.title}. ${r.how}. Result: ${r.tag}.`; });
    return {
      result: `Today's Activity record, newest first (the Activity page shows the details).\n${neutralise(lines.join('\n'))}`,
      needsReply: true,
    };
  },
};

export const ACTION_TOOLS = [proposeEventTool, proposeEventChangeTool, proposeEventRemoveTool, proposeEmailTool, activityTool];
