// What Home and the Agenda page read: /api/agenda and /api/attention.
//
// Loading a dashboard never calls Claude, never reads Gmail and writes nothing of its own:
// the agenda is a calendar read (kept in memory for a few minutes), and "needs attention" is put
// together from what is already on this computer.
//
// Event details go to the window that asked and nowhere else: not to disk, the logs, a
// conversation or Claude.

import { fetchEvents } from './tools/google.js';
import { mergeEvents } from './agenda.js';
import { ownProfileId, DEFAULT_PROFILE, DEFAULT_OWNER } from './google-profiles.js';
import { reminderView, stageOf, dueTime, isOpen } from './reminders.js';

export const CACHE_MS = 5 * 60 * 1000;
export const RETRY_MS = 30 * 1000;      // a calendar that failed is tried again sooner
export const AGENDA_DAYS = 7;

const GOOGLE_KINDS = ['google-login', 'google-permission', 'google-missing', 'google-timeout', 'google-error'];
/** Which things matter most where. Approvals run out, so they lead wherever work is waiting. */
export const ORDER = {
  personal: ['reminder', 'signin', 'approval', 'enquiry', 'website'],
  bodyiq: ['approval', 'linear', 'enquiry', 'website', 'signin', 'reminder'],
  freelance: ['reminder', 'approval', 'signin', 'enquiry', 'website'],
  everything: ['approval', 'signin', 'linear', 'reminder', 'enquiry', 'website'],
};

/** How soon an item wants doing: the Attention page's groups, and the order Home takes its top few from. */
const LEVELS = ['now', 'waiting', 'later'];

/**
 * Which mailbox a workspace's enquiries came from: the address when known, else the sign-in itself.
 * Two copies are one enquiry only when this and the email's own id both match.
 */
export const mailboxOf = (accounts, scope) => {
  const a = accounts.resolve(scope);
  return String((a.connected && a.email) || a.id).toLowerCase();
};

/**
 * May a window in `here` see something belonging to `item`? A workspace includes its projects; a
 * project also sees what its workspace has, and never another project's. No scope means Personal.
 */
export function visible(item, here, view) {
  if (view === 'everything') return true;
  const s = item || DEFAULT_OWNER;
  return s === here || s.startsWith(`${here}/`) || (here.includes('/') && s === here.split('/')[0]);
}

export function createDashboard({ accounts, workspaces, readerFor, reminders, approvals, contextFor, clock, logs = null, linear = null }) {
  const cache = new Map();   // account + login -> { at, result: Promise, failed }

  const allScopes = () => workspaces.list().flatMap((w) => [w.id, ...w.projects.map((p) => `${w.id}/${p.id}`)]);
  const identity = (a) => (a.connected && a.email) || a.id;
  const ownerOf = (id) => (id === DEFAULT_PROFILE ? DEFAULT_OWNER : id.split('--')[0]);

  /**
   * The calendars a window shows: one per Google account, however many workspaces and projects
   * use it. A project's own account counts in its workspace's view.
   */
  async function sources(here, view) {
    const everything = allScopes();
    const scopes = view === 'everything' ? [here, ...everything]
      : here.includes('/') ? [here] : [here, ...everything.filter((s) => s.startsWith(`${here}/`))];
    await Promise.all([...new Set(everything.map((s) => accounts.resolve(s).id))].map((id) => accounts.identify(id)));
    const seen = new Map();
    for (const scope of scopes) {
      const a = accounts.resolve(scope);
      if (!seen.has(identity(a))) seen.set(identity(a), { account: a, scope });
    }
    return [...seen.values()].map(({ account, scope }) => {
      const users = new Set(everything.filter((s) => identity(accounts.resolve(s)) === identity(account)).map((s) => s.split('/')[0]));
      const shared = view === 'everything' ? users.size > 1 : account.id !== ownProfileId(scope);
      return { account, scope, owner: ownerOf(account.id), name: `${account.label} calendar${shared ? ' (shared)' : ''}` };
    });
  }

  function range() {
    const from = new Date(clock.now());
    from.setHours(0, 0, 0, 0);
    const to = new Date(from);
    to.setDate(to.getDate() + AGENDA_DAYS);
    return { from, to };
  }

  // The login's fingerprint is the end of the stamp: a sign-in done in Terminal makes a new key.
  const keyOf = (account, from) => `${account.id}|${account.stamp.split(':').at(-1)}|${+from}`;

  function read(source, from, to) {
    const key = keyOf(source.account, from);
    const kept = cache.get(key);
    if (kept && clock.now() - kept.at < (kept.failed ? RETRY_MS : CACHE_MS)) return kept.result;
    const entry = { at: clock.now(), failed: null };
    entry.result = fetchEvents(readerFor(source.scope), from, to).then((events) => ({ events }), (err) => {
      const problem = GOOGLE_KINDS.includes(err?.kind) ? err.kind : 'google-error';
      entry.failed = problem;
      logs?.event?.({ type: 'dashboard-calendar', failed: problem });
      return { events: [], problem };
    });
    cache.set(key, entry);
    return entry.result;
  }

  async function agenda(here, view) {
    const { from, to } = range();
    const list = await sources(here, view);
    const results = await Promise.all(list.map(async (s) => (s.account.connected
      ? { s, ...await read(s, from, to) } : { s, events: [], problem: 'signed-out' })));
    const events = mergeEvents(results.map(({ s, events: found }) => ({ source: { id: s.account.id, scope: s.owner, label: s.name }, events: found })), accounts.resolve(here).id)
      .filter((e) => !e.declined)
      .map((e) => ({
        id: `${e.from.account}|${e.from.id}`, title: e.title, place: e.location, start: +e.start, end: +e.end, allDay: e.allDay,
        calendar: e.label, workspace: e.from.scope,
      }));
    return {
      at: clock.now(), view, events,
      calendars: results.map(({ s, problem }) => ({ name: s.name, workspace: s.owner, problem: problem || null })),
    };
  }

  /**
   * The unanswered enquiries in these workspaces, each email once. Workspaces sharing a mailbox each
   * save their own copy; a copy marked answered or "Not an enquiry" settles it for all of them.
   * The copy kept is this window's own, else its workspace's, else the first found.
   */
  function enquiryLeads(here, saved) {
    const rank = (scope) => (scope === here ? 0 : here.startsWith(`${scope}/`) ? 1 : 2);
    const groups = new Map();
    for (const { scope, leads, dismissed } of saved) {
      const box = mailboxOf(accounts, scope);
      for (const l of [...leads, ...dismissed.map((id) => ({ id, settled: true }))]) {
        const key = `${box}|${l.id}`;
        const g = groups.get(key) || { copies: [], settled: false, urgent: false };
        groups.set(key, g);
        if (l.settled || l.answered) g.settled = true;
        else { g.copies.push({ scope, l }); g.urgent ||= !!l.urgent; }
      }
    }
    return [...groups.values()].filter((g) => !g.settled && g.copies.length)
      .map((g) => ({ ...g.copies.sort((a, b) => rank(a.scope) - rank(b.scope))[0], urgent: g.urgent }))
      .filter((x) => x.urgent || x.l.waiting);
  }

  async function attention(here, view, sessionId = '') {
    const t = clock.now();
    const items = [];
    const add = (type, scope, rest) => items.push({ type, scope, context: workspaces.label(scope), here: scope === here, level: 'now', ...rest });
    const scopes = allScopes().filter((s) => visible(s, here, view));

    for (const c of approvals.open()) {
      const scope = c.scope || DEFAULT_OWNER;
      // Only the card's name: who it is to and what it says stay on the card itself.
      if (visible(scope, here, view)) {
        add('approval', scope, {
          id: `approval|${c.id}`, ref: c.id, title: c.title, detail: c.state === 'failed' ? 'Didn’t go through' : 'Waiting for your approval',
          state: c.state, mine: !!sessionId && c.sessionId === sessionId, at: c.proposedAt, expiresAt: c.state === 'waiting' ? c.expiresAt : null,
        });
      }
    }

    const { from } = range();
    for (const s of await sources(here, view)) {
      const known = s.account.connected ? cache.get(keyOf(s.account, from))?.failed : 'signed-out';
      if (!['signed-out', 'google-login', 'google-permission'].includes(known)) continue;
      // Signed in again where the account lives, not wherever it happens to be inherited.
      add('signin', s.account.id === DEFAULT_PROFILE ? DEFAULT_OWNER : s.account.id.replace('--', '/'), {
        id: `signin|${s.account.id}`, title: s.name,
        detail: known === 'signed-out' ? 'Not signed in' : known === 'google-login' ? 'Google sign-in has expired' : 'Google needs permission',
      });
    }

    for (const r of reminders.all()) {
      const stage = isOpen(r) ? stageOf(r, t) : null;
      if (stage !== 'due' && stage !== 'overdue') continue;
      const scope = r.scope || DEFAULT_OWNER;
      if (visible(scope, here, view)) add('reminder', scope, { id: `reminder|${r.id}`, ref: r.id, title: reminderView(r, t).text, detail: stage === 'overdue' ? 'Overdue' : 'Due now', at: dueTime(r) });
    }

    const enquiries = [];
    const saved = [];
    for (const id of scopes) {
      const ctx = contextFor(id);
      if (ctx.scope.kind === 'personal') continue;
      const { checkedAt, items: leads } = ctx.leads.view();       // what was saved: never a new check
      // This window's own business is listed even before its first check, so it can be asked for.
      if (checkedAt || id === here) enquiries.push({ context: workspaces.label(id), here: id === here, checkedAt: checkedAt || null });
      saved.push({ scope: id, leads, dismissed: ctx.leads.dismissedIds() });
      const report = ctx.website?.last();
      if (report && (report.bad || report.warn)) add('website', id, { id: `website|${id}`, title: report.summary, detail: 'Website', at: report.checkedAt, level: report.bad ? 'now' : 'later' });
    }

    for (const { scope, l, urgent } of enquiryLeads(here, saved)) {
      add('enquiry', scope, {
        id: `enquiry|${scope}|${l.id}`, ref: l.id, title: `${l.name}: ${l.what || l.subject}`, detail: urgent ? 'Urgent' : 'Unanswered for over a day',
        at: l.receivedAt, level: urgent ? 'now' : 'waiting', from: l.name, address: l.address, subject: l.subject,
      });
    }

    // Linear (BODYiQ only): from the monitor's last check and what was last read. Never a new read.
    let more = 0;
    if (linear && visible('bodyiq', here, view)) {
      const found = linear.attention();
      more = found.more;
      for (const r of found.rows) {
        add('linear', 'bodyiq', {
          id: `linear|${r.issueId}`, ref: r.issueId, title: `${r.identifier} ${r.title}`.trim(), detail: r.what, why: r.why, next: r.next, also: r.also,
          url: r.url, level: r.level, rank: r.place, at: r.since,
        });
      }
    }

    const order = ORDER[view === 'everything' ? 'everything' : here.split('/')[0]] || ORDER.everything;
    // Now, then waiting, then whenever (a website with only things "to look at").
    items.sort((a, b) => (LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)) || (order.indexOf(a.type) - order.indexOf(b.type)) || ((a.rank ?? 0) - (b.rank ?? 0)) || ((a.at || 0) - (b.at || 0)));
    return { at: t, view, items, enquiries, ...(more ? { linearMore: more } : {}) };
  }

  return { agenda, attention, sources, agendaChanged: () => cache.clear() };
}
