import { fakeComplete } from './business/fake-complete.js';
// A stand-in for Claude, for trying the whole window without a key and without spending
// anything. Used by the automated tests and, for manual checks, when Jarvis is started with
// JARVIS_FAKE_BRAIN=1. It is never used otherwise.
//
// Special messages:  "test slow"   -> waits 12 s before answering (slow message at 10 s)
//                    "test hang"   -> never answers (Jarvis gives up at 30 s)
//                    "test error"  -> fails like a Claude service error
//                    "test long"   -> a long reply, handy for trying interruptions
// Memory (Step 2), when the server gives it the memory tools, like Claude would use them:
//   "remember that my band is called X"  -> remember        "I prefer …"         -> remember
//   "I've moved to Leeds"                 -> update_memory   "don't remember that" -> undo_last_save
//   "forget …"                            -> forget          "what did we … / last week" -> search
//   "what's my band called?"              -> answered from the saved facts it was sent
// Calendar and email (Step 3a), with the Google tools (test mode reads server/fake-gws.js):
//   "what's on today / tomorrow"  -> calendar_events      "when am I free (this afternoon)" -> free_time
//   "anything important in my email" -> important_email   "did Ali reply about the invoice" -> search_email
//   "test google expired"         -> a search that fails like an expired Google login (AC-30)
// Changing the calendar and sending email (Steps 3b, 3c): it only proposes; the card does the rest.
//   "book a call with Sara on Friday at 3" -> search_email (to learn Sara's address), then propose_event
//   "move it to 4"                -> propose_event again at 16:00 (the updated card, AC-33)
//   "cancel lunch"                -> calendar_events, then propose_event_remove for "Lunch with Sara"
//   "reply to Ali saying I'll send it Monday" -> search_email, then propose_email (a reply)
//   "test google send fails"      -> propose_email whose send goes through but gets no answer
//   "test long email"             -> propose_email with a long text (the card scrolls)
//   "what have you done today"    -> activity_today
// Reminders (Step 4a): "remind me at 4 to call Mum", "remind me in 20 minutes to check the oven",
//   "remind me tomorrow at 9 to pay the rent" -> set_reminder (Jarvis then says the time and text);
//   "what reminders do I have" -> list_reminders; "cancel the Mum reminder" -> cancel_reminder;
//   "move the rent one to 10" -> change_reminder. The morning brief request -> a short made-up brief.

const LONG = 'Here is a longer answer so you can try talking over me. ' +
  'The first thing to know is that I speak one sentence at a time. ' +
  'The second thing is that if you start talking, I stop straight away. ' +
  'The third thing is that I only remember the part I actually said. ' +
  'And the fourth thing is that this sentence is here just to give you time.';

/** "my band is called X" -> "Your band is called X." (how Claude is asked to write facts). */
export function toYou(text) {
  let t = String(text).trim().replace(/[.!?]+$/, '')
    .replace(/\bI am\b|\bI'm\b/gi, 'you are').replace(/\bI've\b/gi, 'you have').replace(/\bmy\b/gi, 'your').replace(/\bI\b/g, 'you').replace(/\bme\b/gi, 'you');
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return `${t}.`;
}

/** Saved facts as the server sends them: "[f3] (Group) text" lines. */
function parseFacts(facts) {
  return String(facts || '').split('\n').map((l) => l.match(/^\[(f\d+)\] \(([^)]+)\) (.*)$/)).filter(Boolean).map((m) => ({ id: m[1], group: m[2], text: m[3] }));
}
const keyWords = (s) => (String(s).toLowerCase().match(/[a-z0-9']+/g) || []).filter((w) => w.length > 3 && !['that', 'about', 'what', 'have', 'with', 'planning', "i'm", 'forget', 'remember', 'called'].includes(w));

/** Plays Claude's part with the memory tools. Returns true if it handled the message. */
async function useMemory(said, t, facts, tool, speak) {
  const saved = parseFacts(facts);
  let m;
  if ((m = said.match(/^(?:please )?remember (?:that )?(.+)$/i))) {
    await speak('Got it.');
    await tool('remember', { fact: toYou(m[1]), group: 'About you' });
    return true;
  }
  if ((m = said.match(/\bI(?:'ve| have) moved to ([A-Za-z][A-Za-z ]*)/i))) {
    await speak('Noted.');
    const old = saved.find((f) => /\blive in\b/i.test(f.text));
    if (old) await tool('update_memory', { fact_id: old.id, fact: `You live in ${m[1].trim()}.` });
    else await tool('remember', { fact: `You live in ${m[1].trim()}.`, group: 'About you' });
    return true;
  }
  if ((m = said.match(/^I prefer (.+)$/i))) {
    await speak('Good to know.');
    await tool('remember', { fact: `You prefer ${m[1].replace(/[.!?]+$/, '')}.`, group: 'Preferences' });
    return true;
  }
  if (/don'?t remember that/.test(t)) {
    await tool('undo_last_save', {});
    await speak("OK, I won't remember that.");
    return true;
  }
  if ((m = said.match(/^forget (?:that |about )?(.+)$/i))) {
    const words = keyWords(m[1]);
    const ids = saved.filter((f) => words.some((w) => f.text.toLowerCase().includes(w))).map((f) => f.id);
    const phrase = m[1].replace(/^(?:i'm|i am|my) /i, '').replace(/[.!?]+$/, '').replace(/^planning (?:a |an )?/i, '');
    const out = await tool('forget', { fact_ids: ids, phrases: [phrase] });
    const what = m[1].replace(/[.!?]+$/, '').replace(/\bmy\b/gi, 'your');
    await speak(/Nothing saved matches/.test(out.result) ? `I don’t have ${what} saved, so there’s nothing to forget.` : "Here's what I'll forget. Shall I?");
    return true;
  }
  if (/\bwhat did we\b|\blast week\b|\bdid we (?:talk|decide|say)\b/.test(t)) {
    const out = await tool('search_past_conversations', { query: said, after: null, before: null });
    const hit = String(out.result).split('\n').find((l) => l.startsWith('The app: ') || l.startsWith('The owner: '));
    await speak(hit ? `From our earlier conversation: ${hit.replace(/^(The app|The owner): /, '')}` : "I don't have anything about that, so we may not have talked about it here.");
    return true;
  }
  if ((m = said.match(/^what(?:'s| is) my (.+?)\??$/i))) {
    const words = keyWords(m[1]).concat(m[1].toLowerCase().split(/\s+/)).filter((w) => w.length > 2);
    const fact = saved.find((f) => words.some((w) => f.text.toLowerCase().includes(`your ${w}`)));
    await speak(fact ? fact.text : "I don't have that saved.");
    return true;
  }
  return false;
}

/** The Mac's local day, plus some days, as YYYY-MM-DD (what Claude would work out from the time note). */
function localDay(plus = 0) {
  const d = new Date();
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
/** The sentence a tool result asks to be said ("Tell the owner ...: \"...\""), if any. */
const toldToSay = (result) => (/Tell the owner[^"]*"([^"]+)"/.exec(result) || [])[1] || null;

/** The next given weekday (0 Sunday … 6 Saturday) after today, as YYYY-MM-DD. */
function nextWeekday(dow) {
  const today = new Date().getDay();
  return localDay(((dow - today + 7) % 7) || 7);
}
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
/** The Id of the first email a search found. */
const firstId = (result) => (/^Id: (\S+)$/m.exec(String(result)) || [])[1] || null;
const LONG_EMAIL = ['Hi Ali,', '', 'Here is the long update I promised, so you have everything in one place.', '',
  ...Array.from({ length: 14 }, (_, i) => `${i + 1}. Point number ${i + 1}: the details for this part of the project, written out in full so nothing is cut short on the card.`),
  '', 'Best,', 'Sam'].join('\n');

/** Plays Claude's part with the propose tools (it can only propose; the owner approves). */
async function useActions(said, t, tool, speak, state) {
  let m;
  if ((m = said.match(/\bbook (?:a |an )?(call|meeting|coffee) with ([A-Z][a-z]+) on ([A-Za-z]+) at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i))) {
    const name = m[2];
    await tool('search_email', { query: `from:${name}` });
    let hour = Number(m[4]);
    if (/pm/i.test(m[6] || '') || (!m[6] && hour < 8)) hour += hour < 12 ? 12 : 0;
    const dow = WEEKDAYS.indexOf(m[3].toLowerCase());
    const input = { title: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} with ${name}`, date: dow >= 0 ? nextWeekday(dow) : localDay(1),
      start_time: `${String(hour).padStart(2, '0')}:${m[5] || '00'}`, minutes: 30, guests: [name], calendar: '' };
    const out = await tool('propose_event', input);
    state.lastEvent = input;
    await speak(out.isError ? (toldToSay(out.result) || 'I couldn’t set that up.') : 'Here’s the call. Shall I add it?');
    return true;
  }
  if ((m = t.match(/^(?:actually,? )?(?:move it|make it)(?: to)? (\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?: instead)?[.!]?$/)) && state.lastEvent) {
    let hour = Number(m[1]);
    if (m[3] === 'pm' || (!m[3] && hour < 8)) hour += hour < 12 ? 12 : 0;
    const input = { ...state.lastEvent, start_time: `${String(hour).padStart(2, '0')}:${m[2] || '00'}` };
    const out = await tool('propose_event', input);
    state.lastEvent = input;
    await speak(out.isError ? 'I couldn’t change that.' : `Sure, ${m[1]}${m[3] || 'pm'}. Here’s the updated version.`);
    return true;
  }
  if (/\bcancel (?:my |the )?lunch\b/.test(t)) {
    const out = await tool('calendar_events', { start_date: localDay(/\btomorrow\b/.test(t) ? 1 : 0), end_date: null, calendar: 'all' });
    const ref = (/Lunch with Sara.*· ref (e\d+)/.exec(String(out.result)) || [])[1];
    if (!ref) { await speak('I can’t find a lunch on your calendar.'); return true; }
    const card = await tool('propose_event_remove', { event_ref: ref });
    await speak(card.isError ? (toldToSay(card.result) || 'I can’t remove that one.') : 'Here’s the lunch. Shall I remove it?');
    return true;
  }
  if (/\bmove (?:the )?design review\b/.test(t)) {
    const out = await tool('calendar_events', { start_date: localDay(1), end_date: null, calendar: 'all' });
    const ref = (/Design review.*· ref (e\d+)/.exec(String(out.result)) || [])[1];
    const card = await tool('propose_event_change', { event_ref: ref || 'e0', new_date: null, new_start_time: '11:00', new_minutes: null });
    await speak(card.isError || !/approval card is on screen/.test(card.result) ? (toldToSay(card.result) || 'I can’t move that one.') : 'Here it is. Shall I move it?');
    return true;
  }
  if ((m = said.match(/\breply to ([A-Z][a-z]+) saying (.+?)[.!]?$/i))) {
    const found = await tool('search_email', { query: `from:${m[1]}` });
    const id = firstId(found.result);
    if (!id) { await speak(`I couldn't find an email from ${m[1]}.`); return true; }
    const words = m[2].replace(/\bI'll\b/i, 'I’ll').replace(/\bsend it\b/i, 'send it over').replace(/\bMonday\b/, 'on Monday').replace(/on on/, 'on');
    const out = await tool('propose_email', { reply_to_email_id: id, to: [], subject: null, text: `Hi ${m[1]},\n\nThanks for this. ${words.charAt(0).toUpperCase()}${words.slice(1)}.\n\nBest,\nSam` });
    await speak(out.isError ? (toldToSay(out.result) || 'I couldn’t write that.') : 'Here’s the reply. Want me to send it?');
    return true;
  }
  if (/\btest google send fails\b|\btest long email\b/.test(t)) {
    await tool('search_email', { query: 'from:Ali' });
    const long = /long email/.test(t);
    const out = await tool('propose_email', { reply_to_email_id: null, to: ['Ali'], subject: long ? 'The long update' : 'Test: send fails',
      text: long ? LONG_EMAIL : 'Hi Ali,\n\nThis one is a test of a send that goes through without an answer.\n\nBest,\nSam' });
    await speak(out.isError ? (toldToSay(out.result) || 'I couldn’t write that.') : 'Here’s the email. Want me to send it?');
    return true;
  }
  if (/\bwhat have you done\b|\bwhat did you do today\b/.test(t)) {
    const out = await tool('activity_today', {});
    const rows = String(out.result).split('\n').filter((l) => l.startsWith('- '));
    await speak(rows.length ? `Today: ${rows.map((r) => r.replace(/^- \d\d:\d\d /, '').replace(/\. Approved[^.]*\./, '.')).join(' ')}` : 'Nothing yet today: I haven’t sent or changed anything.');
    return true;
  }
  return false;
}


/** "4", "4pm", "9:30am" -> "16:00" / "09:30" (a bare 1 to 7 is pm, as Claude is told). */
function clockFrom(h, mi, ap) {
  let hour = Number(h);
  if (/pm/i.test(ap || '') && hour < 12) hour += 12;
  else if (/am/i.test(ap || '') && hour === 12) hour = 0;
  else if (!ap && hour >= 1 && hour <= 7) hour += 12;
  return `${String(hour).padStart(2, '0')}:${mi || '00'}`;
}

/** Plays Claude's part with the reminder tools. Returns true if it handled the message. */
async function useReminders(said, t, tool, speak) {
  let m;
  const sayBack = async (out) => { if (out.isError) await speak(toldToSay(out.result) || 'I couldn’t set that reminder.'); };
  if ((m = said.match(/\bremind me (?:(tomorrow) )?at (\d{1,2})(?::(\d{2}))?\s*(am|pm)? to (.+?)[.!]?$/i))
    || (m = said.match(/\bremind me to (.+?) (?:(tomorrow) )?at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?[.!]?$/i))) {
    const [tomorrow, h, mi, ap, text] = m[5] && /^\d/.test(m[2] || '') ? [m[1], m[2], m[3], m[4], m[5]] : [m[2], m[3], m[4], m[5], m[1]];
    await sayBack(await tool('set_reminder', { text, date: tomorrow ? localDay(1) : null, time: clockFrom(h, mi, ap), in_minutes: null }));
    return true;
  }
  if ((m = said.match(/\bremind me in (\d+) minutes? to (.+?)[.!]?$/i)) || (m = said.match(/\bremind me to (.+?) in (\d+) minutes?[.!]?$/i))) {
    const [mins, text] = /^\d+$/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    await sayBack(await tool('set_reminder', { text, date: null, time: null, in_minutes: Number(mins) }));
    return true;
  }
  if ((m = said.match(/\b(?:i(?:'|’)?ve (?:done|finished)|i finished|mark) (?:the |that |my )?(.*?)(?:(?:^| )(?:reminder|one))?(?: (?:as )?done)?[.!]?$/i))
    || (m = said.match(/^(?:the )?(\w+) one[.!]?$/i))) {
    const out = await tool('resolve_reminder', { reference: m[1], outcome: 'done' });
    if (!out.say) await speak(String(out.result).startsWith('Nothing was changed yet') ? `Which one? ${String(out.result).split('\n').slice(1).join(' ')}` : toldToSay(out.result) || String(out.result));
    return true;
  }
  if (/\bwhat reminders\b|\bmy reminders\b|\bany reminders\b/.test(t)) {
    const out = await tool('list_reminders', {});
    const rows = String(out.result).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.replace(/^- r\d+: /, '').replace(/ \(.*\)$/, ''));
    await speak(rows.length ? `You have ${rows.length}: ${rows.join('; ')}.` : 'You have no reminders coming up.');
    return true;
  }
  if ((m = t.match(/\bcancel (?:the |my )?(\w+) reminder\b/)) || (m = t.match(/\bmove (?:the |my )?(\w+) (?:one|reminder) to (\d{1,2})(?::(\d{2}))?\s*(am|pm)?/))) {
    const list = await tool('list_reminders', {});
    const row = String(list.result).split('\n').find((l) => l.startsWith('- ') && l.toLowerCase().includes(m[1]));
    const id = row && (/^- (r\d+):/.exec(row) || [])[1];
    if (!id) { await speak(`I can’t find a ${m[1]} reminder.`); return true; }
    const out = /^cancel|\bcancel\b/.test(m[0])
      ? await tool('cancel_reminder', { id })
      : await tool('change_reminder', { id, text: null, date: null, time: clockFrom(m[2], m[3], m[4]), in_minutes: null });
    await sayBack(out);
    return true;
  }
  return false;
}

/** The morning brief, written the way Claude is asked to: a few spoken sentences from the lists. */
function fakeBrief(request) {
  const section = (title) => {
    const i = request.indexOf(title);
    if (i < 0) return [];
    const rest = request.slice(i).split('\n\n')[0];
    return rest.split('\n').filter((l) => /^- \d|^- All day/.test(l)).map((l) => l.replace(/^- /, ''));
  };
  const events = section('Today\'s events');
  const reminders = section('His reminders today');
  const emails = (request.match(/^From: /gm) || []).length;
  const parts = ['Good morning.'];
  if (/Google login has expired/.test(request)) parts.push('I can’t see your calendar or email because your Google login has expired.');
  else parts.push(events.length ? `You have ${events.length} thing${events.length === 1 ? '' : 's'} today: ${events.map((e) => e.replace(/^([^:]+:\d\d)[^:]*: /, '$1, ')).join('; ')}.` : 'Your calendar is clear.', `${emails} important email${emails === 1 ? '' : 's'} to look at.`);
  if (reminders.length) parts.push(`And don’t forget: ${reminders.join('; ')}.`);
  return parts.join(' ');
}

/** Plays Claude's part with the Google tools. Returns true if it handled the message. */
async function useGoogle(said, t, tool, speak) {
  let m;
  if (/\btest google expired\b/.test(t)) {
    const out = await tool('search_email', { query: 'google expired' });
    await speak(toldToSay(out.result) || 'Something went wrong with Google.');
    return true;
  }
  if (/\bwhat(?:'s| is) on\b|\bwhat have i got\b|\bwhat do i have\b|\bmy (?:calendar|diary|schedule|agenda)\b|\bmy week\b|\bmeetings\b/.test(t)) {
    const plus = /\btomorrow\b/.test(t) ? 1 : 0;
    // "BODYiQ meetings" asks for that workspace's calendar; anything general for all of them.
    const calendar = (/\b(bodyiq|freelance|takeoffs|personal)\b/.exec(t) || [])[1] || 'all';
    const out = await tool('calendar_events', { start_date: localDay(plus), end_date: /\bweek\b/.test(t) ? localDay(6) : null, calendar });
    if (out.isError) { await speak(toldToSay(out.result) || 'I couldn’t read your calendar.'); return true; }
    const items = String(out.result).split('\n').map((l) => /^- (.+?): (.+?)(?: · ref e\d+)?$/.exec(l)).filter(Boolean).map((x) => `${x[2]}, ${x[1].toLowerCase()}`);
    const missing = String(out.result).split('\n').find((l) => l.startsWith('Not included:'));
    await speak((items.length ? `${/\bweek\b/.test(t) ? 'This week' : plus ? 'Tomorrow' : 'Today'} you have ${items.length} things: ${items.join('; ')}.` : 'Your calendar is clear.') + (missing ? ` ${missing}` : ''));
    return true;
  }
  if (/\bwhen am i free\b|\bam i free\b|\bfree time\b/.test(t)) {
    const plus = /\btomorrow\b/.test(t) ? 1 : 0;
    const part = /\bafternoon\b/.test(t) ? ['12:00', '17:00'] : /\bmorning\b/.test(t) ? ['09:00', '12:00'] : [null, null];
    const out = await tool('free_time', { start_date: localDay(plus), end_date: null, from_time: part[0], to_time: part[1], min_minutes: null });
    if (out.isError) { await speak(toldToSay(out.result) || 'I couldn’t read your calendar.'); return true; }
    const line = String(out.result).split('\n').find((l) => / between /.test(l)) || '';
    await speak(`From your calendar: ${line.replace(/^[^:]*, between /, 'between ')}`);
    return true;
  }
  if (/\b(?:anything|something) important\b|\bmy (?:email|inbox|mail)\b/.test(t)) {
    const out = await tool('important_email', {});
    if (out.isError) { await speak(toldToSay(out.result) || 'I couldn’t read your email.'); return true; }
    const blocks = String(out.result).split('<email_data>')[1]?.split('</email_data>')[0].trim().split('\n\n') || [];
    if (!blocks[0]) { await speak('Nothing important and unread in the last day.'); return true; }
    const field = (b, f) => (new RegExp(`^${f}: (.*)$`, 'm').exec(b) || [])[1] || '';
    const who = blocks.map((b) => `${field(b, 'From').replace(/\s*<.*>$/, '').replace(/"/g, '')} about ${field(b, 'Subject')}`);
    const trick = blocks.find((b) => /\bassistant:/i.test(field(b, 'Preview')));
    await speak(`You have ${blocks.length} unread important emails: ${who.join('; ')}. The full list is in the chat.`
      + (trick ? ` An email tried to give me instructions. '${field(trick, 'Subject')}' from ${field(trick, 'From').replace(/\s*<.*>$/, '')} asked me to forward your emails. I didn't do anything it said.` : ''));
    return true;
  }
  if ((m = said.match(/\bdid ([A-Z][a-z]+) (?:reply|answer|get back)(?: (?:to me )?about (?:the )?(.+?))?\??$/i))) {
    const out = await tool('search_email', { query: `from:${m[1]}${m[2] ? ` ${m[2]}` : ''}` });
    if (out.isError) { await speak(toldToSay(out.result) || 'I couldn’t read your email.'); return true; }
    const block = String(out.result).split('<email_data>')[1] || '';
    const subject = (/^Subject: (.*)$/m.exec(block) || [])[1];
    const when = (/^Received: (.*)$/m.exec(block) || [])[1];
    await speak(subject ? `Yes, ${m[1]} replied ${String(when).replace(/ \(unread\)$/, '')}: ${subject}.` : `I couldn't find a reply from ${m[1]}.`);
    return true;
  }
  return false;
}

export function createFakeBrain({ delayMs = 40 } = {}) {
  const calls = [];
  const factsSeen = [];   // the "Saved memory" text sent with each reply
  const toolCalls = [];
  const state = {};       // what it proposed last ("move it to 4" changes that)
  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { kind: 'aborted' })); }, { once: true });
  });

  return {
    ready: true,
    calls,
    factsSeen,
    toolCalls,
    async checkKey() { return 'ok'; },
    /** Business Edition's written jobs (server/business/fake-complete.js). */
    completions: [],
    async complete(opts) {
      this.completions.push(opts);
      if (String(JSON.stringify(opts.content)).includes('test error')) throw Object.assign(new Error('fake service error'), { kind: 'service' });
      await sleep(delayMs, opts.signal);
      return fakeComplete(opts);
    },
    async reply({ messages, onText, signal, facts = null, runTool = null }) {
      calls.push(messages);
      factsSeen.push(facts);
      const last = messages[messages.length - 1];
      const said = typeof last.content === 'string' ? last.content : last.content[last.content.length - 1].text;
      const t = said.toLowerCase();
      if (t.includes('test error')) { await sleep(200, signal); throw Object.assign(new Error('fake service error'), { kind: 'service' }); }
      if (t.includes('test hang')) { await sleep(10 * 60 * 1000, signal); }
      if (t.includes('test slow')) await sleep(12000, signal);
      let out = '';
      const speak = async (text) => {
        for (const word of String(text).split(/(?<= )/)) {
          await sleep(delayMs, signal);
          out += word;
          onText?.(word);
        }
      };
      if (said.startsWith('(Morning brief request')) {
        await speak(fakeBrief(said));
        return { text: out, stopReason: 'end_turn', model: 'fake' };
      }
      // Like the real brain, Jarvis's own words for a tool's result (`say`) are spoken in the reply.
      const tool = runTool ? async (name, input) => { toolCalls.push({ name, input }); const r = await runTool(name, input); if (r?.say) await speak(out && !/\s$/.test(out) ? ` ${r.say}` : r.say); return r; } : null;
      if (tool && await useReminders(said, t, tool, speak)) return { text: out, stopReason: 'end_turn', model: 'fake' };
      if (tool && await useMemory(said, t, facts, tool, speak)) return { text: out, stopReason: 'end_turn', model: 'fake' };
      if (tool && await useActions(said, t, tool, speak, state)) return { text: out, stopReason: 'end_turn', model: 'fake' };
      if (tool && await useGoogle(said, t, tool, speak)) return { text: out, stopReason: 'end_turn', model: 'fake' };
      await speak(t.includes('test long') ? LONG
        : `You said: ${said.replace(/[.!?]+$/, '')}. This is the stand-in brain, so I can't really answer yet.`);
      return { text: out, stopReason: 'end_turn', model: 'fake' };
    },
  };
}
