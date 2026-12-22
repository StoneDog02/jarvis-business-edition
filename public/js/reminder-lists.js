// What the Reminders page shows on each tab, worked out from /api/reminders/list. No screen code here.
//
//   Active     everything unresolved: Overdue, then Due (first 15 minutes), then Upcoming
//   Overdue    only those
//   Completed  marked done
//   All        the unresolved ones, then the history (completed and dismissed), newest first by day

export const TABS = [['active', 'Active'], ['overdue', 'Overdue'], ['completed', 'Completed'], ['all', 'All']];
export const RECENT_DAYS = 7;   // history shown before "Show older"
const GROUPS = [['overdue', 'Overdue'], ['due', 'Due'], ['upcoming', 'Upcoming']];

const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);
/** When an unresolved one is (or was last) due. */
export const rowTime = (r) => r.snoozeUntil || r.at;

export function dayTitle(ms, now) {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

/**
 * @param lists  { coming, missed, history } from the server
 * @param only   one workspace's name, or '' for all
 * @returns { counts, groups: [{ title, past, rows }], older, clearIds, empty }
 *          `older`: history rows held back by "Show older"; `clearIds`: what "Clear" would remove
 */
export function remindersOn(tab, lists, { only = '', showOlder = false, now = Date.now() } = {}) {
  const mine = (rows) => (rows || []).filter((r) => !only || r.context === only);
  const open = [...mine(lists.coming), ...mine(lists.missed)].sort((a, b) => rowTime(a) - rowTime(b));
  const history = mine(lists.history);
  const completed = history.filter((r) => r.state === 'completed');
  const overdue = open.filter((r) => r.stage === 'overdue');
  const counts = { active: open.length, overdue: overdue.length, completed: completed.length, all: open.length + history.length };

  const groups = [];
  if (tab !== 'completed') {
    for (const [stage, title] of GROUPS) {
      if (tab === 'overdue' && stage !== 'overdue') continue;
      const rows = open.filter((r) => r.stage === stage);
      if (rows.length) groups.push({ title, past: false, rows });
    }
  }
  const past = tab === 'completed' ? completed : tab === 'all' ? history : [];
  const since = startOfDay(now) - (RECENT_DAYS - 1) * 86400000;
  const shown = showOlder ? past : past.filter((r) => r.doneAt >= since);
  for (const r of shown) {
    const title = dayTitle(r.doneAt, now);
    const last = groups[groups.length - 1];
    if (last?.past && last.title === title) last.rows.push(r);
    else groups.push({ title, past: true, rows: [r] });
  }
  return { counts, groups, older: past.length - shown.length, clearIds: past.map((r) => r.id), empty: !groups.length && past.length === 0 };
}
