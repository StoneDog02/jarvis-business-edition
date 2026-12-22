// Talks to Jarvis's local server. The server holds the keys; this page never sees them.

import { getScope } from './scope.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// A new id each time the window opens: a fresh conversation. It is saved on the Mac as one past
// conversation (Step 2); earlier ones are on the Memory page.
const sessionId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
/** This window's conversation id (the Business page puts approval cards into this conversation). */
export const currentSessionId = () => sessionId;

// The talking model picked in the window (AC-55); '' = whatever the server is set up with.
let chosenModel = '';
export function setModel(id) { chosenModel = id || ''; }

// Memory events in a reply stream: "Saved to memory" (memory), "Forget this?" (forget) and a
// past conversation an answer came from (source). The window shows them (ui.js).
let memoryListener = null;
export function onMemoryEvent(fn) { memoryListener = fn; }
const MEMORY_EVENTS = new Set(['memory', 'forget', 'source']);

// Google events in a reply stream (Step 3a): the email list to show in the chat (emails), and a
// Google login that has expired (google). The window shows them (ui.js).
let googleListener = null;
export function onGoogleEvent(fn) { googleListener = fn; }
const GOOGLE_EVENTS = new Set(['emails', 'google']);

// Approval cards in a reply stream (Steps 3b, 3c): a card to show or update (action).
let actionListener = null;
export function onActionEvent(fn) { actionListener = fn; }

// While a "Forget this?" card is open, every message carries what it has ticked, so a spoken
// or typed "yes" deletes exactly what the Forget button would (BUG-44).
let forgetTicks = () => null;
export function setForgetTicks(fn) { forgetTicks = fn; }

// Step 4a: reminder notes (reminder) and alert changes made by his words (alert) in a reply stream.
let alertListener = null;
export function onAlertEvent(fn) { alertListener = fn; }
// The alert on top of the screen: every message carries its key, so "done" or "snooze" answers it
// (judged on the server, in code).
let alertTop = () => null;
export function setAlertTop(fn) { alertTop = fn; }
// Step 4b: a reply refused at the monthly limit comes with the spending view.
let spendListener = null;
export function onSpendEvent(fn) { spendListener = fn; }

function post(path, body, signal) {
  const scope = getScope();
  return fetch(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(scope ? { scope, ...body } : body), signal });
}

export async function getStatus(recheck = false) {
  const res = await fetch(`/api/status${recheck ? '?recheck=1' : ''}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

export async function getHealth() {
  const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`health ${res.status}`);
  return res.json();
}

/** The `brain` the conversation controller uses. */
export const brain = {
  /**
   * Stream a reply. Resolves { stopReason } or { error: kind }.
   * kind: 'key' | 'busy' | 'service' | 'offline' | 'slow' | 'limit' | 'aborted' | 'server-down'
   */
  async chat(text, { onStart, onText, onLookup, maybeEcho = false }, signal) {
    let res;
    try {
      const body = { sessionId, text };
      if (maybeEcho) body.maybeEcho = true;     // may be Jarvis's own last word (BUG-57)
      if (chosenModel) body.model = chosenModel;
      const ticks = forgetTicks();
      if (ticks) body.forgetTicks = ticks;
      const top = alertTop();
      if (top) body.alertKey = top;
      res = await post('/api/chat', body, signal);
    } catch {
      return { error: signal?.aborted ? 'aborted' : 'server-down' };
    }
    if (!res.ok || !res.body) return { error: 'service' };
    const reader = res.body.getReader();
    // An interruption aborts this stream; that is expected, not a problem to log.
    reader.closed?.catch(() => {});
    const decoder = new TextDecoder();
    let buf = '';
    let outcome = { error: 'service' };   // if the stream just stops, treat it as a failure
    const handle = (line) => {
      if (!line.trim()) return;
      const ev = JSON.parse(line);
      if (ev.type === 'start') onStart?.(ev.replyId);
      else if (ev.type === 'text') onText?.(ev.text);
      else if (ev.type === 'done') outcome = { stopReason: ev.stopReason };
      else if (ev.type === 'error') outcome = { error: ev.kind };
      else if (ev.type === 'lookup') onLookup?.(ev.what, !!ev.quiet);
      else if (MEMORY_EVENTS.has(ev.type)) memoryListener?.(ev);
      else if (GOOGLE_EVENTS.has(ev.type)) googleListener?.(ev);
      else if (ev.type === 'action') actionListener?.(ev.action);
      else if (ev.type === 'reminder' || ev.type === 'alert') alertListener?.(ev);
      else if (ev.type === 'spend') spendListener?.(ev.view);
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          handle(line);
        }
      }
      handle(buf);   // a last line without a newline
    } catch {
      return { error: signal?.aborted ? 'aborted' : 'offline' };
    }
    return outcome;
  },

  spoken(replyId, text, interrupted, discard) {
    return post('/api/spoken', { sessionId, replyId, text, interrupted, discard }).catch(() => {});
  },

  timing(ms, kind, voice, parts) {
    // Numbers only, plus which listening heard the turn ('flux' or 'chrome'): never his words.
    post('/api/timing', { ms, kind, voice, ears: parts?.ears, parts }).catch(() => {});
  },

  /**
   * What stopped or lowered Jarvis while speaking (AC-57), or what natural listening's stream
   * did (doze, wake, reconnect); ms is an optional time. Diagnostics only: no words are sent.
   */
  event(type, ms) {
    post('/api/event', typeof ms === 'number' ? { type, ms } : { type }).catch(() => {});
  },

  /** He has started talking: the server readies its connections to Claude and the voice (free). */
  warm() {
    post('/api/warm', {}).catch(() => {});
  },
};

/**
 * The Memory page and the memory notes (AC-19 to AC-21). Each call resolves with the server's
 * answer, or { error: kind } ('save' = the Mac couldn't write, 'service' = anything else).
 */
async function memoryCall(action, body = {}) {
  try {
    const res = await post(`/api/memory/${action}`, body);
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service' };
  } catch {
    return { error: 'server-down' };
  }
}
export const memoryApi = {
  list: () => memoryCall('list'),
  search: (q) => memoryCall('search', { q }),
  conversation: (id) => memoryCall('conversation', { id }),
  edit: (id, text) => memoryCall('edit', { id, text }),
  remove: (id) => memoryCall('delete', { id }),
  undo: (changeId) => memoryCall('undo', { changeId }),
  deleteConversation: (id, withFacts) => memoryCall('delete-conversation', { id, withFacts }),
  deleteAll: () => memoryCall('delete-all', { confirm: 'delete' }),
  /** The "Forget this?" card's buttons: decision 'forget' (with the ticked facts and passages) or 'keep'. */
  forget: (proposalId, decision, factIds, passageIds) => memoryCall('forget', { sessionId, proposalId, decision, factIds, passageIds }),
};

/**
 * An approval card's button (AC-32): decision 'approve' | 'draft' | 'retry' | 'cancel'.
 * Resolves { action, say, google } or { error: 'stale' | 'server-down' | 'service', action? }.
 */
export async function decideAction(actionId, decision) {
  try {
    const res = await post('/api/action', { sessionId, actionId, decision });
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service', action: data.action || null };
  } catch {
    return { error: 'server-down' };
  }
}

/** The Activity page (AC-35): { rows } or { error }. */
export async function activityList() {
  try {
    const res = await post('/api/activity/list', {});
    return res.ok ? await res.json() : { error: 'service' };
  } catch {
    return { error: 'server-down' };
  }
}

/** "Check again" after signing in to Google: { ok, actions } or { ok: false, kind }. */
export async function checkGoogle() {
  try {
    const res = await post('/api/google/check', { sessionId, scope: getScope() || undefined });
    return await res.json();
  } catch {
    return { ok: false, kind: 'server-down' };
  }
}

/** Technical details go to the log file on the Mac, never on screen. */
export function logProblem(where, message) {
  post('/api/log', { where, message: String(message) }).catch(() => {});
}

async function speech(path, body, signal) {
  const res = await post(path, body, signal);
  if (!res.ok) {
    let kind = 'service';
    try { kind = (await res.json()).kind || kind; } catch { /* keep 'service' */ }
    const err = new Error(`tts ${res.status}`); err.kind = kind; throw err;
  }
  return res;
}
/** Premium voice audio for one sentence (MP3), or an error kind. */
export const fetchSpeech = async (text, signal) => (await speech('/api/tts', { text }, signal)).blob();
/** The same audio as a stream, so it can start playing before it has all arrived. */
export const streamSpeech = async (text, signal) => (await speech('/api/tts', { text }, signal)).body;
/** Settings, "Test voice": a short sentence in the Fish voice. */
export const streamTestSpeech = async (_text, signal) => (await speech('/api/voice/test', {}, signal)).body;

/** Step 4a: alerts, reminders and settings. Each resolves with the server's answer or { error }. */
async function call(pathName, body = {}) {
  try {
    const res = await post(pathName, body);
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service', ...data };
  } catch {
    return { error: 'server-down' };
  }
}
/** Home and the Agenda page. `view`: 'workspace' or 'everything'. Neither calls Claude. */
export const dashboardApi = {
  agenda: (view) => call('/api/agenda', { view }),
  // The window's id marks which waiting approval cards are its own.
  attention: (view) => call('/api/attention', { view, sessionId }),
  dismissFailed: (actionId) => call('/api/attention/dismiss-failed', { actionId }),
};
export const alertsApi = {
  poll: () => call('/api/alerts/poll'),
  act: (key, action) => call('/api/alerts/act', { key, action }),
  brief: (action) => call('/api/alerts/brief', { action }),
};
export const remindersApi = {
  list: () => call('/api/reminders/list'),
  change: (id, day, time, text) => call('/api/reminders/change', { id, day, time, text }),
  remove: (id) => call('/api/reminders/delete', { id }),
  undo: (id) => call('/api/reminders/undo', { id }),
  resolve: (id, how) => call('/api/reminders/resolve', { id, how }),   // 'completed' | 'dismissed'
  reopen: (id) => call('/api/reminders/reopen', { id }),
  snooze: (id) => call('/api/alerts/act', { key: `rem|${id}`, action: 'snooze' }),
  clearHistory: (ids) => call('/api/reminders/clear-history', { ids }),
};
export const settingsApi = {
  get: () => call('/api/settings/get'),
  set: (changes) => call('/api/settings/set', { changes }),
  /** Test mode only: { at } | { addMs } | { real: true } */
  clock: (change) => call('/api/test/clock', change),
  /** Test mode only: pretend this many dollars were spent this month (Step 4b). */
  testSpend: (dollars) => call('/api/test/spend', { dollars }),
};
/** Step 4b: "Continue this month anyway" (only from his click). */
export const spendApi = {
  continue: () => call('/api/spend/continue'),
};

/** Settings, Voice. Keys go in, and only "present or not" ever comes back. */
export const voiceApi = {
  get: () => call('/api/voice/get'),
  fish: (changes) => call('/api/voice/fish', changes),
  check: () => call('/api/voice/check'),
  select: (provider) => call('/api/voice/select', { provider }),
  saveFishKey: (key) => call('/api/business/keys/save', { keys: { FISH_API_KEY: key } }),
};
