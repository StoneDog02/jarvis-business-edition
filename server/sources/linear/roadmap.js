// The roadmap's rules, all in code: what counts as blocked (reads.js), stale, at risk or part of
// a workstream, and what order to work in. Nothing here reads, writes or calls anything.
//
// Three kinds of connection, never mixed up:
//   explicit    Linear records it (relations)
//   confirmed   the owner said so (workstream links, kept by ATLAS)
//   possible    words match a workstream's name: a suggestion only, never used for order or risk

import { daysUntil } from './reads.js';
import { ALIASES } from './local.js';

export const TIME_ZONE = 'America/Denver';
export const STALE_DAYS = Object.freeze({ started: 5, urgent: 7, todo: 21 });
export const NEAR_DAYS = 14;      // a launch this close moves its tickets up the order
export const RISK_DAYS = 7;       // and this close, its linked tickets are checked for risk
export const LATE_START_DAYS = 3;
export const UNBLOCKED_DAYS = 7;
const SOON_DAYS = 7;
const FINISHED = ['completed', 'canceled', 'duplicate'];

/** The day in Denver, YYYY-MM-DD. */
export const denverDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

const open = (i) => !FINISHED.includes(i?.state?.type);
const rank = (i) => (i.priority >= 1 && i.priority <= 4 ? i.priority : 5);
const urgentOrHigh = (i) => rank(i) <= 2;
const blocked = (i) => i.blockedBecause.length > 0;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const age = (iso, now) => Math.floor((now - Date.parse(iso)) / 86_400_000);

/** Days without an update, if that's too long for this kind of ticket; else null. */
export function staleDays(issue, now) {
  if (blocked(issue)) return null;
  const type = issue.state?.type;
  const limit = type === 'started' ? STALE_DAYS.started : type === 'unstarted' ? (urgentOrHigh(issue) ? STALE_DAYS.urgent : STALE_DAYS.todo) : null;
  if (limit === null) return null;
  const days = age(issue.updatedAt, now);
  return days >= limit ? days : null;
}

/** The workstreams this ticket is confirmed to be part of, by its own link or its project's. */
export function confirmedFor(issue, workstreams) {
  return workstreams.filter((w) => !w.excludedIssueIds.includes(issue.id)
    && (w.issues.some((x) => x.issueId === issue.id) || (issue.project && w.projectIds.includes(issue.project.id))));
}

/** Workstreams whose name appears in the ticket's title, project or labels, and why. Not confirmed. */
export function possibleFor(issue, workstreams) {
  const confirmed = new Set(confirmedFor(issue, workstreams).map((w) => w.id));
  const places = [['title', issue.title], ['project', issue.project?.name], ...issue.labels.map((l) => ['label', l])];
  return workstreams.filter((w) => !confirmed.has(w.id) && !w.excludedIssueIds.includes(issue.id)).flatMap((w) => {
    for (const word of ALIASES[w.id] || [w.name]) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
      const hit = places.find(([, text]) => re.test(String(text || '').toLowerCase()));
      if (hit) return [{ workstreamId: w.id, name: w.name, because: `its ${hit[0]} mentions “${word}”` }];
    }
    return [];
  });
}

/** Why a linked ticket needs a look before its launch. Facts only, never a forecast. */
export const riskFlags = (issue, workstream, today, now) => riskChecks(issue, workstream, today, now).map((c) => c.text);

/** The same, with each reason's kind, so a new one can be told from one already seen. */
export function riskChecks(issue, workstream, today, now) {
  if (!workstream.targetDate || daysUntil(workstream.targetDate, today) > RISK_DAYS) return [];
  const left = daysUntil(workstream.targetDate, today);
  const due = daysUntil(issue.dueDate, today);
  const flags = [];
  const flag = (kind, text) => flags.push({ kind, text });
  if (blocked(issue)) flag('blocked', 'is blocked');
  if (due !== null && due < 0) flag('overdue', 'is overdue');
  if (issue.dueDate && issue.dueDate > workstream.targetDate) flag('late', `is due ${issue.dueDate}, after the launch date`);
  if (urgentOrHigh(issue) && ['triage', 'backlog', 'unstarted'].includes(issue.state?.type) && left <= LATE_START_DAYS) flag('not-started', `is ${issue.priorityLabel.toLowerCase()} priority and not started`);
  const quiet = issue.state?.type === 'started' ? staleDays(issue, now) : null;
  if (quiet !== null) flag('stale', `has been in progress with no update for ${plural(quiet, 'day')}`);
  return flags;
}

export const whenTarget = (targetDate, today) => {
  const left = daysUntil(targetDate, today);
  return left < 0 ? `${plural(-left, 'day')} past its target` : left === 0 ? 'target is today' : `${plural(left, 'day')} to its target`;
};

/** Tickets that stopped being blocked recently: every "blocked by" is finished, one of them lately. */
export function recentlyUnblocked(issues, now) {
  return issues.flatMap((i) => {
    if (blocked(i)) return [];
    const done = i.links.blockedBy.filter((b) => b.completedAt && age(b.completedAt, now) <= UNBLOCKED_DAYS);
    return done.length ? [{ issue: i, by: done.map((b) => b.identifier) }] : [];
  });
}

const BACKLOG = { started: 0, unstarted: 1, backlog: 2, triage: 3 };

/**
 * The tickets that can be worked on, in order, and the blocked ones apart. Tiers: urgent or
 * overdue; a confirmed near launch; in progress; unblocks other work of theirs; high priority or
 * due within 7 days; the rest. Then the owner's pins go on top of that.
 */
export function order(issues, { today, pins = [], workstreams = [] }) {
  const mine = new Set(issues.map((i) => i.identifier));
  const rows = issues.map((issue) => {
    const days = daysUntil(issue.dueDate, today);
    const unblocks = issue.links.blocks.filter((b) => open(b) && mine.has(b.identifier));
    const links = confirmedFor(issue, workstreams);
    const near = links.filter((w) => w.targetDate && daysUntil(w.targetDate, today) <= NEAR_DAYS)
      .sort((a, b) => a.targetDate.localeCompare(b.targetDate));
    const why = [];
    if (rank(issue) === 1) why.push('urgent');
    if (days !== null && days < 0) why.push('overdue');
    else if (days !== null && days <= SOON_DAYS) why.push(days === 0 ? 'due today' : `due in ${plural(days, 'day')}`);
    for (const w of near) why.push(`part of ${w.name}, ${whenTarget(w.targetDate, today)}`);
    if (issue.state?.type === 'started') why.push('already in progress');
    if (unblocks.length) why.push(`unblocks ${unblocks.map((u) => u.identifier).join(', ')}`);
    if (rank(issue) === 2) why.push('high priority');
    const tier = rank(issue) === 1 || (days !== null && days < 0) ? 1
      : near.length ? 2
        : issue.state?.type === 'started' ? 3
          : unblocks.length ? 4
            : rank(issue) === 2 || (days !== null && days <= SOON_DAYS) ? 5 : 6;
    return { issue, tier, why, pinned: null, workstreams: links, launch: near[0]?.targetDate ?? '9999' };
  });
  rows.sort((a, b) => a.tier - b.tier || (a.tier === 2 ? a.launch.localeCompare(b.launch) : 0) || rank(a.issue) - rank(b.issue)
    || (BACKLOG[a.issue.state?.type] ?? 9) - (BACKLOG[b.issue.state?.type] ?? 9)
    || String(a.issue.dueDate || '9999').localeCompare(String(b.issue.dueDate || '9999'))
    || String(a.issue.createdAt).localeCompare(String(b.issue.createdAt)));
  // A pinned ticket that is blocked stays in the blocked list, marked as pinned.
  for (const pin of pins) {
    const row = rows.find((r) => r.issue.id === pin.issueId);
    if (row) row.pinned = pin.place === 'top' ? 'pinned first' : `pinned below ${pin.place.after}`;
  }
  return { ready: applyPins(rows.filter((r) => !blocked(r.issue)), pins), blocked: rows.filter((r) => blocked(r.issue)) };
}

/** Top pins first, in their saved order; then each "below X" rule, in the order they were made. */
export function applyPins(rows, pins) {
  const list = [...rows];
  const take = (id) => { const at = list.findIndex((r) => r.issue.id === id); return at < 0 ? null : list.splice(at, 1)[0]; };
  for (const pin of pins.filter((p) => p.place === 'top').reverse()) {
    const row = take(pin.issueId);
    if (row) list.unshift(row);
  }
  for (const pin of pins.filter((p) => p.place !== 'top')) {
    // With nothing to sit below (finished or blocked), the ticket stays where it normally would.
    if (!list.some((r) => r.issue.identifier === pin.place.after)) continue;
    const row = take(pin.issueId);
    if (row) list.splice(list.findIndex((r) => r.issue.identifier === pin.place.after) + 1, 0, row);
  }
  return list;
}

export const livePins = (pins, today) => pins.filter((p) => !p.until || p.until >= today);

/** Everything the Roadmap tab and Claude are told, worked out from the tickets as they are now. */
export function buildRoadmap(issues, data, now) {
  const today = denverDay(now);
  const pins = livePins(data.pins, today);
  const { workstreams } = data;
  const { ready, blocked: held } = order(issues, { today, pins, workstreams });
  const due = issues.filter((i) => i.dueDate && daysUntil(i.dueDate, today) <= SOON_DAYS).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return {
    today, ready, blocked: held,
    urgent: [...ready, ...held].filter((r) => urgentOrHigh(r.issue)).map((r) => r.issue),
    due,
    stale: issues.flatMap((issue) => { const days = staleDays(issue, now); return days === null ? [] : [{ issue, days }]; }).sort((a, b) => b.days - a.days),
    unblocked: recentlyUnblocked(issues, now),
    workstreams: workstreams.map((w) => {
      const linked = issues.filter((i) => confirmedFor(i, [w]).length);
      return {
        ...w,
        when: w.targetDate ? whenTarget(w.targetDate, today) : '',
        linked,
        projects: w.projectIds.map((id) => ({ id, name: issues.find((i) => i.project?.id === id)?.project.name ?? '' })),
        possible: issues.flatMap((issue) => possibleFor(issue, [w]).map((p) => ({ issue, because: p.because }))),
        risks: linked.flatMap((issue) => { const flags = riskFlags(issue, w, today, now); return flags.length ? [{ issue, flags }] : []; }),
      };
    }),
  };
}
