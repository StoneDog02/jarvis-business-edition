// Reminder tools (Step 4a, AC-36 to AC-38): Claude sets, lists, changes, finishes and cancels Jarvis's own
// reminders. They stay on this computer, so they need no approval (AC-36).
//
// Claude passes the day and the clock time (or minutes from now); the exact moment is worked out in
// server/reminders.js, in the Mac's time zone, and impossible times are refused. After a change,
// Jarvis says the exact time and text back itself, in words from code (`say`): the brain adds them
// to the spoken reply, so a wrong guess ("4pm tomorrow") is heard straight away (AC-37).
//
// ctx: { reminders (server/reminders.js store), now?: () => ms, scope, labelOf }
// resolve_reminder also takes { said (their message), alertKey (the alert on top), session, turn }.

import { resolveWhen, setLine, changedLine, cancelledLine, reminderView, cleanText, whenLabel, shownText, speakable, dueTime } from '../reminders.js';
import { findReminder, choiceLine } from '../reminder-match.js';
import { visible } from '../dashboard.js';

// Claude sends "" (or 0 minutes) for "not given": plain types keep the strict tool schemas under
// Claude's limit of 16 nullable settings across all tools (a 400 error otherwise, on every message).
const given = (v) => (v === '' || v === 0 || v == null ? null : v);
const plain = (input) => ({ ...input, text: given(input.text), date: given(input.date), time: given(input.time), in_minutes: given(input.in_minutes) });
const when = (input) => ({
  date: given(input.date),
  time: given(input.time),
  inMinutes: given(input.in_minutes),
});
const fail = (result) => ({ result, needsReply: true, isError: true });
const said = (line) => `Done. The app has already said this to the owner: "${line}" Don't repeat it; add nothing, or a few words at most.`;

const WHEN_PROPS = {
  date: { type: 'string', description: 'The day, YYYY-MM-DD, only if they named one ("tomorrow", "on Monday"); otherwise "", and the app picks today, or tomorrow if that time has already passed.' },
  time: { type: 'string', description: 'The clock time, HH:MM, 24-hour. "At 4" means 16:00 unless they say morning or am. "" when in_minutes is used.' },
  in_minutes: { type: 'integer', description: 'For "in 20 minutes": the number of minutes from now. Otherwise 0.' },
};

export const setReminderTool = {
  definition: {
    name: 'set_reminder',
    description: 'Set one of the app\'s own reminders on this computer, for "remind me at 4 to call Mum", "remind me in 20 minutes to check the oven" '
      + 'or "remind me tomorrow at 9 to pay the rent". No approval is needed. Call it straight away, without saying anything first: '
      + 'The app says the exact time and text back to them itself, so don\'t repeat them.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'What to remind them of, as a short action starting with a verb, in their words: "call Mum", "take the bins out".' },
        ...WHEN_PROPS,
      },
      required: ['text', 'date', 'time', 'in_minutes'],
      additionalProperties: false,
    },
  },
  needsApproval: false,   // Jarvis's own reminders (AC-36)
  run(input, { reminders, now = Date.now, scope = null }) {
    const text = cleanText(input.text);
    if (!text) return fail('Ask the owner what the reminder should say.');
    const t = now();
    const w = resolveWhen(when(input), t);
    if (w.error) return fail(w.error);
    const r = reminders.add(text, w.at, scope);
    const line = setLine(r, w, t);
    return { result: said(line), say: line, needsReply: false, events: [{ type: 'reminder', kind: 'set', reminder: reminderView(r, t) }] };
  },
};

export const listRemindersTool = {
  definition: {
    name: 'list_reminders',
    description: 'List the owner\'s reminders that are still to come (and any on screen now), for "what reminders do I have?", '
      + 'or to find the one they want to change or cancel. Never say the ids.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  needsApproval: false,
  run(input, { reminders, now = Date.now, labelOf = () => '' }) {
    const t = now();
    const open = reminders.open();
    if (!open.length) return { result: 'The owner has no reminders coming up. Tell them so in one short sentence.', needsReply: true };
    // Their own words, set by them: no markers needed, but still one line each.
    const lines = open.map((r) => `- ${r.id}: ${shownText(r.text)}${labelOf(r.scope) ? ` [${labelOf(r.scope)}]` : ''}, ${whenLabel(r.state === 'snoozed' ? r.snoozeUntil : r.dueAt, t)}${r.state === 'snoozed' ? ' (snoozed)' : r.state === 'showing' ? ' (on screen now)' : r.state === 'missed' ? ' (missed while the app was closed)' : ''}`);
    return { result: `${open.length} reminder${open.length === 1 ? '' : 's'} (times 24-hour; say them naturally; the name in square brackets is the workspace it was set in; the ids are only for change_reminder and cancel_reminder):\n${lines.join('\n')}`, needsReply: true };
  },
};

export const changeReminderTool = {
  definition: {
    name: 'change_reminder',
    description: 'Change a reminder\'s time or text, for "move the rent one to 10". Find it first with list_reminders and pass its id. '
      + 'Give only what changes, and "" (or 0 for in_minutes) for the rest (with date "", the day stays the same). Call it without saying anything first: '
      + 'The app says the new time and text itself.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The reminder\'s id from list_reminders, for example "r3".' },
        text: { type: 'string', description: 'The new text, or "" to keep it.' },
        ...WHEN_PROPS,
      },
      required: ['id', 'text', 'date', 'time', 'in_minutes'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  run(raw, { reminders, now = Date.now }) {
    const input = plain(raw);
    const r = reminders.get(input.id);
    if (!r) return fail('There is no reminder with that id. Use list_reminders to find it.');
    const t = now();
    const changes = {};
    if (input.text != null && cleanText(input.text)) changes.text = input.text;
    if (input.time != null || input.in_minutes != null || input.date != null) {
      const old = new Date(r.dueAt);
      // A new day alone keeps the old time of day.
      const time = input.time ?? (input.in_minutes == null ? `${String(old.getHours()).padStart(2, '0')}:${String(old.getMinutes()).padStart(2, '0')}` : null);
      const keepDay = `${old.getFullYear()}-${String(old.getMonth() + 1).padStart(2, '0')}-${String(old.getDate()).padStart(2, '0')}`;
      const w = resolveWhen({ date: input.date ?? null, time, inMinutes: input.in_minutes ?? null, keepDay }, t);
      if (w.error) return fail(w.error);
      changes.dueAt = w.at;
    }
    if (!Object.keys(changes).length) return fail('Nothing to change: give a new time, day or text.');
    const out = reminders.change(r.id, changes);
    const line = changedLine(out, t);
    return { result: said(line), say: line, needsReply: false, events: [{ type: 'reminder', kind: 'changed', reminder: reminderView(out, t) }] };
  },
};

export const cancelReminderTool = {
  definition: {
    name: 'cancel_reminder',
    description: 'Cancel (delete) a reminder, for "cancel the Mum reminder". Never for one they say they have done: that is resolve_reminder. '
      + 'Find it first with list_reminders and pass its id. '
      + 'Call it without saying anything first: The app says which one it cancelled.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The reminder\'s id from list_reminders.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  run(input, { reminders, now = Date.now }) {
    const r = reminders.remove(input.id);
    if (!r) return fail('There is no reminder with that id. Use list_reminders to find it.');
    const line = cancelledLine(r);
    return { result: said(line), say: line, needsReply: false, events: [{ type: 'reminder', kind: 'cancelled', reminder: reminderView(r, now()) }] };
  },
};

export const resolveReminderTool = {
  definition: {
    name: 'resolve_reminder',
    description: 'Mark a reminder done, for "I\'ve done the rent one", "I finished that reminder" or "mark the Brian reminder done"; or clear it '
      + 'without saying it was done, for "dismiss the rent reminder". The app works out which one from their words and only acts when it is '
      + 'certain; otherwise you get the choices to ask them about, and you call this again with their answer. No need to list reminders first. '
      + 'Call it without saying anything first: The app says what it did.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        reference: { type: 'string', description: 'Every word of theirs that says which one, copied from their message: "rent", "Brian", "call Mum", "Friday". "" for "that one" or "it".' },
        outcome: { type: 'string', enum: ['done', 'dismissed'], description: '"done" when they did the task; "dismissed" only when they want it cleared without having done it.' },
      },
      required: ['reference', 'outcome'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  run(input, { reminders, now = Date.now, scope = null, labelOf = () => '', said: heard = '', alertKey = '', session = null, turn = 0 }) {
    const t = now();
    const here = scope || 'personal';
    const offered = session?.offeredReminders && session.offeredReminders.turn === turn - 1 ? session.offeredReminders.ids : [];
    const outcome = input.outcome === 'dismissed' ? 'dismissed' : 'done';
    const found = findReminder({
      open: reminders.open(), canSee: (r) => visible(r.scope, here), said: heard, reference: input.reference,
      topId: String(alertKey).startsWith('rem|') ? String(alertKey).slice(4) : null, offered, outcome, now: t, labelOf,
    });
    if (found.refused) return fail(`Nothing was changed. ${found.refused} Ask them which reminder they mean and whether they have done it.`);
    if (found.none) return fail('Nothing was changed: no unresolved reminder here matches. Tell them so.');
    if (found.elsewhere) return fail(`Nothing was changed: the reminder that matches belongs to ${labelOf(found.elsewhere.scope) || 'Personal'}. Tell them to switch to that workspace.`);
    if (found.ask) {
      if (session) session.offeredReminders = { ids: found.ask.map((r) => r.id), turn };
      return { result: `Nothing was changed yet, because it isn't certain which they mean. Ask them which, naming these briefly:\n${found.ask.map((r) => choiceLine(r, labelOf(r.scope), whenLabel(dueTime(r), t))).join('\n')}`, needsReply: true };
    }
    const r = reminders.resolve(found.match.id, outcome === 'done' ? 'completed' : 'dismissed');
    if (!r) return fail('That one has already gone.');
    if (session) delete session.offeredReminders;
    const line = outcome === 'done' ? `Nice one, I’ve marked “${shownText(r.text)}” as done.` : `OK, I’ve dismissed the reminder to ${speakable(r.text)}.`;
    return { result: said(line), say: line, needsReply: false, events: [{ type: 'reminder', kind: r.state, reminder: reminderView(r, t) }] };
  },
};

export const REMINDER_TOOLS = [setReminderTool, listRemindersTool, changeReminderTool, cancelReminderTool, resolveReminderTool];
