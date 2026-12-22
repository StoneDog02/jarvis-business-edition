// The Activity record (AC-35, docs/wireframes/activity.html): every action Jarvis proposed, how
// The owner answered and what happened. The owner's own record, stored only on this computer under
// data/activity/ (one file a day, like past conversations; never under data/logs/).
//
// Append-only: each change to an action adds one line with the whole action as it now stands,
// and the latest line for an id is the one shown. Nothing here edits or deletes a line, so the
// record stays trustworthy. "Delete all memory" doesn't touch it.
//
// Without a root (the tests), everything stays in working memory.

import { assistantName } from '../public/js/identity.js';
import fs from 'node:fs';
import path from 'node:path';

const pad = (n) => String(n).padStart(2, '0');
/** "14:32" */
export const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The words for each kind of action (design-notes.md "Approval cards", approval.html). Shared by
// the cards (server/approvals.js) and the Activity rows below.
export const KINDS = {
  email: {
    title: 'Send this email?', approve: 'Approve & send', say: 'Or say “yes, send it”', running: 'Sending…', done: 'Sent',
    not: 'Not sent', nothing: 'nothing was sent', retry: 'Try sending again', ask: 'Send it, or not?', no: 'OK, I won’t send it.', service: 'Gmail',
  },
  'event-add': {
    title: 'Add this to your calendar?', approve: 'Approve & add', say: 'Or say “yes”', running: 'Adding…', done: 'Added',
    not: 'Not added', nothing: 'nothing was added', retry: 'Try adding again', ask: 'Add it, or not?', no: 'OK, I won’t add it.', service: 'Google Calendar',
  },
  'event-move': {
    title: 'Move this event?', approve: 'Approve & move', say: 'Or say “yes”', running: 'Moving…', done: 'Moved',
    not: 'Not moved', nothing: 'nothing was changed', retry: 'Try moving again', ask: 'Move it, or not?', no: 'OK, I won’t move it.', service: 'Google Calendar',
  },
  'event-remove': {
    title: 'Remove this event from your calendar?', approve: 'Approve & remove', say: 'Or say “yes, remove it”', running: 'Removing…', done: 'Removed',
    not: 'Not removed', nothing: 'nothing was removed', retry: 'Try removing again', ask: 'Remove it, or not?', no: 'OK, I won’t remove it.', service: 'Google Calendar',
  },
  // Business Edition (Feature 7): a quote saved as a new Google Doc.
  'drive-save': {
    title: 'Save this quote to Google Drive?', approve: 'Approve & save', say: 'Or say “yes, save it”', running: 'Saving…', done: 'Saved',
    not: 'Not saved', nothing: 'nothing was saved', retry: 'Try saving again', ask: 'Save it, or not?', no: 'OK, I won’t save it.', service: 'Google Drive',
  },
};

/** The Mac's local day, YYYY-MM-DD. */
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

export function createActivity({ root = null, logs = null } = {}) {
  const lines = [];   // used when there is no root
  const dir = root ? path.join(root, 'activity') : null;

  /** Add the action as it stands now. Never throws: a full disk must not stop an answer. */
  function record(entry) {
    const line = JSON.stringify(entry);
    if (!dir) { lines.push(line); return; }
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      // The day the action was proposed, so all of an action's lines are in one file.
      fs.appendFileSync(path.join(dir, `${localDay(entry.proposedAt)}.jsonl`), line + '\n', { mode: 0o600 });
    } catch (err) {
      logs?.error('activity', `could not write the activity record (${err.code || 'error'})`);
    }
  }

  function allLines() {
    if (!dir) return lines;
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => DAY_FILE.test(f)).sort(); } catch { return []; }
    const out = [];
    for (const f of files) {
      try { out.push(...fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean)); } catch { /* unreadable day: skip */ }
    }
    return out;
  }

  /** Every action, latest state of each, newest first. `since`: only those proposed from then. */
  function list({ since = 0 } = {}) {
    const byId = new Map();
    for (const l of allLines()) {
      try { const e = JSON.parse(l); if (e && e.id) byId.set(e.id, e); } catch { /* a cut-off line: skip */ }
    }
    return [...byId.values()].filter((e) => e.proposedAt >= since).sort((a, b) => b.proposedAt - a.proposedAt);
  }

  return { record, list };
}

// ---------------------------------------------------------------- one row in plain words (activity.html)

const TAGS = { done: 'Done', cancelled: 'Cancelled', replaced: 'Replaced', failed: 'Didn’t work', unknown: 'Not sure', waiting: 'Waiting', running: 'Working' };
const FAILED_SHORT = {
  'google-login': 'Google login had expired, so', 'google-permission': 'Google hadn’t given permission, so',
  'google-missing': 'Google couldn’t be reached from this computer, so', error: 'Google couldn’t be reached, so',
};

/** One Activity row in plain words: { title, how, tag }. */
export function activityRow(e) {
  const f = e.facts || {};
  const done = e.state === 'done';
  const title = e.kind === 'email'
    ? `${done ? (e.mode === 'draft' ? 'Saved draft to' : 'Sent email to') : 'Email to'} ${f.who} · “${f.subject}”`
    : e.kind === 'event-add' ? `${done ? 'Added event' : 'Add event'} · ${f.title}, ${f.when}`
      : e.kind === 'event-move' ? `${done ? 'Moved event' : 'Move event'} · ${f.title} to ${f.newShort}`
        : e.kind === 'drive-save' ? `${done ? 'Saved quote to Google Drive' : 'Save quote to Google Drive'} · ${f.title}`
        : `${done ? 'Removed event' : 'Remove event'} · ${f.title}, ${f.when}`;
  const k = KINDS[e.kind];
  const nothing = e.kind === 'email' && e.mode === 'draft' ? 'nothing was saved' : k.nothing;
  const ap = e.approvals?.at(-1);
  const approved = ap ? `Approved by you at ${hhmm(ap.at)} · ${ap.by === 'said' ? `you said “${ap.words}”` : `you clicked ${ap.button}`}` : '';
  let how;
  switch (e.state) {
    case 'done': {
      const guests = f.guests?.length ? f.guests.join(' and ') : '';
      const sent = guests ? (e.kind === 'event-add' ? ` · invitation sent to ${guests}` : e.kind === 'event-move' ? ` · update sent to ${guests}` : e.kind === 'event-remove' ? ` · cancellation sent to ${guests}` : '') : '';
      how = `${approved}${sent}${e.result?.afterAll ? ' · checked: it went through' : ''}`;
      break;
    }
    case 'failed': how = `${approved} · ${FAILED_SHORT[e.failure] || FAILED_SHORT.error} ${nothing}`; break;
    case 'unknown': how = `${approved} · couldn’t tell whether it went through, so ${assistantName()} didn’t try again`; break;
    case 'cancelled': {
      const c = e.cancel || {};
      if (c.reason === 'timeout') how = `No answer for 5 minutes · ${nothing}`;
      else if (c.reason === 'moved-on') how = `No clear yes at ${hhmm(c.at)} · ${nothing}`;
      else if (c.reason === 'switched') how = `Cancelled: you switched workspace at ${hhmm(c.at)} · ${nothing}`;
      else if (c.reason === 'interrupted') how = `Cancelled: interrupted at ${hhmm(c.at)}, before the card was shown · ${nothing}`;
      else if (c.by === 'said') how = `You said “${c.words}” at ${hhmm(c.at)} · ${nothing}`;
      else how = `You clicked Cancel at ${hhmm(c.at)} · ${nothing}`;
      break;
    }
    case 'replaced': how = `Replaced by an updated version at ${hhmm(e.replacedAt)} · ${nothing}`; break;
    case 'running': how = `${approved} · working on it`; break;
    default: how = 'Waiting for your approval';
  }
  return { title, how, tag: TAGS[e.state] || e.state };
}
