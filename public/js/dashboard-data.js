// What Home and the Agenda page show, read once and shared by both. Reminders, the agenda and
// "needs attention" are asked for separately, so a slow Google never holds up the rest.

import { assistantName } from './identity.js';
const REFRESH_MS = 60_000;
/**
 * The page's files are read fresh from disk, but the server keeps the code it started with. After
 * an update, a server that hasn't been restarted answers the new requests with "not found".
 */
export const RESTART_MESSAGE = `${assistantName()} was updated and needs a restart to show this. Stop it, start it again, then reload.`;

/**
 * @param reminders () => Promise of { coming, earlier } or { error }
 * @param agenda    (view) => Promise of /api/agenda
 * @param attention (view) => Promise of /api/attention
 * @param report    (message) => {}: a technical line for the log, once per kind of failure
 */
export function createDashboardData({ reminders, agenda, attention, report = () => {} }) {
  const reported = new Set();
  const listeners = [];
  const empty = () => ({ agenda: null, attention: null, failed: {}, restart: false });
  let state = { view: 'workspace', reminders: null, ...empty() };   // the view is never remembered
  let round = 0;                                                    // a newer ask wins
  const tell = () => { for (const f of listeners) f(state); };

  async function ask(key, work, mine) {
    const out = await work().catch(() => ({ error: 'server-down' }));
    if (mine !== round) return false;
    state = { ...state, failed: { ...state.failed, [key]: !!out.error } };
    if (!out.error) state[key] = out;
    else {
      if (out.error === 'not found') state.restart = true;
      const line = `${key} request failed (${out.error})`;
      if (!reported.has(line)) { reported.add(line); report(line); }
    }
    tell();
    return true;
  }

  async function refresh() {
    const mine = ++round;
    const { view } = state;
    const attend = () => ask('attention', () => attention(view), mine);
    await Promise.all([
      ask('reminders', reminders, mine),
      attend(),
      // Reading the calendar can turn up an expired sign-in, so attention is asked again after it.
      ask('agenda', () => agenda(view), mine).then((current) => (current ? attend() : null)),
    ]);
  }

  return {
    get: () => state,
    on(f) { listeners.push(f); },
    refresh,
    setView(view) {
      // What the other view showed is dropped at once, not left on screen while the new one loads.
      state = { view, reminders: state.reminders, ...empty() };
      tell();
      void refresh();
    },
    start() {
      void refresh();
      setInterval(() => { if (!document.hidden) void refresh(); }, REFRESH_MS);
    },
  };
}
