// What ATLAS reads from Linear, and how it is put in order. Nothing here is saved: every
// question is answered from Linear as it is now.
//
// Blocked means recorded, never guessed: an unfinished ticket "blocks" this one in Linear, or
// its status or a label is named "Blocked". A finished, cancelled or duplicate blocker no longer
// blocks. Anything Claude infers from a ticket's words is its own opinion, said as such.

export const PAGE_SIZE = 25;            // keeps one query well under Linear's 10,000-point limit
export const MAX_PAGES = 8;
const FINISHED = ['completed', 'canceled', 'duplicate'];

const REF = 'identifier title completedAt state { name type }';
const BRIEF = `
  id identifier title priority priorityLabel dueDate createdAt updatedAt url
  state { name type }
  assignee { id name }
  team { key name }
  project { name targetDate }
  projectMilestone { name targetDate }
  labels(first: 10) { nodes { name } }
  parent { ${REF} }
  children(first: 10) { nodes { ${REF} } pageInfo { hasNextPage } }
  relations(first: 15) { nodes { type relatedIssue { ${REF} } } pageInfo { hasNextPage } }
  inverseRelations(first: 15) { nodes { type issue { ${REF} } } pageInfo { hasNextPage } }`;

export const VIEWER_QUERY = `query Viewer {
  viewer { id name displayName email organization { name urlKey } }
}`;

export const ASSIGNED_QUERY = `query AssignedIssues($first: Int!, $after: String) {
  viewer {
    assignedIssues(first: $first, after: $after, orderBy: updatedAt, filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }) {
      nodes { ${BRIEF} }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export const ISSUE_QUERY = `query Issue($id: String!, $withComments: Boolean!) {
  issue(id: $id) {
    ${BRIEF}
    description
    creator { name }
    comments(first: 50) @include(if: $withComments) {
      nodes { body createdAt user { name } }
      pageInfo { hasNextPage }
    }
  }
}`;

const list = (c) => (Array.isArray(c?.nodes) ? c.nodes : []);
const open = (issue) => !FINISHED.includes(issue?.state?.type);
const isBlockedName = (name) => /^\s*blocked\s*$/i.test(String(name || ''));

/** A ticket as Linear sends it, with its recorded links and why (if at all) it is blocked. */
export function shape(raw) {
  const relations = list(raw.relations);          // this ticket -> another
  const inverse = list(raw.inverseRelations);     // another ticket -> this one
  const blockedBy = inverse.filter((r) => r.type === 'blocks').map((r) => r.issue);
  const links = {
    blockedBy,
    blocks: relations.filter((r) => r.type === 'blocks').map((r) => r.relatedIssue),
    related: [...relations.filter((r) => r.type === 'related').map((r) => r.relatedIssue), ...inverse.filter((r) => r.type === 'related').map((r) => r.issue)],
    duplicateOf: relations.filter((r) => r.type === 'duplicate').map((r) => r.relatedIssue),
    duplicatedBy: inverse.filter((r) => r.type === 'duplicate').map((r) => r.issue),
  };
  const labels = list(raw.labels).map((l) => l.name);
  const why = blockedBy.filter(open).map((b) => `blocked by ${b.identifier} (${b.state?.name || 'open'}) in Linear`);
  if (isBlockedName(raw.state?.name)) why.push('its status is Blocked');
  if (labels.some(isBlockedName)) why.push('it has the Blocked label');
  return {
    ...raw, labels, links, children: list(raw.children),
    blockedBecause: why,
    moreLinks: !!(raw.relations?.pageInfo?.hasNextPage || raw.inverseRelations?.pageInfo?.hasNextPage),
  };
}

/** Every unfinished ticket assigned to the key's owner. `truncated`: there were more than we read. */
export async function assignedIssues(client, key) {
  const issues = [];
  let after = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await client.query(key, ASSIGNED_QUERY, { first: PAGE_SIZE, after });
    const found = data.viewer.assignedIssues;
    issues.push(...found.nodes.map(shape));
    if (!found.pageInfo.hasNextPage) return { issues, truncated: false };
    after = found.pageInfo.endCursor;
  }
  return { issues, truncated: true };
}

/** One ticket by its identifier ("BIQ-123"), assigned to the owner or not. */
export async function issueDetail(client, key, identifier, { comments = false } = {}) {
  const data = await client.query(key, ISSUE_QUERY, { id: identifier, withComments: comments });
  const raw = data.issue;
  const all = list(raw.comments).slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return { ...shape(raw), comments: comments ? all : null, moreComments: !!raw.comments?.pageInfo?.hasNextPage };
}

// ---------------------------------------------------------------- "what should I work on next?"

const rank = (i) => (i.priority >= 1 && i.priority <= 4 ? i.priority : 5);   // 1 urgent … 4 low, 0 none
const WEEK = 7;

/** Whole days from `today` to a YYYY-MM-DD date (negative: overdue). */
export function daysUntil(date, today) {
  if (!date) return null;
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

/** The reasons a ticket ranks where it does, and its tier (lower is sooner). */
export function reasons(issue, today) {
  const days = daysUntil(issue.dueDate, today);
  const unblocks = issue.links.blocks.filter(open);
  const due = days === null ? null : days < 0 ? 'overdue' : days === 0 ? 'due today' : days <= WEEK ? `due in ${days} day${days === 1 ? '' : 's'}` : null;
  const why = [];
  if (rank(issue) === 1) why.push('urgent');
  if (due) why.push(due);
  if (issue.state?.type === 'started') why.push('already in progress');
  if (unblocks.length) why.push(`unblocks ${unblocks.map((u) => u.identifier).join(', ')}`);
  if (rank(issue) === 2) why.push('high priority');
  const tier = rank(issue) === 1 || (days !== null && days < 0) ? 1
    : issue.state?.type === 'started' ? 2
      : unblocks.length ? 3
        : rank(issue) === 2 || (days !== null && days <= WEEK) ? 4 : 5;
  return { tier, why };
}

const BACKLOG = { started: 0, unstarted: 1, backlog: 2, triage: 3 };

/** The tickets that can be worked on, soonest first, and the blocked ones apart. */
export function workOrder(issues, today) {
  const ranked = issues.map((issue) => ({ issue, ...reasons(issue, today) }));
  ranked.sort((a, b) => a.tier - b.tier || rank(a.issue) - rank(b.issue)
    || (BACKLOG[a.issue.state?.type] ?? 9) - (BACKLOG[b.issue.state?.type] ?? 9)
    || String(a.issue.dueDate || '9999').localeCompare(String(b.issue.dueDate || '9999'))
    || String(a.issue.createdAt).localeCompare(String(b.issue.createdAt)));
  return {
    ready: ranked.filter((r) => !r.issue.blockedBecause.length),
    blocked: ranked.filter((r) => r.issue.blockedBecause.length),
  };
}
