// Quiet checks of Linear at 9:00 and 16:00 Denver time, and what they put in Attention. All in
// code: a check never calls Claude, never speaks and never changes anything in Linear.
//
// The schedule: the latest slot that has passed is due until a check succeeds after it, so a Mac
// that slept through several does one catch-up, not several. A failed or partial read changes
// nothing and is tried again 15 minutes later. Only checks (scheduled or "Refresh Linear") move
// the baseline that "what changed?" is measured from.
//
// Two kinds of Attention row:
//   changes      newly assigned, became blocked, unblocked: found by a check, comparing with the
//                last one. The first check only records, so there's no flood of old news.
//   conditions   launch risk, due, stale: what is true now, worked out when Attention is read.
// Dismissing keeps the reasons seen; a row returns only when there is a new one.
//
//   <data>/sources/bodyiq/linear-monitor.json   ids, identifiers and short fingerprints only:
//                                               no titles, descriptions or statuses

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensurePrivateDir } from '../../logs.js';
import { daysUntil } from './reads.js';
import { SCOPE } from './service.js';
import { TIME_ZONE, denverDay, staleDays, riskChecks, confirmedFor, whenTarget, LATE_START_DAYS } from './roadmap.js';

export const SLOTS = ['09:00', '16:00'];
export const RETRY_MS = 15 * 60 * 1000;
export const DUE_SOON_DAYS = 3;
export const EVENT_DAYS = 3;       // "newly assigned" and "unblocked" clear after this
export const MAX_ROWS = 5;
const RANK = ['risk', 'blocked', 'assigned', 'overdue', 'due', 'unblocked', 'stale'];
const GONE_LOOKUPS = 10;

// ---------------------------------------------------------------- Denver's clock

const clockIn = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms);
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The most recent check time that has passed: "2026-12-22 09:00". */
export function latestSlot(now) {
  const day = denverDay(now); const time = clockIn(now);
  const passed = SLOTS.filter((s) => s <= time).at(-1);
  return passed ? `${day} ${passed}` : `${addDays(day, -1)} ${SLOTS.at(-1)}`;
}
export function nextSlot(now) {
  const day = denverDay(now); const time = clockIn(now);
  const coming = SLOTS.find((s) => s > time);
  return coming ? `${day} ${coming}` : `${addDays(day, 1)} ${SLOTS[0]}`;
}

// ---------------------------------------------------------------- what is remembered about a ticket

const mark = (value) => (value === null || value === undefined || value === '' ? '-' : crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 8));
const blockedNow = (i) => i.blockedBecause.length > 0;
/** What blocks it, as stable names: ticket identifiers, "status", "label". */
const blockersOf = (i) => [
  ...i.links.blockedBy.filter((b) => !['completed', 'canceled', 'duplicate'].includes(b.state?.type)).map((b) => b.identifier),
  ...(/^\s*blocked\s*$/i.test(i.state?.name || '') ? ['status'] : []),
  ...(i.labels.some((l) => /^\s*blocked\s*$/i.test(l)) ? ['label'] : []),
];
const snapshot = (i) => ({
  identifier: i.identifier, blocked: blockedNow(i), blockedBy: blockersOf(i), priority: i.priority, started: i.state?.type === 'started',
  marks: { status: mark(i.state?.name), priority: mark(i.priority), due: mark(i.dueDate) },
});

/** What differs for one ticket between what was remembered and now. */
function differences(before, issue) {
  if (!before) return ['new'];
  const now = snapshot(issue);
  return [
    !before.blocked && now.blocked ? 'blocked' : null,
    // With links left unread, a block can't be said to have gone.
    before.blocked && !now.blocked && !issue.moreLinks ? 'unblocked' : null,
    before.marks.status !== now.marks.status ? 'status' : null,
    before.marks.priority !== now.marks.priority ? 'priority' : null,
    before.marks.due !== now.marks.due ? 'due' : null,
  ].filter(Boolean);
}

// ---------------------------------------------------------------- the monitor

export function createLinearMonitor({ roadmap, sources, root = null, logs = null, now = () => Date.now() }) {
  const file = root ? path.join(root, 'sources', SCOPE, 'linear-monitor.json') : null;
  let memory = null;
  let running = null;

  function load() {
    if (!file) return memory && structuredClone(memory);
    try {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      return s && s.tickets && Array.isArray(s.rows) ? s : null;
    } catch { return null; }   // missing or damaged: the next check is a new, quiet baseline
  }
  function save(state) {
    if (!file) { memory = structuredClone(state); return; }
    try {
      ensurePrivateDir(root);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      logs?.error('linear', `could not save monitoring state (${err.code || 'error'})`);
      throw Object.assign(new Error('monitoring state could not be saved'), { kind: 'save' });
    }
  }
  const empty = () => ({ accountId: null, baselineAt: null, lastCheckAt: null, previousCheckAt: null, lastSlot: null, lastProblem: null, tickets: {}, rows: [], changes: [] });
  function forget() {
    memory = null;
    if (file) try { fs.rmSync(file, { force: true }); } catch (err) { logs?.error('linear', `could not remove monitoring state (${err.code || 'error'})`); }
  }

  /** The event rows after one check. */
  function events(rows, before, issues, t) {
    const kept = [];
    const byId = new Map(issues.map((i) => [i.id, i]));
    for (const row of rows) {
      if (!['assigned', 'blocked', 'unblocked'].includes(row.rule)) { kept.push(row); continue; }
      const i = byId.get(row.issueId);
      if (!i) continue;
      const old = t - row.since >= EVENT_DAYS * 86_400_000;
      const begun = !row.wasStarted && i.state?.type === 'started';
      if (row.rule === 'blocked' ? blockedNow(i) || i.moreLinks : !old && !begun && (row.rule !== 'unblocked' || !blockedNow(i))) kept.push(row);
    }
    const put = (issue, rule, reasons, extra = {}) => {
      const at = kept.findIndex((r) => r.issueId === issue.id && r.rule === rule);
      const row = { issueId: issue.id, identifier: issue.identifier, rule, since: t, reasons, dismissed: at < 0 ? [] : kept[at].dismissed, wasStarted: issue.state?.type === 'started', ...extra };
      if (at < 0) kept.push(row); else kept[at] = row;
    };
    for (const i of issues) {
      const was = before[i.id];
      const urgentOrHigh = i.priority === 1 || i.priority === 2;
      if (!was) { if (urgentOrHigh) put(i, 'assigned', [`since:${t}`]); continue; }
      if (i.priority === 1 && was.priority !== 1) put(i, 'assigned', [`since:${t}`], { raised: true });
      const blockers = blockersOf(i);
      // Became blocked, or gained a blocker it didn't have.
      if (blockedNow(i) && (!was.blocked || blockers.some((b) => !was.blockedBy.includes(b)))) put(i, 'blocked', blockers);
      if (was.blocked && !blockedNow(i) && !i.moreLinks) put(i, 'unblocked', [`since:${t}`], { was: was.blockedBy });
    }
    return kept;
  }

  /** Tickets no longer in the open assigned list: finished, or someone else's now. */
  async function whyGone(ids, before) {
    const out = [];
    for (const [n, id] of ids.entries()) {
      let kind = 'gone';
      if (n < GONE_LOOKUPS) {
        try {
          const i = await roadmap.one(before[id].identifier);
          kind = ['completed', 'canceled', 'duplicate'].includes(i.state?.type) ? 'finished' : 'reassigned';
        } catch { /* said only as gone */ }
      }
      out.push({ issueId: id, identifier: before[id].identifier, kinds: [kind] });
    }
    return out;
  }

  async function run() {
    const record = sources.record(SCOPE, 'linear');
    if (!record) return { ok: false, kind: 'not-connected' };
    const slot = latestSlot(now());
    let read;
    try {
      read = await roadmap.tickets({ fresh: true });
      if (read.truncated) throw Object.assign(new Error('partial'), { kind: 'partial' });
    } catch (err) {
      if (!err.kind) throw err;
      if (err.kind === 'not-connected' || err.kind === 'changed') return { ok: false, kind: err.kind };
      const state = load() || empty();
      state.lastProblem = { kind: err.kind, at: now(), retryAt: now() + RETRY_MS };
      save(state);
      logs?.event?.({ type: 'linear-check', failed: err.kind });
      return { ok: false, kind: err.kind };
    }
    let state = load() || empty();
    // Another person's key: their tickets aren't "changes" to the last one's.
    if (state.accountId && state.accountId !== record.account?.id) state = empty();
    const t = now();
    const before = state.tickets;
    const first = !state.baselineAt;
    let changes = [];
    let rows = state.rows;
    if (!first) {
      changes = read.issues.map((i) => ({ issueId: i.id, identifier: i.identifier, kinds: differences(before[i.id], i) })).filter((c) => c.kinds.length);
      const open = new Set(read.issues.map((i) => i.id));
      changes.push(...await whyGone(Object.keys(before).filter((id) => !open.has(id)), before));
      rows = events(rows, before, read.issues, t);
    }
    // Disconnected or replaced while looking: nothing from the old key is kept.
    if (sources.record(SCOPE, 'linear')?.revision !== record.revision) return { ok: false, kind: 'changed' };
    const tickets = Object.fromEntries(read.issues.map((i) => {
      const next = snapshot(i);
      // A block that can't be confirmed gone is still remembered.
      if (i.moreLinks && before[i.id]?.blocked && !next.blocked) Object.assign(next, { blocked: true, blockedBy: before[i.id].blockedBy });
      return [i.id, next];
    }));
    // A dismissal is dropped once its condition is over, so the same thing happening again shows.
    const live = new Set(conditions(read.issues, t).map((c) => `${c.issueId}|${c.rule}`));
    rows = rows.filter((r) => ['assigned', 'blocked', 'unblocked'].includes(r.rule) || live.has(`${r.issueId}|${r.rule}`));
    save({ accountId: record.account?.id ?? null, baselineAt: state.baselineAt ?? t, lastCheckAt: t, previousCheckAt: state.lastCheckAt, lastSlot: slot, lastProblem: null, tickets, rows, changes });
    logs?.event?.({ type: 'linear-check', tickets: read.issues.length, changes: changes.length, baseline: first });
    return { ok: true, baseline: first };
  }

  /** One check at a time. */
  function check() {
    running ||= run().finally(() => { running = null; });
    return running;
  }

  /** Called every minute while ATLAS runs: checks only when one is due. */
  async function tick() {
    if (!sources.record(SCOPE, 'linear')) return null;
    const state = load();
    if (state?.lastProblem) return now() >= state.lastProblem.retryAt ? check() : null;
    if (!state?.lastSlot || latestSlot(now()) > state.lastSlot) return check();
    // After a restart, read once so Attention has the tickets' names. Not a check.
    if (!roadmap.cached()) await roadmap.tickets().catch(() => {});
    return null;
  }

  // ---------------------------------------------------------------- Attention

  /** What is true of the tickets now that may deserve a look. */
  function conditions(issues, t) {
    const today = denverDay(t);
    const { workstreams } = roadmap.data();
    return issues.flatMap((i) => {
      const out = [];
      const add = (rule, reasons, extra = {}) => out.push({ issueId: i.id, identifier: i.identifier, rule, reasons, ...extra });
      const risks = confirmedFor(i, workstreams).flatMap((w) => {
        const checks = riskChecks(i, w, today, t);
        if (!checks.length) return [];
        const left = daysUntil(w.targetDate, today);
        // A closer date counts as something new: three days out, then past.
        const band = left < 0 ? 'past' : left <= LATE_START_DAYS ? 'close' : null;
        return [{ w, checks, reasons: [...checks.map((c) => `${w.id}:${c.kind}`), ...(band ? [`${w.id}:${band}`] : [])] }];
      });
      if (risks.length) add('risk', risks.flatMap((x) => x.reasons), { risks });
      const days = daysUntil(i.dueDate, today);
      if (days !== null && days <= DUE_SOON_DAYS) add(days < 0 ? 'overdue' : 'due', [`${days < 0 ? 'overdue' : 'soon'}:${mark(i.dueDate)}`], { days });
      const quiet = i.state?.type === 'started' ? staleDays(i, t) : null;
      if (quiet !== null) add('stale', [`updated:${mark(i.updatedAt)}`], { days: quiet });
      return out;
    });
  }

  /** The words for one row: what changed, why it matters and what to do next. */
  function words(c, i, t) {
    const today = denverDay(t);
    const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
    if (c.rule === 'risk') {
      const { w, checks } = c.risks[0];
      const kind = checks[0].kind;
      const next = kind === 'blocked' ? `Clear what is blocking it${blockersOf(i)[0]?.includes('-') ? `, starting with ${blockersOf(i)[0]}` : ''}`
        : kind === 'overdue' ? 'Finish it, or move the date in Linear'
          : kind === 'late' ? 'Bring its due date forward, or take it out of the launch'
            : kind === 'not-started' ? 'Start it, or decide it can wait' : 'Post an update, or pick it back up';
      return { what: `At risk for ${w.name}: ${checks.map((x) => x.text).join(' and ')}`, why: whenTarget(w.targetDate, today), next };
    }
    if (c.rule === 'blocked') {
      const first = c.reasons.find((r) => r.includes('-'));
      return { what: 'Became blocked', why: i.blockedBecause.join('; '), next: first ? `Look at ${first}` : 'Find out what it is waiting on' };
    }
    if (c.rule === 'assigned') return { what: c.raised ? 'Raised to urgent' : 'Newly assigned to you', why: `${i.priorityLabel} priority${blockedNow(i) ? ', and blocked' : ''}`, next: 'Decide where it goes in your order' };
    if (c.rule === 'unblocked') {
      const done = i.links.blockedBy.filter((b) => c.was?.includes(b.identifier) && b.completedAt).map((b) => b.identifier);
      return { what: 'No longer blocked', why: done.length ? `${done.join(', ')} finished` : 'the block was removed', next: 'It can be picked up now' };
    }
    if (c.rule === 'stale') return { what: `No update for ${plural(c.days)}`, why: 'it is marked in progress', next: 'Post an update, or move it back' };
    return { what: c.days < 0 ? `Overdue by ${plural(-c.days)}` : c.days === 0 ? 'Due today' : `Due in ${plural(c.days)}`, why: `due ${i.dueDate}`, next: 'Finish it, or move the date in Linear' };
  }

  const LEVEL = (c, i) => (c.rule === 'risk' || c.rule === 'overdue' || (c.rule === 'assigned' && i?.priority === 1) ? 'now' : c.rule === 'stale' ? 'later' : 'waiting');

  /** Every reason there is now for each ticket, dismissed ones left out. */
  function open() {
    const state = load();
    if (!state?.baselineAt || !sources.record(SCOPE, 'linear')) return [];
    const t = now();
    const issues = roadmap.cached()?.issues ?? null;
    const byId = new Map((issues || []).map((i) => [i.id, i]));
    const stored = new Map(state.rows.map((r) => [`${r.issueId}|${r.rule}`, r]));
    const events = state.rows.filter((r) => ['assigned', 'blocked', 'unblocked'].includes(r.rule)
      // Kept until the next check, unless a later read already shows it is over.
      && (!issues || (byId.has(r.issueId) && (r.rule === 'assigned' || (r.rule === 'blocked') === blockedNow(byId.get(r.issueId))))));
    const found = [...events, ...conditions(issues || [], t).map((c) => ({ ...c, dismissed: stored.get(`${c.issueId}|${c.rule}`)?.dismissed ?? [] }))];
    return found.filter((c) => c.reasons.some((r) => !(c.dismissed || []).includes(r)));
  }

  /** At most five rows, one per ticket, the strongest reason first. `more`: how many didn't fit. */
  function attention() {
    const t = now();
    const issues = new Map((roadmap.cached()?.issues ?? []).map((i) => [i.id, i]));
    const perTicket = new Map();
    for (const c of open().sort((a, b) => RANK.indexOf(a.rule) - RANK.indexOf(b.rule))) {
      if (!perTicket.has(c.issueId)) perTicket.set(c.issueId, []);
      perTicket.get(c.issueId).push(c);
    }
    const all = [...perTicket.values()].map(([c, ...also]) => {
      const i = issues.get(c.issueId);
      // Just after a restart with Linear unreachable, only the identifier is known.
      const said = i ? words(c, i, t) : { what: 'Needs a look', why: 'Linear hasn’t been read since ATLAS started', next: 'Refresh Linear' };
      return {
        issueId: c.issueId, identifier: c.identifier, title: i ? i.title : '', url: /^https:\/\/linear\.app\//.test(i?.url) ? i.url : '',
        rule: c.rule, rank: RANK.indexOf(c.rule), level: LEVEL(c, i), since: c.since ?? null, ...said,
        urgency: i?.priority >= 1 ? i.priority : 5, due: i?.dueDate || '',
        also: i ? also.map((x) => words(x, i, t).what) : [],
      };
    })
      // Same kind of reason: the higher priority first, then the more recent due date.
      .sort((a, b) => a.rank - b.rank || a.urgency - b.urgency || b.due.localeCompare(a.due) || String(a.identifier).localeCompare(String(b.identifier), 'en', { numeric: true }));
    // Place in this list, for the Attention page to keep.
    return { rows: all.slice(0, MAX_ROWS).map((r, n) => ({ ...r, place: n })), more: Math.max(0, all.length - MAX_ROWS) };
  }

  /** Dismiss everything now said about one ticket. */
  function dismiss(issueId) {
    const now_ = open().filter((c) => c.issueId === issueId);
    const state = load();
    if (!now_.length || !state) return false;
    for (const c of now_) {
      const row = state.rows.find((r) => r.issueId === issueId && r.rule === c.rule);
      if (row) row.dismissed = [...new Set([...row.dismissed, ...c.reasons])];
      else state.rows.push({ issueId, identifier: c.identifier, rule: c.rule, reasons: [], dismissed: c.reasons });
    }
    save(state);
    return true;
  }

  // ---------------------------------------------------------------- what the page and Claude are told

  function status() {
    const state = load();
    return {
      baselineAt: state?.baselineAt ?? null, lastCheckAt: state?.lastCheckAt ?? null, nextSlot: nextSlot(now()),
      problem: state?.lastProblem ? { kind: state.lastProblem.kind, at: state.lastProblem.at, retryAt: state.lastProblem.retryAt } : null,
    };
  }

  /** `found`: what the last check saw. `since`: what differs now from that check (not saved). */
  async function changes() {
    const state = load();
    if (!state?.baselineAt) return { ...status(), found: [], since: [], issues: [] };
    const { issues } = await roadmap.tickets();
    const open_ = new Set(issues.map((i) => i.id));
    const since = issues.map((i) => ({ issueId: i.id, identifier: i.identifier, kinds: differences(state.tickets[i.id], i) })).filter((c) => c.kinds.length);
    since.push(...await whyGone(Object.keys(state.tickets).filter((id) => !open_.has(id)), state.tickets));
    return { ...status(), previousCheckAt: state.previousCheckAt, found: state.changes, since, issues };
  }

  return { check, tick, attention, dismiss, status, changes, forget };
}
