// Approval cards and the approval executor (Step 3b and 3c, AC-27 to AC-33, AC-35).
//
// The rule: Claude only proposes. A propose tool (server/tools/actions.js) checks the details and
// hands this module a frozen proposal: what the card shows, and the exact Google request that
// will run. Nothing outside Jarvis changes until the owner approves, and only the owner can approve:
//   - a click on the card (POST /api/action from Jarvis's own page), or
//   - their next words while the card is up, judged here in code (approvalAnswer), never by Claude.
// Approving moves the action from "waiting" to "running" in one step before anything else
// happens, so a double click, or "yes" plus a click, runs it once. The executor uses only the
// stored request; it never asks Claude again. Nothing is retried by itself: if the result is
// unknown (a timeout, a dropped connection) it first checks Gmail or Calendar and reports what
// really happened. "Try again" after a clear failure is a fresh yes.
//
// Only this module holds the Google writer (server/google.js createGoogleWriter). The tools never
// see it.
//
// Every change is written to the Activity record (server/activity.js). The logs get only kinds,
// states and timings.
//
// Each card is tied to one Google account at one revision (server/google-profiles.js). If the
// account is connected, reconnected, disconnected or reassigned before the owner's yes, the card
// is cancelled: nothing is ever sent through an account that changed after the card was prepared.

import { assistantName, withoutName } from '../public/js/identity.js';
import { KINDS, hhmm } from './activity.js';

export { KINDS };
export const APPROVAL_MS = 5 * 60 * 1000;   // no answer for 5 minutes: Cancelled (AC-32)
// After an email send with no clear answer, Gmail is searched for it again after these waits
// (checks at 0, 3, 10 and 30 s): a sent email can take a moment to show up in the search (BUG-59).
export const RECHECK_MS = [0, 3000, 7000, 20000];

// ---------------------------------------------------------------- what the owner said (in code, AC-32)

const norm = (text) => withoutName(String(text || '').toLowerCase()
  .replace(/[’‘]/g, "'").replace(/[.,!?;:"“”]+/g, ' ')).replace(/\s+/g, ' ').trim();

const YES_ANY = ['yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'go ahead', 'do it', 'approve', 'approved', 'approve it', 'please do', 'confirm', 'go for it', 'absolutely', 'yes go ahead', 'yes do it'];
const YES_KIND = {
  email: ['send it', 'send', 'send that', 'yes send it', 'yes send'],
  'event-add': ['add it', 'book it', 'yes add it', 'yes book it', 'put it in'],
  'event-move': ['move it', 'yes move it'],
  'event-remove': ['remove it', 'delete it', 'yes remove it', 'yes delete it'],
  'drive-save': ['save it', 'save', 'yes save it', 'yes save'],
};
const DRAFT = /^(yes )?(save (it )?(as )?(a )?draft|save it as a draft|draft it|just (save|keep) (it as )?a draft|keep it as a draft)( please)?$/;
const NO = /^(no|nope|nah|no thanks|no thank you|don't|do not|cancel|cancel it|cancel that|stop|leave it|never mind|nevermind|not now|forget it|no don't|no cancel( it)?|don't (send|add|book|move|remove|delete|do) (it|that)|no leave it)( please)?$/;
const UNCLEAR = /^(h+m+|um+|uh+|er+m?|maybe|perhaps|possibly|not sure|i'm not sure|im not sure|i don't know|i dunno|dunno|let me think|hold on|wait|i guess|not yet|kind of|sort of|hmm maybe|maybe not|i'm not sure yet)( (maybe|perhaps|i guess|not sure|h+m+|i don't know|let me think))*$/;

/**
 * Their words, as an answer to the card on screen: 'yes', 'draft' (email only), 'no', 'unclear'
 * ("hmm, maybe") or null (something else: a change, or another subject).
 */
export function approvalAnswer(text, kind) {
  const t = norm(text);
  if (!t) return null;
  const plain = t.replace(/ please$/, '').replace(/^(yes )?please /, '$1');
  if (YES_ANY.includes(plain) || (YES_KIND[kind] || []).includes(plain)) return 'yes';
  if (kind === 'email' && DRAFT.test(t)) return 'draft';
  if (NO.test(t)) return 'no';
  if (UNCLEAR.test(t)) return 'unclear';
  return null;
}

// ---------------------------------------------------------------- wording (design-notes.md, approval.html)

const LEAVE_IT = (k) => `I’ll leave it for now, so ${KINDS[k].nothing}. Just ask again when you’re ready.`;
export const TIMED_OUT_LINE = 'That one timed out. Want me to set it up again?';
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What it is about, for a question: "the email to Ali Khan", "adding Call with Sara". */
function aboutText(a) {
  const f = a.facts;
  if (a.kind === 'drive-save') return `saving ${f.title} to Google Drive`;
  return a.kind === 'email' ? `the email to ${f.who}` : a.kind === 'event-add' ? `adding ${f.title}` : a.kind === 'event-move' ? `moving ${f.title}` : `removing ${f.title}`;
}

/** The plain result for a done action: what Jarvis says, and the line on the card. */
function doneWords(a) {
  const f = a.facts;
  if (a.kind === 'email' && a.mode === 'draft') return { say: `Saved as a draft to ${f.who}. It hasn’t been sent.`, text: 'In your Gmail drafts · not sent', tag: 'Saved as draft' };
  if (a.kind === 'email') return { say: `Sent to ${f.who}.`, text: `Sent at ${hhmm(a.result?.at ?? Date.now())} · ${f.subject}`, tag: 'Sent' };
  if (a.kind === 'drive-save') return { say: 'Saved to your Google Drive. Only you can see it until you share it.', text: `A new Google Doc in your Drive · ${f.title}`, tag: 'Saved' };
  const guests = f.guests?.length ? f.guests.join(' and ') : '';
  if (a.kind === 'event-add') return { say: 'Added to your calendar.', text: `${f.when}${guests ? ` · invitation sent to ${guests}` : ''}`, tag: 'Added' };
  if (a.kind === 'event-move') return { say: `Moved to ${f.newWhen}.`, text: `${f.newWhen}${guests ? ` · update sent to ${guests}` : ''}`, tag: 'Moved' };
  return { say: 'Removed from your calendar.', text: `${f.when}${guests ? ` · cancellation sent to ${guests}` : ''}`, tag: 'Removed' };
}

/** Why it didn't happen, in plain words (design-notes.md, Failures). */
function failureWords(a, reason) {
  const k = KINDS[a.kind];
  const nothing = a.kind === 'email' && a.mode === 'draft' ? 'nothing was saved' : k.nothing;
  switch (reason) {
    case 'google-login': return { text: `Your Google login has expired, so ${nothing}. Sign in again, then approve it again.`, say: `Your Google login has expired, so ${nothing}. Sign in again, then approve it again.` };
    case 'google-permission': return { text: `Google hasn’t given ${assistantName()} permission to do this, so ${nothing}. The notice shows how to fix it.`, say: `Google hasn’t given me permission to do that, so ${nothing}. The notice on screen shows how to fix it.` };
    case 'google-missing': return { text: `I can’t reach Google from this computer: the Google connection isn’t set up here, so ${nothing}.`, say: `I can’t reach Google from this computer, so ${nothing}.` };
    case 'unknown':
      // An email can't be made safe to repeat, so they checks before asking again (BUG-59).
      if (a.kind === 'email') {
        const where = a.mode === 'draft' ? 'Drafts' : 'Sent';
        return { text: `I couldn’t tell whether it went. Please look in your ${where} folder before asking me again.`, say: `I couldn’t tell whether it went. Please look in your ${where} folder before asking me again.` };
      }
      return { text: `I couldn’t tell whether it went through, so I won’t try again by myself. Have a look in ${k.service} before asking again.`, say: `I couldn’t tell whether that went through, so I won’t try again by myself. Have a look in ${k.service} before asking again.` };
    default: return { text: `I couldn’t reach ${k.service}, so ${nothing}. This is usually brief.`, say: `I couldn’t reach ${k.service}, so ${nothing}. This is usually brief.` };
  }
}

// ---------------------------------------------------------------- the store and the executor

/** Freeze an object and everything in it, so a stored proposal can't change after the card is shown. */
export function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); }
  return o;
}

/**
 * @param writer    { write(method, params, body) } from createGoogleWriter: only this module has it
 * @param reader    { call(method, params) } (to check first when a result is unknown)
 * @param activity  { record(entry) }
 * @param onNote(sessionId, text)  a line for Claude with their next message ("The owner clicked Approve…")
 * @param onDone(action)           after something really changed (new events get a ref)
 * @param accountFor(scope)        { stamp, email, dir } of the Google account a workspace uses now
 */
export function createApprovals({ writer, reader, activity, logs = null, now = Date.now, timeoutMs = APPROVAL_MS, recheckMs = RECHECK_MS,
  timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t) }, onNote = () => {}, onDone = () => {}, onRan = () => {}, accountFor = null, labelOf = () => '' } = {}) {
  const actions = new Map();
  const timeouts = new Map();
  const timedOut = new Map();     // sessionId -> action id that just timed out (for a late "yes")
  let count = 0;

  const save = (a) => activity.record(snapshot(a));
  const log = (a, what) => logs?.event?.({ type: 'approval', kind: a.kind, state: what });

  function arm(a) {
    timers.clear(timeouts.get(a.id));
    a.expiresAt = now() + timeoutMs;
    const t = timers.set(() => expire(a), timeoutMs);
    t?.unref?.();
    timeouts.set(a.id, t);
  }
  function disarm(a) { timers.clear(timeouts.get(a.id)); timeouts.delete(a.id); }

  /** No answer for 5 minutes: Cancelled, silently (approval.html J). */
  function expire(a) {
    if (a.state !== 'waiting') return false;
    disarm(a);
    a.state = 'cancelled';
    a.cancel = { at: now(), reason: 'timeout' };
    timedOut.set(a.sessionId, a.id);
    save(a); log(a, 'timeout');
    onNote(a.sessionId, `The approval card for ${noted(a)} cancelled itself after 5 minutes with no answer, so ${KINDS[a.kind].nothing}.`);
    return true;
  }
  /** Is the 5 minutes up? (Checked on every answer, not only by the timer.) */
  const lapsed = (a) => a.state === 'waiting' && now() >= a.expiresAt;

  const changed = (a) => !!a.account && accountFor(a.scope).stamp !== a.account.stamp;
  /**
   * What later turns of the chat may be told. A card for another workspace's calendar is only
   * ever described by that calendar's name.
   */
  const noted = (a) => (a.elsewhere ? `a change on the ${a.elsewhere} calendar` : aboutText(a));
  /** The account changed under an open card: Cancelled, and it can't be tried again. */
  function voided(a) {
    disarm(a);
    a.state = 'cancelled';
    a.cancel = { at: now(), reason: 'account' };
    save(a); log(a, 'cancelled-account');
    onNote(a.sessionId, `The approval card for ${noted(a)} was cancelled because the Google account changed, so ${KINDS[a.kind].nothing}.`);
  }
  const stillOpen = (a) => a.state === 'waiting' || (a.state === 'failed' && !a.closed);
  /** After any account change: cancel every open card prepared under the old one. */
  function dropStale() { for (const a of actions.values()) if (stillOpen(a) && changed(a)) voided(a); }
  const anyRunning = () => [...actions.values()].some((a) => a.state === 'running');

  /** The card that is open in this window (waiting, or failed with a way to try again), if any. */
  function openFor(sessionId) {
    for (const a of actions.values()) {
      if (a.sessionId !== sessionId) continue;
      if (lapsed(a)) expire(a);
      if (a.state === 'waiting' || a.state === 'running' || (a.state === 'failed' && !a.closed)) return a;
    }
    return null;
  }

  /**
   * A new card from a propose tool. Any card still open in this window is Replaced (AC-33): it can
   * no longer be approved. Changed lines are marked "Changed". Returns the views to show.
   */
  function propose(sessionId, draft) {
    const old = openFor(sessionId);
    if (old && old.state === 'running') return { busy: true };
    const id = `a${++count}${Math.random().toString(36).slice(2, 8)}`;
    const lines = draft.card.lines.map((l) => {
      const before = old && old.kind === draft.kind ? old.card.lines.find((o) => o.label === l.label) : null;
      return before && before.value !== l.value ? { ...l, changed: true } : l;
    });
    const scope = draft.scope ?? null;
    // `draft.account`: the account the details were read from, when that was before now.
    const account = draft.account ?? (accountFor ? accountFor(scope) : null);
    const a = {
      id, sessionId, elsewhere: draft.elsewhere || null, account: account ? deepFreeze({ stamp: account.stamp, email: account.email || '' }) : null, kind: draft.kind, proposedAt: now(), expiresAt: 0, state: 'waiting', mode: 'send',
      scope, card: deepFreeze({ ...draft.card, lines }), plan: deepFreeze(draft.plan), facts: deepFreeze(draft.facts),
      approvals: [], fresh: true, asked: false, updated: !!old, ready: false,
    };
    actions.set(id, a);
    const views = [];
    if (old) {
      if (old.state === 'waiting') { disarm(old); old.state = 'replaced'; old.replacedAt = now(); old.replacedBy = id; save(old); log(old, 'replaced'); }
      else old.closed = true;   // a failed card can't be tried again once a newer one is up
      views.push(view(old));
    }
    timedOut.delete(sessionId);
    arm(a);
    save(a); log(a, 'proposed');
    views.push(view(a));
    while (actions.size > 200) actions.delete(actions.keys().next().value);
    return { action: a, views };
  }

  /** The card in this window still waiting for their answer, or null. */
  function waitingFor(sessionId) {
    const a = openFor(sessionId);
    return a && a.state === 'waiting' ? a : null;
  }

  /**
   * Their answer. decision: 'approve' | 'draft' | 'retry' | 'cancel'.
   * how: { by: 'click' | 'said', words?, button? }. Resolves { action, say, view } or { stale, view? }.
   */
  async function decide(sessionId, actionId, decision, how = { by: 'click' }) {
    const a = actions.get(actionId);
    if (!a || a.sessionId !== sessionId) return { stale: true };
    if (lapsed(a)) expire(a);
    const k = KINDS[a.kind];
    if (decision === 'cancel') {
      if (!(a.state === 'waiting' || (a.state === 'failed' && !a.closed))) return { stale: true, view: view(a) };
      disarm(a);
      a.state = 'cancelled';
      a.cancel = { at: now(), by: how.by, words: how.words, reason: how.reason || 'no' };
      save(a); log(a, 'cancelled');
      if (how.by === 'click') onNote(sessionId, `The owner clicked Cancel on the approval card for ${noted(a)}, so ${k.nothing}.`);
      return { action: a, view: view(a), say: how.reason === 'unclear' ? LEAVE_IT(a.kind) : k.no };
    }
    const fresh = a.state === 'waiting' && (decision === 'approve' || (decision === 'draft' && a.kind === 'email'));
    const again = a.state === 'failed' && !a.closed && a.failure === 'error' && decision === 'retry';
    if (!fresh && !again) return { stale: true, view: view(a) };
    if (changed(a)) {
      voided(a);
      return { action: a, view: view(a), say: `The Google account changed, so I cancelled that and ${k.nothing}. Ask me again if you still want it.` };
    }
    // From here on it can't be approved again: one step, before anything that waits.
    a.state = 'running';
    disarm(a);
    a.mode = decision === 'draft' ? 'draft' : again ? a.mode : 'send';
    a.approvals.push({ at: now(), by: how.by, words: how.words, button: how.button || (again ? k.retry : a.mode === 'draft' ? 'Save as draft' : k.approve) });
    save(a); log(a, 'approved');
    const started = now();
    await execute(a);
    onRan(a);                       // done, failed or unknown: something may have changed
    logs?.event?.({ type: 'approval', kind: a.kind, state: a.state, ms: now() - started });
    save(a);
    const words = a.state === 'done' ? doneWords(a) : failureWords(a, a.state === 'unknown' ? 'unknown' : a.failure);
    const say = a.state === 'done' && a.result.afterAll ? `It went through after all. ${words.say}` : words.say;
    if (how.by === 'click') {
      onNote(sessionId, `The owner clicked ${a.approvals.at(-1).button} on the approval card for ${noted(a)}. Result: ${a.elsewhere ? (a.state === 'done' ? 'done.' : 'not done.') : say}`);
    }
    return { action: a, view: view(a), say };
  }

  /** Run the stored request, exactly once. Never retries. */
  async function execute(a) {
    const req = a.mode === 'draft' ? a.plan.draft : a.plan.send;
    const account = a.account ? accountFor(a.scope) : null;
    try {
      // Taken in the same step as the revision check in decide(): the account can't differ.
      const answer = await writer.write(req.method, req.params, req.body, req.upload, account);
      finish(a, answer, false);
    } catch (err) {
      const kind = err?.kind;
      // These fail before Google is asked to do anything: nothing happened.
      if (kind === 'google-login' || kind === 'google-permission' || kind === 'google-missing') { fail(a, kind); return; }
      if (kind !== 'google-timeout' && kind !== 'google-error') { logs?.error('approval', err); }
      // Anything else could have gone through: look before saying anything (process-map line 162).
      // Google answering 4xx is a clear "no": nothing was done, so Try again is safe.
      const clearNo = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500;
      if (a.plan.check.messageId && !clearNo) {
        // An email has no id that makes a repeat harmless, so "not found yet" is never "not sent".
        if (await recheck(a, account)) finish(a, null, true);
        else { a.state = 'unknown'; a.result = { at: now() }; }
        return;
      }
      const found = await check(a, account);
      if (found === true) finish(a, null, true);
      else if (found === false) fail(a, 'error');
      else { a.state = 'unknown'; a.result = { at: now() }; }
    }
  }
  function finish(a, answer, afterAll) {
    a.state = 'done';
    a.result = { at: now(), afterAll, link: linkFor(a, answer) };
    onDone(a, answer);
  }
  function fail(a, reason) { a.state = 'failed'; a.failure = reason; a.result = { at: now() }; }

  /** Search for the email a few times over about 30 s; true as soon as it shows up. */
  async function recheck(a, account) {
    for (const wait of recheckMs) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (await check(a, account) === true) return true;
    }
    return false;
  }

  /** Did it happen after all? true, false, or null when that can't be told either. */
  async function check(a, account) {
    // Looking in a different account would prove nothing.
    if (a.account && accountFor(a.scope).stamp !== a.account.stamp) return null;
    const c = a.plan.check;
    // A new Drive file has no search Jarvis may run (reads are calendar and Gmail only): say so instead.
    if (a.kind === 'drive-save') return null;
    try {
      if (c.messageId) {
        const out = await reader.call('gmail users messages list', { userId: 'me', q: `rfc822msgid:${c.messageId.replace(/[<>]/g, '')} in:anywhere`, maxResults: 1 }, account);
        return Array.isArray(out.messages) && out.messages.length > 0;
      }
      let ev;
      try {
        ev = await reader.call('calendar events get', { calendarId: 'primary', eventId: c.eventId }, account);
      } catch (err) {
        if (err?.status === 404 || err?.status === 410) return a.kind === 'event-remove';
        throw err;
      }
      if (a.kind === 'event-remove') return ev.status === 'cancelled';
      if (ev.status === 'cancelled') return false;
      if (a.kind === 'event-add') return true;
      return Date.parse(ev.start?.dateTime) === c.start && Date.parse(ev.end?.dateTime) === c.end;
    } catch {
      return null;
    }
  }

  /** "Open in Gmail" / "Open in Calendar". Only Google's own addresses. */
  function linkFor(a, answer) {
    if (a.kind === 'email') {
      return { label: a.mode === 'draft' ? 'Open draft' : 'Open in Gmail', url: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${a.plan.check.messageId.replace(/[<>]/g, '')}`)}` };
    }
    if (a.kind === 'event-remove') return null;
    if (a.kind === 'drive-save') {
      const url = String(answer?.webViewLink || '');
      return { label: 'Open in Google Docs', url: /^https:\/\/docs\.google\.com\/document\/d\/[A-Za-z0-9_-]+\/edit/.test(url) ? url : 'https://drive.google.com/drive/my-drive' };
    }
    const html = String(answer?.htmlLink || '');
    return { label: 'Open in Calendar', url: /^https:\/\/(www\.google\.com\/calendar\/|calendar\.google\.com\/)/.test(html) ? html : 'https://calendar.google.com/' };
  }

  /** After "Check again" works: cards that failed on the login are ready again, needing a fresh yes. */
  function readyAgain(sessionId) {
    // Cards from an account that has changed are cancelled, and shown as such.
    const stale = [...actions.values()].filter((a) => a.sessionId === sessionId && stillOpen(a) && changed(a));
    for (const a of stale) voided(a);
    const out = stale.map(view);
    for (const a of actions.values()) {
      if (a.sessionId !== sessionId || a.state !== 'failed' || a.closed || !['google-login', 'google-permission'].includes(a.failure)) continue;
      a.state = 'waiting'; a.ready = true; a.fresh = false; a.asked = false;
      arm(a);
      save(a);
      out.push(view(a));
    }
    return out;
  }

  /** "Send it, or not?" asked once (AC-32). */
  function asked(a) { a.asked = true; a.fresh = true; }
  /** the owner said something else, so a bare "yes" no longer clearly means this card. */
  function stale(sessionId) { const a = waitingFor(sessionId); if (a) { a.fresh = false; } }
  /** A "yes" just after a card timed out gets "That one timed out…" once. */
  function takeTimedOut(sessionId) { const id = timedOut.get(sessionId); timedOut.delete(sessionId); return id ? actions.get(id) : null; }
  const forgetTimedOut = (sessionId) => timedOut.delete(sessionId);

  // ---------------------------------------------------------------- what the page and the Activity page show

  /** The card as the page draws it. All wording is decided here. */
  function view(a) {
    const k = KINDS[a.kind];
    const v = {
      id: a.id, kind: a.kind, state: a.state, title: k.title, lines: a.card.lines, text: a.card.text ?? null, buttons: [], status: '', note: '', link: null,
      summary: a.facts.short, context: labelOf(a.scope), account: a.account?.email || null, how: a.approvals.at(-1)?.by === 'said' ? 'said' : a.approvals.length ? 'clicked' : null, replaces: a.updated,
    };
    switch (a.state) {
      case 'waiting':
        v.status = a.ready ? 'Ready again · needs your approval' : a.updated ? 'Updated · needs your approval' : 'Waiting for your approval';
        if (a.ready) v.note = `Google is connected again. The ${a.kind === 'email' ? 'email' : a.kind === 'drive-save' ? 'quote' : 'event'} is unchanged.`;
        v.buttons = [[k.approve, 'approve', true], ...(a.kind === 'email' ? [['Save as draft', 'draft']] : []), ['Cancel', 'cancel']];
        v.footer = k.say;
        v.working = { approve: k.running, draft: 'Saving…', cancel: 'Cancelling…' };
        v.remainingMs = Math.max(0, a.expiresAt - now());
        break;
      case 'running':
        v.status = a.mode === 'draft' ? 'Saving…' : k.running;
        break;
      case 'done': {
        const w = doneWords(a);
        v.status = w.tag; v.note = w.text; v.link = a.result.link;
        break;
      }
      case 'failed': {
        v.status = a.mode === 'draft' ? 'Not saved' : k.not;
        v.note = failureWords(a, a.failure).text;
        if (!a.closed) {
          if (a.failure === 'google-login') v.buttons = [['Sign in to Google', 'google-signin', true], ['Cancel', 'cancel']];
          else if (a.failure === 'google-permission') v.buttons = [['Show me how', 'google-permission', true], ['Cancel', 'cancel']];
          else if (a.failure === 'error') v.buttons = [[k.retry, 'retry', true], ['Cancel', 'cancel']];
          v.working = { retry: k.running, cancel: 'Cancelling…' };
        }
        break;
      }
      case 'unknown':
        v.status = 'Not sure it went through';
        v.note = failureWords(a, 'unknown').text;
        break;
      case 'cancelled':
        v.status = 'Cancelled';
        v.note = a.cancel?.reason === 'account' ? `The Google account changed, so ${k.nothing}.`
          : a.cancel?.reason === 'timeout' ? `No answer for 5 minutes, so ${k.nothing}.`
          : a.cancel?.reason === 'interrupted' ? `Cancelled: interrupted, so ${k.nothing}.` : `${cap(k.nothing)}.`;
        break;
      case 'replaced':
        v.status = 'Replaced by the updated version below';
        break;
      default:
    }
    return v;
  }

  /** Cards still wanting an answer, for "Needs attention": their names only. */
  function open() {
    return [...actions.values()].filter((a) => { if (lapsed(a)) expire(a); return stillOpen(a); })
      .map((a) => ({ id: a.id, kind: a.kind, title: KINDS[a.kind].title, scope: a.scope, state: a.state, sessionId: a.sessionId, proposedAt: a.proposedAt, expiresAt: a.expiresAt }));
  }

  /**
   * A card that didn't go through, cleared from the Attention page (its own window may be long
   * gone). It can only ever cancel: a waiting, running or finished card is left alone.
   */
  function dismissFailed(actionId, scope) {
    const a = actions.get(actionId);
    if (!a || a.state !== 'failed' || a.closed || (a.scope || 'personal') !== scope) return false;
    a.state = 'cancelled';
    a.cancel = { at: now(), by: 'click', reason: 'no' };
    save(a); log(a, 'cancelled');
    onNote(a.sessionId, `The owner dismissed the failed approval card for ${noted(a)}, so ${KINDS[a.kind].nothing}.`);
    return true;
  }

  return { open, dismissFailed, dropStale, anyRunning, propose, waitingFor, openFor, decide, readyAgain, asked, stale, takeTimedOut, forgetTimedOut, expire, view, get: (id) => actions.get(id), aboutText, noted };
}

// ---------------------------------------------------------------- the Activity record (AC-35)

/** What is written to data/activity/: exactly what the card showed and what happened. */
export function snapshot(a) {
  return {
    id: a.id, kind: a.kind, proposedAt: a.proposedAt, state: a.state, mode: a.mode,
    facts: a.facts, scope: a.scope ?? null, account: a.account?.email || null, card: { title: KINDS[a.kind].title, lines: a.card.lines, text: a.card.text ?? null },
    approvals: a.approvals, cancel: a.cancel || null, failure: a.failure || null,
    result: a.result ? { at: a.result.at, afterAll: !!a.result.afterAll } : null,
    replacedAt: a.replacedAt || null,
  };
}
