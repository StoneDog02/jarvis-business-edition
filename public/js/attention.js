// What needs attention, as both Home and the Attention page read it: the same list, order and count,
// and what each thing's buttons do. Pure, so it is tested in Node (test/attention.test.js).

import { assistantName } from './identity.js';
export const FILTERS = [
  ['all', 'All'], ['approval', 'Approvals'], ['reminder', 'Reminders'], ['enquiry', 'Enquiries'], ['linear', 'Development'], ['issue', 'Issues'],
];
export const GROUPS = [['now', 'Now'], ['waiting', 'Waiting'], ['later', 'When you have a moment']];

/** Sign-in, website and Claude key problems are all "Issues". */
export const filterOf = (type) => (['approval', 'reminder', 'enquiry', 'linear'].includes(type) ? type : 'issue');

/**
 * The server's items, plus the one only the window knows about: Claude can't be reached.
 * @param attention  /api/attention's answer, or null
 * @param claude     the status check's word ('ok' when fine, '' before it has answered)
 */
export function attentionList(attention, claude) {
  const items = [...(attention?.items || [])];
  if (claude && claude !== 'ok') items.unshift({ id: 'claude', type: 'claude', level: 'now', detail: 'Claude', title: `${assistantName()} can’t reach Claude with this key.`, here: true });
  return items;
}

/** "Switch to Takeoffs": the project's own name, else the workspace's. */
export const switchLabel = (context) => `Switch to ${String(context || '').split('/').at(-1).trim()}`;

const PRIMARY = { reminder: ['done', 'Done'], enquiry: ['open', 'Open'], signin: ['open', 'Reconnect'], website: ['open', 'View report'], claude: ['open', 'Fix'], linear: ['open', 'Open in Linear'] };
const SECONDARY = { reminder: ['snooze', 'Snooze 10 min'], enquiry: ['not-enquiry', 'Not an enquiry'], linear: ['dismiss-linear', 'Dismiss'] };

/**
 * A row's buttons: { primary: [act, label] | null, secondary: [act, label] | null, note }.
 * Something belonging to another workspace is never acted on from here: its button says which
 * workspace it will switch to, and only pressing that switches.
 */
export function actionsFor(item, now = Date.now()) {
  if (item.type === 'approval') {
    if (item.mine) return { primary: ['review', 'Review'], secondary: null, note: '' };
    // An approval belongs to the window that asked; no other window can ever approve it.
    if (item.state !== 'failed') {
      const mins = Math.max(1, Math.ceil(((item.expiresAt || now) - now) / 60000));
      return { primary: null, secondary: null, note: `In another window, or from before a reload. It cancels itself in ${mins} min.` };
    }
    if (item.here) return { primary: ['dismiss-failed', 'Dismiss'], secondary: null, note: 'From another window, or from before a reload. Ask again if you still want it.' };
  }
  if (!item.here) return { primary: ['switch', switchLabel(item.context)], secondary: null, note: '' };
  return { primary: PRIMARY[item.type] || null, secondary: SECONDARY[item.type] || null, note: '' };
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms, now = Date.now()) {
  const mins = Math.max(0, Math.round((now - ms) / 60000));
  if (mins < 60) return mins < 2 ? 'just now' : `${mins} min ago`;
  if (mins < 1440) return `${Math.round(mins / 60)} h ago`;
  const days = Math.round(mins / 1440);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

/** The row's "how long" words. Sign-in problems have no known start, so none is claimed. */
export function ageText(item, now = Date.now()) {
  if (!item.at) return '';
  const when = ago(item.at, now);
  if (item.type === 'reminder') return `Due ${when}`;
  if (item.type === 'enquiry') return `Received ${when}`;
  if (item.type === 'website') return `Checked ${when}`;
  if (item.type === 'approval') return `Asked ${when}`;
  return when;
}
